// The daemon's icon in the menu bar (macOS) or the system tray (Windows, Linux), the system-wide
// jot shortcut, and the one small panel window both of them open.
//
// The main window owns the configuration: it reads `.settings` and tells the shell which shortcuts
// to hold and which icon to draw (app/src/menuBar/). The panel is an ordinary app webview at
// `/?panel=jot` (app/src/jot/JotWindow.tsx), kept hidden between uses so it opens at once.
use crate::window_frame::{self, Frame};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const PANEL: &str = "jot-panel";
const TRAY: &str = "daemon";
/// Sent to the window that should open a new chat (app/src/menuBar/shell.ts).
#[cfg(target_os = "linux")]
const OPEN_CHAT: &str = "menu-bar-new-chat";
/// Sent to the window that configures the icon and shortcut once the main window is gone.
const TAKE_OVER: &str = "menu-bar-take-over";
/// Space between the panel and the icon, or the screen edge.
const GAP: f64 = 6.0;
/// A click on the icon takes focus from the open panel, which hides it, and then arrives as a click
/// on a closed panel. A click this soon after a hide is that click, so it does not reopen.
const SAME_CLICK: Duration = Duration::from_millis(300);

/// Held while the panel is looked for and built: the icon and the shortcut both ask for it as the
/// app starts, and a window's label is taken only once it exists, so both would build one.
static BUILDING: Mutex<()> = Mutex::new(());
/// Held while the shortcuts are swapped, so two quick settings changes cannot interleave.
static SHORTCUTS: Mutex<()> = Mutex::new(());
/// Numbers each request for shortcuts: one that finds a newer request made leaves it to that one.
static SHORTCUT_TURNS: AtomicU64 = AtomicU64::new(0);
/// Counts the times the main window was shown again.
static SHOWN: AtomicU64 = AtomicU64::new(0);
/// `SHOWN` as it was when a hide was last asked for, or `NO_HIDE`; a show since cancels the hide.
static HIDE_AT: AtomicU64 = AtomicU64::new(NO_HIDE);
const NO_HIDE: u64 = u64::MAX;

pub struct MenuBar(Mutex<State>);

struct State {
    /// The panel's content size in logical points, as the page last measured it.
    size: (f64, f64),
    hidden_at: Option<Instant>,
    /// The panel is showing that a jot was saved. On macOS the keys are back with the app below.
    saved: bool,
    /// Clear space on each side of the content (macOS), for a saved jot that comes down from larger.
    room: (f64, f64),
    /// Extra height under the content, or over it when `above`, for an open menu that is taller than the panel.
    below: f64,
    /// The panel opened above an icon in a bottom taskbar, so it grows upwards.
    above: bool,
    /// The window that configures the shell: the main one, until it closes.
    driver: String,
    /// The backend the panel files jots into, as the commands last named it.
    api: String,
}

impl Default for MenuBar {
    fn default() -> Self {
        MenuBar(Mutex::new(State { size: (320.0, 170.0), hidden_at: None, saved: false, room: (0.0, 0.0), below: 0.0, above: false, driver: "main".into(), api: String::new() }))
    }
}

/// The crystal as the icon: straight RGBA pixels.
#[derive(serde::Deserialize)]
pub struct CrystalIcon {
    rgba: Vec<u8>,
    width: u32,
    height: u32,
    tooltip: String,
}

/// The global shortcut plugin, whose one handler opens the panel for every shortcut registered.
pub fn shortcut_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_panel(app, None);
            }
        })
        .build()
}

// Commands that build a window are async: on Windows a window built inside a synchronous command
// deadlocks the event loop.

/// Hold exactly these system-wide shortcuts. Returns the ones the system refused because another
/// program holds them. On Wayland nothing is refused and nothing is held either: the desktop gives
/// no program system-wide shortcuts, and the library cannot tell.
#[tauri::command]
pub async fn set_jot_shortcuts(app: tauri::AppHandle, shortcuts: Vec<String>, api: String) -> Result<Vec<String>, String> {
    let turn = SHORTCUT_TURNS.fetch_add(1, Ordering::SeqCst) + 1;
    let _held = SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner());
    if SHORTCUT_TURNS.load(Ordering::SeqCst) != turn {
        return Ok(Vec::new());
    }
    // `CmdOrCtrl+J` and `Ctrl+J` are one key off macOS: the second would be refused as taken.
    let mut seen = HashSet::new();
    let shortcuts: Vec<String> = shortcuts
        .into_iter()
        .filter(|s| seen.insert(s.parse::<Shortcut>().map(|k| k.id().to_string()).unwrap_or_else(|_| s.clone())))
        .collect();
    let keys = app.global_shortcut();
    // The plugin holds its own lock while it waits for the main thread here, and a shortcut pressed
    // in that moment waits for the same lock on the main thread. The swap is rare and short, and the
    // plugin offers no other way to change shortcuts.
    keys.unregister_all().map_err(|e| e.to_string())?;
    if shortcuts.is_empty() {
        return Ok(Vec::new());
    }
    ensure_panel(&app, &api)?;
    Ok(shortcuts
        .into_iter()
        .filter(|s| {
            let failed = keys.register(s.as_str()).err();
            if let Some(e) = &failed {
                eprintln!("bismuth: could not register the jot shortcut {s}: {e}");
            }
            failed.is_some()
        })
        .collect())
}

/// Show this icon in the menu bar, or take the icon away.
#[tauri::command]
pub async fn set_menu_bar_icon(app: tauri::AppHandle, face: Option<CrystalIcon>, api: String) -> Result<(), String> {
    if face.is_some() {
        ensure_panel(&app, &api)?;
    }
    // Every tray call has to run on the main thread.
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(apply_icon(&handle, face));
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

fn apply_icon(app: &tauri::AppHandle, face: Option<CrystalIcon>) -> Result<(), String> {
    let Some(face) = face else {
        app.remove_tray_by_id(TRAY);
        return Ok(());
    };
    if face.rgba.len() != face.width as usize * face.height as usize * 4 {
        return Err("the crystal's pixels do not match its size".to_string());
    }
    let image = tauri::image::Image::new_owned(face.rgba, face.width, face.height);
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_icon_with_as_template(Some(image), cfg!(target_os = "macos")).map_err(|e| e.to_string())?;
        return tray.set_tooltip(Some(face.tooltip)).map_err(|e| e.to_string());
    }
    let builder = TrayIconBuilder::with_id(TRAY)
        .icon(image)
        // macOS recolours a template image for a light or dark menu bar.
        .icon_as_template(cfg!(target_os = "macos"))
        .tooltip(face.tooltip)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                let at = rect.position.to_physical::<f64>(1.0);
                let size = rect.size.to_physical::<f64>(1.0);
                toggle_panel(tray.app_handle(), Some(Frame { x: at.x, y: at.y, width: size.width, height: size.height }));
            }
        });
    #[cfg(target_os = "linux")]
    let builder = linux_menu(app, builder).map_err(|e| e.to_string())?;
    build_tray(app, builder)
}

#[cfg(not(target_os = "linux"))]
fn build_tray(app: &tauri::AppHandle, builder: TrayIconBuilder<tauri::Wry>) -> Result<(), String> {
    builder.build(app).map(|_| ()).map_err(|e| e.to_string())
}

// The Linux tray library is loaded when the icon is built, and panics on a desktop without it. The
// app works without an icon, so that is an error like any other.
#[cfg(target_os = "linux")]
fn build_tray(app: &tauri::AppHandle, builder: TrayIconBuilder<tauri::Wry>) -> Result<(), String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| builder.build(app).map(|_| ())))
        .map_err(|_| "this desktop has no system tray library".to_string())?
        .map_err(|e| e.to_string())
}

// A Linux tray reports no clicks and shows nothing without a menu, so there the panel is opened
// from one.
#[cfg(target_os = "linux")]
fn linux_menu(app: &tauri::AppHandle, builder: TrayIconBuilder<tauri::Wry>) -> tauri::Result<TrayIconBuilder<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    let jot = MenuItemBuilder::with_id("menu-bar-jot", "Jot a thought").build(app)?;
    let chat = MenuItemBuilder::with_id("menu-bar-chat", "New chat").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&jot, &chat]).build()?;
    Ok(builder.menu(&menu).on_menu_event(|app, event| match event.id().as_ref() {
        "menu-bar-jot" => toggle_panel(app, None),
        "menu-bar-chat" => open_chat(app),
        _ => {}
    }))
}

fn ensure_panel(app: &tauri::AppHandle, api: &str) -> Result<(), String> {
    let _held = BUILDING.lock().unwrap_or_else(|e| e.into_inner());
    if app.get_webview_window(PANEL).is_some() {
        return Ok(());
    }
    app.state::<MenuBar>().0.lock().unwrap().api = api.to_string();
    let token = app.state::<crate::OwnerToken>().0.lock().unwrap().clone();
    let (width, height) = app.state::<MenuBar>().0.lock().unwrap().size;
    let window = tauri::WebviewWindowBuilder::new(app, PANEL, tauri::WebviewUrl::App("/?panel=jot".into()))
        .title("Bismuth Jots")
        .initialization_script(&crate::owner_script(api, token.as_deref()))
        .inner_size(width, height)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .focused(false)
        .visible(false)
        .build();
    let window = window.map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    mac::make_panel(&window);
    let _ = window;
    Ok(())
}

/// `icon` is the tray icon's rectangle in physical pixels, when a click on it asked.
fn toggle_panel(app: &tauri::AppHandle, icon: Option<Frame>) {
    let Some(panel) = app.get_webview_window(PANEL) else { return };
    // Asked for while it shows that a jot was saved without the keys, the panel opens for the next one.
    let reopens = end_saved(app, &panel) && cfg!(target_os = "macos");
    if !reopens && panel.is_visible().unwrap_or(false) {
        hide_panel(app);
        return;
    }
    let state = app.state::<MenuBar>();
    let (size, hidden_at) = {
        let s = state.0.lock().unwrap();
        (s.size, s.hidden_at)
    };
    if icon.is_some() && hidden_at.is_some_and(|t| t.elapsed() < SAME_CLICK) {
        return;
    }
    let cursor = app.cursor_position().ok().map(|p| (p.x, p.y));
    if let Some((x, y)) = position(&screens(app), icon, cursor, size) {
        state.0.lock().unwrap().above = icon.is_some_and(|i| y < i.y && !cfg!(target_os = "macos"));
        let _ = if cfg!(target_os = "macos") {
            panel.set_position(tauri::LogicalPosition::new(x, y))
        } else {
            panel.set_position(tauri::PhysicalPosition::new(x, y))
        };
    }
    #[cfg(target_os = "macos")]
    mac::show(&panel);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = panel.show();
        let _ = panel.set_focus();
    }
}

fn hide_panel(app: &tauri::AppHandle) {
    let Some(panel) = app.get_webview_window(PANEL) else { return };
    if panel.is_visible().unwrap_or(false) {
        app.state::<MenuBar>().0.lock().unwrap().hidden_at = Some(Instant::now());
        let _ = panel.hide();
    }
    set_below(app, &panel, 0.0);
    // Last: it brings a faded panel back to full strength.
    end_saved(app, &panel);
}

#[tauri::command]
pub fn jot_panel_hide(app: tauri::AppHandle) {
    hide_panel(&app);
}

/// A jot was saved and the page shows so for a moment: on macOS the keys go back to the app below while
/// the panel stays in sight, letting clicks through. Returns whether they did. Elsewhere showing a
/// window takes the keys, so the panel holds them until the moment is over.
#[tauri::command]
pub async fn jot_panel_saved(app: tauri::AppHandle) -> Result<bool, String> {
    let handle = app.clone();
    app.run_on_main_thread(move || show_saved(&handle)).map_err(|e| e.to_string())?;
    Ok(cfg!(target_os = "macos"))
}

fn show_saved(app: &tauri::AppHandle) {
    let Some(panel) = app.get_webview_window(PANEL) else { return };
    // Put away while the jot was being saved: it stays away.
    if !panel.is_visible().unwrap_or(false) {
        return;
    }
    set_below(app, &panel, 0.0);
    // Set first: losing the keys would hide the panel.
    app.state::<MenuBar>().0.lock().unwrap().saved = true;
    #[cfg(target_os = "macos")]
    {
        let _ = panel.set_ignore_cursor_events(true);
        mac::show_without_keys(&panel);
        mac::see_through(&panel, true);
    }
}

/// The saved moment is over: fade the panel over `fade_ms` (macOS) and hide it, unless it was asked for
/// again meanwhile. Resolves once it is gone.
#[tauri::command]
pub async fn jot_panel_saved_end(app: tauri::AppHandle, fade_ms: u64) -> Result<(), String> {
    const STEPS: u64 = 12;
    let steps = if cfg!(target_os = "macos") && fade_ms > 0 { STEPS } else { 1 };
    tauri::async_runtime::spawn_blocking(move || {
        for step in 1..=steps {
            let (tx, rx) = std::sync::mpsc::channel();
            let handle = app.clone();
            app.run_on_main_thread(move || {
                let _ = tx.send(fade_saved(&handle, step, steps));
            })
            .map_err(|e| e.to_string())?;
            if !rx.recv().map_err(|e| e.to_string())? {
                break;
            }
            std::thread::sleep(Duration::from_millis(fade_ms / STEPS));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One step of the fade; the last hides the panel. False once there is nothing left to fade.
fn fade_saved(app: &tauri::AppHandle, step: u64, steps: u64) -> bool {
    if !app.state::<MenuBar>().0.lock().unwrap().saved {
        return false;
    }
    if step == steps {
        hide_panel(app);
        return false;
    }
    #[cfg(target_os = "macos")]
    if let Some(panel) = app.get_webview_window(PANEL) {
        mac::set_alpha(&panel, 1.0 - step as f64 / steps as f64);
    }
    true
}

/// Ends the saved moment, if one is showing, so the panel can take keys and clicks again.
fn end_saved(app: &tauri::AppHandle, panel: &tauri::WebviewWindow) -> bool {
    let (size, room) = {
        let state = app.state::<MenuBar>();
        let mut s = state.0.lock().unwrap();
        if !std::mem::take(&mut s.saved) {
            return false;
        }
        (s.size, std::mem::take(&mut s.room))
    };
    #[cfg(target_os = "macos")]
    {
        let _ = panel.set_ignore_cursor_events(false);
        mac::set_alpha(panel, 1.0);
        mac::set_room(panel, size, room, (0.0, 0.0));
        mac::see_through(panel, false);
    }
    let _ = (panel, size, room);
    true
}

/// The page reports the size its content needs, and the clear room it wants on each side while it shows
/// a saved jot (macOS; ignored otherwise). The content keeps its top left corner.
#[tauri::command]
pub fn jot_panel_size(app: tauri::AppHandle, width: f64, height: f64, room_x: f64, room_y: f64) {
    if !(width >= 1.0 && height >= 1.0) {
        return;
    }
    let (old, below, above) = {
        let state = app.state::<MenuBar>();
        let mut s = state.0.lock().unwrap();
        (std::mem::replace(&mut s.size, (width, height)), s.below, s.above)
    };
    if let Some(panel) = app.get_webview_window(PANEL) {
        #[cfg(target_os = "macos")]
        {
            let (old_room, room) = {
                let state = app.state::<MenuBar>();
                let mut s = state.0.lock().unwrap();
                let room = if s.saved { (room_x, room_y) } else { (0.0, 0.0) };
                (std::mem::replace(&mut s.room, room), room)
            };
            let _ = (old, above);
            mac::set_room(&panel, (width, height + below), old_room, room);
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (room_x, room_y);
            resize(&panel, old.1 + below, (width, height + below), above);
        }
    }
}

/// A menu is open in the panel and needs the window to reach `below` further down, or `over` further
/// up when the panel opened above its icon; both 0 once it has closed. On macOS the added part is
/// clear, so the menu floats over what is below the panel. Returns whether the window grew upwards.
#[tauri::command]
pub fn jot_panel_menu(app: tauri::AppHandle, below: f64, over: f64) -> bool {
    let Some(panel) = app.get_webview_window(PANEL) else { return false };
    let (saved, above) = {
        let state = app.state::<MenuBar>();
        let s = state.0.lock().unwrap();
        (s.saved, s.above)
    };
    // Put away, or on macOS showing a saved jot, since the menu opened: it gets no room. Elsewhere the
    // field can stay in use after a save.
    let open = panel.is_visible().unwrap_or(false) && !(saved && cfg!(target_os = "macos"));
    let room = if above { over } else { below };
    let room = if open && room.is_finite() { room.max(0.0) } else { 0.0 };
    set_below(&app, &panel, room);
    above && room > 0.0
}

fn set_below(app: &tauri::AppHandle, panel: &tauri::WebviewWindow, below: f64) {
    let (size, old, above) = {
        let state = app.state::<MenuBar>();
        let mut s = state.0.lock().unwrap();
        (s.size, std::mem::replace(&mut s.below, below), s.above)
    };
    if old == below {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = above;
        // Clear before it grows and after it shrinks, so the added part is never seen filled.
        if below > 0.0 {
            mac::see_through(panel, true);
        }
        mac::set_room(panel, (size.0, size.1 + below), (0.0, 0.0), (0.0, 0.0));
        if below == 0.0 {
            mac::see_through(panel, false);
        }
    }
    #[cfg(not(target_os = "macos"))]
    resize(panel, size.1 + old, (size.0, size.1 + below), above);
}

/// A panel that opened above its icon keeps its bottom edge, any other its top.
#[cfg(not(target_os = "macos"))]
fn resize(panel: &tauri::WebviewWindow, old_height: f64, size: (f64, f64), above: bool) {
    if above && panel.is_visible().unwrap_or(false) {
        if let (Ok(at), Ok(scale)) = (panel.outer_position(), panel.scale_factor()) {
            let up = ((size.1 - old_height) * scale).round() as i32;
            let _ = panel.set_position(tauri::PhysicalPosition::new(at.x, at.y - up));
        }
    }
    let _ = panel.set_size(tauri::LogicalSize::new(size.0, size.1));
}

#[cfg(target_os = "linux")]
fn open_chat(app: &tauri::AppHandle) {
    hide_panel(app);
    let windows = app.webview_windows();
    let target = windows.get("main").or_else(|| windows.iter().find(|(l, _)| l.as_str() != PANEL).map(|(_, w)| w));
    if let Some(window) = target {
        reveal(window);
        let _ = app.emit_to(window.label(), OPEN_CHAT, ());
    }
}

pub fn reveal(window: &tauri::WebviewWindow) {
    SHOWN.fetch_add(1, Ordering::SeqCst);
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// A click on the Dock icon with no window open brings the main one back, and so does one while
/// the main window is on its way out of full screen to be hidden.
#[cfg(target_os = "macos")]
pub fn reopen(app: &tauri::AppHandle, has_visible_windows: bool) {
    if has_visible_windows && HIDE_AT.load(Ordering::SeqCst) == NO_HIDE {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        reveal(&window);
    }
}

/// The label of the window that keeps the icon and the shortcut in step with `.settings`, once the
/// main window has closed and another has claimed it.
#[tauri::command]
pub fn menu_bar_claim(app: tauri::AppHandle, window: tauri::Window) -> bool {
    let state = app.state::<MenuBar>();
    let mut s = state.0.lock().unwrap();
    if app.get_webview_window(&s.driver).is_some() {
        return s.driver == window.label();
    }
    s.driver = window.label().to_string();
    true
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    let app = window.app_handle();
    let panel = window.label() == PANEL;
    match event {
        tauri::WindowEvent::Focused(false) if panel => {
            if !(cfg!(target_os = "macos") && app.state::<MenuBar>().0.lock().unwrap().saved) {
                hide_panel(app);
            }
        }
        // The system can hand the panel the keys by itself, when another window closes: the page then
        // goes back to its field, so the panel has to take clicks again.
        tauri::WindowEvent::Focused(true) if panel => {
            if let Some(panel) = app.get_webview_window(PANEL) {
                end_saved(app, &panel);
            }
        }
        tauri::WindowEvent::CloseRequested { api, .. } if panel => {
            api.prevent_close();
            hide_panel(app);
        }
        // macOS: an app stays open behind its menu bar icon when its window closes.
        tauri::WindowEvent::CloseRequested { api, .. }
            if cfg!(target_os = "macos") && window.label() == "main" && app.tray_by_id(TRAY).is_some() =>
        {
            api.prevent_close();
            hide_main(window);
        }
        tauri::WindowEvent::CloseRequested { api, .. } if crate::quit::holds_close(window) => api.prevent_close(),
        // Tauri quits with its last window, and the hidden panel is a window.
        tauri::WindowEvent::Destroyed if !panel => {
            crate::quit::window_gone(window);
            let windows = app.webview_windows();
            let others: Vec<&String> = windows.keys().filter(|l| *l != PANEL && *l != window.label()).collect();
            if others.is_empty() && windows.contains_key(PANEL) {
                app.exit(0);
                return;
            }
            // One window keeps the icon and the shortcut in step with `.settings`. When it closes,
            // the windows on the same backend are asked, and the first to claim it does.
            let (driver, api) = {
                let state = app.state::<MenuBar>();
                let s = state.0.lock().unwrap();
                (s.driver.clone(), s.api.clone())
            };
            if driver == window.label() {
                for label in others {
                    let _ = app.emit_to(label.as_str(), TAKE_OVER, api.clone());
                }
            }
        }
        _ => {}
    }
}

// A window hidden in full screen leaves its empty space behind, so it leaves full screen first;
// macOS ignores a hide during that animation. Showing the window again meanwhile cancels the hide.
// Runs on the main thread, like every window event.
fn hide_main(window: &tauri::Window) {
    if !full_screen(window) {
        let _ = window.hide();
        return;
    }
    if HIDE_AT.swap(SHOWN.load(Ordering::SeqCst), Ordering::SeqCst) != NO_HIDE {
        return; // the hide already waiting now honours this close
    }
    let _ = window.set_fullscreen(false);
    let window = window.clone();
    std::thread::spawn(move || {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(5) && on_main(&window, full_screen).unwrap_or(false) {
            std::thread::sleep(Duration::from_millis(100));
        }
        std::thread::sleep(Duration::from_millis(200));
        if HIDE_AT.swap(NO_HIDE, Ordering::SeqCst) == SHOWN.load(Ordering::SeqCst) {
            let _ = window.hide();
        }
    });
}

/// `read(window)` on the main thread, from another one.
fn on_main<T: Send + 'static>(window: &tauri::Window, read: fn(&tauri::Window) -> T) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    let w = window.clone();
    window.app_handle().run_on_main_thread(move || drop(tx.send(read(&w)))).ok()?;
    rx.recv().ok()
}

/// Whether the window is in full screen or on its way out: the window library reports that it has
/// left as soon as it is asked to, while macOS keeps the full-screen flag until the animation ends.
/// Call on the main thread.
fn full_screen(window: &tauri::Window) -> bool {
    #[cfg(target_os = "macos")]
    {
        mac::full_screen(window)
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.is_fullscreen().unwrap_or(false)
    }
}

// Screens in the coordinates a window is placed in: logical points on macOS, physical pixels
// elsewhere.
#[derive(Clone, Copy)]
struct Screen {
    whole: Frame,
    usable: Frame,
    /// Divides this screen's physical pixels into placement units.
    unit: f64,
    /// Multiplies the panel's logical size into placement units.
    zoom: f64,
}

fn screens(app: &tauri::AppHandle) -> Vec<Screen> {
    let mac = cfg!(target_os = "macos");
    let unit: fn(f64) -> f64 = if mac { |scale| scale } else { |_| 1.0 };
    window_frame::screens(app, unit)
        .into_iter()
        .map(|(s, scale)| Screen {
            whole: s.whole,
            usable: s.usable,
            unit: unit(scale),
            zoom: if mac { 1.0 } else { scale },
        })
        .collect()
}

fn holds(f: &Frame, x: f64, y: f64) -> bool {
    x >= f.x && x < f.x + f.width && y >= f.y && y < f.y + f.height
}

/// Where the panel goes: next to the icon that was clicked, else in the top right corner of the
/// screen the pointer is on. `screens` has the primary first; `cursor` is in the primary's pixels.
/// An icon's rectangle is in the pixels of the screen it is on, so with screens of different
/// scales the pointer, which is on the icon when it is clicked, says which screen that is.
fn position(screens: &[Screen], icon: Option<Frame>, cursor: Option<(f64, f64)>, size: (f64, f64)) -> Option<(f64, f64)> {
    let primary = screens.first()?;
    let pointed = cursor.and_then(|(x, y)| screens.iter().find(|s| holds(&s.whole, x / primary.unit, y / primary.unit)));
    let on = |s: &Screen, i: Frame| Frame { x: i.x / s.unit, y: i.y / s.unit, width: i.width / s.unit, height: i.height / s.unit };
    let placed = icon.and_then(|i| {
        pointed.map(|s| (s, on(s, i))).or_else(|| {
            screens.iter().find_map(|s| {
                let i = on(s, i);
                holds(&s.whole, i.x + i.width / 2.0, i.y + i.height / 2.0).then_some((s, i))
            })
        })
    });
    let screen = placed.map(|(s, _)| s).or(pointed).unwrap_or(primary);
    let area = screen.usable;
    let (width, height, gap) = (size.0 * screen.zoom, size.1 * screen.zoom, GAP * screen.zoom);
    let (right, bottom) = (area.x + area.width, area.y + area.height);
    let (x, y) = match placed {
        Some((_, i)) => {
            let below = i.y + i.height / 2.0 < area.y + area.height / 2.0;
            let y = if below { (i.y + i.height).max(area.y) + gap } else { i.y.min(bottom) - height - gap };
            (i.x + i.width / 2.0 - width / 2.0, y)
        }
        None => (right - width - gap, area.y + gap),
    };
    Some((
        x.min(right - width - gap).max(area.x + gap),
        y.min(bottom - height - gap).max(area.y + gap),
    ))
}

// A plain window takes keys only while its app is active, so opening it over another app would
// bring Bismuth's main window forward too. A non-activating panel takes keys while the other app
// stays in front, and gives them back when it hides.
#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::AnyObject;
    use objc2::{class, define_class, msg_send, sel, ClassType, MainThreadOnly};
    use objc2_app_kit::{NSPanel, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask};

    define_class!(
        #[unsafe(super(NSPanel))]
        #[thread_kind = MainThreadOnly]
        #[name = "BismuthJotPanel"]
        struct JotPanel;

        impl JotPanel {
            // A borderless window refuses keys by default.
            #[unsafe(method(canBecomeKeyWindow))]
            fn can_become_key_window(&self) -> bool {
                true
            }

            #[unsafe(method(canBecomeMainWindow))]
            fn can_become_main_window(&self) -> bool {
                false
            }
        }
    );

    pub fn make_panel(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|wv| unsafe {
            let object = wv.ns_window() as *mut AnyObject;
            let Some(object) = object.as_ref() else { return };
            // The window library builds its own NSWindow subclass. Its storage is one flag that its
            // `set_focusable` reads: the panel class lacks it, so that call would crash on the panel;
            // never make it. Its methods (whether it may become key or main, how it passes events
            // on) are replaced by the panel's own. NSPanel adds no storage of its own, so the object
            // can change class in place, and the new class adds none either.
            AnyObject::set_class(object, JotPanel::class());
            let panel = &*(object as *const AnyObject as *const NSWindow);
            panel.setStyleMask(panel.styleMask() | NSWindowStyleMask::NonactivatingPanel);
            panel.setHidesOnDeactivate(false);
            panel.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary,
            );
        });
    }

    pub fn full_screen(window: &tauri::Window) -> bool {
        let Ok(object) = window.ns_window() else { return false };
        let Some(ns) = (unsafe { (object as *const NSWindow).as_ref() }) else { return false };
        ns.styleMask().contains(NSWindowStyleMask::FullScreen)
    }

    pub fn show(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|wv| unsafe {
            let Some(panel) = (wv.ns_window() as *mut NSWindow).as_ref() else { return };
            panel.makeKeyAndOrderFront(None);
            let webview = wv.inner() as *mut AnyObject;
            let _: bool = msg_send![panel, makeFirstResponder: webview];
        });
    }

    pub fn set_alpha(window: &tauri::WebviewWindow, alpha: f64) {
        let _ = window.with_webview(move |wv| unsafe {
            if let Some(panel) = (wv.ns_window() as *mut NSWindow).as_ref() {
                panel.setAlphaValue(alpha);
            }
        });
    }

    /// Lets the desktop show wherever the page paints nothing. The system's shadow goes with it: it
    /// would keep the outline the window had.
    pub fn see_through(window: &tauri::WebviewWindow, on: bool) {
        let _ = window.with_webview(move |wv| unsafe {
            let Some(panel) = (wv.ns_window() as *mut NSWindow).as_ref() else { return };
            let Some(webview) = (wv.inner() as *mut AnyObject).as_ref() else { return };
            // Private, though every browser shell uses it, so asked for before it is used.
            let known: bool = msg_send![webview, respondsToSelector: sel!(_setDrawsBackground:)];
            if !known {
                return;
            }
            let _: () = msg_send![webview, _setDrawsBackground: !on];
            let color: *mut AnyObject =
                if on { msg_send![class!(NSColor), clearColor] } else { msg_send![class!(NSColor), windowBackgroundColor] };
            let _: () = msg_send![panel, setBackgroundColor: color];
            panel.setOpaque(!on);
            panel.setHasShadow(!on);
        });
    }

    /// Gives the content this size with `room` clear on each side of it, its top left corner where it
    /// was with `old` around it.
    pub fn set_room(window: &tauri::WebviewWindow, size: (f64, f64), old: (f64, f64), room: (f64, f64)) {
        let _ = window.with_webview(move |wv| unsafe {
            let Some(panel) = (wv.ns_window() as *mut NSWindow).as_ref() else { return };
            let mut frame = panel.frame();
            let (left, top) = (frame.origin.x + old.0, frame.origin.y + frame.size.height - old.1);
            frame.size.width = size.0 + 2.0 * room.0;
            frame.size.height = size.1 + 2.0 * room.1;
            frame.origin.x = left - room.0;
            frame.origin.y = top + room.1 - frame.size.height;
            panel.setFrame_display(frame, true);
        });
    }

    /// Ordering a key panel out gives the keys back to the app in front; ordering it in again
    /// without making it key leaves them there.
    pub fn show_without_keys(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|wv| unsafe {
            let Some(panel) = (wv.ns_window() as *mut NSWindow).as_ref() else { return };
            panel.orderOut(None);
            panel.orderFrontRegardless();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: (f64, f64) = (320.0, 170.0);

    fn frame(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }

    // A retina laptop (menu bar 37pt, Dock 70pt) with a 1x monitor to its right.
    fn mac() -> Vec<Screen> {
        vec![
            Screen { whole: frame(0.0, 0.0, 1512.0, 982.0), usable: frame(0.0, 37.0, 1512.0, 875.0), unit: 2.0, zoom: 1.0 },
            Screen { whole: frame(1512.0, 0.0, 1920.0, 1080.0), usable: frame(1512.0, 25.0, 1920.0, 1055.0), unit: 1.0, zoom: 1.0 },
        ]
    }

    #[test]
    fn opens_centred_under_a_clicked_menu_bar_icon() {
        // The icon at 1200pt on the 2x screen is reported at 2400px.
        let at = position(&mac(), Some(frame(2400.0, 0.0, 80.0, 74.0)), None, SIZE);
        assert_eq!(at, Some((1220.0 - 160.0, 37.0 + GAP)));
    }

    #[test]
    fn uses_the_clicked_screen_when_scales_differ() {
        let (x, y) = position(&mac(), Some(frame(3300.0, 0.0, 40.0, 25.0)), None, SIZE).unwrap();
        // Kept inside the right edge of the second screen.
        assert_eq!((x, y), (1512.0 + 1920.0 - 320.0 - GAP, 25.0 + GAP));
    }

    #[test]
    fn the_pointer_names_the_screen_of_a_clicked_icon() {
        // The icon at 1620pt on the 1x screen is reported at 1620px, which the 2x screen would read
        // as 810pt, inside itself. The pointer on the icon is at 1620pt, 3240 in the primary's pixels.
        let (x, y) = position(&mac(), Some(frame(1600.0, 0.0, 40.0, 25.0)), Some((3240.0, 20.0)), SIZE).unwrap();
        assert_eq!((x, y), (1512.0 + GAP, 25.0 + GAP));
    }

    #[test]
    fn opens_above_an_icon_in_a_bottom_taskbar() {
        let win = [Screen { whole: frame(0.0, 0.0, 2880.0, 1800.0), usable: frame(0.0, 0.0, 2880.0, 1704.0), unit: 1.0, zoom: 1.5 }];
        let (x, y) = position(&win, Some(frame(2700.0, 1710.0, 48.0, 80.0)), None, SIZE).unwrap();
        assert_eq!(y, 1704.0 - 170.0 * 1.5 - GAP * 1.5);
        assert_eq!(x, 2880.0 - 320.0 * 1.5 - GAP * 1.5);
    }

    #[test]
    fn a_shortcut_opens_top_right_of_the_screen_with_the_pointer() {
        // The pointer is reported in the primary screen's pixels: 2000pt across.
        let at = position(&mac(), None, Some((4000.0, 900.0)), SIZE);
        assert_eq!(at, Some((1512.0 + 1920.0 - 320.0 - GAP, 25.0 + GAP)));
        let at = position(&mac(), None, None, SIZE);
        assert_eq!(at, Some((1512.0 - 320.0 - GAP, 37.0 + GAP)));
        assert_eq!(position(&[], None, None, SIZE), None);
    }
}
