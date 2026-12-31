# Daemon storage

The daemon keeps its state in two places: one machine directory shared by every vault, and a `.daemon/` folder inside each vault it serves. Everything is a plain file (markdown, JSON or text), and Bismuth's core reads the same files to draw the daemon's views in the app. Read this page to find a file, learn what writes it, or recover from a bad edit. For the runtime behind these files see [the overview](overview.md).

```
~/.bismuth/daemon/                 one per machine
  device-id  devices.json  owner.json  daemon.pid  daemon.bin-sig
  vaults.json  vaults-seen.json  logs/

<vault>/.daemon/                   one per vault
  identity.md  PAGES.md
  crons/  processes/  pages/  buttons/  memory/  logs/  state/
  session-id  session-ids
```

## Machine directory

`~/.bismuth/daemon` (override: `BISMUTH_DAEMON_DIR`) holds what is true of the machine, not of one vault. The daemon creates the directory and `logs/` at boot and writes the identity files on first use. It writes `device-id`, `devices.json` and its state files atomically (temp file, then rename), so a reader never sees a half-written file.

| Path | Format | What it holds |
|---|---|---|
| `device-id` | bare UUID | This machine's stable id, created on first use |
| `devices.json` | `{ "<deviceId>": { "label", "lastSeenISO" } }` | Every device that has heartbeated; `label` is the hostname |
| `owner.json` | `{ "ownerDeviceId", "ownerLabel", "updatedAt" }` | The device allowed to run sessions. Absent means unclaimed, and every device is allowed |
| `daemon.agent-trial` | `<size>:<mtimeMs>` | The build whose move to the app's own agent is unproven or failed; see [app agent](lifecycle.md#app-agent) |
| `daemon.pid` | integer | The running daemon's pid; removed on a clean shutdown |
| `daemon.bin-sig` | `<size>:<mtimeMs>` | The binary the running daemon started from; `--ensure-installed` restarts the service when the installed binary differs |
| `vaults.json` | JSON array of absolute vault paths | The vaults the daemon may serve |
| `vaults-seen.json` | `{ "<vault path>": "<ISO>" }` | When each vault was last in use |
| `codex/<id>/` | Codex's own state and sessions | `CODEX_HOME` for one vault's daemon on the Codex backend; `<id>` is derived from the vault path |
| `held-definitions/<vault hash>/<time>-<id>.json` | JSON | The cron and process definitions as they were when a running cron began, so a run that is cut off [is undone at the next start](crons-and-processes.md#what-a-cron-session-cannot-change). Deleted when the run ends, or kept as `.kept` when it holds a text that is nowhere else |
| `held-processes/<hash>.json` | `{ file, text, held, at, by }` | A background process as it last ran, while a chat [waits for your answer](crons-and-processes.md#when-an-agent-changes-a-background-process) about a change to it. The next start of the app puts back one that an app left without an answer |
| `started-processes/<hash>` | the text of a pid file | Each background process the daemon started, so that it stops only its own |
| `definition-notes/<vault hash>/<hash>.json` | `{ path, changes }`: the last whole text and the later changes of a setting or a part, each with its time | The cron and process files you last saved, switched, renamed or deleted, so the [end of a cron run](crons-and-processes.md#what-a-cron-session-cannot-change) leaves them |
| `logs/bismuth-daemon.{stdout,stderr}.log` | text | The service's output |
| `chats-read/<hash>.json` | JSON | How far each chat of one vault was read for [learning from chats](memory.md#learn-from-chats); present while the vault's `daemon.saveSessions` is on. Without it, reading starts from the present. `<hash>.stopped` beside it says that the last run could read no chat |
| `logs/vault-registry.log` | text | A line each time a vault is dropped from `vaults.json`, or the list is found damaged |
| `.claude-bot-migrated` | vault path | The vault that received a copy of a standalone `~/.claude-bot` brain; see [migrating](../overview/migrating.md) |

The service definition itself lives outside this directory: see [the service files](lifecycle.md#where-the-service-files-and-logs-are). The binary is `~/.bismuth/bin/bismuth-daemon`, and the install marker is `~/.bismuth/.daemon-installed`. The email bridge's mail account is `~/.bismuth/email.json` ([inbox by email](email.md#account-keys)).

## Codex homes (`codex/<id>/`)

A vault's Codex home holds its Codex sessions and the link to your login. At start the daemon deletes the home of a vault that is not in `vaults.json` once nothing in it has changed for 30 days; the link goes with it, your login does not. A registry that is missing, malformed or empty deletes nothing.

At start the daemon also deletes `<vault>/.daemon/codex/auth.json` from every registered vault, because vaults get synced, snapshotted and shared. It never uses that login; run `codex login` to make the one it reads. Everything else in that folder stays, and a linked folder is left alone.

## Vault folder

`<vault>/.daemon/` holds one vault's brain. Files whose names start with a dot are bookkeeping the daemon rewrites constantly; they stay out of the file tree.

| Path | Format | What it holds |
|---|---|---|
| `identity.md` | markdown, `name` in frontmatter | The daemon's name and personality; seeded once, never overwritten |
| `PAGES.md` | markdown | The inbox-page format guide the daemon reads before writing a page; seeded once |
| `crons/<name>.md` | frontmatter plus prompt body | One cron. See [crons and processes](crons-and-processes.md) |
| `crons/.last-fired.json` | JSON keyed by cron name | The latest result of each cron |
| `crons/.running.json` | `{ "<name>": { "startedAt" } }` | Crons running now |
| `crons/.triggers/<name>` | empty file named for the cron | A pending "run now" request |
| `processes/<name>.md` | frontmatter | One background process |
| `crons/<name>.md.replaced-<time>`, `processes/<name>.md.replaced-<time>` | the replaced file | A definition as a cron run left it, [kept for 30 days](crons-and-processes.md#what-a-cron-session-cannot-change), or until you delete it when the name ends in `-keep` |
| `processes/.pids/<name>.pid` | two lines | The child's pid and start time, so the next daemon can kill only a process it started |
| `processes/.triggers/<name>` | empty file | A pending "reconcile this process" request |
| `pages/<slug>.md` | frontmatter plus body | One inbox page. See [pages](pages.md) |
| `pages/.state/<slug>.json` | JSON | A page's status, kept apart from the page so an edit cannot clobber it |
| `pages/.triggers/<slug>` | empty file | A pending "run the approved action" request |
| `pages/.email/state.json` | JSON | Which pages the email bridge mailed, under which Message-ID. See [inbox by email](email.md#how-it-works) |
| `buttons/.state/<key>.json` | JSON | A prompt button's job status, keyed by the button's 16-character key. See [buttons](../editor/buttons.md) |
| `buttons/.triggers/<key>` | empty file | A pending "run this pressed button" request |
| `locks/.<16 hex digits>.lock` | lock file | A note being read and written back right now, by any process (the app's server, a `bismuth` command, the daemon), named by a hash of the note's path. It is removed when the write lands; one left by a process that died is taken over after 10 seconds. See [storage](../overview/storage.md#what-happens-when-two-programs-write-one-note) |
| `state/ai-lines/<32 hex digits>.json` | JSON | Which parts of one note ai wrote, as a fingerprint per line, named by a hash of the note's path; it never holds the words. Core writes it with the daemon off too. Deleting it takes the note's marks away. See [lines ai wrote](../editor/ai-lines.md#how-it-works) |
| `link-fixes.jsonl` | JSON lines | Suggested and refused fixes for broken and lonely notes, one line per problem. See [broken and lonely notes](../vault/broken-links.md) |
| `commented-lines` | two fingerprints per line | Which note lines a cron commented on, so the [grammar check](crons-and-processes.md#mark-a-note-for-the-grammar-check) does not raise a settled mistake again. Deleting it makes settled mistakes return |
| `calendar-plan.json` | JSON keyed by event id | Which calendar blocks `bismuth calendar plan` put where, with a hash of each. Deleting it makes every [planned block](../calendar/overview.md#plan-tasks-into-the-free-time-of-a-calendar) yours, so none is moved |
| `memory/<name>.md`, `memory/<folder>/<name>.md` | markdown | The memory graph. See [memory](memory.md) |
| `logs/activity-YYYY-MM-DD.jsonl` | JSON lines | The activity log, below |
| `logs/runs/<id>.json` | JSON | The files one cron, page or button run changed. See [run changes](run-changes.md#how-it-works) |
| `logs/runs/<id>.done` | JSON lines | The files that an unfinished put back or redo of that run has written so far. It goes when that ends |
| `state/moves-owed/` | JSON | One small file per move an agent made whose links in [notes hidden from it](../vault/visibility.md) the app is still to change: the two paths and the kind of agent. The app takes it away once done |
| `state/recording/`, `state/user-writes-<pid>-<id>.jsonl` | marker files, JSON lines | Which runs are recording, and what you saved from the app or a `bismuth` command meanwhile, in one file per process that saved, and all of it once more in `state/user-writes.jsonl` for a daemon of an earlier version; empty or absent when no run is going |
| `state/cron-seen.json` | JSON keyed by cron file | The tasks and events, as hashes per file, that each [`reactTo` cron](crons-and-processes.md#run-a-cron-when-a-task-or-an-event-changes) last started from |
| `logs/<process>.{stdout,stderr}.log` | text | A background process's output, appended |
| `logs/.errored-chats.jsonl` | JSON lines | Agent sessions that marked themselves as errored. See [errored sessions](#errored-sessions-logserrored-chatsjsonl) |
| `logs/sessions/<session id>.jsonl`, `logs/sessions/<session id>/` | JSON lines | A Claude daemon session's full transcript and its subagents' transcripts, written only with `daemon.keepLogs`. See [keep every log](#keep-every-log-with-daemonkeeplogs) |
| `session-id` | session id | The most recent daemon session. It changes with every new session |
| `session-ids` | one id per line | Every session the daemon started, oldest first, capped at 2000 |
| `session-ids-legacy` | one id per line | Daemon sessions found by scanning the Claude session store once, the first time chat History opens; core writes it |
| `codex-session-id` | thread id | The Codex thread, when `daemon.backend` is `codex`; separate from `session-id` so switching backends keeps both |

A trigger file's name is its payload and its presence is the signal: the file's content is never read. The daemon polls trigger folders every 5 seconds, deletes each file before acting on it, and ignores names that start with a dot.

## Activity log (`logs/activity-YYYY-MM-DD.jsonl`)

The activity log is the daemon's history: every cron, inbox page and button run, background-process lifecycle moment and brain start, plus every repair the [doctor](../overview/doctor.md) applies, one JSON object per line, one file per UTC day. `crons/.last-fired.json` keeps only the latest result per cron; the log is the only place to see what an earlier failure was.

```json
{
  "kind": "cron",
  "name": "dream",
  "event": "finished",
  "outcome": "success",
  "durationMs": 84213,
  "summary": "vault=3 memory=1 chats=2 merged=1 pages=0",
  "ts": "2026-10-08T03:25:25.415Z"
}
```

| Field | Type | Meaning |
|---|---|---|
| `ts` | ISO-8601 UTC | When the event was logged |
| `kind` | `cron`, `page`, `button`, `process`, `daemon`, `session` or `doctor` | What produced it |
| `name` | string | The cron, page, button or process name; the daemon's name for `daemon` events; `doctor` for doctor events |
| `event` | string | The moment, from the table below |
| `outcome` | `success`, `failed`, `unknown`, `killed` or `skipped` | Only on an event that ends a unit of work |
| `cause` | `environment`, `timeout` or `job` | Why a run failed or was killed |
| `durationMs` | number | Wall-clock time of a run that ended |
| `detail` | string | A one-line explanation |
| `summary` | string | A cron's closing report line, at most 300 characters |
| `run` | string | The run's id, on the events of a cron, page or button session; names its record in `logs/runs/` |
| `files` | number | How many files the run changed, on `finished` |

| `kind` | `event` | Notes |
|---|---|---|
| `cron` | `started` | A run began; `detail` says why (`on schedule`, `catching up on a missed run`, `run on request`, `resumed after a daemon restart`, `file changed: <paths>`), then the cron's `model`, or `tier <name>`, and its effort, joined with ` // ` |
| `cron` | `finished` | Carries `outcome`, `durationMs` and `summary`. A failure carries `cause`; one the session reported (`cause: job`) has the session's own reason in `detail`, and an `unknown` outcome's `detail` says the run printed no result marker |
| `cron` | `skipped` | An incremental cron found nothing changed and no pending agenda; `detail` holds the reason |
| `cron`, `page`, `button` | `finished`, `killed` outcome at a brain start | The daemon died during the run; the next boot closes it with the files recorded so far |
| `page`, `button` | `started`, `finished` | An approved inbox page or a pressed prompt button ran |
| `process` | `started` | `detail` is `pid <n>` |
| `process` | `exited` | `outcome` is `success` on code 0, `failed` on another code, `killed` on a signal |
| `process` | `restarting` | `detail` is the wait and the restart count |
| `process` | `reaped` | A process left by a previous daemon instance was killed |
| `process` | `spawn-failed` | The command could not start; the process is not restarted |
| `daemon` | `brain-started` | A vault's brain came online; carries no `detail` |
| `daemon` | `cron-retired` | `reconcileSeeds` renamed a merged cron to `.disabled` |
| `doctor` | `repair` | The doctor applied one repair. `outcome` is `success` or `failed`; `detail` is the finding id, what the repair did, the backup commit for a destructive one, and the first warning of a failed one, joined with ` // ` |

Read it with `bismuth daemon logs --vault <vault>` (flags `--limit`, `--kind`, `--name`, `--since`), or `GET /daemon/logs`. Files older than 30 days, and the run records beside them, are deleted when a vault's brain starts, unless the vault sets [`daemon.keepLogs`](#keep-every-log-with-daemonkeeplogs). The daemon only appends, so a crash costs at most a truncated last line, and a full disk never fails a cron. A log row's `x` or `delete` on the daemon log page removes one entry by rewriting its day file; the rewrite starts over when the daemon appended meanwhile, so no new line is lost.

## Keep every log with `daemon.keepLogs`

`daemon.keepLogs: true` in a vault's `.settings` keeps the daemon's whole history in the vault, for debugging and improving the daemon. It is off by default.

```yaml
daemon:
  keepLogs: true
```

With it on, two things change:

- The activity log is never pruned: every `logs/activity-YYYY-MM-DD.jsonl` and every run record in `logs/runs/` stays.
- After every turn of a daemon session on the Claude backend, the session's transcript (each prompt, tool call, tool result and reply) is copied to `logs/sessions/<session id>.jsonl`, and its subagents' transcripts to `logs/sessions/<session id>/`. Claude Code deletes its own copies under `~/.claude/projects` after its cleanup period, 30 days by default; the vault's copy is never deleted. A timed-out or failed run is copied too.

A session's id appears in `session-ids`, so a run in the activity log can be matched to its transcript by time. The Codex backend keeps its sessions under `~/.bismuth/daemon/codex/<id>/`, which stays as long as the vault is registered ([Codex homes](#codex-homes-codexid)). Turning the setting off stops new copies and lets the next brain start prune activity older than 30 days; copies already in `logs/sessions/` stay until deleted by hand. Backups skip `logs/`, so transcripts never enter a vault snapshot.

## Errored sessions (`logs/.errored-chats.jsonl`)

An agent session that Bismuth starts, a daemon cron, inbox page or daemon chat, or a chat in the app, marks itself as errored when Bismuth goes wrong during it: a `bismuth` command fails or hangs, a step takes far longer than it should, output contradicts the docs, the session has to work around Bismuth, or you correct it about how Bismuth behaves. The mark is for debugging: a later review reads only the marked sessions instead of every transcript. Nothing in the app shows it.

The session marks itself by running:

```bash
bismuth daemon errored --reason "bismuth search hung for 90s, retried twice"
```

Each mark appends one line:

```json
{"ts":"2026-11-08T00:47:47.311Z","sessionId":"144a37d9-51a6-4f74-b46b-c984c7c67d14","reason":"bismuth search hung for 90s, retried twice","channel":"chat"}
```

| Field | What it holds |
|---|---|
| `ts` | When the mark was made, ISO 8601 UTC |
| `sessionId` | The marked session: `--session <id>`, else `CLAUDE_CODE_SESSION_ID` from the session's shell |
| `reason` | The session's one-line account of what went wrong |
| `channel` | `daemon` or `chat` for a session Bismuth started; absent for a terminal session |

A session on the Codex backend has no session id in its environment, so `bismuth daemon errored` refuses without `--session <id>`. Read the marks with `bismuth daemon errored list --vault <vault>` (`--since <iso>` keeps later marks only). The file is never pruned. A session's transcript lives in the Claude session store under `~/.claude/projects`, or in `logs/sessions/` with [`daemon.keepLogs`](#keep-every-log-with-daemonkeeplogs).

## Which vaults the daemon serves

The daemon serves the vaults listed in `vaults.json`. Bismuth adds a vault to the list when it opens the vault, and each vault still has to set `daemon.enabled: true`. The list is a plain array of path strings; the daemon ignores any element that is not one, so never edit it into another shape.

When `vaults.json` cannot be read as such a list, the daemon serves no vault and agents are refused writes. Opening any vault makes the list again from `vaults-seen.json`, which names every vault in it. With that file missing or unreadable too, nothing tells which vaults the list named, so it is left as it is and `logs/vault-registry.log` says so: delete `vaults.json`, then open each of your vaults in Bismuth.

Bismuth keeps the list short. When it registers a vault it also drops entries for directories that do not exist, for temp or agent scratch folders, and for vaults unseen for 30 days whose daemon is off. A vault with the daemon on is never dropped for age. Dropped entries are logged in `logs/vault-registry.log`. A vault inside a folder whose name starts with `.dev-vault` is never registered, and the daemon skips one it finds. A vault on `/Volumes`, `/mnt`, `/media`, `/net` or `/run/media` is kept when its path is missing, because an unplugged drive looks the same as a deleted one.

## What a vault snapshot includes

Bismuth's local git snapshots of a vault (`vault.backupOnSave`) track `identity.md`, `PAGES.md` and the non-dot files in `crons/`, `processes/` and `pages/`, plus `link-fixes.jsonl`. They skip `memory/` (its own repo), `logs/`, the session files and every dot-file. So `git log -p -- .daemon/crons/dream.md` in the vault shows how a cron changed, and a deleted cron or page can be restored from a snapshot.

## How it works

- `enabled` defaults to true for a cron or process. Only an explicit `enabled: false` disables one. The daemon's parsers compare the raw string to `"false"`, and core's readers compare to the boolean.
- Two keys per cron or process. The file name (the slug) identifies it everywhere in memory, in trigger files and pid files, and in the HTTP and CLI surfaces. The display name (`name:` in the frontmatter, else the slug) keys `.last-fired.json`, `.running.json` and the activity log. Editing `name:` by hand therefore orphans a cron's history, and a catch-up-eligible cron fires again on the next tick.
- Disable pauses. Turning a vault's daemon off, or dropping it from `vaults.json`, stops its processes and watchers and deletes nothing.
- Memory has no index. The graph is recomputed from the markdown on every read. The daemon passes `<vault>/.daemon/memory` explicitly, and tools read it from `BISMUTH_MEMORY_DIR`.
- Core writes only control files. Bismuth writes `owner.json`, a cron or process's `enabled` frontmatter, trigger files, pages and their sidecars, button states, and the vault registry. Every reader in core tolerates a missing or malformed file and returns an empty value.
- Core appends `doctor` events. The doctor runs in core and the CLI, not in the daemon, so `appendActivity` in core writes them: to the vault the doctor ran with, or to every vault in `vaults.json` when it ran with none, and only to a vault whose `.daemon` folder exists. Each event is one whole-line append, the same discipline the daemon's writer keeps.
- Transcripts are found by id, not by path. `archiveSessionTranscript` in `daemon/src/lib/sessionArchive.ts` searches every directory under `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`) for `<id>.jsonl`, so it never re-derives Claude Code's encoding of the vault path. `sendMessage` in `daemon/src/daemon/session.ts` calls it in the `finally` of each turn; the copy is overwritten each time, since a resumed transcript only grows. `retainActivityLogs` in `activityLog.ts` skips the prune when `keepLogs` is on.
- Writes to state files are queued. Writes to `.last-fired.json`, `.running.json` and the activity log go through a per-file queue in `daemon/src/lib/writeQueue.ts`, so concurrent runs do not lose updates.

Source: `daemon/src/lib/{codexHomes,config,device,owner,registry,activityLog,sessionArchive,writeQueue}.ts`, `daemon/src/daemon/{index,cron,process,seeds,sessionIds,pages,buttons}.ts`, `core/src/{daemon,daemonState,daemonGraph,daemonActivity,daemonPages,vaultRegistry,backup,chatDaemonLegacy,erroredChats,agentCliNote}.ts`, `core/src/buttons/buttonState.ts`
