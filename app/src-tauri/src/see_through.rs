// Transparent mode: the window's own ground goes clear and, where the system can, what is behind it is
// blurred. The page decides what stays painted (app/src/app/useTransparentWindow.ts); nothing here draws.

/// What a window became when it was asked to go clear.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Ground {
    /// It could not be cleared, so it paints as before.
    Solid,
    /// Clear, with the desktop as sharp as it is.
    Sharp,
    /// Clear, over a blurred desktop.
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    Blurred,
}

/// Clears the calling window's ground and blurs the desktop behind it by `blur` points, or makes it
/// solid again. Windows blurs by a strength of its own, whatever `blur` above 0 says, in the light or
/// `dark` tint asked for; on Linux the compositor alone decides, so the app counts it as sharp.
#[tauri::command]
pub fn set_window_clear(window: tauri::WebviewWindow, on: bool, blur: f64, dark: bool) -> Ground {
    // On the main thread, where a command that is not async runs.
    #[cfg(target_os = "macos")]
    {
        let _ = dark;
        // `with_webview` runs at once here.
        let (send, done) = std::sync::mpsc::channel();
        let asked = window.with_webview(move |wv| {
            let _ = send.send(unsafe { mac::set(wv.ns_window(), wv.inner(), on, blur) });
        });
        let answer = asked.is_ok().then(|| done.recv_timeout(std::time::Duration::from_secs(1)));
        answer.and_then(Result::ok).unwrap_or(Ground::Solid)
    }
    #[cfg(target_os = "linux")]
    {
        let _ = (blur, dark);
        linux::set(&window, on)
    }
    #[cfg(target_os = "windows")]
    {
        win::set(&window, on, blur > 0.0, dark)
    }
}

/// Clears or fills what the page is drawn on. White is the engine's own ground, under a page that has
/// painted none yet.
#[cfg(not(target_os = "macos"))]
fn page_ground(window: &tauri::WebviewWindow, clear: bool) -> bool {
    let page: &tauri::Webview = window.as_ref();
    let color = if clear { (0, 0, 0, 0) } else { (255, 255, 255, 255) };
    page.set_background_color(Some(color.into())).is_ok()
}

#[cfg(target_os = "linux")]
pub use linux::start_solid;

#[cfg(target_os = "linux")]
mod linux {
    use super::{page_ground, Ground};
    use gtk::gdk::WindowState;
    use gtk::prelude::{CssProviderExt, GtkWindowExt, ObjectExt, WidgetExt};
    use tauri::{Emitter, Manager};

    /// Every app window is built able to go clear, since GTK takes that only before a window shows
    /// (`app_window_builder`). This gives it the solid ground of any other window until transparent mode
    /// asks.
    pub fn start_solid(window: &tauri::WebviewWindow) {
        ground(window, false);
        let Ok(gtk_window) = window.gtk_window() else { return };
        // The page asks again when one of these changes (useTransparentWindow.ts). Tauri's own
        // `is_fullscreen` knows only a full screen the app asked for, never the desktop's.
        let (app, label) = (window.app_handle().clone(), window.label().to_string());
        let tell = std::rc::Rc::new(move |state: WindowState| {
            let _ = app.emit_to(label.as_str(), "window-behind-changed", state.contains(WindowState::FULLSCREEN));
        });
        let told = tell.clone();
        gtk_window.connect_window_state_event(move |_, event| {
            if event.changed_mask().contains(WindowState::FULLSCREEN) {
                told(event.new_window_state());
            }
            gtk::glib::Propagation::Proceed
        });
        let Some(screen) = GtkWindowExt::screen(&gtk_window) else { return };
        let page = gtk_window.downgrade();
        let watch = std::cell::Cell::new(Some(screen.connect_composited_changed(move |_| {
            if let Some(under) = page.upgrade().and_then(|w| w.window()) {
                tell(under.state());
            }
        })));
        // the screen outlives the window
        gtk_window.connect_destroy(move |_| {
            if let Some(watch) = watch.take() {
                screen.disconnect(watch);
            }
        });
    }

    pub fn set(window: &tauri::WebviewWindow, on: bool) -> Ground {
        if on && can_be_clear(window) && ground(window, true) {
            return Ground::Sharp;
        }
        ground(window, false);
        Ground::Solid
    }

    /// The window's own ground, under the menu bar, and the page's.
    fn ground(window: &tauri::WebviewWindow, clear: bool) -> bool {
        let Ok(gtk_window) = window.gtk_window() else { return false };
        if clear {
            keep_menu_bars_solid(&gtk_window);
        }
        // GTK fills the ground of a window that does not say it paints its own
        gtk_window.set_app_paintable(clear);
        gtk_window.queue_draw();
        page_ground(window, clear)
    }

    /// The menu bar wears the window's ground, so over a clear one it needs its own. The weakest rule there
    /// is, and the same colour: a desktop theme that gives its menu bars another keeps it.
    fn keep_menu_bars_solid(window: &gtk::ApplicationWindow) {
        static ONCE: std::sync::Once = std::sync::Once::new();
        let Some(screen) = GtkWindowExt::screen(window) else { return };
        ONCE.call_once(|| {
            let css = gtk::CssProvider::new();
            if css.load_from_data(b"menubar { background-color: @theme_bg_color; }").is_ok() {
                gtk::StyleContext::add_provider_for_screen(&screen, &css, gtk::STYLE_PROVIDER_PRIORITY_FALLBACK);
            }
        });
    }

    /// Without a compositor a clear window shows black, not the desktop.
    fn can_be_clear(window: &tauri::WebviewWindow) -> bool {
        let Ok(window) = window.gtk_window() else { return false };
        let Some(screen) = GtkWindowExt::screen(&window) else { return false };
        screen.is_composited() && screen.rgba_visual().is_some_and(|clear| window.visual() == Some(clear))
    }
}

#[cfg(target_os = "windows")]
mod win {
    use super::{page_ground, Ground};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmEnableBlurBehindWindow, DwmSetWindowAttribute, DWMSBT_AUTO, DWMSBT_NONE, DWMSBT_TRANSIENTWINDOW,
        DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWINDOWATTRIBUTE, DWM_BB_BLURREGION, DWM_BB_ENABLE, DWM_BLURBEHIND,
    };
    use windows::Win32::Graphics::Gdi::{
        CreateRectRgn, DeleteObject, FillRect, GetStockObject, RedrawWindow, BLACK_BRUSH, HBRUSH, HDC, HRGN,
        RDW_ERASE, RDW_ERASENOW, RDW_INVALIDATE,
    };
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, GetClientRect, GetForegroundWindow, WM_ERASEBKGND, WM_NCACTIVATE, WM_NCDESTROY, WM_SETTINGCHANGE,
    };

    const SUBCLASS: usize = 0xB15;

    pub fn set(window: &tauri::WebviewWindow, on: bool, blur: bool, dark: bool) -> Ground {
        let Ok(hwnd) = window.hwnd() else { return Ground::Solid };
        if !on {
            solid(window, hwnd);
            return Ground::Solid;
        }
        unsafe {
            // From here on the system reads the alpha of what the window paints. Set at run time, so a
            // window whose person never turned the mode on is the one Tauri builds.
            if see_alpha(hwnd, true).is_err() || !SetWindowSubclass(hwnd, Some(keep_clear), SUBCLASS, dark as usize).as_bool() {
                solid(window, hwnd);
                return Ground::Solid;
            }
            tint(hwnd, dark);
            let _ = RedrawWindow(Some(hwnd), None, None, RDW_ERASE | RDW_ERASENOW | RDW_INVALIDATE);
        }
        if !page_ground(window, true) {
            solid(window, hwnd);
            return Ground::Solid;
        }
        // Windows 11 22H2 and later blur this way. The older calls also fill the unseen frame that carries
        // the window's shadow, so there the desktop stays sharp.
        let kind = if blur { DWMSBT_TRANSIENTWINDOW } else { DWMSBT_NONE };
        unsafe {
            let done = attribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, kind.0);
            look_active(hwnd);
            if blur && done.is_ok() { Ground::Blurred } else { Ground::Sharp }
        }
    }

    fn solid(window: &tauri::WebviewWindow, hwnd: HWND) {
        page_ground(window, false);
        unsafe {
            let _ = attribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_AUTO.0);
            let _ = RemoveWindowSubclass(hwnd, Some(keep_clear), SUBCLASS);
            let _ = see_alpha(hwnd, false);
            // the frame's own look again: the system's colours, and active only when it is
            tint(hwnd, matches!(window.theme(), Ok(tauri::Theme::Dark)));
            if GetForegroundWindow() != hwnd {
                DefWindowProcW(hwnd, WM_NCACTIVATE, WPARAM(0), LPARAM(0));
            }
        }
    }

    /// The call Tauri makes for a window built see-through: an empty region blurs nothing and turns the
    /// window's alpha on.
    unsafe fn see_alpha(hwnd: HWND, on: bool) -> windows::core::Result<()> {
        let region = if on { CreateRectRgn(0, 0, -1, -1) } else { HRGN::default() };
        let how = DWM_BLURBEHIND {
            dwFlags: if on { DWM_BB_ENABLE | DWM_BB_BLURREGION } else { DWM_BB_ENABLE },
            fEnable: on.into(),
            hRgnBlur: region,
            fTransitionOnMaximized: false.into(),
        };
        let done = DwmEnableBlurBehindWindow(hwnd, &how);
        if on {
            let _ = DeleteObject(region.into());
        }
        done
    }

    unsafe fn attribute(hwnd: HWND, name: DWMWINDOWATTRIBUTE, value: i32) -> windows::core::Result<()> {
        DwmSetWindowAttribute(hwnd, name, &value as *const i32 as *const _, size_of::<i32>() as u32)
    }

    /// The blur is tinted light or dark: by the theme, not by the system's own mode.
    unsafe fn tint(hwnd: HWND, dark: bool) {
        let _ = attribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, dark as i32);
    }

    /// Windows 11 drops its blur from a window that is not active, which would leave a grey one beside the
    /// app being typed in. Told straight to the system, so nothing in the app takes the window for active.
    unsafe fn look_active(hwnd: HWND) {
        DefWindowProcW(hwnd, WM_NCACTIVATE, WPARAM(1), LPARAM(0));
    }

    /// While the mode is on: the window's own ground is kept clear, and its blur stays through a loss of the
    /// focus and a change of the system's colours.
    unsafe extern "system" fn keep_clear(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        id: usize,
        dark: usize,
    ) -> LRESULT {
        match message {
            // black written this way has an alpha of 0
            WM_ERASEBKGND => {
                let mut area = RECT::default();
                if GetClientRect(hwnd, &mut area).is_ok() {
                    FillRect(HDC(wparam.0 as *mut _), &area, HBRUSH(GetStockObject(BLACK_BRUSH).0));
                }
                LRESULT(1)
            }
            WM_NCACTIVATE | WM_SETTINGCHANGE => {
                let done = DefSubclassProc(hwnd, message, wparam, lparam);
                tint(hwnd, dark != 0);
                look_active(hwnd);
                done
            }
            WM_NCDESTROY => {
                let _ = RemoveWindowSubclass(hwnd, Some(keep_clear), id);
                DefSubclassProc(hwnd, message, wparam, lparam)
            }
            _ => DefSubclassProc(hwnd, message, wparam, lparam),
        }
    }
}

#[cfg(target_os = "macos")]
pub use mac::clear;

#[cfg(target_os = "macos")]
mod mac {
    use super::Ground;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send, sel};
    use objc2_app_kit::NSWindow;
    use std::ffi::{c_char, c_int, c_void, CStr};

    /// Lets what is behind the window show wherever the page paints nothing. False, with nothing
    /// changed, when this macOS cannot.
    ///
    /// # Safety
    /// `webview` is a WKWebView inside `window`, on the main thread.
    pub unsafe fn clear(window: &NSWindow, webview: &AnyObject, on: bool) -> bool {
        // Private, though every browser shell uses it, so asked for before it is used.
        let known: bool = msg_send![webview, respondsToSelector: sel!(_setDrawsBackground:)];
        if !known {
            return false;
        }
        let _: () = msg_send![webview, _setDrawsBackground: !on];
        let color: *mut AnyObject =
            if on { msg_send![class!(NSColor), clearColor] } else { msg_send![class!(NSColor), windowBackgroundColor] };
        let _: () = msg_send![window, setBackgroundColor: color];
        window.setOpaque(!on);
        true
    }

    pub unsafe fn set(window: *mut c_void, webview: *mut c_void, on: bool, blur: f64) -> Ground {
        let Some(window) = (window as *mut NSWindow).as_ref() else { return Ground::Solid };
        let Some(webview) = (webview as *mut AnyObject).as_ref() else { return Ground::Solid };
        if !clear(window, webview, on) {
            return Ground::Solid;
        }
        let number: isize = msg_send![window, windowNumber];
        let radius = if on { blur.clamp(0.0, 100.0) as c_int } else { 0 };
        let blurred = blur_behind(number, radius);
        // the shadow is cut from what the window paints
        window.invalidateShadow();
        match (on, blurred && radius > 0) {
            (false, _) => Ground::Solid,
            (true, true) => Ground::Blurred,
            (true, false) => Ground::Sharp,
        }
    }

    /// The window server's own blur, which terminals and editors use: a plain blur of a chosen radius,
    /// where NSVisualEffectView has a fixed one and lays a grey of its own over the desktop. The calls
    /// are private, so they are looked up by name. False without them: the desktop shows sharp.
    fn blur_behind(window: isize, radius: c_int) -> bool {
        type Connection = unsafe extern "C" fn() -> *mut c_void;
        type SetBlur = unsafe extern "C" fn(*mut c_void, isize, c_int) -> i32;
        let (Some(connection), Some(set)) =
            (symbol(c"CGSDefaultConnectionForThread"), symbol(c"CGSSetWindowBackgroundBlurRadius"))
        else {
            eprintln!("bismuth: this macOS has no window blur; the desktop shows sharp");
            return false;
        };
        unsafe {
            let connection: Connection = std::mem::transmute(connection);
            let set: SetBlur = std::mem::transmute(set);
            set(connection(), window, radius);
        }
        true
    }

    extern "C" {
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    fn symbol(name: &CStr) -> Option<*mut c_void> {
        // RTLD_DEFAULT: every library already loaded, AppKit's among them
        let found = unsafe { dlsym(-2isize as *mut c_void, name.as_ptr()) };
        (!found.is_null()).then_some(found)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn this_macos_has_the_window_blur() {
            assert!(symbol(c"CGSDefaultConnectionForThread").is_some());
            assert!(symbol(c"CGSSetWindowBackgroundBlurRadius").is_some());
            assert!(symbol(c"CGSNoSuchCallEver").is_none());
        }
    }
}
