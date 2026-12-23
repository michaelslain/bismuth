// Where the first-run intro looks for agent CLIs besides PATH: the dirs of core's `installBinDirs`
// (core/src/claudeWhich.ts). The fixed ones are in agent_dirs.json, which
// core/test/claudeWhich.test.ts holds equal to core's list; the ones read off the disk are here.
use std::ffi::OsString;
use std::path::{Path, PathBuf};

#[derive(serde::Deserialize)]
struct FixedDirs {
    unix: Vec<String>,
    windows: Vec<String>,
}

// An entry is absolute, under the home folder (`~/`), or under an environment variable (`%NAME%/`).
// None when the folder it starts from is unknown.
fn expand(entry: &str, home: Option<&Path>, var: &impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let under = |base: PathBuf, rest: &str| rest.split('/').fold(base, |dir, part| dir.join(part));
    if let Some(rest) = entry.strip_prefix("~/") {
        return Some(under(home?.to_path_buf(), rest));
    }
    if let Some((name, rest)) = entry.strip_prefix('%').and_then(|e| e.split_once("%/")) {
        return Some(under(var(name).filter(|v| !v.is_empty())?.into(), rest));
    }
    Some(entry.into())
}

pub fn install_dirs(windows: bool, home: Option<&Path>, var: impl Fn(&str) -> Option<OsString>) -> Vec<PathBuf> {
    let fixed: FixedDirs = serde_json::from_str(include_str!("agent_dirs.json")).expect("agent_dirs.json");
    let entries = if windows { fixed.windows } else { fixed.unix };
    let mut dirs: Vec<PathBuf> = entries.iter().filter_map(|e| expand(e, home, &var)).collect();
    if windows {
        return dirs;
    }
    // Globals installed under any nvm node version.
    let nvm = var("NVM_DIR").filter(|v| !v.is_empty()).map(PathBuf::from).or_else(|| Some(home?.join(".nvm")));
    if let Some(nvm) = nvm {
        for v in std::fs::read_dir(nvm.join("versions").join("node")).into_iter().flatten().flatten() {
            dirs.push(v.path().join("bin"));
        }
    }
    // Every finished Claude Code download inside the Claude app.
    if let Some(home) = home {
        let root = home.join("Library").join("Application Support").join("Claude").join("claude-code");
        for version in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            for build in std::fs::read_dir(version.path()).into_iter().flatten().flatten() {
                if build.path().join(".verified").exists() {
                    dirs.push(build.path().join("claude.app").join("Contents").join("MacOS"));
                }
            }
        }
    }
    dirs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_dirs_include_the_claude_installer_folder() {
        let dirs = install_dirs(true, Some(Path::new("/home/u")), |name| match name {
            "APPDATA" => Some("/roaming".into()),
            "LOCALAPPDATA" => Some("/local".into()),
            _ => None,
        });
        assert!(dirs.contains(&Path::new("/local").join("Programs").join("claude")));
        assert!(dirs.contains(&Path::new("/roaming").join("npm")));
        assert!(dirs.contains(&Path::new("/home/u").join(".local").join("bin")));
    }

    #[test]
    fn a_dir_under_an_unknown_folder_is_left_out() {
        assert_eq!(install_dirs(true, None, |_| None), Vec::<PathBuf>::new());
    }

    #[test]
    fn unix_dirs_include_each_nvm_version_under_nvm_dir() {
        let nvm = std::env::temp_dir().join(format!("bismuth-nvm-{}", std::process::id()));
        std::fs::create_dir_all(nvm.join("versions").join("node").join("v20.0.0")).unwrap();
        let dirs = install_dirs(false, None, |name| (name == "NVM_DIR").then(|| nvm.clone().into_os_string()));
        std::fs::remove_dir_all(&nvm).unwrap();
        assert!(dirs.contains(&nvm.join("versions").join("node").join("v20.0.0").join("bin")));
        assert!(dirs.contains(&PathBuf::from("/usr/local/bin")));
    }
}
