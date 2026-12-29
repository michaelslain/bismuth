use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

mod agent_dirs;
mod hidden;
mod menu_bar;
mod print_pdf;
mod quit;
mod see_through;
mod window_frame;

// Quit the app — invoked by the frontend after a self-update build succeeds, so the
// detached updater script (waiting on our pid) can swap the .app bundle + relaunch.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    quit::exit(&app);
}

// Open an ABSOLUTE filesystem path in the OS's default application, or REVEAL it in the file
// manager. Backs the preview tab's "Open in default app" / "Reveal in Finder" affordances (the
// frontend resolves a vault-relative path to an absolute one via GET /abs-path first). We shell to
// the platform opener rather than the opener plugin's `open_path` (which the app's granted
// `opener:default` set doesn't include) — a tiny, permission-free command that also handles
// reveal uniformly. Best-effort: a spawn failure surfaces as an Err the frontend toasts.
#[tauri::command]
fn open_path(path: String, reveal: bool) -> Result<(), String> {
    use std::process::Command;
    #[cfg(target_os = "macos")]
    {
        // `open` launches the default app; `open -R` reveals + selects the file in Finder.
        let mut cmd = Command::new("open");
        if reveal {
            cmd.arg("-R");
        }
        cmd.arg(&path).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(target_os = "windows")]
    {
        // explorer opens the file; `explorer /select,<path>` reveals it in its folder.
        let mut cmd = Command::new("explorer");
        if reveal {
            cmd.arg("/select,");
        }
        cmd.arg(&path).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(target_os = "linux")]
    {
        // xdg-open can't select a file, so REVEAL opens the containing directory instead.
        let target = if reveal {
            std::path::Path::new(&path)
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| std::path::PathBuf::from(&path))
        } else {
            std::path::PathBuf::from(&path)
        };
        Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (path, reveal);
        Err("unsupported platform".to_string())
    }
}

// Zoom the whole webview (whichever window invoked this) to `factor` (1.0 = 100%).
// tauri::WebviewWindow::set_zoom wraps the real platform API: WKWebView.pageZoom on
// macOS/iOS, WebView2 ZoomFactor on Windows, WebKitGTK zoom_level on Linux — the same
// engine-level page-zoom mechanism browsers use for Cmd+=/Cmd+-, so text/canvas stay
// crisp and layout reflows correctly (fixed-position overlays, 100vw/vh math, etc. all
// keep meaning what they already mean). Best-effort: unsupported (very old macOS/iOS,
// Android) just no-ops from the frontend's perspective.
#[tauri::command]
fn set_ui_zoom(window: tauri::WebviewWindow, factor: f64) -> Result<(), String> {
    window.set_zoom(factor).map_err(|e| e.to_string())
}

// Clear ONLY the global "intro seen" marker (leaving the vault config intact) + relaunch, so
// the intro replays and then drops the user back into their current vault. Bound to a secret
// keybind in the app (replay the onboarding animation).
#[tauri::command]
fn reset_first_run(app: tauri::AppHandle) {
    if let Some(path) = intro_marker_path(&app) {
        let _ = std::fs::remove_file(path);
    }
    app.restart();
}

// Finish the intro WITHOUT picking a vault — used on replay, where a vault is already
// configured. Marks the intro seen and relaunches back into the existing vault.
#[tauri::command]
fn finish_intro(app: tauri::AppHandle) {
    mark_intro_seen(&app);
    app.restart();
}

// Handle to the spawned core server, killed when the app exits so we never orphan it.
struct Backend(Mutex<Option<CommandChild>>);

// The vault + memory dirs the backend serves. Persisted in the app config dir so a
// Finder-launched app (which has no shell env) remembers the user's choice. First run
// (or a stale/missing vault) prompts a native folder picker.
#[derive(serde::Serialize, serde::Deserialize, Default)]
struct AppConfig {
    vault: String,
    memory: String,
}

fn config_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    Some(dir.join("config.json"))
}

fn read_config(app: &tauri::AppHandle) -> Option<AppConfig> {
    let text = std::fs::read_to_string(config_path(app)?).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_config(app: &tauri::AppHandle, cfg: &AppConfig) {
    let Some(path) = config_path(app) else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(path, text);
    }
}

// A GLOBAL (app-level, not per-vault) marker that the user has completed the first-run intro.
// Kept separate from config.json (the vault paths) so replaying the intro never touches the
// vault, and so it's one flag across all vaults — not re-shown per vault.
fn intro_marker_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("intro-seen"))
}
fn has_seen_intro(app: &tauri::AppHandle) -> bool {
    intro_marker_path(app).map(|p| p.exists()).unwrap_or(false)
}
fn mark_intro_seen(app: &tauri::AppHandle) {
    let Some(path) = intro_marker_path(app) else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, "1");
}

// The 3rd brain now lives inside the vault, under the daemon's per-vault brain dir. core
// derives the live memory from this too (gated on daemon.enabled); we pass it as --memory so
// the standalone server's required flag is satisfied with the right path.
fn vault_memory_dir(vault: &str) -> String {
    format!("{vault}/.daemon/memory")
}

// A valid saved vault + memory, or None when there's no usable config yet (first run,
// or a stale/missing vault). Does NOT prompt — first run is handled by the in-app intro,
// whose CTA invokes `choose_first_vault` (below) instead of a startup picker.
fn read_valid_config(app: &tauri::AppHandle) -> Option<(String, String)> {
    let cfg = read_config(app)?;
    if cfg.vault.is_empty() || !std::path::Path::new(&cfg.vault).is_dir() {
        return None;
    }
    let memory = vault_memory_dir(&cfg.vault);
    Some((cfg.vault, memory))
}

// True if a token is safe to drop into our scoped YAML seed unquoted (the theme is
// an enum value from the frontend; this is just defense-in-depth against odd input).
fn safe_token(s: &str) -> bool {
    !s.is_empty() && s.len() < 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

// The vault's settings file, then the legacy vault-root name core migrates into it
// (core/src/settings.ts SETTINGS_FILE, LEGACY_SETTINGS_FILE).
const SETTINGS_PATHS: [&str; 2] = [".settings", "settings.yaml"];

// Seed a brand-new vault's `.settings` with the theme picked in the intro, so the app
// paints in that theme immediately. We write only that key: `.settings` is sparse, so
// every other key, the icon included, follows its default. No-op if the vault already has a settings file under
// either name (an existing vault keeps its own), or if the token looks unexpected.
fn seed_vault_settings(vault: &str, theme: &str) {
    if !safe_token(theme) {
        return;
    }
    let vault = std::path::Path::new(vault);
    if SETTINGS_PATHS.iter().any(|name| vault.join(name).exists()) {
        return;
    }
    let body = format!("appearance:\n  theme: {theme}\n");
    let _ = std::fs::write(vault.join(SETTINGS_PATHS[0]), body);
}

#[cfg(test)]
mod settings_tests {
    use super::*;

    fn temp_vault(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bismuth-seed-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn seeds_dot_settings_in_a_new_vault() {
        let v = temp_vault("new");
        seed_vault_settings(v.to_str().unwrap(), "ink");
        let text = std::fs::read_to_string(v.join(".settings")).unwrap();
        assert_eq!(text, "appearance:\n  theme: ink\n");
        assert!(!v.join("settings.yaml").exists());
        assert!(!v.join("settings.md").exists());
    }

    #[test]
    fn leaves_an_existing_dot_settings_vault_alone() {
        let v = temp_vault("existing");
        std::fs::write(v.join(".settings"), "appearance:\n  theme: oxide\n").unwrap();
        seed_vault_settings(v.to_str().unwrap(), "ink");
        assert_eq!(std::fs::read_to_string(v.join(".settings")).unwrap(), "appearance:\n  theme: oxide\n");
        let names: Vec<_> = std::fs::read_dir(&v).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from(".settings")]);
    }

    #[test]
    fn leaves_a_legacy_settings_yaml_vault_alone() {
        let v = temp_vault("legacy");
        std::fs::write(v.join("settings.yaml"), "appearance:\n  icon: node-rings\n").unwrap();
        seed_vault_settings(v.to_str().unwrap(), "ink");
        assert!(!v.join(".settings").exists());
    }

    #[test]
    fn reads_the_icon_from_dot_settings_first() {
        let v = temp_vault("icon");
        std::fs::write(v.join("settings.yaml"), "appearance:\n  icon: node-rings\n").unwrap();
        assert_eq!(read_vault_settings(&v).and_then(|t| icon_from_settings(&t)).as_deref(), Some("node-rings"));
        std::fs::write(v.join(".settings"), "editor:\n  icon: no\nappearance:\n  theme: ink\n  icon: 'radial-graph'\n").unwrap();
        assert_eq!(read_vault_settings(&v).and_then(|t| icon_from_settings(&t)).as_deref(), Some("radial-graph"));
    }

    #[test]
    fn reads_the_icon_past_yaml_comments() {
        let icon = |t: &str| icon_from_settings(t);
        assert_eq!(icon("appearance:\n  icon: pinwheel # mine\n").as_deref(), Some("pinwheel"));
        assert_eq!(icon("appearance:\n  icon: 'pinwheel'\t# mine\n").as_deref(), Some("pinwheel"));
        assert_eq!(icon("appearance:\n# the dock mark\n  icon: pinwheel\n").as_deref(), Some("pinwheel"));
        assert_eq!(icon("appearance:\n  # icon: lattice\n  icon: pinwheel\n").as_deref(), Some("pinwheel"));
    }

    #[test]
    fn expands_a_leading_tilde_with_the_home_folder() {
        let home = home_dir().expect("home folder resolves");
        assert_eq!(expand_home("~"), home.to_string_lossy());
        assert_eq!(expand_home("~/notes"), home.join("notes").to_string_lossy());
        assert_eq!(expand_home("/abs/path"), "/abs/path");
        assert_eq!(expand_home("a~b"), "a~b");
    }

    #[test]
    fn mints_distinct_64_hex_owner_tokens() {
        let a = mint_owner_token().expect("token");
        let b = mint_owner_token().expect("token");
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn agent_names_gain_windows_forms_only_on_windows() {
        let c = agent_candidates("claude");
        assert_eq!(c[0], "claude");
        assert_eq!(c.len(), if cfg!(windows) { 3 } else { 1 });
        if cfg!(windows) {
            assert!(c.contains(&"claude.exe".to_string()) && c.contains(&"claude.cmd".to_string()));
        }
    }

    #[test]
    fn detect_agents_finds_an_executable_and_rejects_path_escapes() {
        let dir = temp_vault("agents");
        let name = if cfg!(windows) { "fakeagent.exe" } else { "fakeagent" };
        std::fs::write(dir.join(name), "").unwrap();
        // names that DO resolve inside the dir, so only the guard can reject them
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::write(dir.join("a\\b"), "").unwrap();
            std::fs::set_permissions(dir.join("a\\b"), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let old = std::env::var_os("PATH");
        std::env::set_var("PATH", &dir);
        let found = detect_agents(vec!["fakeagent".into(), "./fakeagent".into(), "sub/../fakeagent".into(), "nope-not-here".into(), "a\\b".into()]);
        match old { Some(o) => std::env::set_var("PATH", o), None => std::env::remove_var("PATH") }
        assert_eq!(found, vec!["fakeagent".to_string()]);
    }
}

// Which of `binaries` resolve to an executable file on this machine. The first-run intro has no
// core server to ask (`injected` is None on first run), so it asks here. A Finder-launched app has
// a minimal PATH, so the install dirs (agent_dirs.rs) are searched too.
#[tauri::command]
fn detect_agents(binaries: Vec<String>) -> Vec<String> {
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs.extend(agent_dirs::install_dirs(cfg!(windows), home_dir().as_deref(), |name| std::env::var_os(name)));
    binaries
        .into_iter()
        .filter(|b| {
            // A bare name only: a path separator or ".." would escape the search dirs.
            if b.is_empty() || b.contains('/') || b.contains('\\') || b.contains("..") {
                return false;
            }
            dirs.iter().any(|d| agent_candidates(b).iter().any(|name| is_executable_file(&d.join(name))))
        })
        .collect()
}

// The file names a bare agent name can resolve to: itself on Unix, itself plus the `.exe` and
// `.cmd` forms on Windows (npm installs shims as `.cmd`).
fn agent_candidates(name: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![name.to_string(), format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_string()]
    }
}

#[cfg(unix)]
fn is_executable_file(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable_file(path: &std::path::Path) -> bool {
    std::fs::metadata(path).map(|m| m.is_file()).unwrap_or(false)
}

// The user's home folder on every OS: `HOME` on Unix, `USERPROFILE` on Windows.
fn home_dir() -> Option<std::path::PathBuf> {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(key).filter(|v| !v.is_empty()).map(std::path::PathBuf::from)
}

// First-run CTA: open the native folder picker, make the chosen folder a vault, persist
// config.json, and relaunch into it. Works for a brand-new folder (seeds the picked theme)
// OR an existing vault (its own `.settings` is left untouched — see seed_vault_settings).
// Returns Ok(false) if the user cancels the picker. On success the app restarts.
#[tauri::command]
async fn choose_first_vault(
    app: tauri::AppHandle,
    theme: String,
    handoff: Option<String>,
    convert_from: Option<String>,
    sample: Option<bool>,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    // The intro's choices for the first launch after this one (localStorage key → value). Written
    // to disk here, before the relaunch, because localStorage reaches disk lazily and a relaunch
    // milliseconds after the write can lose it; `take_first_run` hands it back.
    let mut entries: serde_json::Map<String, serde_json::Value> = handoff
        .and_then(|h| serde_json::from_str(&h).ok())
        .unwrap_or_default();
    // An Obsidian vault to convert: open `<source>-bismuth` with no picker, and leave the resolved
    // source and target for the post-relaunch chat that converts one into the other.
    if let Some(from) = convert_from.filter(|p| !p.trim().is_empty()) {
        let source = resolve_convert_source(&from)?;
        let target = format!("{source}-bismuth");
        let target_path = std::path::Path::new(&target);
        if target_path.exists() && !target_path.is_dir() {
            return Err(format!("{target} exists and is not a folder"));
        }
        let job = serde_json::json!({ "source": source, "target": target }).to_string();
        entries.insert(FIRST_RUN_CONVERT_KEY.to_string(), serde_json::Value::String(job));
        write_first_run(&app, &entries);
        return Ok(open_first_vault(&app, target, &theme));
    }
    let sample = sample.unwrap_or(false);
    // Use a channel so we can await the async pick_folder callback without blocking the main thread
    // (blocking_pick_folder can be suppressed on macOS when called from a non-main thread).
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title(if sample { "Pick a folder for the sample vault" } else { "Open or create your Bismuth vault" })
        .pick_folder(move |fp| {
            let _ = tx.send(fp.and_then(|f| f.into_path().ok()));
        });
    let picked = rx.recv().map_err(|e| e.to_string())?;
    let Some(path) = picked else {
        return Ok(false);
    };
    let path = if sample { sample_vault_in(&path)? } else { path };
    let vault = path.to_string_lossy().to_string();
    if sample {
        write_sample_vault(&app, &vault, &theme).await?;
    }
    write_first_run(&app, &entries);
    Ok(open_first_vault(&app, vault, &theme))
}

/// The folder the sample vault gets inside a picked folder that holds other files.
const SAMPLE_VAULT: &str = "Bismuth sample vault";

/// Where the sample vault goes for a picked folder: that folder when it is empty or is the sample vault from an
/// earlier try, else a folder of its own inside it. Err for a folder of notes, which it would mix with.
fn sample_vault_in(picked: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if picked.file_name().is_some_and(|n| n == SAMPLE_VAULT) {
        return Ok(picked.to_path_buf());
    }
    if SETTINGS_PATHS.iter().chain(&[".obsidian"]).any(|name| picked.join(name).exists()) {
        return Err(format!("{} is a vault already. Pick another folder for the sample", picked.display()));
    }
    // what the system puts in a folder by itself (core/src/sampleVault/write.ts NOT_THEIRS)
    let empty = std::fs::read_dir(picked)
        .is_ok_and(|entries| entries.flatten().all(|e| e.file_name() == ".DS_Store" || e.file_name() == "desktop.ini"));
    Ok(if empty { picked.to_path_buf() } else { picked.join(SAMPLE_VAULT) })
}

/// Have the bundled core make the sample vault (core/src/sampleVault/write.ts) and wait for it. A vault that is
/// there already is kept as it is. Err: why it could not be made, in words the intro shows.
async fn write_sample_vault(app: &tauri::AppHandle, vault: &str, theme: &str) -> Result<(), String> {
    let core = app.shell().sidecar("bismuth-core").map_err(|e| e.to_string())?;
    let done = core
        .args(["--write-sample", vault, "--theme", theme])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if done.status.success() {
        return Ok(());
    }
    Err(last_line(&done.stderr).unwrap_or_else(|| format!("could not make {vault}")))
}

/// The last line of a process's output that says anything.
fn last_line(output: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(output);
    text.lines().map(str::trim).filter(|l| !l.is_empty()).last().map(str::to_string)
}

#[cfg(test)]
mod sample_tests {
    use super::{last_line, sample_vault_in, SAMPLE_VAULT};

    #[test]
    fn the_sample_fills_an_empty_folder_and_gets_its_own_beside_other_files() {
        let root = std::env::temp_dir().join(format!("bismuth-sample-in-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let folder = |name: &str, file: Option<&str>| {
            let dir = root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            if let Some(file) = file {
                std::fs::write(dir.join(file), "").unwrap();
            }
            dir
        };
        let empty = folder("empty", None);
        assert_eq!(sample_vault_in(&empty), Ok(empty));
        let finder = folder("finder", Some(".DS_Store"));
        assert_eq!(sample_vault_in(&finder), Ok(finder));
        let documents = folder("documents", Some("letter.txt"));
        assert_eq!(sample_vault_in(&documents), Ok(documents.join(SAMPLE_VAULT)));
        let again = folder(SAMPLE_VAULT, Some(".settings"));
        assert_eq!(sample_vault_in(&again), Ok(again));
        for file in [".settings", "settings.yaml", ".obsidian"] {
            assert!(sample_vault_in(&folder(&format!("notes{file}"), Some(file))).unwrap_err().contains("is a vault already"));
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_reason_is_the_last_line_that_says_anything() {
        assert_eq!(last_line(b"a warning\r\nthat folder is taken\r\n\n").as_deref(), Some("that folder is taken"));
        assert_eq!(last_line(b" \n"), None);
    }
}

/// The localStorage key the app reads an Obsidian conversion from (app/src/storageKeys.ts
/// FIRST_RUN_CONVERT_KEY); the value is `{source, target}` JSON.
const FIRST_RUN_CONVERT_KEY: &str = "bismuth-first-run-convert-obsidian";

fn first_run_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("first-run.json"))
}

fn write_first_run(app: &tauri::AppHandle, entries: &serde_json::Map<String, serde_json::Value>) {
    let Some(path) = first_run_path(app) else { return };
    if entries.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(entries) {
        let _ = std::fs::write(path, text);
    }
}

// The intro's hand-off (see choose_first_vault), returned once and deleted: the first app launch
// after the intro copies it into localStorage before running its first-run steps.
#[tauri::command]
fn take_first_run(app: tauri::AppHandle) -> Option<String> {
    let path = first_run_path(&app)?;
    let text = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    Some(text)
}

/// The Obsidian vault to convert, as an absolute path to an existing folder: a leading `~`
/// expanded, trailing slashes dropped. Anything else is refused with a message the intro shows.
fn resolve_convert_source(typed: &str) -> Result<String, String> {
    let expanded = expand_home(typed.trim());
    let source = expanded.trim_end_matches('/');
    if source.is_empty() || !std::path::Path::new(source).is_absolute() {
        return Err(format!("{typed} is not a full path to a folder"));
    }
    if !std::path::Path::new(source).is_dir() {
        return Err(format!("no folder at {source}"));
    }
    Ok(source.to_string())
}

/// A typed path's leading `~` (alone or as `~/…`) → $HOME, so a hand-typed conversion target never
/// creates a literal `~` folder.
fn expand_home(path: &str) -> String {
    let Some(home) = home_dir() else {
        return path.to_string();
    };
    if path == "~" {
        return home.to_string_lossy().into_owned();
    }
    match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => home.join(rest).to_string_lossy().into_owned(),
        None => path.to_string(),
    }
}

/// Create (if needed) and seed `vault`, save it as the vault to open, mark the intro seen and
/// relaunch into it. Shared by the picker and the given-path forms of `choose_first_vault`.
fn open_first_vault(app: &tauri::AppHandle, vault: String, theme: &str) -> bool {
    let _ = std::fs::create_dir_all(&vault);
    let memory = vault_memory_dir(&vault);
    let _ = std::fs::create_dir_all(&memory);
    seed_vault_settings(&vault, theme);
    write_config(app, &AppConfig { vault, memory });
    mark_intro_seen(app); // global flag: don't replay the intro on future launches
    // In dev (tauri dev), app.restart() tears down the beforeDevCommand backend → white screen,
    // and the vault comes from BISMUTH_VAULT env anyway. So skip the restart in debug builds; the
    // frontend navigates into the app instead. Release does the real relaunch into the new vault.
    if !cfg!(debug_assertions) {
        app.restart();
    }
    true
}

// Persist `vault` as the last-opened vault in config.json, so the next cold launch reopens
// it (the main window opens config.json's vault). Called by the frontend's "open folder"
// flow when the user opens another folder as a new brain. Preserves the existing memory dir.
// Ignores an empty/nonexistent path so a bad value never clobbers a good saved vault.
#[tauri::command]
fn set_last_vault(app: tauri::AppHandle, vault: String) {
    if vault.is_empty() || !std::path::Path::new(&vault).is_dir() {
        return;
    }
    let memory = vault_memory_dir(&vault);
    write_config(&app, &AppConfig { vault, memory });
}

// The running .app bundle path (…/Bismuth.app), derived from the executable. None in dev
// (the binary isn't inside a .app), which self-disables the git self-updater.
fn running_app_path() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors()
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .map(|p| p.to_path_buf())
}

// Find a free TCP port by binding :0 and reading the assigned port. Returns the bound
// listener alongside the port so the caller can keep it open (reserving the port) until
// the moment the sidecar spawns, shrinking the TOCTOU window where another process could
// grab it. Falls back to 4321 (with no held listener) when binding fails.
fn pick_free_port() -> (Option<std::net::TcpListener>, u16) {
    match std::net::TcpListener::bind("127.0.0.1:0").ok().and_then(|l| {
        let port = l.local_addr().ok()?.port();
        Some((l, port))
    }) {
        Some((listener, port)) => (Some(listener), port),
        None => (None, 4321),
    }
}

// Mint a random 32-byte hex owner token from the OS random source on every OS (the `getrandom`
// crate: getrandom(2) / getentropy on Unix, BCryptGenRandom on Windows). Mirrors
// core/src/ownerToken.ts's own mintOwnerToken() — this native mint exists ONLY because it needs
// to be minted HERE and handed to the sidecar (via BISMUTH_OWNER_TOKEN) so this SAME process can
// also inject it into the webview; the sidecar itself would happily mint its own if left to do
// so, but then it and the webview would disagree. Returns None on the (essentially never)
// failure of the OS source — the caller treats that exactly like a backend spawn failure.
fn mint_owner_token() -> Option<String> {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).ok()?;
    Some(buf.iter().map(|b| format!("{b:02x}")).collect())
}

// Spawn the bundled `bismuth-core` sidecar on a free port for the given vault + memory.
// Returns the port + this boot's owner token on success (see core/src/ownerToken.ts — a request
// presenting the token via X-Bismuth-Token is treated as the vault's own owner, unfiltered;
// everything else gets visibility-filtered) so the caller can point the webview at the port
// (window.__BISMUTH_API__) AND hand it the SAME token (window.__BISMUTH_OWNER_TOKEN__) — without
// that second half, every request this app itself makes would be treated as a non-owner agent
// and hidden/chat-only notes would silently stop working in the app's own editor. Stores the
// child so it's killed on exit. Best-effort: returns None if the spawn (or the token mint)
// fails — the app still opens, against the frontend's default / "disconnected".
fn start_backend(app: &tauri::AppHandle, vault: &str, memory: &str) -> Option<(u16, String)> {
    let Some(token) = mint_owner_token() else {
        eprintln!("bismuth: could not mint an owner token (the OS random source failed) — not starting the sidecar");
        return None;
    };
    // Hold the bound listener through all the setup below so the port stays reserved; it's
    // released (dropped) right before spawn so the sidecar can claim it (see B53).
    let (listener, port) = pick_free_port();
    // The server requires its --memory dir to exist; the per-vault memory lives in-vault now.
    let _ = std::fs::create_dir_all(memory);
    let sidecar = match app.shell().sidecar("bismuth-core") {
        Ok(c) => c,
        Err(e) => { eprintln!("bismuth: sidecar resolve failed: {e}"); return None; }
    };
    let mut cmd = sidecar
        .args(["--vault", vault, "--memory", memory, "--port", &port.to_string()])
        // Told to core/src/server.ts via ownerToken.ts's mint override — the sidecar uses
        // exactly this value instead of minting its own, so it agrees with what we're about to
        // inject into the webview below.
        .env("BISMUTH_OWNER_TOKEN", &token)
        // Lets core re-exec this binary as the embedding worker (memoryEmbed.ts `workerAvailable`).
        .env("BISMUTH_CORE_SIDECAR", "1");
    // Point the sidecar at bundled resources: relay/ (terminal-tab shim → relay auto-attach +
    // memory injection), bismuth-tools/ (compiled cli + mcp + docs → machine-wide install on
    // boot), and daemon/ (the compiled per-vault daemon → core links or copies it to ~/.bismuth/bin +
    // registers the launchd/systemd service). Tauri stages bundle.resources under
    // <resource_dir>/resources/<path>, so prefer that; fall back to <resource_dir> directly.
    if let Ok(res) = app.path().resource_dir() {
        let staged = res.join("resources");
        let base = if staged.join("relay").is_dir() { staged } else { res };
        cmd = cmd
            .env("BISMUTH_RELAY_BUNDLE", base.join("relay"))
            .env("BISMUTH_INSTALL_SRC", base.join("bismuth-tools"))
            .env("BISMUTH_DAEMON_BUNDLE", base.join("daemon"));
    }
    // Self-update: tell the sidecar which app is running, so the detached updater can replace it
    // after we quit (core/src/selfUpdate.ts). BISMUTH_APP_PATH is the .app (macOS bundles only);
    // BISMUTH_APP_PID and BISMUTH_APP_EXE go to every bundled app on every OS; BISMUTH_ORT_DIR is
    // the staged `ort` resource dir. All absent in debug (dev) builds.
    if !cfg!(debug_assertions) {
        cmd = cmd.env("BISMUTH_APP_PID", std::process::id().to_string());
        if let Ok(exe) = std::env::current_exe() {
            cmd = cmd.env("BISMUTH_APP_EXE", &exe);
        }
        if let Ok(res) = app.path().resource_dir() {
            let staged = res.join("resources");
            let base = if staged.join("ort").is_dir() { staged } else { res };
            cmd = cmd.env("BISMUTH_ORT_DIR", base.join("ort"));
        }
        if let Some(app_path) = running_app_path() {
            cmd = cmd.env("BISMUTH_APP_PATH", &app_path);
        }
    }
    // Release the reserved port immediately before spawning so the sidecar can bind it.
    drop(listener);
    match cmd.spawn() {
        Ok((mut rx, child)) => {
            app.state::<Backend>().0.lock().unwrap().replace(child);
            // Drain the event stream so its buffer never blocks the child's IO.
            tauri::async_runtime::spawn(async move { while rx.recv().await.is_some() {} });
            eprintln!("bismuth: core sidecar started (vault={vault}, :{port})");
            Some((port, token))
        }
        Err(e) => { eprintln!("bismuth: failed to spawn core sidecar: {e}"); None }
    }
}

// Build the main window. `injected` (Some when we spawned a backend on a known port + owner
// token) sets `window.__BISMUTH_API__` AND `window.__BISMUTH_OWNER_TOKEN__` before any app JS
// runs, so the frontend talks to our spawned core AND is treated as its owner (core/src/api.ts's
// resolveOwnerToken / core/src/ownerToken.ts) rather than a filtered non-owner channel. In dev
// (no spawn) it's None → the frontend uses its :4321 default with no token (dev's OWN token
// plumbing goes through VITE_OWNER_TOKEN instead — see app/scripts/dev.ts). `first_run` sets
// `window.__BISMUTH_FIRST_RUN__`, telling index.tsx to render the intro instead of App (there's
// no backend yet — the intro's CTA picks the vault and relaunches).
fn build_main_window(app: &tauri::AppHandle, injected: Option<(String, String, String)>, first_run: bool, has_vault: bool) -> tauri::Result<()> {
    let mut builder = app_window_builder(app, "main", tauri::WebviewUrl::default());
    if let Some(frame) = window_frame::restore(app).filter(|_| !hidden::is_on()) {
        builder = builder.position(frame.x, frame.y).inner_size(frame.width, frame.height);
    }
    let mut script = String::new();
    if let Some((api, token, vault)) = injected {
        script.push_str(&owner_script(&api, Some(&token)));
        // The vault this window is bound to. Purely an IDENTITY for client-side caches: the
        // sidebar-tree / graph boot seeds are namespaced per vault, and they used to be keyed
        // by __BISMUTH_API__ — which is a FREE PORT picked afresh on every launch
        // (pick_free_port), so the key never matched the previous run and both surfaces
        // painted empty until their first fetch landed. Carries no authority (the owner
        // token above does that); it is never used to reach the filesystem.
        script.push_str(&format!("window.__BISMUTH_VAULT__={vault:?};"));
    }
    if first_run {
        script.push_str("window.__BISMUTH_FIRST_RUN__=true;");
        // On replay a vault is already configured, so the intro's CTA continues into it
        // (finish_intro) instead of forcing a re-pick (choose_first_vault).
        if has_vault {
            script.push_str("window.__BISMUTH_HAS_VAULT__=true;");
        }
    }
    if !script.is_empty() {
        builder = builder.initialization_script(&script);
    }
    let _window = builder.build()?;
    #[cfg(target_os = "macos")]
    unlock_webview_fps(&_window);
    #[cfg(target_os = "linux")]
    see_through::start_solid(&_window);
    Ok(())
}

// Every app window's builder: size and chrome. The main window and the windows `open_app_window`
// opens share it, so a second window never gets Tauri's default native titlebar stacked above the
// app's own top strip.
fn app_window_builder<'a>(
    app: &'a tauri::AppHandle,
    label: &str,
    url: tauri::WebviewUrl,
) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle> {
    // NOTE: we intentionally KEEP Tauri v2's native file drag-drop handler ENABLED (its default).
    // It is the ONLY source of a dragged OS file's REAL absolute path — a browser/webview `drop`
    // DataTransfer exposes only a basename. The frontend's nativeDrop.ts subscribes to it and
    // re-broadcasts dropped paths + cursor position as a `bismuth-native-drag` DOM event, which the
    // terminal (insert the real path at the prompt, B20) and the editor (embed the real file) handle
    // by hit-testing the cursor against their own element. Internal drags are POINTER drags
    // (`app/src/dnd/viewDrag.ts`) or block-reorder drags, never OS file drops, so they keep working
    // untouched.
    let mut builder = tauri::WebviewWindowBuilder::new(app, label, url)
        .title("Bismuth")
        .inner_size(window_frame::DEFAULT_WIDTH, window_frame::DEFAULT_HEIGHT)
        // macOS freezes a page nobody can see, timers included, and the menu bar crystal follows the
        // daemon from the page. Drawing still pauses while the window is hidden.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Throttle);
    // Custom chrome for the 40px top strip: macOS keeps its native traffic lights but floats them
    // over the strip (an Overlay titlebar with no native title text — App.tsx's `.top-strip`
    // renders its own "bismuth" wordmark underneath and marks itself `data-tauri-drag-region`);
    // Windows/Linux run fully undecorated instead, and the frontend renders typed `[-] [+] [x]`
    // controls wired to the Tauri window API (getCurrentWindow().minimize/toggleMaximize/close).
    #[cfg(target_os = "macos")]
    {
        builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false);
    }
    // GTK takes this only before the window shows, so every window has it and `start_solid` fills its
    // ground until transparent mode asks (see_through.rs). Windows can turn it on later.
    #[cfg(target_os = "linux")]
    {
        builder = builder.transparent(true);
    }
    if hidden::is_on() {
        builder = hidden::place(builder);
    }
    builder
}

// The initialization script that points a window at its backend and marks it as the owner
// (core/src/ownerToken.ts): `window.__BISMUTH_API__` and `window.__BISMUTH_OWNER_TOKEN__`, set
// before any app JS runs. No token (dev, where the shell spawned no core) injects the API only;
// dev windows carry VITE_OWNER_TOKEN in their bundle instead (app/scripts/dev.ts).
fn owner_script(api: &str, token: Option<&str>) -> String {
    let mut script = format!("window.__BISMUTH_API__={api:?};");
    if let Some(token) = token {
        script.push_str(&format!("window.__BISMUTH_OWNER_TOKEN__={token:?};"));
    }
    script
}

// This boot's owner token, kept so every later window gets the one the main window got.
// Open folder backends are spawned by core with the SAME token (core/src/openFolder.ts), so one
// token serves a New window and an Open folder window alike. None in dev and before a backend
// starts.
struct OwnerToken(Mutex<Option<String>>);

// New window and Open folder (app/src/appWindow.ts's `openAppWindow`). Built here rather than
// with the JS `WebviewWindow` API because only the Rust builder can run an initialization script,
// and without one the window sends no owner token and core treats it as an agent. `url` is the
// app-relative path + query (`/?api=…&w=…`), which Tauri joins onto the app's own origin with the
// query intact; `api` is the backend that query pins. The label must sit under the `bismuth-*`
// pattern the default capability grants.
#[tauri::command]
fn open_app_window(app: tauri::AppHandle, label: String, url: String, api: String) -> Result<(), String> {
    if !label.starts_with("bismuth-") {
        return Err(format!("window label must start with bismuth-: {label}"));
    }
    let token = app.state::<OwnerToken>().0.lock().unwrap().clone();
    let window = app_window_builder(&app, &label, tauri::WebviewUrl::App(url.into()))
        .initialization_script(&owner_script(&api, token.as_deref()))
        .build()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    unlock_webview_fps(&window);
    #[cfg(target_os = "linux")]
    see_through::start_solid(&window);
    #[cfg(target_os = "windows")]
    let _ = window;
    Ok(())
}

// Pre-rendered dock-icon PNGs, one per Bismuth mark (generated by
// app/scripts/gen-dock-icons.ts). Embedded so they're
// available in both dev and bundled builds without any filesystem lookup.
#[cfg(target_os = "macos")]
fn mark_png(name: &str) -> Option<&'static [u8]> {
    Some(match name {
        "crystal-lit" => include_bytes!("../icons/marks/crystal-lit.png"),
        "crystal" => include_bytes!("../icons/marks/crystal.png"),
        "node-b" => include_bytes!("../icons/marks/node-b.png"),
        "square-funnel" => include_bytes!("../icons/marks/square-funnel.png"),
        "nested-diamonds" => include_bytes!("../icons/marks/nested-diamonds.png"),
        "pinwheel" => include_bytes!("../icons/marks/pinwheel.png"),
        "node-crystal" => include_bytes!("../icons/marks/node-crystal.png"),
        "lattice" => include_bytes!("../icons/marks/lattice.png"),
        "diamond-bloom" => include_bytes!("../icons/marks/diamond-bloom.png"),
        "node-diamond" => include_bytes!("../icons/marks/node-diamond.png"),
        "octagon-bloom" => include_bytes!("../icons/marks/octagon-bloom.png"),
        "spin-cross" => include_bytes!("../icons/marks/spin-cross.png"),
        "tri-bloom" => include_bytes!("../icons/marks/tri-bloom.png"),
        "radial-graph" => include_bytes!("../icons/marks/radial-graph.png"),
        "node-rings" => include_bytes!("../icons/marks/node-rings.png"),
        _ => return None,
    })
}

// Read `appearance.icon` from the active vault's `.settings`. The vault is BISMUTH_VAULT
// (dev) or, in a Finder-launched bundle (no shell env), the one saved in config.json.
// Returns None if unset/absent. Tiny scoped scan rather than a YAML dependency: the
// `icon:` key inside the top-level `appearance:` block.
#[cfg(target_os = "macos")]
fn vault_icon_name(app: &tauri::AppHandle) -> Option<String> {
    let vault = std::env::var("BISMUTH_VAULT")
        .ok()
        .filter(|v| !v.is_empty())
        .or_else(|| read_config(app).map(|c| c.vault).filter(|v| !v.is_empty()))?;
    let text = read_vault_settings(std::path::Path::new(&vault))?;
    icon_from_settings(&text)
}

// The vault's settings text: `.settings`, else a not-yet-migrated vault-root `settings.yaml`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn read_vault_settings(vault: &std::path::Path) -> Option<String> {
    SETTINGS_PATHS
        .iter()
        .find_map(|name| std::fs::read_to_string(vault.join(name)).ok())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn icon_from_settings(text: &str) -> Option<String> {
    let mut in_appearance = false;
    for line in text.lines() {
        if line.trim_start().starts_with('#') {
            continue;
        }
        let is_top_level = !line.is_empty() && !line.starts_with(char::is_whitespace);
        if is_top_level {
            in_appearance = line.trim_start().starts_with("appearance:");
            continue;
        }
        if in_appearance {
            if let Some(rest) = line.trim().strip_prefix("icon:") {
                let value = rest.split(" #").next().unwrap_or(rest).split("\t#").next().unwrap_or(rest);
                return Some(value.trim().trim_matches(|c| c == '"' || c == '\'').to_string());
            }
        }
    }
    None
}

// Set the macOS dock icon to the vault's chosen mark. Runs at the `Ready` event
// (pre-composite), mirroring Tauri's own internal dev call.
#[cfg(target_os = "macos")]
fn apply_vault_dock_icon(app: &tauri::AppHandle) {
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;
    let Some(png) = vault_icon_name(app).and_then(|n| mark_png(&n)) else {
        return;
    };
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let data = NSData::with_bytes(png);
    if let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) {
        let nsapp = NSApplication::sharedApplication(mtm);
        unsafe { nsapp.setApplicationIconImage(Some(&image)) };
    }
}

// macOS WKWebView pins `requestAnimationFrame` to ~60fps via a private WebKit "feature"
// (PreferPageRenderingUpdatesNear60FPSEnabled). On a ProMotion 120Hz display that caps the
// graph render loop at 60fps even though the same code runs at 120 in Chrome. Turning the
// feature off restores native-refresh rAF. Uses the private `_features` /
// `_setEnabled:forFeature:` API, so this must NOT ship in a Mac App Store build.
#[cfg(target_os = "macos")]
fn unlock_webview_fps(window: &tauri::WebviewWindow) {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    let _ = window.with_webview(|wv| unsafe {
        let wk = wv.inner() as *mut AnyObject;
        if wk.is_null() {
            return;
        }
        let config: *mut AnyObject = msg_send![wk, configuration];
        if config.is_null() {
            return;
        }
        let prefs: *mut AnyObject = msg_send![config, preferences];
        if prefs.is_null() {
            return;
        }
        let features: *mut AnyObject = msg_send![class!(WKPreferences), _features];
        if features.is_null() {
            eprintln!("bismuth: WKPreferences._features unavailable; cannot lift 60fps cap");
            return;
        }
        let count: usize = msg_send![features, count];
        for i in 0..count {
            let feature: *mut AnyObject = msg_send![features, objectAtIndex: i];
            let key: *mut NSString = msg_send![feature, key];
            if key.is_null() {
                continue;
            }
            let key_ref: &NSString = &*key;
            if key_ref.to_string() == "PreferPageRenderingUpdatesNear60FPSEnabled" {
                let _: () = msg_send![prefs, _setEnabled: Bool::new(false), forFeature: feature];
                eprintln!("bismuth: lifted WKWebView 60fps cap (ProMotion rAF enabled)");
                return;
            }
        }
        eprintln!("bismuth: 60fps-cap WebKit feature not found among {count} features");
    });
}

// What was actually on the OS drag pasteboard at the moment of drop — read directly via
// NSPasteboardNameDrag rather than through wry's drag-drop event, because wry's handler
// returns `true` for every drag (so WebKit's own `performDragOperation` never runs and no DOM
// `drop` fires) and its own `collect_paths` only reads NSFilenamesPboardType anyway (a
// browser/Photos/Mail image drop carries a URL, image bytes, or a file PROMISE — none of
// which have a filename). The frontend calls this right after its own synthetic drop handling
// decides "no usable Finder paths", to recover what was really dragged.
#[derive(serde::Serialize, Default)]
struct DragPasteboard {
    files: Vec<String>,
    images: Vec<DroppedImage>,
    urls: Vec<String>,
    html: Option<String>,
    text: Option<String>,
}

#[derive(serde::Serialize)]
struct DroppedImage {
    name: String,
    base64: String,
}

#[cfg(target_os = "macos")]
fn base64_encode(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

// Remove drop dirs left behind by previous runs (a crash, a force-quit) whose contents are
// older than an hour. Every error is ignored — this is best-effort housekeeping, never load-
// bearing for the current drop.
#[cfg(target_os = "macos")]
fn sweep_old_drop_dirs(base: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    let cutoff = std::time::Duration::from_secs(60 * 60);
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_dir() {
            continue;
        }
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        if modified.elapsed().map(|age| age > cutoff).unwrap_or(false) {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

// Receive one file-promise item (e.g. a Photos drag) to a fresh temp dir. The reader block can
// fire more than once for a single receiver (rare, but the API allows a promise to cover
// several files), so we wait for exactly as many callbacks as `fileNames()` promised, up to an
// overall 10s deadline — an error or a timeout drops that one file rather than the whole drag.
#[cfg(target_os = "macos")]
fn receive_file_promise(receiver: &objc2_app_kit::NSFilePromiseReceiver) -> Vec<String> {
    use core::ptr::NonNull;
    use objc2_foundation::{NSDictionary, NSError, NSOperationQueue, NSString, NSURL};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    let expected = receiver.fileNames().count() as usize;
    if expected == 0 {
        return Vec::new();
    }

    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    // Written under $HOME so it falls inside the app's fs:scope allowlist ($HOME/** and
    // /Volumes/**) — std::env::temp_dir() (/var/folders/…/T on macOS) is outside that scope, so
    // the frontend's readFile(p) on a promised path would be denied by Tauri's fs plugin.
    let base = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Library/Caches/bismuth-drop");
    let _ = std::fs::create_dir_all(&base);
    sweep_old_drop_dirs(&base);
    let dir = base.join(format!("{pid}-{nanos}"));
    if std::fs::create_dir_all(&dir).is_err() {
        return Vec::new();
    }

    let dest_url = NSURL::fileURLWithPath(&NSString::from_str(&dir.to_string_lossy()));
    let options: objc2::rc::Retained<NSDictionary> = NSDictionary::new();
    let queue = NSOperationQueue::new();

    let (tx, rx) = mpsc::channel::<Option<String>>();
    let reader = block2::RcBlock::new(move |url: NonNull<NSURL>, error: *mut NSError| {
        if !error.is_null() {
            let _ = tx.send(None);
            return;
        }
        let path = unsafe { url.as_ref() }.path().map(|p| p.to_string());
        let _ = tx.send(path);
    });

    unsafe {
        receiver.receivePromisedFilesAtDestination_options_operationQueue_reader(
            &dest_url, &options, &queue, &reader,
        );
    }

    let deadline = Instant::now() + Duration::from_secs(10);
    let mut out = Vec::new();
    for _ in 0..expected {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match rx.recv_timeout(remaining) {
            Ok(Some(path)) => out.push(path),
            Ok(None) => {} // this one file errored — keep waiting for any others promised
            Err(_) => break, // timed out or the sender was dropped
        }
    }
    out
}

// Read the drag pasteboard (NSPasteboardNameDrag), which keeps the last drag's contents after
// the drop. Every objc failure path (missing item, wrong type, a promise that never resolves)
// just omits that entry — this command must never panic, since it runs on every drop the
// frontend couldn't otherwise explain.
//
// Marked `async`: the file-promise branch below can block on `recv_timeout` for up to 10s
// (waiting on NSFilePromiseReceiver's async callback), and NSPasteboard/NSBitmapImageRep/
// NSFilePromiseReceiver are not MainThreadOnly in objc2-app-kit, so this is safe to run off the
// main thread. Without `async`, tauri-macros invokes a sync command inline on the IPC handler
// (the main thread), and that 10s wait freezes the window.
#[cfg(target_os = "macos")]
#[tauri::command(async)]
fn read_drag_pasteboard() -> DragPasteboard {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::ClassType;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSFilePromiseReceiver, NSPasteboard,
        NSPasteboardItem,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSString, NSURL};

    let mut out = DragPasteboard::default();

    // SAFETY: NSPasteboardNameDrag is a valid AppKit constant; reading an `extern "C"` static.
    let pb = unsafe { NSPasteboard::pasteboardWithName(objc2_app_kit::NSPasteboardNameDrag) };
    let Some(items) = pb.pasteboardItems() else {
        return out;
    };

    let file_url_type = NSString::from_str("public.file-url");
    let url_type = NSString::from_str("public.url");
    let png_type = NSString::from_str("public.png");
    let jpeg_type = NSString::from_str("public.jpeg");
    let gif_type = NSString::from_str("com.compuserve.gif");
    let tiff_type = NSString::from_str("public.tiff");
    let html_type = NSString::from_str("public.html");
    let text_type = NSString::from_str("public.utf8-plain-text");

    let count = items.count();
    for i in 0..count {
        let item: Retained<NSPasteboardItem> = items.objectAtIndex(i);

        if let Some(s) = item.stringForType(&file_url_type) {
            if let Some(url) = NSURL::URLWithString(&s) {
                if let Some(path) = url.path() {
                    out.files.push(path.to_string());
                }
            }
        }

        if let Some(s) = item.stringForType(&url_type) {
            let s = s.to_string();
            if !s.starts_with("file://") {
                out.urls.push(s);
            }
        }

        let before = out.images.len();
        for (ty, ext) in [(&png_type, "png"), (&jpeg_type, "jpg"), (&gif_type, "gif")] {
            if let Some(data) = item.dataForType(ty) {
                out.images.push(DroppedImage {
                    name: format!("dropped-image.{ext}"),
                    base64: base64_encode(&data.to_vec()),
                });
                break;
            }
        }

        // Only fall back to the TIFF representation when the item carried none of the above —
        // one pasteboard item commonly exposes both public.png and public.tiff for the same
        // image, and pushing both would embed it twice.
        if out.images.len() == before {
            if let Some(data) = item.dataForType(&tiff_type) {
                if let Some(rep) = NSBitmapImageRep::imageRepWithData(&data) {
                    let props: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::new();
                    // SAFETY: `properties` is an empty (but correctly-typed) dictionary.
                    let png = unsafe {
                        rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props)
                    };
                    if let Some(png) = png {
                        out.images.push(DroppedImage {
                            name: "dropped-image.png".to_string(),
                            base64: base64_encode(&png.to_vec()),
                        });
                    }
                }
            }
        }

        if out.html.is_none() {
            if let Some(s) = item.stringForType(&html_type) {
                out.html = Some(s.to_string());
            }
        }
        if out.text.is_none() {
            if let Some(s) = item.stringForType(&text_type) {
                out.text = Some(s.to_string());
            }
        }
    }

    // File promises (e.g. a Photos drag): no filename, no inline data, delivered async.
    let class_array: Retained<NSArray<objc2::runtime::AnyClass>> =
        NSArray::from_slice(&[NSFilePromiseReceiver::class()]);
    // SAFETY: `class_array` holds exactly the one class we expect back cast to; `options: None`
    // is documented as valid.
    if let Some(receivers) = unsafe { pb.readObjectsForClasses_options(&class_array, None) } {
        let rcount = receivers.count();
        for i in 0..rcount {
            let obj: Retained<AnyObject> = receivers.objectAtIndex(i);
            if let Ok(receiver) = obj.downcast::<NSFilePromiseReceiver>() {
                out.files.extend(receive_file_promise(&receiver));
            }
        }
    }

    out
}

#[cfg(not(target_os = "macos"))]
#[tauri::command(async)]
fn read_drag_pasteboard() -> DragPasteboard {
    DragPasteboard::default()
}

// The real paths of files copied in Finder, read off the general pasteboard. WKWebView hands a
// pasted file to the page as a `Files` item (basename + bytes) with an empty `text/uri-list`, so
// the page cannot see where the file lives; without this, chat staged a copy of every pasted file
// into ~/.bismuth/tmp instead of referencing it in place. A screenshot or copied text carries no
// `public.file-url` and returns an empty list.
#[cfg(target_os = "macos")]
#[tauri::command]
fn read_clipboard_paths() -> Vec<String> {
    use objc2_app_kit::NSPasteboard;
    use objc2_foundation::{NSString, NSURL};

    let pb = NSPasteboard::generalPasteboard();
    let Some(items) = pb.pasteboardItems() else {
        return Vec::new();
    };
    let file_url_type = NSString::from_str("public.file-url");
    let mut out = Vec::new();
    for i in 0..items.count() {
        let item = items.objectAtIndex(i);
        if let Some(s) = item.stringForType(&file_url_type) {
            if let Some(path) = NSURL::URLWithString(&s).and_then(|u| u.path()) {
                out.push(path.to_string());
            }
        }
    }
    out
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn read_clipboard_paths() -> Vec<String> {
    Vec::new()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(menu_bar::shortcut_plugin())
        .manage(Backend(Mutex::new(None)))
        .manage(OwnerToken(Mutex::new(None)))
        .manage(menu_bar::MenuBar::default())
        .manage(quit::Quit::default())
        .invoke_handler(tauri::generate_handler![quit_app, quit::answers_quits, quit::saved_before_quit, open_path, choose_first_vault, take_first_run, detect_agents, finish_intro, reset_first_run, set_last_vault, set_ui_zoom, open_app_window, read_drag_pasteboard, read_clipboard_paths, print_pdf::print_pdf, menu_bar::set_jot_shortcuts, menu_bar::set_menu_bar_icon, menu_bar::jot_panel_hide, menu_bar::jot_panel_saved, menu_bar::jot_panel_saved_end, menu_bar::jot_panel_size, menu_bar::jot_panel_menu, menu_bar::menu_bar_claim, see_through::set_window_clear])
        // Saved on blur and close as well as on quit, so a killed app still reopens where it was.
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::Focused(false) | tauri::WindowEvent::CloseRequested { .. })
            {
                window_frame::save(window);
            }
            menu_bar::on_window_event(window, event);
        })
        .setup(|app| {
            // Bundled builds spawn their own core server on a free port; in dev
            // (`bun run dev:browser`) the concurrently-launched core already owns :4321, so
            // don't double-spawn. The window is created here (not in tauri.conf.json)
            // so the spawned port can be injected before any app JS runs.
            //
            // Show the intro takeover (no backend) when the user hasn't completed it yet
            // (global `intro-seen` marker absent) OR there's no usable vault. The intro's CTA
            // either picks a vault (choose_first_vault) or, on replay with a vault already
            // configured, continues into it (finish_intro) — both relaunch into the real app.
            let valid = if !cfg!(debug_assertions) { read_valid_config(&app.handle()) } else { None };
            let has_vault = valid.is_some();
            let first_run = !cfg!(debug_assertions) && (!has_seen_intro(&app.handle()) || !has_vault);
            let injected = if first_run {
                None // intro renders standalone; no backend until the user enters a vault
            } else {
                valid.and_then(|(vault, memory)| {
                    start_backend(&app.handle(), &vault, &memory).map(|(p, token)| {
                        app.state::<OwnerToken>().0.lock().unwrap().replace(token.clone());
                        (format!("http://localhost:{p}"), token, vault)
                    })
                })
            };
            build_main_window(&app.handle(), injected, first_run, has_vault)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // Here and not in `setup`, which runs once the app has already come to the front.
    #[cfg(target_os = "macos")]
    if hidden::is_on() {
        app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
    }

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Ready = event {
            apply_vault_dock_icon(app_handle);
            quit::install(app_handle);
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { has_visible_windows, .. } = event {
            menu_bar::reopen(app_handle, has_visible_windows);
        }
        // Kill the spawned core server when the app quits — no orphaned backend.
        if let tauri::RunEvent::Exit = event {
            if let Some(window) = app_handle.get_webview_window("main") {
                window_frame::save(&window.as_ref().window());
            }
            if let Some(child) = app_handle.state::<Backend>().0.lock().unwrap().take() {
                let _ = child.kill();
            }
        }
    });
}
