// Transparent mode (macOS): the window's own ground goes clear and the system blurs what is behind it.
// The page decides what stays painted (app/src/app/useTransparentWindow.ts); nothing here draws.

/// Clears the calling window's ground and blurs the desktop behind it by `blur` points, or makes it
/// solid again. False where the window stays solid: on Windows and Linux, and on a macOS that lacks a
/// call this needs.
#[tauri::command]
pub fn set_window_clear(window: tauri::WebviewWindow, on: bool, blur: f64) -> bool {
    #[cfg(target_os = "macos")]
    {
        // On the main thread, where a command that is not async runs, `with_webview` runs at once.
        let (send, done) = std::sync::mpsc::channel();
        let asked = window.with_webview(move |wv| {
            let _ = send.send(unsafe { mac::set(wv.ns_window(), wv.inner(), on, blur) });
        });
        asked.is_ok() && done.recv_timeout(std::time::Duration::from_secs(1)).unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, on, blur);
        false
    }
}

#[cfg(target_os = "macos")]
pub use mac::clear;

#[cfg(target_os = "macos")]
mod mac {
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

    pub unsafe fn set(window: *mut c_void, webview: *mut c_void, on: bool, blur: f64) -> bool {
        let Some(window) = (window as *mut NSWindow).as_ref() else { return false };
        let Some(webview) = (webview as *mut AnyObject).as_ref() else { return false };
        if !clear(window, webview, on) {
            return false;
        }
        let number: isize = msg_send![window, windowNumber];
        blur_behind(number, if on { blur.clamp(0.0, 100.0) as c_int } else { 0 });
        // the shadow is cut from what the window paints
        window.invalidateShadow();
        true
    }

    /// The window server's own blur, which terminals and editors use: a plain blur of a chosen radius,
    /// where NSVisualEffectView has a fixed one and lays a grey of its own over the desktop. The calls
    /// are private, so they are looked up by name: without them the desktop shows sharp.
    fn blur_behind(window: isize, radius: c_int) {
        type Connection = unsafe extern "C" fn() -> *mut c_void;
        type SetBlur = unsafe extern "C" fn(*mut c_void, isize, c_int) -> i32;
        let (Some(connection), Some(set)) =
            (symbol(c"CGSDefaultConnectionForThread"), symbol(c"CGSSetWindowBackgroundBlurRadius"))
        else {
            eprintln!("bismuth: this macOS has no window blur; the desktop shows sharp");
            return;
        };
        unsafe {
            let connection: Connection = std::mem::transmute(connection);
            let set: SetBlur = std::mem::transmute(set);
            set(connection(), window, radius);
        }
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
