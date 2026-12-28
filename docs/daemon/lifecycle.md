# Daemon service and lifecycle

The daemon is a single long-lived process that a launchd agent (macOS) or systemd user unit (Linux) starts at login and restarts if it exits. It starts a brain for each vault with `daemon.enabled` on, checks every minute for vaults that switched on or off, and shuts down cleanly on `SIGTERM`. This page is for anyone who needs to restart, stop or debug the service; [Set up the daemon](setup.md) covers first use.

```bash
bismuth daemon status --pretty    # is it running, which device, who owns it
bismuth daemon restart            # bounce the service in place
bismuth daemon stop               # unload it until the next app launch
bismuth daemon setup              # (re)register the service
```

## Restart, stop or repair the service

- `bismuth daemon restart` restarts the running service without rewriting its definition: `launchctl kickstart -k` on macOS, `systemctl --user restart` on Linux. It reports `ok` only once a new daemon process is alive, and fails with launchd's state and last exit code otherwise. It needs the service to be loaded; when launchd holds no job, it fails and names `bismuth daemon setup`.
- `bismuth daemon stop` runs `launchctl unload` on the plist, or `launchctl bootout gui/<uid>/com.bismuth.daemon` for the app's own agent, on macOS, or `systemctl --user stop` plus `disable` on Linux. The service stays stopped until something registers it again. The bundled app does that at every launch.
- `bismuth daemon setup` and `bismuth daemon update` both run the idempotent installer. They report `ok` only when a daemon is running afterwards, and otherwise exit `1` with launchd's or systemd's state. `daemon install` only prints the install status.

`stop` and `restart` print `{ "ok": true }` or `{ "ok": false, "error": "…" }` and exit non-zero on failure. On Linux, `stop` reports `ok` only when both `stop` and `disable` succeed; `setup` and `update` print `{ "ok", "binPath" }` plus `error` on failure. The full flags are in the [CLI reference](../cli/reference.md#daemon).

## How the daemon shows up in macOS

An app installed in `/Applications` or `~/Applications` and signed with an Apple Team ID registers the daemon as its own background item, so macOS shows it as **Bismuth**, with the app's icon, in System Settings → General → Login Items & Extensions and in the "Background Items Added" notice. Turning Bismuth off there stops the daemon, and the app leaves it off at every launch until you turn it back on. Any other macOS install (a self-signed or ad-hoc build, a copied daemon, a build outside `/Applications`, a daemon set up with [`BISMUTH_HOME`](../overview/storage.md#what-do-install-and-uninstall-do-with-bismuth_home-set) naming another folder) uses a plist in `~/Library/LaunchAgents`, which macOS lists as `bismuth-daemon`.

Logging in starts the daemon and never opens the Bismuth window. To open the window at login too, set [`app.openAtLogin`](../settings/reference.md#app) to `true`; the app then adds itself as a second login item, also listed as Bismuth.

## Where the service files and logs are

| Item | macOS (launchd) | Linux (systemd) |
|---|---|---|
| Service id | `com.bismuth.daemon` | `bismuth-daemon` |
| Definition | `Bismuth.app/Contents/Library/LaunchAgents/com.bismuth.daemon.plist` for an installed app signed with a Team ID, else `~/Library/LaunchAgents/com.bismuth.daemon.plist` | `~/.config/systemd/user/bismuth-daemon.service` |
| Restart policy | `RunAtLoad` and `KeepAlive` | `Restart=always`, `RestartSec=5` |
| Output | `~/.bismuth/daemon/logs/bismuth-daemon.stdout.log` and `.stderr.log` | the same files |

Every line the daemon prints to those files opens with its ISO-8601 UTC time, and a cron or process line names its vault: `[cron:<daemon name>] "<cron>" finished failed in 6s — <reason>`. Each run of the installer adds one line in the same form with what it did: `[<time>] [install] ok [daemon] app agent already current and running — leaving it alone (com.bismuth.daemon)`, or `[install] failed` followed by the installer's output and error. Warnings that the runtime prints on its own, without going through the daemon's console, carry no time.

The binary is `~/.bismuth/bin/bismuth-daemon` (override: `BISMUTH_DAEMON_BIN`); the app's own agent runs the same file from inside the bundle. The service's `PATH` is the launch `PATH` with `/usr/local/bin`, `/opt/homebrew/bin`, `~/.bismuth/bin`, `~/.bun/bin` and `~/.local/bin` appended, so crons find the `bismuth` command even though launchd starts the service with a minimal `PATH`. Every session the daemon starts gets the same widened `PATH`. A service set up with `BISMUTH_HOME` naming another folder carries that variable, so its daemon keeps its state in that folder. There is one service per machine: opening the app without `BISMUTH_HOME` takes it back for `~/.bismuth`.

## Daemon timing

| Interval | Value | What it paces |
|---|---|---|
| Scheduler tick | 60 s | Cron schedules, catch-up, the vault reconcile loop |
| Trigger poll | 5 s | "Run now" files for crons, processes and inbox pages |
| Shutdown wait | 10 s | How long running cron jobs may finish before they are aborted |
| Default cron timeout | 300 s | A cron's `timeout` when it sets none |
| Process restart backoff cap | 60 s | Longest wait before a crashed process restarts |
| Activity log retention | 30 days | Daily activity files kept per vault |

## How it works

### Install

On every launch the bundled app runs `installDaemonFromBundle()` (`core/src/daemonInstall.ts`). It does nothing in a dev build, because there is no `BISMUTH_DAEMON_BUNDLE`. Otherwise it:

1. Compares the staged binary's size and modification time to the marker `~/.bismuth/.daemon-installed`, and places the binary only when they differ or the placement is wrong. On macOS, for an app in `/Applications` or `~/Applications`, `~/.bismuth/bin/bismuth-daemon` is a symlink to the staged binary inside the app bundle, so macOS privacy prompts and grants belong to Bismuth (`linksDaemon`); from anywhere else, and on Linux, it is a copy. Placing it deletes the daemon's `daemon.bin-sig`, so the next step restarts the daemon onto what was placed. Either is built at a temp name and renamed over the old one, because a direct write to a running binary fails with `ETXTBSY` on Linux; the old process keeps its inode until the next restart.
2. Runs `<bin> --ensure-installed` as an asynchronous child with a 60 s limit, killed when it runs past it. Core keeps answering requests and signals while it runs, since a reload waits on `launchctl` to stop the running daemon.

`--ensure-installed` registers the app's own agent when the daemon binary resolves into an app bundle that carries `Contents/MacOS/bismuth-service` and the bundled plist, and that bundle is signed with a Team ID (`codesign -dv` prints a `TeamIdentifier`), unless `BISMUTH_HOME` moved the machine folder (`movedHome`), which the bundled plist cannot name; see [App agent](#app-agent). Otherwise it renders the service definition and chooses an action. With no definition on disk it installs and loads one. With a changed definition it reloads. With an identical definition it reloads only if the daemon is not running, or if `~/.bismuth/bin/bismuth-daemon` differs from the binary the running daemon started from (its size and modification time, which the daemon writes to `daemon.bin-sig` at boot; a missing file counts as different). A healthy, current service is left alone, so opening the app never interrupts a running cron, and an update still restarts the daemon onto the new code. After any action it waits up to 20 s for `daemon.pid` to name a live process other than the one it replaced (`waitForDaemon`), and exits `1` with `launchctl print`'s state and last exit code when none appears: launchd accepts a job it cannot start, so only a live process proves the service works. `<bin> --status` prints `{ "installed", "running", "label" }`, where `running` means the pid in `daemon.pid` is alive; core reads it the same way, asynchronously with a 5 s limit. Every install function is best-effort and never throws, so a failed install cannot block the app.

### App agent

The bundled agent needs a Team ID signature. For an app without one, macOS ignores the plist's `AssociatedBundleIdentifiers`, launchd cannot resolve the relative `BundleProgram` (`Invalid path`), and every start exits 78 (`EX_CONFIG`) while `SMAppService` still reports `enabled`. So `--ensure-installed` on a self-signed or ad-hoc build unregisters any bundled agent and boots out its job, but only while no written plist exists (once it does, the label is the written plist's job and `SMAppService` reports `enabled` for it), then writes the plist (`canUseAppAgent`, `dropAppAgent`). A bundled agent the user turned off in Login Items stays off, and nothing is installed in its place.

The bundled plist (`app/src-tauri/launchd/com.bismuth.daemon.plist`, placed by `bundle.macOS.files` in `tauri.conf.json`) names the daemon by `BundleProgram`, lists `com.bismuth.app` in `AssociatedBundleIdentifiers`, and sets `BISMUTH_DAEMON_AGENT=app`. `bismuth-service`, a Swift `externalBin` (`app/src-tauri/service/main.swift`), registers it with `SMAppService.agent`. A process in `Contents/MacOS` resolves its main bundle to the app, so macOS files the agent under the app. The helper's embedded `Info.plist` carries the app's bundle id, as `bismuth-notify`'s does. It prints the agent's status as `enabled`, `not-registered`, `requires-approval` (turned off in Login Items) or `not-found`.

`ensureAppAgent` in `daemon/src/daemon/index.ts` picks one action with `planAppAgent` (`daemon/src/lib/appAgent.ts`):

| State | Action |
|---|---|
| `~/Library/LaunchAgents/com.bismuth.daemon.plist` exists | `launchctl unload` it, delete it, register the agent; put it back when no daemon comes up |
| status `requires-approval` | nothing; the user's choice stands |
| status anything but `enabled` | register |
| `enabled`, but `launchctl print gui/<uid>/com.bismuth.daemon` finds no job | unregister, then register |
| `enabled`, the daemon is down, its binary changed, or its `PATH` changed | `launchctl kickstart -k gui/<uid>/com.bismuth.daemon` |
| `enabled` and current | nothing |

A failed move from the written plist to the agent puts the plist back, so the machine keeps its daemon. Before it unloads the plist, `ensureAppAgent` writes the installed build's signature to `~/.bismuth/daemon/daemon.agent-trial`. When the agent's daemon runs, the file is deleted. When registering fails, or no daemon comes up within 10 s, `restoreWrittenPlist` unregisters the agent, writes and loads the plist again, and prints `app agent did not start (<reason>) — put the written plist back`. The file then stays, and while it names the installed build the plist keeps running the daemon (`keepsWrittenPlist`): another try would stop the running daemon at every app launch. A new build is tried again. An install killed halfway leaves the file too, so the next one can still put the plist back. An agent turned off in Login Items is not a failed move: the plist is not put back.

A bundled plist is static, so the per-machine parts a written plist carries are applied by the daemon. `--ensure-installed` writes the widened `PATH` to `~/.bismuth/daemon/daemon.path`. A daemon started with `BISMUTH_DAEMON_AGENT=app` runs `adoptAgentEnv` first: it changes to the machine directory, takes that `PATH`, and reopens file descriptors 1 and 2 onto the two log files, so its children's output lands there too.

`bismuth-service <register|unregister|status> app` acts on `SMAppService.mainApp`, Bismuth.app itself, instead of the agent. Core's `syncOpenAtLogin` (`core/src/openAtLogin.ts`) runs it at boot and after every `.settings` reload: it reads the app's status, then registers when `app.openAtLogin` is on and the app is not registered, unregisters when the key is off and the app is registered (`enabled` or `requires-approval`), and otherwise does nothing. Only the bundled `bismuth-core` sidecar with `BISMUTH_APP_PATH` set runs it, so a test or a terminal that inherited the app's environment never changes the user's login items.

`BISMUTH_DAEMON_LABEL` replaces the service id `com.bismuth.daemon` for the daemon binary, so a probe of a built app can run its own service beside the installed one.

### Removal with the app

A daemon linked into Bismuth.app removes its own service when the app is deleted (`appRemovalWatcher`, `daemon/src/lib/appRemoval.ts`). On each reconcile tick it checks that its executable path inside the bundle still exists; after two consecutive misses it deletes the `~/.bismuth/bin/bismuth-daemon` link (only while the link still points at it), deletes the launchd plist and runs `launchctl remove com.bismuth.daemon`, which ends the process through the normal shutdown. Self-update leaves the path missing for seconds, inside one tick, so it never triggers this. Nothing else under `~/.bismuth` is removed. A copied daemon, and every daemon on Linux, has no bundle to watch.

### Boot order

`main()` in `daemon/src/daemon/index.ts` runs these steps in order; each depends on the one before.

1. Create the machine directory and its `logs/` folder.
2. Write `daemon.pid` and `daemon.bin-sig`.
3. Heartbeat this device into `devices.json`, so it can be chosen as owner.
4. Log whether this device is the owner. A device that is not the owner idles: it heartbeats and supervises processes but runs no sessions.
5. Tidy the Codex homes of every registered vault (`daemon/src/lib/codexHomes.ts`; [what it deletes](storage.md#codex-homes-codexid)).
6. Start a brain for each enabled vault (`startVault` with `boot: true`). [A vault that cannot start](#a-vault-that-cannot-start) does not stop the others.
7. Start the cron scheduler, which re-reads the enabled vaults every tick.
8. Start the reconcile loop, one pass per scheduler tick.
9. Bind `SIGTERM` and `SIGINT` to shutdown.

An unhandled error in `main()` logs `Fatal error: …` and exits 1, and the service manager restarts the process. After boot, an unhandled rejection is logged and does not exit, and a throwing scheduler or reconcile tick is logged and the next tick still runs (`safeTick`).

### Start and pause a vault's brain

`startVault` brings one vault online:

1. Put back the [definitions a cut-off run changed](crons-and-processes.md#what-a-cron-session-cannot-change) (`restoreInterrupted`). Create the vault's `.daemon` directories and run `reconcileSeeds` ([seeding](crons-and-processes.md#seeded-crons-and-files)).
2. Delete activity logs and [run records](run-changes.md#records) older than 30 days and old `.replaced-` copies of definitions, on the first start close the runs the previous daemon died in (`closeInterruptedRuns`) and [recover stuck pages and buttons](pages.md#when-a-page-is-stuck-on-working).
3. On the first start, kill processes left behind by a previous daemon instance (`reapOrphans`).
4. Start the vault's enabled background processes and its trigger watcher.
5. Start the vault's single recursive file watcher, which feeds file-change crons and the crons with `reactTo`.
6. At boot, re-fire crons that were running when the previous daemon died; on a later first start, only clear their entries, and the schedule decides what is due (`recoverInterruptedCrons`).
7. Log `brain-started` to the vault's activity log.

Reaping and recovery run once per vault in each daemon process: at boot, or, for a vault that is off at boot, the first time it is turned on. The scheduler may already be ticking then, so recovery touches only runs, pages, buttons and `.running.json` entries from before the daemon booted, and leaves any job a run of this process holds.

`stopVault` stops the vault's trigger loop, processes and file watcher. It never deletes files, so disabling a vault pauses it.

### A vault that cannot start

A vault whose start fails leaves the other vaults running, and the daemon goes on to its cron scheduler and reconcile loop.
`tryStartVault` logs `Could not start the brain for <name> (<path>): <error>`, then runs `stopVault`, so nothing that start had begun keeps running.
The [reconcile loop](#the-reconcile-loop) tries the whole start again on each pass. A retry logs the failure only when the error changes (by its error code, where it has one), and logs `Vault brain started` once the start succeeds.

### The reconcile loop

Once per scheduler tick, `reconcileVaults` compares the vault registry against the set of live brains. A vault with `daemon.enabled` true and no brain starts one with `boot: false`. A vault with the key false and a brain stops it. A live brain whose vault left the registry entirely is also stopped, so its processes do not leak. Crons are not part of this loop: the scheduler re-reads the enabled vaults itself on every tick.

### Shutdown

On `SIGTERM` or `SIGINT` the daemon:

1. Stops the reconcile loop and the cron scheduler.
2. Stops every vault's trigger loops and file watchers.
3. Waits up to 10 seconds for running cron jobs, then aborts any that remain.
4. Stops every managed process: `SIGTERM` to its process group, then `SIGKILL` after 3 seconds.
5. Removes `daemon.pid` and exits 0.

A crash or `SIGKILL` leaves `daemon.pid` behind. Liveness checks therefore send signal 0 to the recorded pid instead of trusting the file's presence.

### Detecting the daemon from the app

Core reads `~/.bismuth/daemon/daemon.pid` and signals the pid (`isDaemonAlive` in `core/src/daemonState.ts`) to fill `running` in `GET /daemon/status` and the snapshot. The status bar, the crons and services pages and `bismuth daemon status` use that. See [the overview](overview.md#how-the-app-reads-the-daemon).

Source: `daemon/src/daemon/index.ts`, `daemon/src/lib/{appAgent,config,platform,safeTick,stampConsole}.ts`, `core/src/{daemonInstall,daemonState,serviceUnit,openAtLogin}.ts`, `cli/src/commands/daemon.ts`, `app/src-tauri/service/main.swift`, `app/src-tauri/launchd/com.bismuth.daemon.plist`
