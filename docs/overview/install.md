# Install and run Bismuth

Bismuth installs from a download on macOS, Linux and Windows, or builds from source; engineers can also run it from source with hot reload, either in a browser or in a native window. This page covers the download, the source build, the one-time code-signing setup that keeps macOS permissions across source builds, and the errors you can hit on startup. After installing, open [Getting started](getting-started.md) for your first vault.

## Download Bismuth

Every release is on [github.com/michaelslain/bismuth/releases](https://github.com/michaelslain/bismuth/releases). Download the file for your system from the newest release; `<v>` is the version:

| System | File |
|---|---|
| macOS, Apple silicon | `Bismuth_<v>_macos_arm64.dmg` |
| macOS, Intel | `Bismuth_<v>_macos_intel.dmg` |
| Linux, any distribution | `Bismuth_<v>_linux_x64.AppImage` |
| Linux, Debian and Ubuntu | `Bismuth_<v>_linux_x64.deb` |
| Windows | `Bismuth_<v>_windows_x64_setup.exe` |

The builds carry no Apple or Microsoft signature, so macOS and Windows warn the first time you open one. The release's `SHA256SUMS` file lists the checksum of every download.

### Install on macOS with Homebrew

On a Mac with [Homebrew](https://brew.sh), trust Bismuth's tap, then install the newest release for your Mac's chip:

```bash
brew trust michaelslain/tap
brew install --cask michaelslain/tap/bismuth
```

Homebrew refuses a cask from any tap outside its own until you trust that tap, which is what the first line does.

The cask downloads the same dmg as the table above and puts **Bismuth** in Applications. Bismuth updates itself from there, so `brew upgrade` leaves it alone. The first open still needs the steps in the next section, since Homebrew cannot clear the warning for an app that is not notarized. `brew uninstall --cask bismuth` removes the app and stops the background daemon. To remove everything else too, run `bismuth uninstall` first, which takes out the command-line tool and the agent registrations, then `brew uninstall --zap --cask bismuth`, which also deletes the app's settings and caches; neither touches a vault.

### Open Bismuth the first time on macOS

1. Open the dmg and drag **Bismuth** to **Applications**. Run it from Applications, not from the dmg: a copy running from the dmg cannot update itself.
2. Open Bismuth. macOS refuses and says it cannot verify the app.
3. Open System Settings, then Privacy & Security, scroll to the message about Bismuth and click **Open Anyway**. Confirm in the dialog that follows.

macOS asks once; later launches open normally. From a terminal, `xattr -dr com.apple.quarantine /Applications/Bismuth.app` clears the same flag.

### Open Bismuth the first time on Windows

1. Run the setup file. It installs for your user only, so it asks for no administrator rights.
2. When SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.

The background [daemon](../daemon/overview.md) is not available on Windows: the app runs without it, and the daemon setup window says so.

### Open Bismuth the first time on Linux

Make the AppImage executable, then run it:

```bash
chmod +x Bismuth_<v>_linux_x64.AppImage
./Bismuth_<v>_linux_x64.AppImage
```

For the deb, run `sudo apt install ./Bismuth_<v>_linux_x64.deb`, which also installs the libraries it depends on. An AppImage updates itself; a deb cannot, so you install a newer deb yourself.

### Updates

A downloaded copy checks GitHub Releases for a newer version and offers it in a banner. Each update is checked against Bismuth's own signing key before it is installed, and an update that fails the check is discarded. A copy that cannot replace itself, such as a deb or a copy running from a dmg, offers a **download** button for the release page instead. [Self-update](self-update.md) covers the banner. A build from source keeps updating through git, as the same page describes. To move a build from source onto releases, keeping your vault and settings, run **Switch to release updates…** from the command palette ([switch to releases](self-update.md#switch-a-build-from-source-to-releases)).

## Build the app from source

Building from source makes the macOS app and dmg with `bun run build:app`, and the Linux or Windows installers with `bun run tauri build` in `app/`. You need these tools first:

| Tool | Minimum | Needed for |
|---|---|---|
| Bun | 1.4.3 | Runtime, package manager, test runner and bundler for every workspace |
| Node.js | 20 | Some native addons and the Tauri toolchain |
| Rust | Current stable | The native build (`tauri build`); not needed for browser-only development |

Install Bun from [bun.sh](https://bun.sh/docs/installation), and check the version you have with `bun --version`. The build, the dev scripts and a source update stop with a message when Bun is older than the minimum, because the app carries the Bun it is built with: with 1.3 it crashes when it first lays out the graph, and before 1.4.3 a command it runs can hang. `bun upgrade` gets the newest one, or `brew upgrade bun` if Homebrew installed it.

To install Rust, accept the installer's default and load it into your current shell, because the installer only updates `PATH` for new shells:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
cargo --version && rustc --version
```

Tauri may need further system packages; see the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

Then clone and build:

```bash
git clone https://github.com/michaelslain/bismuth.git
cd bismuth
```

1. Run `bun install` once at the repo root. Bun installs every workspace in one pass; `npm install` and `yarn` do not understand the workspaces.
2. On macOS, run `bun run build:app` from the repo root. It builds the frontend, the backend binary, the daemon binary and the tools bundle, wraps them in a `.app` and a `.dmg`, deletes the loose `.app` so macOS lists one Bismuth, and opens the dmg.
3. Drag **Bismuth** to **Applications**, eject the dmg and launch it.

A Finder window may flash open and shut during the build. That is the dmg being styled, not the installer.

To build without the helper script, run `cd app && bun run tauri build`, then open `app/src-tauri/target/release/bundle/dmg/Bismuth_*.dmg`. This leaves both the dmg and the `.app` under `app/src-tauri/target/release/bundle/{dmg,macos}/`; delete the staged `macos/Bismuth.app` afterwards so Spotlight does not list a second copy. Re-running the build and dragging again replaces the installed app in place.

The first launch opens an intro and a folder picker; see [Getting started](getting-started.md). To stay current, see [Self-update](self-update.md). To check an existing machine for leftovers from older builds, run `bismuth doctor` ([Doctor](doctor.md)). `bismuth uninstall` removes the machine-wide CLI symlink, the MCP registrations and `~/.bismuth`, and unloads the daemon's launchd or systemd service first (unregistering the app's own agent on macOS); it leaves your vault alone.
When `BISMUTH_HOME` names another folder, `bismuth install` and `bismuth uninstall` touch only that folder ([what they do then](storage.md#what-do-install-and-uninstall-do-with-bismuth_home-set)).

## macOS folder permissions surviving updates

A build signed with no certificate loses its folder permissions on every rebuild. macOS ties each privacy grant (Files and Folders, Accessibility, Full Disk Access) to the app's code identity, and an unsigned build's identity is a hash of its own bytes, which changes on every build. Create one stable self-signed certificate and every later build reuses its identity:

1. Open Keychain Access, then **Certificate Assistant**, then **Create a Certificate**.
2. Name it anything containing `Bismuth` (for example `Bismuth Self-Signed`), set Identity Type to **Self-Signed Root** and Certificate Type to **Code Signing**, then create it.

Every `tauri build` now finds it automatically: a login-keychain code-signing certificate whose name contains `Bismuth`, or the `APPLE_SIGNING_IDENTITY` environment variable if you set one. This covers `bun run build:app`, a manual `bun run tauri build`, and the self-update rebuild. With neither present the build falls back to an ad-hoc signature.

A self-signed certificate stabilises the identity only. It gives you no Apple Team ID, no Gatekeeper trust and no notarization.

macOS asks for each permission once, under the name Bismuth, and the grant covers the daemon too. The daemon runs through `~/.bismuth/bin/bismuth-daemon`, a symlink into the installed app, and macOS attributes a process to the app bundle its executable lives in, so the daemon and every session it starts use Bismuth's grants. To give the daemon Full Disk Access, grant it to Bismuth in System Settings, Privacy and Security, Full Disk Access, then run `bismuth daemon restart`.

The link needs Bismuth in `/Applications` or `~/Applications`. Run from anywhere else (a mounted dmg, `~/Downloads`, a build folder), the daemon is a copy instead, and macOS asks for its permissions separately under the name `bismuth-daemon`. Move Bismuth into `/Applications` and launch it again to switch the daemon to the link. Check which one you have:

```bash
ls -l ~/.bismuth/bin/bismuth-daemon   # a link: bismuth-daemon -> /Applications/Bismuth.app/Contents/Resources/...
```

Deleting Bismuth.app stops a linked daemon: within about two minutes it removes its own background service and the `~/.bismuth/bin/bismuth-daemon` link, and leaves everything else in `~/.bismuth` in place, so reinstalling Bismuth picks up where it left off. If the Mac was off or the daemon was not running when the app went, `bismuth doctor --fix` removes the leftover service.

## Develop from source

Development runs the backend and the frontend as two processes. Install dependencies once with `bun install` at the repo root, then start both from `app/`.

### Run in the browser

```bash
cd app
bun run dev:browser
```

This starts the backend on port 4321 and Vite on port 1420, and stops both on Ctrl-C. Open `http://localhost:1420/`. It mints one owner token per run and gives it to both halves, so core serves the app's requests as the vault's owner and refuses any request without it. Vite fails immediately if 1420 is taken instead of picking another port.

### Run with the native window

```bash
cd app
bun run dev:app
```

This starts the same two processes plus the Tauri window in one process group. Leave `beforeDevCommand` in `tauri.conf.json` empty: filling it starts a second backend and Vite pair that collides on ports 4321 and 1420 and takes the window down. A bare `bun run tauri dev` paints an empty window because it brings no frontend up.

### Start a test copy that stays out of sight

`BISMUTH_HIDDEN=1` starts the app without showing it: no Dock icon on macOS, never in front, its window off every screen and its saved window position untouched. Use it for a script that needs the real app while you work.

```bash
BISMUTH_HIDDEN=1 app/src-tauri/target/debug/bismuth
```

On macOS, start the binary itself. A `.app` bundle gets its Dock icon before the app's own code runs. The menu bar icon and the jot shortcut follow the vault's settings, so set `app.menuBarIcon: false` and `keybindings.quick-jot: ''` in the test vault's `.settings` to leave them out.

### Choose which vault to open

A fresh clone needs no setup. With nothing exported, the dev script generates an example vault at `.dev-vault/` in the repo root (gitignored) and prints which vault it chose on every start.

| Variable | Meaning |
|---|---|
| `BISMUTH_VAULT` | Absolute path of the vault folder |
| `BISMUTH_MEMORY` | Absolute path of the memory folder |

Set both or neither. With only one set, the dev script stops with `set BOTH BISMUTH_VAULT and BISMUTH_MEMORY, or neither (neither = the example vault)`, because a half-set pair is usually a stale export.

```bash
export BISMUTH_VAULT="/path/to/your/vault"
export BISMUTH_MEMORY="/path/to/your/vault/.daemon/memory"
```

Dev builds write to the vault: autosave, task toggles and review scheduling all persist in `.dev-vault/`. Delete the folder (`rm -rf .dev-vault`) for a clean reset; missing example files come back on the next start, and existing ones are left alone. Once a vault's daemon is enabled, the graph reads memory from `<vault>/.daemon/memory` whatever `BISMUTH_MEMORY` says; the variable still controls the file watcher and the memory snapshots.

### Hot reload

- Edits to `.tsx` and `.css` in `app/src/` hot-reload in Vite and keep editor and graph state.
- The dev script starts the backend with plain `bun run`, so restart `dev:browser` after editing `core/src/`.
- `.settings` in the vault is re-read on the next request, with no restart.

### Run the backend alone

```bash
bun run core/src/server.ts --vault /path/to/vault --memory /path/to/memory [--port 4322]
```

`--vault` and `--memory` are required unless `BISMUTH_VAULT` and `BISMUTH_MEMORY` are exported, and a flag wins over its variable. `--port` defaults to 4321. Without both paths the server prints `usage: server --vault <2nd-brain dir> --memory <3rd-brain dir> [--port n]` and exits with code 1. Unlike the dev script, it has no example-vault fallback. `bun run core:serve` at the repo root runs the same file, so pass the flags or variables to it as well.

Vite alone is `cd app && bun run vite`. It does no vault resolution and mints no token, so it needs a backend that is already running.

### Run a second instance

`PORT=` does nothing, and `dev:browser` accepts no port option, so a second instance means starting both halves yourself on other ports, sharing one token:

```bash
TOKEN=$(openssl rand -hex 32)
BISMUTH_OWNER_TOKEN=$TOKEN bun run core/src/server.ts --port 4323 \
    --vault "$PWD/.dev-vault/vault" --memory "$PWD/.dev-vault/vault/.daemon/memory" &
cd app && VITE_OWNER_TOKEN=$TOKEN VITE_API_BASE=http://localhost:4323 \
    bun x vite --port 1422 --strictPort
```

Without the shared token, content routes return 403 or silently drop notes a vault marks `chat-only` or `hidden`. You can also point an open page at another backend with `http://localhost:1420/?api=http://localhost:4323`. The app resolves its backend as described in [Architecture](architecture.md#how-does-a-client-reach-core).

### Build and test

| Command | Where | Result |
|---|---|---|
| `bun run build` | `app/` | Production web build in `app/dist/`, with the heavy libraries split into lazy chunks |
| `bun run serve` | `app/` | `vite preview` of that build |
| `bun run tauri build` | `app/` | Native app and dmg (needs Rust) |
| `bun test core` | repo root | The core test suite |

Pass an exact path to run one test file: `bun test core/test/wikilinks.test.ts`. `bun test core -- <pattern>` does not filter, because `core` already matches every path. Hooks, gates and the visual checks are in [Testing](../contributing/testing.md).

### Startup errors

| Message | Cause | Fix |
|---|---|---|
| `set BOTH BISMUTH_VAULT and BISMUTH_MEMORY, or neither ...` | Only one of the pair is exported | Export both, or unset both |
| `usage: server --vault ... --memory ...` | Standalone backend started without both paths | Pass the flags or export the variables |
| `Bun <version> (<path>) is too old for Bismuth ...` | That Bun is older than the minimum | Run `bun upgrade`, or `brew upgrade bun` if Homebrew installed it |
| `Port 1420 is already in use` | Another Vite instance runs | Stop it, or start Vite with `--port` as in the second-instance recipe |
| `Port 4321 is already in use` | Another backend runs | Stop it, or run the standalone backend with `--port` |
| `ENOENT` when the vault watch starts | The vault folder does not exist | Create the folder first |

Other symptoms are indexed in [Troubleshooting](troubleshooting.md).

## How it works: the bundled app

A release build ships its own backend. `app/scripts/build-core-sidecar.ts` compiles `core/src/sidecar.ts` (the entry that starts `core/src/server.ts`) into a standalone binary at `app/src-tauri/binaries/bismuth-core-<target-triple>`, and `tauri.conf.json` lists it under `bundle.externalBin`. On launch, `app/src-tauri/src/lib.rs` (release builds only) picks a free port, mints a 32-byte owner token from the operating system's random source, and spawns the sidecar as `bismuth-core --vault <V> --memory <M> --port <free>` with `BISMUTH_OWNER_TOKEN` set. It injects `window.__BISMUTH_API__`, `window.__BISMUTH_OWNER_TOKEN__` and `window.__BISMUTH_VAULT__` into the webview before any app code runs, and kills the sidecar when the app exits. If that source fails, the sidecar does not start. New window and Open folder windows are built by the `open_app_window` command, which injects the window's backend and the same owner token; core spawns an Open folder backend with that token as its `BISMUTH_OWNER_TOKEN`, so every window counts as the owner of its vault.

A crash or a force-quit skips that kill, so the sidecar watches the app itself. `lib.rs` passes the app's pid as `BISMUTH_APP_PID` (with `BISMUTH_APP_EXE`, the running executable, and `BISMUTH_ORT_DIR`, the embedding library's folder, both on every OS); the sidecar's entry (`core/src/server/cli.ts`) checks it every 5 seconds and exits once the app has exited. That check runs on the sidecar's JS thread, so the sidecar also starts a small `sh` watchdog (`startOwnerWatchdog` in `core/src/ownerWatch.ts`) that SIGKILLs it if it is still alive 20 seconds after the app exits, and ends as soon as the sidecar does. The embedding and reranker workers the sidecar starts exit when their stdin closes or when their parent changes (`watchParent`), so a worker never outlives the sidecar.

The sidecar signs with `app/src-tauri/Entitlements.plist`, which grants `allow-jit` (without it the compiled Bun runs about 6.5 times slower) and `disable-library-validation` (without it every terminal tab fails to load its PTY library).

A Finder-launched app has no shell environment, so `lib.rs` reads the saved vault from `config.json` in the app config directory (on macOS, `~/Library/Application Support/com.bismuth.app/`). A saved vault must exist as a directory; memory is always `<vault>/.daemon/memory`. `set_last_vault` rewrites `config.json` when you open another folder as a new brain.

The `beforeBuildCommand` runs `predmg:clean`, `prebundle:relay`, `build:bismuth-tools`, `build`, `build:core-sidecar`, `build:daemon-sidecar`, `build:notifier`, `build:service` and `build:vision` in order. `predmg:clean` detaches disk images that the bundler or a Bismuth installer left mounted (an image under `app/src-tauri/target`, or a `Bismuth_*.dmg`), never another volume, and deletes leftover `rw.*.dmg` files, so a rebuild repairs itself.

Three resources are staged next to the sidecar, and `lib.rs` passes their paths to it:

| Resource | Variable | What the sidecar does with it |
|---|---|---|
| `resources/relay` | `BISMUTH_RELAY_BUNDLE` | Terminal tabs load the relay shim and hooks from it; `bundle-relay.ts` stages `@bismuth/memory` and its runtime dependencies into its `node_modules` |
| `resources/bismuth-tools` | `BISMUTH_INSTALL_SRC` | `ensureBismuthInstalled` copies the CLI, MCP and `docs/` to `~/.bismuth`, links `bismuth` onto `PATH` and registers the MCP; skipped when the bundled hash in `~/.bismuth/.version` is unchanged |
| `resources/daemon` | `BISMUTH_DAEMON_BUNDLE` | `installDaemonFromBundle` places the daemon at `~/.bismuth/bin` (a link into the app, or a copy) and registers the launchd or systemd service |

A second `externalBin`, `bismuth-notify`, is the daemon's desktop-notification helper. `app/scripts/build-notifier.ts` compiles `app/src-tauri/notifier/main.swift` with `swiftc` into `binaries/bismuth-notify-<target-triple>`; off macOS it writes a stub that exits 1 (`app/scripts/stubHelper.ts`), because Tauri refuses to build while any `externalBin` is missing. `dev:app` builds each Swift helper when it is absent or its `main.swift` is newer than the binary. [Pages](../daemon/pages.md#desktop-notifications) covers how the daemon uses it.

`bismuth-service` registers the daemon's launchd agent as Bismuth's own background item. `app/scripts/build-service.ts` compiles `app/src-tauri/service/main.swift` the same way, and `bundle.macOS.files` places the agent's plist at `Contents/Library/LaunchAgents/com.bismuth.daemon.plist`. [Lifecycle](../daemon/lifecycle.md#app-agent) covers how the daemon registers it. A fourth, `bismuth-vision`, is the helper core runs to read handwriting and scans with Apple's Vision framework; `app/scripts/build-vision.ts` builds it, and off macOS it is a stub too.

The daemon is a standalone service, not a Tauri child, because it must outlive the app to keep firing crons. It updates with the app, so there is no separate daemon updater.

## How it works: first run

On a release build, `lib.rs` shows the first-run intro when the global `intro-seen` marker is missing or there is no usable saved vault. In that case it starts no backend and sets `window.__BISMUTH_FIRST_RUN__` (plus `window.__BISMUTH_HAS_VAULT__` when a vault is already saved). `app/src/index.tsx` then loads `intro/VaultIntro` instead of `App`; adding `?intro=1` to the URL forces the intro in dev.

The intro is a slideshow (`app/src/intro/introSlides.ts`) that ends with the **Enter your vault** button. Moving between slides runs an ASCII morph: `VaultIntro` snapshots the outgoing and incoming slide bodies into character grids (`intro/morph/snapshotSlide.ts`), pairs the characters (`morphPlan.ts`) and `MorphOverlay` paints them scrambling and flying to their new places for about a second (`morphFrame.ts`), while the wordmark and the `skip`, `back` and `next` buttons stay in place. Under reduced motion the slide changes with no morph. That button calls the Tauri command `choose_first_vault(theme, handoff?, convertFrom?, sample?)`, which opens a folder picker (or, given `convertFrom`, checks it is an absolute path to an existing folder after expanding a leading `~`, and uses `<convertFrom>-bismuth` instead; or, given `sample`, makes the sample vault in the picked folder when that is empty, else in `Bismuth sample vault` inside it, and refuses a folder that is a vault), creates the folder and its `.daemon/memory`, seeds the chosen theme into `.settings` only when the folder has neither `.settings` nor a vault-root `settings.yaml` (an existing vault keeps its own settings), writes `config.json`, writes `intro-seen` and relaunches. Cancelling the picker leaves the intro in place. Dev builds skip the relaunch and navigate in place.

The sample vault is made before the relaunch, by the bundled backend: `lib.rs` runs `bismuth-core --write-sample <folder> --theme <name>`, which writes the files and ends, with the reason as its last line on stderr when it cannot. `writeSampleVault` (`core/src/sampleVault/write.ts`) builds the vault aside and renames it into place, or fills a folder that is there and empty with its settings last, so a stop halfway leaves nothing the app takes for a vault. A folder that is a vault already is kept as it is, and one that holds other files is refused. The files are made from the day's date (`content.ts`), so its calendar, tasks and observing nights sit around today. `bismuth sample <folder>` makes the same vault anywhere ([CLI](../cli/reference.md)).

The intro's choices run after the vault opens, because the intro has no backend. `choose_first_vault` writes them (`handoff`, an object of the `localStorage` keys below) to `first-run.json` in the app config directory before relaunching, since `localStorage` reaches disk lazily; on the next launch `App` calls `take_first_run`, which returns and deletes that file, and copies its entries into `localStorage`. The power-up commands (`daemon-setup`, `bismuth-install`; only `bismuth-install` is selected by default) are stored under the `localStorage` key `bismuth-first-run-powerups`, the agent choice under `bismuth-first-run-agent`, the privacy slide's switches as a JSON array under `bismuth-first-run-privacy` (a `{path, value}` entry is written to `.settings` with `POST /set-setting` after `daemon.enabled`; the dream switch is a `{cron, value}` entry sent to `POST /daemon/cron/toggle`) and an Obsidian conversion as `{source, target}` JSON under `bismuth-first-run-convert-obsidian` (added by Rust from the resolved `convertFrom`); `App` reads and clears each once (`intro/firstRunHandoff.ts`). For a conversion, after the relaunch the handoff waits for the agent choice and the `bismuth-install` power-up to settle (the in-app chat reads its MCP servers from user scope, which that install registers), opens a chat tab with the conversion request and sends it once the chat's first manifest arrives (`sendChatWhenReady` in `chat/chatSessions.ts`). A slide with `requires` in the slide table shows only while that power-up is selected, the daemon's privacy switches are written only with `daemon` selected (the privacy key always carries `editor.findAsksAi`), the conversion key only with `cli + mcp`. Agent detection in the intro is the Tauri command `detect_agents`, which scans `PATH` and the usual install directories for executables.

The shortcut Cmd+Ctrl+Opt+Shift+R calls `reset_first_run`, which deletes the `intro-seen` marker and relaunches into the intro; with a saved vault, `finish_intro` then continues into it without re-picking.

## How it works: CORS

Core answers a request from `localhost`, `127.0.0.1` or `[::1]` on any port, or from the Tauri webview, with that origin in `Access-Control-Allow-Origin`, methods `GET,PUT,POST,OPTIONS`, and headers `Content-Type, X-Bismuth-Token, If-None-Match, Range`, so Vite on any port and the Tauri webview reach it with no proxy. It never answers with `*`, and an origin outside that list gets `403 forbidden origin`; see [Access](../api/http-reference.md#access).

Source: `package.json`, `app/package.json`, `app/scripts/dev.ts`, `app/scripts/devVault.ts`, `app/scripts/tauri.ts`, `app/scripts/signingIdentity.ts`, `app/scripts/build-core-sidecar.ts`, `app/scripts/build-daemon-sidecar.ts`, `app/scripts/build-notifier.ts`, `app/scripts/build-service.ts`, `app/scripts/build-vision.ts`, `app/scripts/stubHelper.ts`, `app/scripts/bundle-relay.ts`, `app/scripts/buildUtils.ts`, `app/scripts/bunVersion.ts`, `app/scripts/postbuild-clean.ts`, `app/vite.config.ts`, `app/src-tauri/tauri.conf.json`, `app/src-tauri/Entitlements.plist`, `app/src-tauri/src/lib.rs`, `app/src/index.tsx`, `app/src/api.ts`, `app/src/intro/introSlides.ts`, `app/src/intro/VaultIntro.tsx`, `app/src/intro/MorphOverlay.tsx`, `app/src/intro/morph/snapshotSlide.ts`, `app/src/intro/morph/morphPlan.ts`, `app/src/intro/morph/morphFrame.ts`, `app/src/intro/firstRunHandoff.ts`, `app/src/intro/introEnterVault.ts`, `app/src/intro/introSample.ts`, `core/src/sampleVault/write.ts`, `core/src/sampleVault/content.ts`, `app/src/chat/chatSessions.ts`, `app/src/storageKeys.ts`, `core/src/server.ts`, `core/src/server/cli.ts`, `core/src/ownerWatch.ts`, `core/src/embedWorker.ts`, `core/src/routes/context.ts`, `core/src/bismuthInstall.ts`, `core/src/daemonInstall.ts`, `cli/src/commands/install.ts`
