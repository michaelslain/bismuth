# Self-update

Bismuth updates itself in place from a banner. A download from [GitHub Releases](https://github.com/michaelslain/bismuth/releases) fetches the newest signed release, checks it and swaps it in; a build from source pulls the latest source, rebuilds the app and swaps that in. This page is for anyone running either; an app run from `bun run dev:browser` has no updater. First installs are in [Install and run](install.md).

```text
Bismuth 0.2.0 is available                           [ update ]  [x]
Bismuth update available — 3 commits behind          [ update ]  [x]
```

The first line is a downloaded copy, the second a build from source. Everything below applies to both unless a heading says otherwise.

## Update the app

The app checks for updates at launch and every 5 minutes after that. A downloaded copy installs an update by itself, as [Automatic updates](#automatic-updates) says. To update by hand:

1. Click **update** in the banner at the top of the window, or run **Update Bismuth…** from the command palette.
2. Wait while the banner reads **Downloading… 42%** and then **Installing…** (a downloaded copy; the percent appears once the size is known), or **Pulling…** and then **Building… (a few min)** (a build from source, where the app stays usable throughout the several-minute build).
3. The app quits when the update is ready, and a helper relaunches the new copy as **Relaunching…** shows. Your tabs and vault are unchanged. If an edit cannot be saved, the app stays open and says so; quit again to update without that edit, or fix it and update again.

Dismiss the banner with the **x** button; it comes back on the next launch. The palette command answers with a toast: `Bismuth is up to date` when nothing is pending, and the reason when it cannot check ([status messages](status-messages.md#updates) lists the wording; the section on a missing banner lists the causes).

The banner, the progress toast and the palette show one update, whichever of them started it. A running update shows in the banner even after you dismissed it, and in a progress toast at the top of the window. Closing that toast with its **x** hides it until you run **Update Bismuth…** again, which brings it back instead of starting a second update. An update started from the CLI (`bismuth update apply`) appears in both within one status check.

A downloaded copy reuses its last answer from GitHub for 30 minutes, so a new release can take that long to show in the banner. **Update Bismuth…** and `bismuth update status` always ask again.

## Cancel an update

Click **cancel** in the banner or in the progress toast, or run **Cancel Bismuth update** from the command palette. Both controls then read **cancelling…** until the update stops, and a toast says `Update cancelled`; the banner goes back to **update**.

```text
Bismuth 0.2.0 is available                           Downloading… 42%  [ cancel ]
Bismuth update available — 3 commits behind          Building… (a few min)  [ cancel ]
```

A downloaded copy cancels only while it downloads: nothing has been installed, and the half-downloaded file is deleted. From **Installing…** on, **cancel** is disabled and `bismuth update cancel` answers with the run unchanged, because the app is being swapped.

A build from source cancels while it installs dependencies or builds: that stops at once. A `git pull` or reset in progress is allowed to finish first, because a pull cut off halfway leaves the clone with uncommitted changes and every later update refuses a dirty clone. The installed app is untouched. The clone may already hold the pulled commits, so the next update skips straight to the build. An update that has reached **Relaunching…** has already started its helper and cannot be cancelled.

Cancelling an automatic update, its relaunch countdown included, stops automatic updating for the rest of the session. From the CLI, `bismuth update cancel` does the same and prints the final progress.

## Update a downloaded copy

A downloaded copy compares its own version with the newest published release. Only a published release counts: a draft is not offered, and with no release published there is no banner. An update runs these steps in order, and stops at the first that fails:

1. **Check.** The app reads the release's `latest.json` from GitHub and looks for the entry for your OS and CPU: macOS on Apple silicon or Intel, Linux x64, Windows x64. A release with no entry for your machine offers nothing.
2. **Download.** The app downloads the update file only from a GitHub release address, into a private temporary folder. A download is refused above 1 GiB, and one that gets no data for a minute fails.
3. **Verify.** The file's signature must match Bismuth's own public key, which is built into the app, and the file name the signature carries must be the one expected for that version and platform. A file that fails either check is deleted and nothing is installed.
4. **Swap.** The app starts a helper, quits, and the helper replaces the app as the table says.

| OS | Update file | How the swap works |
|---|---|---|
| macOS | `Bismuth_<version>_macos_arm64.app.tar.gz` (Intel: `macos_intel`) | The app unpacks it, requires exactly one `Bismuth.app` of the announced version with a valid code signature, copies it beside the installed app and renames it into place. The old app comes back and reopens if the swap fails. |
| Linux | `Bismuth_<version>_linux_x64.AppImage` | The new AppImage replaces the running AppImage file and starts. The old file is kept until the new one has run for a few seconds; if the new one exits sooner, the old one is put back and started. |
| Windows | `Bismuth_<version>_windows_x64_setup.exe` | The helper waits for Bismuth to exit, then runs the setup without a wizard (per-user install); the setup reopens Bismuth, and if it fails the helper reopens the old one. |

The builds carry no Apple or Microsoft signature, so a first open warns on macOS and Windows; [Install and run](install.md) covers that. The key above is Bismuth's own, and it is the only thing an update is checked against.

## Update a copy that cannot replace itself

Some copies cannot swap themselves. The banner keeps its message, and **update** becomes **download**, which opens the [release page](https://github.com/michaelslain/bismuth/releases/latest) in your browser. **Update Bismuth…** answers `Bismuth <version> is available, but this copy can't update itself` with a **download** action, `bismuth update apply` ends in an error phase reading `this copy can't update itself`, and automatic updating skips the copy.

| Copy | Why | What to do |
|---|---|---|
| Installed from the `.deb` | The package manager owns the files | Download the new `.deb` and install it |
| Run from the mounted dmg, or from the randomised folder macOS gives a quarantined app | The app's folder is read-only or temporary | Drag Bismuth to `/Applications` and open it from there |
| Any copy whose folder you cannot write, such as another user's install or an AppImage in a root-owned folder | Nothing can be replaced there | Move it to a folder you own, or install the new version by hand |

## Automatic updates

A downloaded copy installs an update by itself. It downloads and checks the update in the background, then the banner and the progress toast count down before the app quits to relaunch:

```text
Bismuth 0.2.0 is available                           Relaunching in 7s  [ cancel ]
```

Click **cancel** during the countdown to stay on the version you have; the update waits for the next launch, or for **update** in the banner. A build from source does not update by itself unless you turn it on, because its update pulls and rebuilds your clone.

`update.autoUpdate` in the vault's `.settings` decides for either kind of copy. Set it to `false` to update only from the banner, or to `true` to have a build from source update by itself:

```yaml
update:
  autoUpdate: false
```

| Key | Type | Default | Effect |
|---|---|---|---|
| `update.autoUpdate` | boolean | on for a downloaded copy, off for a build from source | Apply an available update by itself, then relaunch after a 10-second countdown that **cancel** stops |

An automatic update waits while an agent session is open in an app terminal or a chat is answering, because the relaunch closes app terminals and cuts a reply short. It does not start while either is busy, and once started, its countdown holds at `Waiting for agents` and starts over when both are idle. Quit the agent or click **cancel**; **update** in the banner applies an update at once.

The countdown runs only while a window that shows the update is in view. With that window hidden or covered, the update downloads and then waits, and the ten seconds start when you look at it again. Another window on the same vault shows the update within five minutes of coming into view.

Automatic updating runs at most once per session. An automatic update shows the same banner progress and cancellable toast as a clicked one, but an ordinary failure leaves no toast. If an attempt ends in an error, a later check tries again, except for a diverged clone, which waits for your click on the reset toast, and a cancelled update, which waits for the next launch. A copy that cannot replace itself never updates by itself.

## Update a clone that has diverged from origin/main

An update stops when the clone and `origin/main` each have commits the other lacks, because a fast-forward is impossible. That happens after upstream history is rewritten, or when the clone holds commits that were never pushed. The toast reads:

```text
Update failed: the Bismuth clone has 4312 commits origin/main lacks — reset saves them on a backup branch and moves to origin/main   [reset]
```

Click **reset** to continue. The update saves the clone's current HEAD as a branch named `backup/pre-update-<UTC time>` (for example `backup/pre-update-20261013T184405Z`), runs `git reset --hard origin/main`, and builds as usual; the progress toast names the backup branch. Your commits stay on that branch, so `git log backup/pre-update-<time>` shows them and `git cherry-pick` brings any back. Uncommitted changes are never touched: an update refuses a dirty clone before it gets this far.

Nothing resets without the click. Automatic updating stops at the same toast and does not retry for the rest of the session. An agent cannot start, reset or cancel an update; only the app's owner can.

## Switch a build from source to releases

A build from source can turn into a downloaded copy, so it updates from GitHub Releases from then on instead of pulling and rebuilding the clone. Run **Switch to release updates…** from the command palette, or `bismuth update switch` in a terminal. The app downloads the newest release, checks it like any release update, and relaunches into it:

```text
Switching Bismuth to release updates…           Downloading… 42%  [ cancel ]
```

Your vault, its `.settings` and the machine folder `~/.bismuth` stay as they are, because the release is the same app in the same place. The clone stays too; nothing updates it any more, and you can delete it or keep developing in it. On macOS the release is signed differently from your own build, so macOS asks again for Files and Folders access the first time the release needs it.

The switch runs only when the release already holds everything your build has, so it never moves you back. It fetches the release's `v<version>` tag into the clone and checks that the commit your build came from is part of it, or that its changes are, as with a branch that landed as one squashed commit. When it is not, the switch stops and nothing changes:

| Message | Meaning | Fix |
|---|---|---|
| `Bismuth <version> lacks <n> commits this build has — switch after the next release` | Your build is newer than the newest release | Wait for the next release, then run the switch again |
| `couldn't check that Bismuth <version> holds this build — the clone at <path> must be readable and reach origin` | The clone is missing or unreadable, git is offline, or the tag does not exist | Restore the clone or go online, then retry |
| `no release has been published yet` | GitHub has no published release | Wait for one |
| `Bismuth <version> has no download for this machine` | The newest release has no file for your OS and CPU | Keep updating from source |
| `this copy already updates from releases` | The copy is already a downloaded copy | None |
| `self-update unavailable (not a bundled source build)` | A dev run, or a build without origin information | Install with `bun run build:app` first |

The switch is the owner's: an agent cannot start it, from the palette's app control, through the CLI or through the route. Cancel it like any update while it downloads.

## Why does the banner not appear?

The banner appears only when an update is available. These states hide it, and the palette command reports them in a toast:

| Toast text | Cause | Fix |
|---|---|---|
| `Bismuth is up to date` | A build from source matches `origin/main`; or a downloaded copy is on the newest release, no release is published yet, or the newest release has no update file for your OS and CPU | None |
| `Couldn't reach GitHub to check for updates` | A downloaded copy could not read the release list: it is offline, GitHub did not answer, or the answer was unreadable | Retry; the app asks again every 5 minutes |
| `Couldn't reach the update source to check for updates` | A build from source could not fetch `origin/main`: it is offline, or the remote did not answer or refused | Go online, or run `git fetch origin main` in the clone to see why; then retry |
| `This build can't self-update (not built from source)` | A dev run, or a build without origin information | Install with `bun run build:app` |
| `Can't read the update source — grant Bismuth Files & Folders access in System Settings` | macOS blocks the app from the clone, which is common under `~/Documents` | Grant Files and Folders access to Bismuth |
| `No upstream configured to update from` | The clone has no `origin/main` | Add the remote and fetch |
| `Update source unavailable — couldn't check for updates` | `git` is missing, the clone moved, or it is not a git repository | Restore the clone, or rebuild from a current one |

A build from source that cannot fetch compares with the last `origin/main` it fetched: the banner still shows an update that commit holds, and without one the check says it could not reach the source.

## What if an update fails?

A failed update leaves the installed app untouched and shows the reason in a toast reading `Update failed: <message>`. Messages for a build from source:

| Message | Meaning | Fix |
|---|---|---|
| `the Bismuth repo has uncommitted changes — won't overwrite` | The clone is dirty | Commit or stash the changes |
| `the Bismuth clone has <n> commits origin/main lacks — reset saves them…` | The clone and `origin/main` diverged | Click **reset** in the toast (see the section on a diverged clone) |
| `git pull failed` | The pull itself failed, for example offline or a broken remote | Read the log, then run `git pull --ff-only origin main` in the clone |
| `git branch failed` or `git reset failed` | The reset could not save the backup branch or move the clone | Read the log; the clone is unchanged when the branch step failed |
| `Bun <version> (<path>) is too old for Bismuth…` | The pulled source needs a newer Bun than the one at that path | Run `bun upgrade`, or `brew upgrade bun` if Homebrew installed it, then update again |
| `couldn't check the Bun version` | The version check itself did not run | Read the log |
| `bun install failed` | A pulled dependency did not resolve | Read the log, then run `bun install` in the clone |
| `build failed` | The Tauri build failed | Read the log |
| `node_modules holds old packages` | The build found old editor packages, and clearing and installing again left them there | Delete every `node_modules` folder in the clone, run `bun install`, then update again |

The `git … failed`, `couldn't check the Bun version`, `bun install failed` and `build failed` messages name the full log, `bismuth-update-build.log` in the system temp directory (under `/var/folders/` on macOS).

Messages for a downloaded copy:

| Message | Meaning | Fix |
|---|---|---|
| `this copy can't update itself` | The copy is a `.deb` install or sits in a folder it cannot replace | See the section on copies that cannot replace themselves |
| `couldn't reach GitHub to check for updates` | The check at the start of the update found no answer | Retry when online |
| `download failed (HTTP <n>)`, `download failed: <reason>`, `the download stalled (no data for a minute)` or `the download ended early` | The network or GitHub dropped the download | Retry |
| `the update is too large` | The file is above 1 GiB, which the app never downloads | Install from the release page by hand |
| `the update address is not one Bismuth downloads from` | The release list points outside GitHub's release downloads | Install from the release page by hand |
| `the update's signature did not verify, so nothing was installed` | The file is not signed with Bismuth's key, or arrived damaged | Retry; if it repeats, install from the release page by hand |
| `the update is not the file it announced` | The signature names a different version or platform than the one offered | Install from the release page by hand |
| `the update could not be unpacked`, `the update is not a single Bismuth.app`, `the update is not the version it announced` or `the update's code signature is not valid` | The macOS archive is not the expected app | Install from the release page by hand |
| `the installer could not be started` | Windows did not let the update helper run | Install from the release page by hand |
| `could not write the new AppImage: <reason>` | The folder of the running AppImage refused the new file, or the disk is full | Free the space or move the AppImage to a writable folder |

A downloaded copy keeps no update log. On macOS the helper that swaps the app writes `bismuth-update.log` in the system temp directory; if its swap fails, it restores your previous app and reopens it, so you are never left without one.

## What happens to the daemon and to permissions?

The daemon updates with the app (Windows runs without a daemon). The new app carries a new daemon binary, which the app copies into place on its next launch; there is no separate daemon update. After the install settles on launch, the app runs the [doctor](doctor.md)'s safe repairs and logs `bismuth doctor: fixed <n>, <d> waiting for consent`. Repairs that delete files wait for the **fix** button in the launch toast, or for `bismuth doctor --fix`. Set `BISMUTH_NO_BOOT_DOCTOR=1` to skip the launch pass.

Updates keep your macOS folder permissions only if you signed builds with a stable certificate; see [macOS folder permissions surviving updates](install.md#macos-folder-permissions-surviving-updates).

## How it works

The pipeline spans the build, the backend, the frontend and the Tauri shell. `build-origin.json` decides which of two pipelines a copy runs; the frontend and the one update state are the same for both.

```text
build time   build-bismuth-tools.ts writes build-origin.json
               source build  { repoRoot, sha, builtAt }
               release build { kind: "release", version, sha, builtAt }

run time     updateCheck.ts ──poll──> GET /update/status        (selfUpdate.ts)
                │                        └─ git fetch, then builtSha..origin/main
                ▼
             updateRun.ts  <── banner, palette, auto-update, reset, adopt
                │  ── start ──> POST /update/apply  (returns at once)
                                              diverged? stop, or with {reset: true}:
                                                git branch backup/pre-update-<t> + git reset --hard origin/main
                                              else git pull --ff-only
                                              Bun too old? stop, naming the version to get
                                              bun install --frozen-lockfile
                                              bun run tauri build --bundles app
                                              old packages? clear node_modules, install, build once more
                                              spawn the detached relauncher
                poll GET /update/progress: pulling, building, ready, cancelled
                (a release build, instead of git/bun/tauri: downloading, installing, ready, cancelled;
                 latest.json -> download -> minisign check -> per-OS helper, see "Release update")
                on cancel: POST /update/cancel ──> kill install/build, stop before the next step
                on ready: invoke the Tauri command quit_app
                                              ▼
             helper waits for the app pid, swaps the app, reopens it
```

### Build origin

`app/scripts/build-bismuth-tools.ts` runs inside `tauri build` and writes `build-origin.json` into the tools resource in one of two forms. A source build writes `repoRoot`, `sha` (the `git rev-parse HEAD` at build time, or an empty string) and `builtAt`. A build made with `BISMUTH_RELEASE_VERSION` set writes `{ "kind": "release", "version", "sha", "builtAt" }` and no `repoRoot`; the script fails before compiling when that version differs from the tree's own. `readBuildOrigin()` returns the source form and `readReleaseOrigin()` the release form, and `getUpdateStatus()`, `startUpdate()` and `cancelUpdate()` dispatch on whichever is present. `appBuild()` in `core/src/appBuild.ts` reads a release origin's `version` for the build stamp that errors and feedback carry. The source form's `repoRoot` is the main worktree, resolved from `git worktree list --porcelain`, not the checkout the build ran in; a build made inside a disposable `.claude/worktrees/*` checkout would otherwise point the updater at a folder that disappears. The sidecar receives the resource directory as `BISMUTH_INSTALL_SRC`, and `readBuildOrigin()` reads the file from it. No variable or no file means no updater.

### Status

`getUpdateStatus()` in `core/src/selfUpdate.ts` never throws. It returns:

```ts
interface UpdateStatus {
  available: boolean
  behind: number          // commits builtSha is behind origin/main
  localSha: string | null
  remoteSha: string | null
  builtSha: string | null // from build-origin.json
  dirty: boolean          // uncommitted changes in the clone
  reason?: string         // why unavailable
  release?: ReleaseStatus // present exactly when the build is a release build
}

interface ReleaseStatus {
  current: string         // this build's version
  latest: string | null   // newest published version, null when none or unreachable
  page: string            // https://github.com/michaelslain/bismuth/releases/latest
  manual?: 'package' | 'read-only' // this copy cannot replace itself
}
```

The steps are: read the origin (`reason: "not-a-source-build"` without it), probe the clone with `git rev-parse --is-inside-work-tree`, run `git fetch --quiet origin main` (20-second limit), resolve `origin/main` (`reason: "no-upstream"` on failure), then count `git rev-list --count <baseRev>..origin/main`. A failed fetch with a count of 0 gives `reason: "fetch-failed"`. A failed probe is classified by `classifyGitFailure()` into `git-not-found`, `access-denied`, `repo-missing` or `not-a-git-repo`.

A release build skips these git steps: `releaseStatus()` returns `behind: 0`, `available` true when `latest` is newer than `current` and the manifest has an entry for this platform (`manual` or not), and `reason: "offline"` when `latest.json` is unreachable or unreadable. A 404 (no release published) is `available: false`, `latest: null` and no reason. `GET /update/status?fresh=1` skips the manifest cache; `bismuth update status` always sends it.

`behind` counts from the sha the installed build was made from (`baseRev = builtSha || 'HEAD'`), not from the clone's current HEAD. The clone is often the one you commit from, so after a local commit and push its HEAD already equals `origin/main` while the installed app is still old; counting from HEAD would report no update. `HEAD` is the fallback when the built sha is missing from the clone.

### Apply

`startUpdate()` claims the slot synchronously (a second concurrent call returns the current state; `pulling`, `building`, `downloading` and `installing` all count as busy). With a release origin it hands over to `startReleaseUpdate()` (see "Release update"). Otherwise it validates the build and starts `runPipeline` without awaiting it, so `POST /update/apply` returns at once. Validation requires a build origin and `BISMUTH_APP_PATH`, an available update, and a clean clone. The pipeline first counts `git rev-list --count origin/main..HEAD` (ahead) and `HEAD..origin/main` (behind). When both are above zero the clone has diverged: without `resetToUpstream` the run ends in the error phase with `diverged: {ahead, behind}`, and with it the pipeline runs `git branch <backupBranchName()> HEAD` and `git reset --hard origin/main` (60 seconds each) in place of the pull, and every later progress state carries `backupBranch`. `POST /update/apply` passes `resetToUpstream` only for a body of `{reset: true}`. Then the pipeline runs these commands in order, each with a time limit:

1. `git pull --ff-only origin main` in the clone (120 seconds), skipped after a reset.
2. `bun app/scripts/bunVersion.ts` in the clone (60 seconds). It exits 1 with the message to show when that Bun is older than the pulled tree's `MIN_BUN`, and the run ends in the error phase with that message.
3. `bun install --frozen-lockfile` in the clone (300 seconds). A plain `bun install` could rewrite the committed `bun.lock` and leave the clone dirty, which would block the next update.
4. `bun run tauri build --bundles app` in `app/` (900 seconds). `--bundles app` skips the dmg, because only the `.app` is swapped and dmg packaging is the flakiest step. If a signing identity exists (see [install](install.md#macos-folder-permissions-surviving-updates)) it is passed as `APPLE_SIGNING_IDENTITY`.

The build refuses to make an app from old packages: `app/scripts/singleCopies.ts` fails it when an editor package is in the app twice or at a version other than the one in `bun.lock`, which an install over old links can leave behind while exiting 0. The pipeline knows that failure by the plugin's name (`OLD_PACKAGES`), deletes the clone's own `node_modules` folders with `clearInstalledPackages()` (a `node_modules` that is a link stays), and runs steps 3 and 4 once more. A second refusal ends in the error `node_modules holds old packages`, which says what to delete.

`bun` is found with `Bun.which` over `buildPath()`: `claudeLookupPath()` from `core/src/claudeWhich.ts` plus `~/.cargo/bin`. A Finder-launched sidecar inherits only the minimal launchd `PATH`, so git, bun and cargo would not resolve otherwise. `GET /update/progress` returns the in-memory `{ phase, message?, log?, diverged?, backupBranch?, cancelling? }`, where `phase` is `idle`, `pulling`, `building`, `downloading`, `installing`, `ready`, `error` or `cancelled`, `percent` is a whole 0 to 100 only while downloading with a known size, and `log` is the last 2000 characters of the failing step. Every command, with its full output and exit code, goes to `bismuth-update-build.log`, truncated at the start of each run.

### Release update

`core/src/releaseUpdate.ts` runs a release build's update and reports through a callback; `selfUpdate.ts` keeps the one state and the one active run. `startReleaseUpdate()` first refuses a copy that cannot replace itself (the error phase with `this copy can't update itself`, before anything is fetched), then checks the manifest fresh, and answers `idle` with `already up to date` when nothing is newer or `error` when GitHub is unreachable.

**Manifest.** `latest.json` is read from `https://github.com/michaelslain/bismuth/releases/latest/download/latest.json`, which GitHub serves only for the newest published, non-draft, non-prerelease release. The answer is cached for 30 minutes (an unreachable answer is not cached) and limited to 1 MiB. Its platform keys are `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64` and `windows-x86_64`; each entry holds the whole `.sig` text and the update file's URL. Versions are three numeric parts, and anything else is never newer. `BISMUTH_UPDATE_MANIFEST_URL` replaces the address for the CI update test only.

**Manual copies.** `manualReason()` decides from where the copy lives. On macOS it is `read-only` for no `BISMUTH_APP_PATH`, a path under `/Volumes/` or containing `/AppTranslocation/`, or an app folder the process cannot write. On Linux it is `package` unless `APPIMAGE` and `APPDIR` are set and `BISMUTH_APP_EXE` lies inside `APPDIR` (a variable inherited from some other AppImage does not count), and `read-only` when the AppImage's folder is not writable. Windows is never manual.

**Download and verify.** `runReleaseInstall()` accepts only an `https://github.com/michaelslain/bismuth/releases/download/` address, downloads into a fresh `mkdtemp` folder with mode `0600`, and reports whole percents from `content-length`. It fails above 1 GiB, on a 60-second stall, on a short body or on a bad status. `verifyMinisign()` in `core/src/minisign.ts` accepts only a signature by the public key compiled into `RELEASE_PUBLIC_KEY`: the same key id, a valid ed25519 signature over the file's BLAKE2b-512 digest, and a valid signature over the trusted comment. No environment variable replaces the key. `signedFileName()` then reads the `file:` name from the trusted comment, which must equal `Bismuth_<version>_` plus the platform's file name, so a genuine signature for another file cannot be replayed. Nothing outside the temp folder is written before both checks pass; the phase then becomes `installing`, and the run stops looking at its abort signal.

**Swap.** Each OS starts a detached helper and the run reports `ready`; the frontend then quits the app.

| OS | Steps |
|---|---|
| macOS | `/usr/bin/tar` unpacks into the temp folder; the result must be one `Bismuth.app` whose `build-origin.json` names the announced version and which passes `codesign --verify --deep --strict`. The same relauncher as a source build swaps it (below), with the temp folder as its cleanup directory. |
| Linux | The file is copied beside the running AppImage as `<appimage>.new-<pid>-<time>` and made executable; `linuxHelperScript()` waits up to 120 seconds for `BISMUTH_APP_PID` (an app still open then is left as it is, and the new file is deleted), copies the old file to `<appimage>.old-<pid>`, moves the new one over it and starts it with the old AppImage's `APPDIR`, `APPIMAGE` and mount-path variables removed. A new process that dies within 5 seconds is replaced by the old file, which is started instead, and so is the old file when the swap fails. |
| Windows | The file becomes `Bismuth_setup.exe` in the temp folder; `windowsHelperScript()` is a hidden PowerShell script that waits up to 120 seconds for the app and core pids (an app still open then is left as it is, and the temp folder is deleted), then runs the setup with `/P /R /UPDATE` (passive, relaunch, update mode; the NSIS bundle installs per user), opens the old app again when the setup fails, and deletes the temp folder. `windowsHelperLaunch()` starts it through PowerShell's `Start-Process` so it outlives core, and `ready` is reported once the script has written its `started` file; no file within 30 seconds is the error `the installer could not be started`, with the app still open. |

### Switch to releases

`POST /update/apply` with `{toRelease: true}` from the owner channel calls `startUpdate({ toRelease: true })`, which hands a source origin to `startSwitchToRelease()` in `core/src/selfUpdate.ts`; a release origin ends in the error `this copy already updates from releases`. The switch treats the build as release version `0.0.0`, so `checkRelease()` (fresh, uncached) offers any published release. Before downloading, `releaseHolds()` runs these git commands in the clone at `repoRoot`, in order: `git fetch --quiet origin +refs/tags/v<version>:refs/tags/v<version>` (30 seconds; `+` replaces a local tag of that name, and a failed fetch refuses), `git rev-parse --verify --quiet v<version>^{commit}`, and `git merge-base --is-ancestor <builtSha> v<version>`. Exit 0 lets the switch go on. On exit 1, `git merge-tree --write-tree v<version> <builtSha>` lets it go on when the merge is clean and its tree is the tag's own `git rev-parse v<version>^{tree}`, which is how a squash-merged branch's build passes; a merge-tree exit other than 0 or 1 (a git older than 2.38, or unrelated histories) is the can't-check error; otherwise it counts `git rev-list --count v<version>..<builtSha>` for the message; any other failure, or a build with no `sha`, is the can't-check error. It then runs `runReleaseInstall()` with the same download, verify and swap as a release update, so the macOS relauncher replaces the source-built app at `BISMUTH_APP_PATH` with the release. The palette command `switch-to-release` starts the shared run in `app/src/updateRun.ts` with `toRelease`, whose first phase is `downloading`; it sits in `UI_CONTROL_BLOCKLIST` beside `update-app`, and `bismuth update switch` refuses an agent's hand (`cliIsAgentHand()`) before it sends anything, since an agent's CLI can carry the owner token.

### Cancel

`startUpdate()` records the run in flight as an `AbortController` plus the promise that settles when it stops. `cancelUpdate()` aborts it, marks the state `cancelling: true` with the message `cancelling…`, waits for that promise and returns the final state; with no run, or once the phase is `ready`, it returns the state unchanged. `POST /update/cancel`, owner only like `POST /update/apply`, calls it and answers only after the run has stopped.

The pipeline passes the signal to `runProc()`, which kills the running `bun install` or `tauri build` on abort. Each step runs in its own process group and the whole group is killed, on a cancel or a time limit, because `bun run tauri build` runs the real build as a child that would otherwise keep running and hold the output pipes open. The git runner gets no signal, so a pull, branch or reset runs to completion. After every step the pipeline checks the signal before it reads the exit code, because a killed process exits non-zero and that exit is the cancel, not a failure. A stopped run ends in `{ phase: 'cancelled', message: 'update cancelled' }`, keeping `backupBranch` when a reset already ran, and the build log ends with a `cancelled` entry. A cancel during `startUpdate()`'s own status check ends the same way without starting the pipeline. A release run passes the signal to its download, which throws on abort and ends in `cancelled`; once the phase is `installing` or `ready`, `cancelUpdate()` returns the state unchanged.

### Relaunch notice

`POST /update/apply` takes `notice`, whole seconds of countdown capped at 60 by `noticeSeconds()`. `relaunchNotice()` in `core/src/updateNotice.ts` counts it down one second at a time at the last step a cancel can still stop, before the helper starts: a release run after the download passes its checks, with the phase still `downloading`, and the source pipeline after the build, with the phase still `building`. Each second sets `relaunchIn` on the progress, which `updatePhaseText()` and `updateReadoutText()` turn into `Relaunching in <n>s`. An abort during the countdown ends the run in `cancelled` with no helper started. The countdown cannot come after the helper starts, because the helper swaps the app after 120 seconds whether or not the app has quit.

### Waiting for idle work

`updateBusy()` in `core/src/updateBusy.ts` is true while the relay registry (`core/src/relay.ts`) holds an agent session open in an app terminal or a chat session in `core/src/chat/registry.ts` has a turn in flight. `GET /update/status` returns it as `busy`. `maybeAutoUpdate()` starts nothing while `busy` is set or `anyChatBusy()` (`app/src/chat/chatActivity.ts`) finds a chat in this window streaming a reply. `relaunchNotice()` asks `updateBusy()` before each second of the countdown: while it holds, the progress carries `waitingForIdle` (`Waiting for agents` in the banner) and the count starts over once the work is done.

It asks `windowSeen()` in `core/src/updateSeen.ts` the same way: a window in view polls `GET /update/progress?seen=1`, and with no such poll in the last five seconds the count goes back to its start.

### Relauncher

`spawnRelauncher()` writes a one-shot bash script from `macHelperScript()` to the temp directory and starts it with `nohup`, so it reparents to launchd and outlives the sidecar. Source and release builds share it. The script waits up to 120 seconds for `BISMUTH_APP_PID` to exit and changes nothing when it is still open then. Otherwise, when it is its turn, it copies the new `.app` with `/usr/bin/ditto` to a `.new-<n>` copy beside the installed app, moves the installed app to a `.bak-<n>` copy, renames the new copy into place and deletes the backup. A failed copy leaves the installed app alone, and a failed rename restores the backup; both then run `open` on the old app. On success it runs `open` on the app. It deletes itself and its cleanup directory on exit, and its output goes to `bismuth-update.log`.

One helper updates an installed app at a time, on every platform. An update can be started again, from any vault's window, while the helper of an earlier one still waits for the app to quit. Each helper writes its own token to the turn file as it starts (`updateTurnFile()` in `core/src/releaseUpdate.ts`: `~/.bismuth/update-<hash of the app's path>.turn`) and reads it back once the app has quit. A helper that finds another token there deletes what it downloaded and leaves the update to the helper that started last. A token that cannot be written, on a full disk, does not stop the helper.

### Frontend

`app/src/updateCheck.ts` holds the status signal. It retries the first check every 4 seconds for up to 60 tries while the sidecar is still starting, then re-checks every 5 minutes. Each successful check with no run in flight also reads `/update/progress` and adopts a run that is `pulling` or `building`, which is how a CLI-started run or one that outlived a webview reload reaches the window.

`createUpdateRun()` in `app/src/updateRun.ts` is the one run every surface shares; `updateCheck.ts` wires the real instance and exports `updateRun` (the signal), `applyUpdateAndRelaunch()`, `cancelUpdate()` and `showUpdateToast()`. A start while a run is in flight joins it and returns the same promise. The run posts `/update/apply`, polls `/update/progress` every 2 seconds, and on `ready` imports `@tauri-apps/api/core` and invokes `quit_app`; outside Tauri that call fails silently. It owns one persistent progress toast, worded by `updatePhaseText()`, that carries a **cancel** action while the phase is `pulling`, `building` or `downloading`; the first phase it shows comes from `firstPhase`, `downloading` when the status has a `release` and `pulling` otherwise. The banner's phase words come from `updateReadoutText()` and its message from `updateHeadline()`, which names the release version for a downloaded copy. A caller's own toast passed as `toastId` (the palette's `Checking for a Bismuth update…`) becomes that progress toast. A toast the person closed stays closed until `showToast()`.

The run ends in one outcome and shows its toast once: `Update cancelled`, `Bismuth is already up to date`, or the failure from `showUpdateFailureWith()` in `app/src/updateFailure.ts`. A `quiet` start (automatic updating) skips the up-to-date toast and every failure toast except a diverged clone's, and a loud start joining it makes it loud. The diverged failure's **reset** action starts the shared run with `{reset: true}`.

`GET /update/status` adds `auto`, from `autoUpdateOn()` in `core/src/autoUpdateSetting.ts`: the `update.autoUpdate` value written in the vault's `.settings` when it is a boolean, otherwise whether the copy is a release build. `maybeAutoUpdate()` runs after each successful check when `auto` is true, an update is available and `busy` is not set, starts the run with `notice: AUTO_UPDATE_NOTICE_SECONDS` (10), guarded by a once-per-session flag that resets after an ordinary error or an up-to-date result; a diverged clone or a cancel keeps the flag set. `app/src/UpdateBanner.tsx` renders from `updateRun`: it stays visible while a run is in flight, shows the phase readout, and swaps **update** and its dismiss for **cancel**. A release status with `release.manual` swaps **update** for **download**, which calls `openExternalUrl()` on `release.page`; `maybeAutoUpdate()` returns early for such a copy. The palette commands `update-app` and `cancel-update` call the same functions; `update-app` asks for a fresh status and, for a release build, lets `releaseCommandPlan()` choose between starting the update and saying why not.

### Tauri shell

When the bundled app spawns its sidecar, `app/src-tauri/src/lib.rs` sets the variables the updater depends on: `BISMUTH_INSTALL_SRC` (the tools resource, which holds `build-origin.json`), `BISMUTH_APP_PID` and `BISMUTH_APP_EXE` (the running executable) on every OS, `BISMUTH_ORT_DIR` (the staged `ort` resource folder) and, on macOS only, `BISMUTH_APP_PATH` (the running `.app`, found by walking up from the executable). An AppImage's own runtime sets `APPIMAGE` and `APPDIR`, which the sidecar inherits. The `quit_app` command calls `app.exit(0)`. In dev the sidecar is not spawned and none of these is set, so the status reports `not-a-source-build`. A source build's update needs `BISMUTH_APP_PATH`, so it runs on macOS only.

### Daemon install on launch

On every boot the sidecar calls `installDaemonFromBundle()` in `core/src/daemonInstall.ts` without awaiting it. With no `BISMUTH_DAEMON_BUNDLE` it does nothing. Otherwise it compares the bundled binary's `size:mtime` with the marker `~/.bismuth/.daemon-installed`; on a match it only re-ensures the service, and on a mismatch, or when `~/.bismuth/bin/bismuth-daemon` is not the expected placement, it places the binary there (a symlink into the bundle for a macOS app in `/Applications` or `~/Applications`, otherwise a copy) through a temp name and an atomic rename (a direct copy fails with `ETXTBSY` while the old service runs) rewrites the marker, and deletes `daemon.bin-sig` so `--ensure-installed` restarts the daemon onto it. `runSetup()` runs `<bin> --ensure-installed` as an asynchronous child (30 s limit, so core keeps serving and answers SIGTERM while it runs), which registers launchd `com.bismuth.daemon` or systemd `bismuth-daemon`. It never throws, so a failed daemon install cannot block the app. `POST /daemon/update` calls the same `runSetup()`.

Source: `core/src/selfUpdate.ts`, `core/src/releaseUpdate.ts`, `core/src/updateNotice.ts`, `core/src/autoUpdateSetting.ts`, `core/src/updateBusy.ts`, `core/src/updateSeen.ts`, `core/src/minisign.ts`, `core/src/appBuild.ts`, `core/src/claudeWhich.ts`, `core/src/daemonInstall.ts`, `core/src/server.ts`, `core/src/doctor/routes.ts`, `core/src/schema/settingsSchema.ts`, `app/src/updateCheck.ts`, `app/src/updateRun.ts`, `app/src/updateFailure.ts`, `app/src/UpdateBanner.tsx`, `app/src/chat/chatActivity.ts`, `core/src/routes/system.ts`, `cli/src/commands/update.ts`, `app/src/App.tsx`, `app/src/api.ts`, `app/src-tauri/src/lib.rs`, `app/scripts/build-bismuth-tools.ts`
