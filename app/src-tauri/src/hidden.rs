// `BISMUTH_HIDDEN=1` starts a copy of the app nobody sees, for a test that needs the real app: no Dock
// icon, never in front, its windows off every screen. Start the binary itself (`target/debug/bismuth`),
// since macOS gives a `.app` bundle its Dock icon before any of this runs.
//
// The menu bar icon and the jot shortcut follow the vault's settings as in any other launch.

/// Left of any screen.
const X: f64 = -6000.0;
const Y: f64 = 200.0;

pub fn is_on() -> bool {
    std::env::var_os("BISMUTH_HIDDEN").is_some_and(|v| v == "1")
}

/// Opens the window off the screens and without the focus. macOS moves a window that has a title bar
/// back onto a screen, so it gets none.
pub fn place<'a>(
    builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>,
) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle> {
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Visible);
    builder.decorations(false).position(X, Y).focused(false)
}
