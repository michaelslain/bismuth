// The app quits, and a window closes, only once its pages have saved: a page's own requests die with
// the process, and macOS ends it on Cmd+Q, a log out or a shutdown without telling the page. Each app
// window says it answers (`answers_quits`, app/src/quitSave.ts), is asked with `save-before-quit`, and
// says when it is done (`saved_before_quit`), or that something could not be saved: then the app or the
// window stays, and the page says what. One that does not answer is waited for LIMIT, no longer.
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Window};

#[derive(Clone, serde::Serialize)]
struct Ask {
    id: u64,
    closing: bool,
}

const SAVE: &str = "save-before-quit";
/// Tells every window that nothing quits after all.
const STAYS: &str = "stays-open";
const LIMIT: Duration = Duration::from_secs(4);

#[derive(Clone, PartialEq, Debug)]
enum Then {
    /// macOS asked whether the app may end, and is waiting for the reply.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Terminate,
    Exit,
    Close(String),
}

struct Wait {
    id: u64,
    left: HashSet<String>,
    then: Then,
}

#[derive(Default)]
struct State {
    pages: HashSet<String>,
    last_id: u64,
    waits: Vec<Wait>,
}

#[derive(Default)]
pub struct Quit(Mutex<State>);

#[derive(PartialEq, Debug)]
enum Asked {
    /// Nothing to wait for.
    Nobody,
    /// The same is being waited for already.
    Already,
    Pages(u64, Vec<String>),
}

impl State {
    fn ask(&mut self, then: Then) -> Asked {
        if self.waits.iter().any(|w| w.then == then) {
            return Asked::Already;
        }
        let pages: Vec<String> = match &then {
            Then::Close(label) => self.pages.get(label).cloned().into_iter().collect(),
            _ => self.pages.iter().cloned().collect(),
        };
        if pages.is_empty() {
            return Asked::Nobody;
        }
        self.last_id += 1;
        self.waits.push(Wait { id: self.last_id, left: pages.iter().cloned().collect(), then });
        Asked::Pages(self.last_id, pages)
    }

    /// `label` has saved for wait `id`. What to do now, when it was the last one.
    fn saved(&mut self, id: u64, label: &str) -> Option<Then> {
        self.waits.iter_mut().find(|w| w.id == id)?.left.remove(label);
        self.take(|w| w.id == id && w.left.is_empty()).pop()
    }

    /// `label`'s page asks to stay: what waited for it does not happen. None when that is over already.
    fn refused(&mut self, id: u64, label: &str) -> Option<Then> {
        self.take(|w| w.id == id && w.left.contains(label)).pop()
    }

    fn give_up(&mut self, id: u64) -> Option<Then> {
        self.take(|w| w.id == id).pop()
    }

    /// `label`'s window is gone: nobody waits for it.
    fn gone(&mut self, label: &str) -> Vec<Then> {
        self.pages.remove(label);
        for w in &mut self.waits {
            w.left.remove(label);
        }
        self.take(|w| w.left.is_empty())
    }

    fn take(&mut self, done: impl Fn(&Wait) -> bool) -> Vec<Then> {
        let (out, kept) = std::mem::take(&mut self.waits).into_iter().partition(done);
        self.waits = kept;
        let out: Vec<Wait> = out;
        out.into_iter().map(|w| w.then).collect()
    }
}

/// False when no page has anything to save, and the caller goes on at once.
fn wait_for_pages(app: &AppHandle, then: Then) -> bool {
    let closing = matches!(then, Then::Close(_));
    let asked = app.state::<Quit>().0.lock().unwrap().ask(then);
    let (id, pages) = match asked {
        Asked::Nobody => return false,
        Asked::Already => return true,
        Asked::Pages(id, pages) => (id, pages),
    };
    for label in pages {
        let _ = app.emit_to(label.as_str(), SAVE, Ask { id, closing });
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(LIMIT);
        let then = app.state::<Quit>().0.lock().unwrap().give_up(id);
        if let Some(then) = then {
            go_on(&app, then);
        }
    });
    true
}

fn go_on(app: &AppHandle, then: Then) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || match then {
        Then::Exit => handle.exit(0),
        Then::Close(label) => {
            if let Some(window) = handle.get_webview_window(&label) {
                let _ = window.destroy();
            }
        }
        Then::Terminate => {
            #[cfg(target_os = "macos")]
            mac::reply(true);
        }
    });
}

/// Nothing quits or closes, and `window`, whose page says why, is brought to the front, also when another
/// window's page said so first.
fn stay(app: &AppHandle, window: Window, then: Option<Then>) {
    let window = app.get_webview_window(window.label());
    let _ = app.emit(STAYS, ());
    let _ = app.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        if then == Some(Then::Terminate) {
            mac::reply(false);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = then;
        if let Some(window) = window {
            crate::menu_bar::reveal(&window);
        }
    });
}

/// This window's page saves when it is asked to.
#[tauri::command]
pub fn answers_quits(window: Window, quit: tauri::State<Quit>) {
    quit.0.lock().unwrap().pages.insert(window.label().to_string());
}

#[tauri::command]
pub fn saved_before_quit(app: AppHandle, window: Window, quit: tauri::State<Quit>, id: u64, go: bool) {
    if !go {
        let answers = quit.0.lock().unwrap().pages.contains(window.label());
        if answers {
            let refused = quit.0.lock().unwrap().refused(id, window.label());
            stay(&app, window, refused);
        }
        return;
    }
    let then = quit.0.lock().unwrap().saved(id, window.label());
    if let Some(then) = then {
        go_on(&app, then);
    }
}

/// Quit the app once every page has saved.
pub fn exit(app: &AppHandle) {
    if !wait_for_pages(app, Then::Exit) {
        app.exit(0);
    }
}

/// True when the window stays open until its page has saved, and closes by itself then.
pub fn holds_close(window: &Window) -> bool {
    wait_for_pages(window.app_handle(), Then::Close(window.label().to_string()))
}

pub fn window_gone(window: &Window) {
    let app = window.app_handle();
    let done = app.state::<Quit>().0.lock().unwrap().gone(window.label());
    for then in done {
        go_on(app, then);
    }
}

#[cfg(target_os = "macos")]
pub use mac::install;

#[cfg(target_os = "macos")]
mod mac {
    use super::{wait_for_pages, Then};
    use block2::RcBlock;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{ffi, msg_send, sel, MainThreadMarker};
    use objc2_app_kit::NSApplication;
    use objc2_foundation::{NSArray, NSRunLoop, NSRunLoopCommonModes};
    use std::sync::OnceLock;
    use tauri::AppHandle;

    // NSApplicationTerminateReply
    const NOW: usize = 1;
    const LATER: usize = 2;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> usize {
        match APP.get() {
            Some(app) if wait_for_pages(app, Then::Terminate) => LATER,
            _ => NOW,
        }
    }

    /// Answer macOS when it asks whether the app may end. The window library's delegate has no answer
    /// of its own, so the method is added to its class.
    pub fn install(app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        if APP.set(app.clone()).is_err() {
            return;
        }
        let ns_app = NSApplication::sharedApplication(mtm);
        // SAFETY: the function has the signature the type string names, and the delegate outlives the app.
        unsafe {
            let delegate: *mut AnyObject = msg_send![&*ns_app, delegate];
            let Some(object) = delegate.as_ref() else { return };
            let class = object.class() as *const AnyClass as *mut AnyClass;
            let imp: Imp = std::mem::transmute(
                should_terminate as extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize,
            );
            ffi::class_addMethod(class, sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr());
        }
    }

    /// Let macOS end the app, or not. The window library cannot be ended from inside one of its own events, where
    /// this runs, so the reply waits for the run loop's next turn.
    pub fn reply(go: bool) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let block = RcBlock::new(move || {
            NSApplication::sharedApplication(mtm).replyToApplicationShouldTerminate(go);
        });
        // SAFETY: on the main thread, whose run loop this is; the call copies the block.
        unsafe {
            let modes = NSArray::from_slice(&[NSRunLoopCommonModes]);
            let _: () = msg_send![&*NSRunLoop::mainRunLoop(), performInModes: &*modes, block: &*block];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(pages: &[&str]) -> State {
        State { pages: pages.iter().map(|p| p.to_string()).collect(), ..State::default() }
    }

    #[test]
    fn a_quit_waits_for_every_page() {
        let mut s = with(&["main", "bismuth-2"]);
        assert!(matches!(s.ask(Then::Exit), Asked::Pages(1, p) if p.len() == 2));
        assert_eq!(s.ask(Then::Exit), Asked::Already);
        assert_eq!(s.saved(1, "main"), None);
        assert_eq!(s.saved(1, "main"), None);
        assert_eq!(s.saved(1, "bismuth-2"), Some(Then::Exit));
        assert_eq!(s.give_up(1), None);
    }

    #[test]
    fn a_closing_window_waits_for_its_own_page() {
        let mut s = with(&["main", "bismuth-2"]);
        let close = Then::Close("main".into());
        assert_eq!(s.ask(close.clone()), Asked::Pages(1, vec!["main".into()]));
        assert_eq!(s.saved(1, "main"), Some(close));
    }

    #[test]
    fn a_page_that_could_not_save_stops_the_quit_and_is_asked_again_by_the_next() {
        let mut s = with(&["main", "bismuth-2"]);
        s.ask(Then::Terminate);
        assert_eq!(s.refused(1, "jot"), None);
        assert_eq!(s.refused(1, "main"), Some(Then::Terminate));
        assert_eq!(s.saved(1, "bismuth-2"), None);
        assert_eq!(s.refused(1, "bismuth-2"), None);
        assert_eq!(s.give_up(1), None);
        assert!(matches!(s.ask(Then::Terminate), Asked::Pages(2, p) if p.len() == 2));
    }

    #[test]
    fn nothing_waits_when_no_page_answers() {
        assert_eq!(with(&[]).ask(Then::Terminate), Asked::Nobody);
        assert_eq!(with(&["main"]).ask(Then::Close("intro".into())), Asked::Nobody);
    }

    #[test]
    fn a_page_that_never_answers_or_goes_away_is_not_waited_for() {
        let mut s = with(&["main"]);
        s.ask(Then::Exit);
        assert_eq!(s.give_up(1), Some(Then::Exit));
        s.ask(Then::Terminate);
        assert_eq!(s.gone("main"), vec![Then::Terminate]);
        assert_eq!(s.ask(Then::Exit), Asked::Nobody);
    }
}
