# Status messages

Bismuth tells you what it is doing through short-lived toasts (pop-ups centred over the pane area between the sidebar and the tab rail, the first one inside the top strip and any more stacked below it) and readouts in the status bar at the bottom of the window. This page lists the messages you can see, each led by its exact text, with what it means and what to do. For a symptom with no message, start from [troubleshooting](troubleshooting.md).

Messages that end in `: <reason>` carry the underlying error text in place of `<reason>`; include it in a bug report.

## The connection is lost

The status bar label `connection lost — polling` and the toast `Connection lost. Retrying...` mean the window cannot confirm that its local backend is reachable. The toast has a **Retry now** button. Both clear on their own when the connection returns.

What to do: usually nothing. Wait a few seconds, or click **Retry now** to force a reconnect. Files already on disk are not at risk; the worst case is a sidebar or graph that is briefly out of date, and an edit made while the label shows may not reach the backend until it clears.

If the label stays for more than a minute while the rest of the app still responds, the backend process has probably died. Quit and relaunch Bismuth.

The toast does not appear until the window has reached the backend once, so a normal launch never flashes it. The label can show for up to a second on a single stream error before the next check confirms the backend is fine.

## `doctor // 2 repairs need your ok: …`

Bismuth found leftovers from an older build that it will not delete without asking. The toast reads `doctor // <n> repairs need your ok: <title 1>, <title 2>`, and with more than two titles it ends `<title 1>, <title 2> +<n> more`. It shows once at launch and disappears after 20 seconds.

What to do: click **fix** to apply exactly the listed repairs; the toast becomes `doctor // fixed <k> of <n>`. To look first, run `bismuth doctor` in a terminal, where each line says what the repair removes. Ignoring the toast leaves things as they are, and the same findings appear at the next launch. The full list of findings is in [doctor](doctor.md).

No toast appears when nothing is pending or when the backend has no doctor (the in-process backend for mobile).

## `error // <message> // recorded, see bismuth errors`

The app window threw an error that nothing handled, or a promise rejected with no handler. The toast shows once per distinct error per launch, in the danger colour, for ten seconds. When the error could not reach the log (the in-process backend for mobile), it reads `error // <message>` alone.

What to do: whatever you were doing may not have finished; check it and retry. Run `bismuth errors --pretty` to read the full entry with its stack, and include it in a bug report. Details in [troubleshooting](troubleshooting.md#read-the-errors-the-app-hit).

## Updates

The banner at the top of the window and the toasts below carry the update wording; [self-update](self-update.md) explains what each step does. The banner reads `Bismuth <version> is available` for a downloaded copy and `Bismuth update available — <n> commits behind` for a build from source, then **update** (**download** for a copy that cannot update itself) and a dismiss **x**. While an update runs, its readout reads `Downloading… <n>%` (the percent once the size is known), `Installing…`, `Pulling…`, `Building… (a few min)`, `Cancelling…`, `Relaunching in <n>s` (an automatic update's countdown), `Waiting for agents` or `Relaunching…`, and **cancel** replaces **update**.

| Message | Meaning and action |
|---|---|
| `Checking for a Bismuth update…` | The **Update Bismuth…** command is asking the update service. Wait. |
| `Bismuth is up to date` | The command found nothing newer. |
| `Bismuth is already up to date` | An update run started and found nothing to install. |
| `Updating Bismuth to <version>…` | A downloaded copy is updating to that release. |
| `Updating Bismuth (<n> commits behind)…` | A build from source is updating. |
| `Pulling update…`, `Building update… (a few min)` | A build from source is pulling and rebuilding. |
| `Downloading update… <n>%`, `Installing update…` | A downloaded copy is fetching, checking and installing the release; the percent appears once the size is known. |
| `Waiting for agents` | An automatic update is ready and waits for an agent session open in an app terminal, or a chat reply, to finish before its countdown. **cancel** keeps the version you have. |
| `Relaunching in <n>s` | An automatic update is ready and the app quits to reopen itself when the count ends. **cancel** keeps the version you have. |
| `Relaunching…` | The update is ready and the app is quitting to reopen itself. |
| `Cancelling update…`, `Update cancelled` | A cancel was asked for, then took effect. |
| `Couldn't cancel the update: <reason>` | The cancel request failed; the update carries on. |
| `Update failed: <reason>` | The update failed. Retry; [self-update](self-update.md#what-if-an-update-fails) lists each failure reason. |
| `Bismuth <version> is available, but this copy can't update itself` | A copy installed from a `.deb`, or one in a folder it cannot replace. The **download** action opens the release page. |
| `Couldn't reach GitHub to check for updates` | A downloaded copy could not read the release list. Retry when online. |
| `Couldn't reach the update source to check for updates` | A build from source could not fetch `origin/main`. Retry when online. |
| `This build can't self-update (not built from source)` | The copy is a dev run or has no build information, so it has no updater. |
| `Can't read the update source — grant Bismuth Files & Folders access in System Settings` | macOS blocked access to the source folder. Grant the permission and retry. |
| `No upstream configured to update from` | The checkout has no `origin/main` to compare against. |
| `Update source unavailable — couldn't check for updates` | The update service could not run its check. Retry later. |
| `Couldn't reach the update service` | The backend did not answer the update check. See the connection message above. |
| `Re-registering the daemon service…` | The **Update daemon…** command is rewriting the launchd or systemd unit. |
| `Daemon service re-registered (it updates with the app)` | Done. The daemon binary ships inside the app, so there is no separate download. |
| `Daemon update failed: <reason>` | Re-registration failed. Run `bismuth doctor` and read the `daemon.*` findings. |

## Folders and windows

| Message | Meaning | What to do |
|---|---|---|
| `Couldn't open the folder picker: <reason>` | The operating system's folder dialog failed to open (desktop app). Cancelling the dialog is silent and shows nothing. | Retry. |
| `Open folder failed: <reason>` | You chose a folder, but no backend could start for it. | Check the folder exists and is readable, then retry; the prompt stays open. |
| `Folder server started, but the window couldn't open` | The folder's backend is running, but the OS refused a new window. | Retry; if it repeats, relaunch Bismuth. |
| `Couldn't open a new window` | The OS refused a new window for **New window**. | Relaunch Bismuth. |
| `Couldn't open window: <reason>` | Creating a window raised an error event. | Relaunch Bismuth. |
| `Copied path` | Clicking the status bar's location readout copied a path to the clipboard. | None. |
| `Couldn't copy path` | The clipboard write failed. | Click again, or read the path from the readout's tooltip. |

Opening a folder never switches the current window's vault. Each folder opens in its own window with its own backend.

## Notes, files and the sidebar

| Message | Meaning | What to do |
|---|---|---|
| `This note changed elsewhere while you were editing — your edits were kept, but check nearby content for an overwritten external change.` | Another program wrote the file while you typed; Bismuth merged both. | Read the lines around your edit. |
| `Deleted <name>` / `Deleted <n> items` | A delete finished. The toast has an **undo** button for 8 seconds. | Click **undo** to restore. |
| `Closed <tab>, not looked at for <n> days` / `Closed <n> tabs, not looked at for <n> days` | The [`layout.closeTabsAfterDays`](../settings/layout.md#close-old-tabs-by-themselves) setting closed tabs you had not looked at. | Click **undo** to bring them back, or press `Mod+Shift+T` later. |
| `Restored <name>` | An undo or restore finished. | None. |
| `undo failed: <reason>` | An undo could not complete. | Read the reason. |
| `Delete failed: <reason>`, `Create failed: <reason>`, `Move failed: <reason>`, `Rename failed: <reason>`, `Restore failed: <reason>` | The file operation did not happen. | Read the reason; usually a name clash or a permission. |
| `Template failed: <reason>` | Creating a note from a template failed. | Read the reason, then check the template. |
| `Open a note to insert a template` | The template picker needs a note focused. | Focus a note and retry. |
| `Open a note to insert an emoji` | The emoji command needs a note focused. | Focus a note and retry. |
| `Open a note, base, or sheet to export it` | **Export current file…** needs a note, base or sheet focused. | Focus one and retry. |
| `Pick a file inside your vault` | The export picker chose a file outside the vault. | Choose a vault file. |
| `Exported <file> → <path>` | The export is written; on desktop it is revealed in Finder. | None. |
| `Export failed: <reason>` | The export did not complete. | Read the reason. |
| `Couldn't read that drop` | A dropped item carried no readable data. | Drag the file itself. See [draggables](draggables.md). |
| `Couldn't read dropped file — see console` | A dropped file could not be read. | Retry; the console names the file. |
| `Couldn't convert <file> to JPEG — saved as-is` | An HEIC image was attached without conversion. | None; the original file is stored. |
| `Couldn't save attachment: <reason>` | The dropped or pasted file was not written to the attachments folder. | Check the `attachments.folder` setting and disk space. |
| `Query block wasn't inserted — the note was closed` | The query builder finished after its note was closed. | Reopen the note and insert the block again. |

## Bases and tasks

| Message | Meaning | What to do |
|---|---|---|
| `The rows changed while you were editing — that edit was not saved.` | A table cell edit lost a race with a refresh. | Re-enter the value. |
| `Row added — click it to fill in its properties` | A new row exists with no values. | Open the row and fill in properties. |
| `Add row failed: <reason>`, `Save failed: <reason>` | The row write was rejected. | Read the reason. |
| `Archived <n> completed tasks` / `No completed tasks to archive` | Result of **Archive completed tasks (this note)** on the focused note. | None. |
| `Open a note to archive its completed tasks` | The command needs a note focused. | Focus a note and retry. |
| `Converted <n> task lines in <m> notes to the bracket syntax` | At launch Bismuth rewrote emoji-style task lines into bracketed fields, see [task syntax](../tasks/syntax.md). When a snapshot was taken the message ends `// snapshot taken`. | None. |
| `Task syntax could not be converted — a vault snapshot failed, so nothing was changed` | The pre-conversion backup failed, so Bismuth left every note alone. | Fix the backup problem (disk space or git), then relaunch. |
| `<n> lines could not be converted — see the console` | Some task lines did not parse. | Rewrite them by hand per the task syntax page. |

## Google Calendar and the daemon

| Message | Meaning | What to do |
|---|---|---|
| `Syncing Google Calendar…` | A sync is running. | Wait. |
| `Approve access in your browser, then return here…` | The Google consent screen is open in your browser. | Approve, then return to Bismuth. |
| `Enter both the Client ID and Client Secret` | The connect form is missing a field. | Fill both. |
| `Connect failed: <reason>`, `sync failed: <reason>`, `Disconnect failed: <reason>` | The Google Calendar step failed. | Read the reason; see [Google Calendar sync](../gcal/overview.md). |
| `Disconnected from Google Calendar` | The connection is removed. | None. |
| `Daemon setup failed: <reason>` | Enabling the daemon service failed. | See [daemon setup](../daemon/setup.md). |
| `Already resolved` | An inbox page was already answered elsewhere. | None. |

## What the status bar shows

The status bar renders the `statusBar:` list in `.settings`. With no `statusBar:` key it shows these built-in readouts, left to right.

| Readout | Meaning |
|---|---|
| a path | The focused file's full absolute path. A graph, terminal, chat or daemon pane, or no focus, shows `<vault path> // <label>` instead. Hover for the full text; click to copy it. |
| `connection lost — polling` | Appears only while the live connection is down. |
| a spinner icon and a count | Work going on in the background, with a green dot while there is any and a muted `0` when there is none. Click it for [the list](#what-is-running). |
| an inbox icon and a count | Daemon inbox pages awaiting review; present at zero while the daemon is on, with a gold dot when something waits. Click it to open the inbox. Hidden when the daemon is off. |
| `daemon: off`, `daemon: not running`, `daemon: idle` or `daemon: working` | The daemon's state: turned off in `.settings`, enabled but the service is not up, idle, or running a cron or an inbox page. |

A `statusBar:` list can also hold templated text, query counts and `run:` shell segments. A `run:` command a vault asks for does not execute until you approve it on this machine: until then the bar shows the truncated command as an `[ allow ]` prompt, and clicking it opens the trust dialog. See [status bar and home page](../settings/status-bar.md).

## What is running

The spinner icon in the status bar counts the work that goes on in the background, on every page. Click it for the list, and click a row to open the thing the work belongs to. A row leaves the list when its work ends.

| Row | Runs while |
|---|---|
| `chat working // <chat>` | A chat is writing its reply. |
| `transcribing <file>` | An image or PDF is being read into its note, started from any window of this vault or by `bismuth transcribe` in a terminal. It shows its share of the pages. One from a terminal is stopped in that terminal. |
| `merging <pdf>` | The pages of a PDF are compared with a newer copy. The `algorithm` method shows how far it is. See [merge a newer version](../vault/pdf-merge.md#merge-from-the-page-sorter). |
| `saving <file>` | A save of a note, a base, a drawing or a PDF has taken longer than a second. |

Chats, merges and saves are those of this window.

## How it works

`runningWork` in `app/src/running/runningWork.ts` makes the list from four sources: the busy chats, the transcriptions `GET /transcribe/jobs` lists (the app's own jobs, and the terminal ones that [report to the server](../vault/transcription.md#how-it-works)), the merge comparisons under way, and the saves older than `SLOW_SAVE_MS`. `app/src/app/useRunningWork.ts` gathers them and `app/src/shell/RunningIndicator.tsx` draws them.

The window is a frontend talking over HTTP on your own machine to a local backend, the `core` server; nothing leaves the machine. The window holds one Server-Sent Events stream open to `/events`, and the backend pushes a frame down it when a file changes. The window refetches only what the frame marks stale.

Two mechanisms keep a quiet vault's stream alive. The backend writes a `: keepalive` comment every `server.sseHeartbeatMs` (default 5000 ms, [settings reference](../settings/reference.md)), and `Bun.serve` runs with a 255-second idle timeout. A network path that vanishes (sleep, Wi-Fi switch, VPN) drops the stream with no close frame, so the window also polls `GET /version` every 5 seconds. When neither signal confirms the backend, the connection state turns disconnected, the poll speeds to every second and the stream retries in the background. The status-bar label and the toast both read that one state.

Toasts come from `pushToast`; a failure toast comes from `pushFailureToast`, which also records the failure through `recordError.ts`; the error toast is pushed by `errorReport.ts`, installed in `index.tsx`, which also posts the error to `POST /app-errors` (`core/src/appErrors.ts`); the connection toast is pushed by `serverVersion.ts` and the label rendered by the status bar. Each folder you open gets its own backend process on its own port (`POST /open-folder`), and its window is pinned to that backend with `?api=<url>`, so two open folders share no caches, watchers or tabs.

Source: `app/src/errorReport.ts`, `app/src/recordError.ts`, `app/src/ui/toastStore.ts`, `app/src/index.tsx`, `core/src/appErrors.ts`, `app/src/serverVersion.ts`, `app/src/App.tsx`, `app/src/doctorToast.ts`, `app/src/UpdateBanner.tsx`, `app/src/updateFailure.ts`, `app/src/updateRun.ts`, `app/src/shell/StatusBar.tsx`, `app/src/shell/InboxIndicator.tsx`, `app/src/shell/RunningIndicator.tsx`, `app/src/app/useRunningWork.ts`, `app/src/running/runningWork.ts`, `app/src/running/savesUnderWay.ts`, `app/src/running/transcriptionsUnderWay.ts`, `app/src/ExportView.tsx`, `app/src/Editor.tsx`, `app/src/ui/ToastHost.tsx`, `core/src/server.ts`, `core/src/openFolder.ts`, `core/src/statusBarItems.ts`
