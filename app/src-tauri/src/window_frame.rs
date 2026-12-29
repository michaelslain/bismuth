// The main window reopens at the size and position it was last left at.
//
// The frame is stored in logical points, not physical pixels: a laptop panel and an external
// monitor usually have different scale factors, and a pixel count saved on one is the wrong size
// on the other. It is applied through the window builder, before the window exists, so the window
// never shows at the default size first.
use std::path::{Path, PathBuf};
use tauri::Manager;

pub const DEFAULT_WIDTH: f64 = 1200.0;
pub const DEFAULT_HEIGHT: f64 = 800.0;
const MIN_WIDTH: f64 = 400.0;
const MIN_HEIGHT: f64 = 300.0;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

fn overlap(a: &Frame, b: &Frame) -> f64 {
    let w = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let h = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    if w > 0.0 && h > 0.0 { w * h } else { 0.0 }
}

// A connected screen: all of it, and the part the menu bar and the Dock leave free.
#[derive(Clone, Copy)]
pub struct Screen {
    pub whole: Frame,
    pub usable: Frame,
}

// A screen's edge and a saved frame come from separate float conversions, so compare with slack.
fn contains(outer: &Frame, inner: &Frame) -> bool {
    inner.x >= outer.x - 1.0
        && inner.y >= outer.y - 1.0
        && inner.x + inner.width <= outer.x + outer.width + 1.0
        && inner.y + inner.height <= outer.y + outer.height + 1.0
}

// Fit a saved frame onto the screens connected now (primary first). A frame that still lies on one
// screen is kept exactly, even where it runs behind the Dock: that is where it was left. Any other
// goes to the screen it overlaps most, or the primary when its own is gone, shrunk and moved to lie
// in the free part.
fn fit(saved: Frame, screens: &[Screen]) -> Option<Frame> {
    if ![saved.x, saved.y, saved.width, saved.height].iter().all(|v| v.is_finite()) {
        return None;
    }
    let big_enough = saved.width >= MIN_WIDTH && saved.height >= MIN_HEIGHT;
    if big_enough && screens.iter().any(|s| contains(&s.whole, &saved)) {
        return Some(saved);
    }
    let mut screen = screens.first()?;
    let mut best = 0.0;
    for s in screens {
        let o = overlap(&saved, &s.whole);
        if o > best {
            best = o;
            screen = s;
        }
    }
    let area = screen.usable;
    let width = saved.width.max(MIN_WIDTH).min(area.width);
    let height = saved.height.max(MIN_HEIGHT).min(area.height);
    Some(Frame {
        x: saved.x.min(area.x + area.width - width).max(area.x),
        y: saved.y.min(area.y + area.height - height).max(area.y),
        width,
        height,
    })
}

fn read(path: &Path) -> Option<Frame> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

// A dev build shares the installed app's config directory, so it keeps its own file.
fn state_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    let name = if cfg!(debug_assertions) { "window-dev.json" } else { "window.json" };
    Some(app.path().app_config_dir().ok()?.join(name))
}

/// The connected screens, primary first, each with its scale factor. `unit` turns a scale factor into
/// what that screen's physical pixels are divided by.
pub fn screens(app: &tauri::AppHandle, unit: fn(f64) -> f64) -> Vec<(Screen, f64)> {
    let screen = |m: &tauri::Monitor| {
        let scale = m.scale_factor();
        let unit = unit(scale);
        let frame = |at: tauri::PhysicalPosition<i32>, size: tauri::PhysicalSize<u32>| Frame {
            x: at.x as f64 / unit,
            y: at.y as f64 / unit,
            width: size.width as f64 / unit,
            height: size.height as f64 / unit,
        };
        let area = m.work_area();
        (Screen { whole: frame(*m.position(), *m.size()), usable: frame(area.position, area.size) }, scale)
    };
    let primary = app.primary_monitor().ok().flatten();
    let all = app.available_monitors().unwrap_or_default();
    primary.iter().chain(all.iter()).map(screen).collect()
}

/// Where to open the window: its last frame, fitted to the screens connected now. None on a first
/// launch.
pub fn restore(app: &tauri::AppHandle) -> Option<Frame> {
    let saved = read(&state_path(app)?)?;
    // Logical points: each screen's pixels over its own scale factor.
    let screens: Vec<Screen> = screens(app, |scale| scale).into_iter().map(|(s, _)| s).collect();
    fit(saved, &screens)
}

// None while minimized or in full screen, whose frames are not the one to come back to.
fn current(window: &tauri::Window) -> tauri::Result<Option<Frame>> {
    if window.is_minimized()? || window.is_fullscreen()? {
        return Ok(None);
    }
    let scale = window.scale_factor()?;
    let at = window.outer_position()?.to_logical::<f64>(scale);
    let size = window.inner_size()?.to_logical::<f64>(scale);
    Ok(Some(Frame { x: at.x, y: at.y, width: size.width, height: size.height }))
}

/// Remember where the window is now. Best-effort: a failure only costs the next launch its frame.
pub fn save(window: &tauri::Window) {
    if crate::hidden::is_on() {
        return; // its window is off the screen, and the frame file is the one a real launch reads
    }
    let Some(path) = state_path(window.app_handle()) else { return };
    let Ok(Some(frame)) = current(window) else { return };
    if read(&path) == Some(frame) {
        return;
    }
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string(&frame) {
        let _ = std::fs::write(path, text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn f(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }
    // A laptop with a menu bar and a Dock, and a bigger monitor above it.
    const LAPTOP: Screen = Screen { whole: f(0.0, 0.0, 1800.0, 1169.0), usable: f(0.0, 39.0, 1800.0, 1028.0) };
    const EXTERNAL: Screen =
        Screen { whole: f(-826.0, -1692.0, 3008.0, 1692.0), usable: f(-826.0, -1662.0, 3008.0, 1662.0) };

    #[test]
    fn a_frame_on_a_connected_screen_is_kept() {
        let small = f(210.0, 130.0, 1430.0, 910.0);
        assert_eq!(fit(small, &[LAPTOP]), Some(small));
        let up = f(-700.0, -1600.0, 2500.0, 1400.0);
        assert_eq!(fit(up, &[LAPTOP, EXTERNAL]), Some(up));
    }

    #[test]
    fn a_frame_running_behind_the_dock_is_kept() {
        let tall = f(0.0, 39.0, 1800.0, 1130.0);
        assert_eq!(fit(tall, &[LAPTOP]), Some(tall));
    }

    #[test]
    fn a_frame_from_an_unplugged_screen_fits_the_primary() {
        assert_eq!(fit(EXTERNAL.usable, &[LAPTOP]), Some(LAPTOP.usable));
    }

    #[test]
    fn a_frame_hanging_off_the_edge_moves_inside() {
        assert_eq!(fit(f(1500.0, 900.0, 1200.0, 800.0), &[LAPTOP]), Some(f(600.0, 267.0, 1200.0, 800.0)));
    }

    #[test]
    fn a_broken_frame_never_opens_an_unusable_window() {
        assert_eq!(fit(f(0.0, 39.0, 0.0, -5.0), &[LAPTOP]), Some(f(0.0, 39.0, MIN_WIDTH, MIN_HEIGHT)));
        assert_eq!(fit(f(f64::NAN, 0.0, 900.0, 900.0), &[LAPTOP]), None);
        assert_eq!(fit(LAPTOP.usable, &[]), None);
    }

    #[test]
    fn a_saved_window_reads_back_and_a_damaged_file_is_ignored() {
        let path = std::env::temp_dir().join(format!("bismuth-window-{}.json", std::process::id()));
        std::fs::write(&path, serde_json::to_string(&LAPTOP.usable).unwrap()).unwrap();
        assert_eq!(read(&path), Some(LAPTOP.usable));
        std::fs::write(&path, "{\"x\":1").unwrap();
        assert_eq!(read(&path), None);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(read(&path), None);
    }
}
