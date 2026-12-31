# Daemon

The daemon is Bismuth's background agent. One machine process serves every vault whose `daemon.enabled` setting is on: it fires each vault's scheduled prompts (crons), supervises its background processes, keeps its memory graph, and files inbox pages when it needs your approval. It runs as a launchd or systemd service, so it keeps working while the app is closed. It is not available on Windows; see [Set up the daemon](setup.md#does-the-daemon-run-on-windows). To turn it on, follow [Set up the daemon](setup.md).

A vault's daemon is a folder of plain markdown. This is `<vault>/.daemon/` for a vault with one cron and a few memory notes:

```
.daemon/
  identity.md          name and personality
  crons/dream.md       a cron: frontmatter schedule + the prompt as the body
  processes/           background processes
  memory/              the memory graph
  pages/               inbox pages
```

## What the daemon is made of

| Part | What it does | Page |
|---|---|---|
| Crons | Fire a prompt in a fresh session, on a schedule or when a vault file changes | [crons-and-processes.md](crons-and-processes.md) |
| Background processes | Keep a long-lived command running, restart it when it exits | [crons-and-processes.md](crons-and-processes.md) |
| Memory | The "3rd brain": notes the daemon and your agents read and write | [memory.md](memory.md) |
| Inbox pages | Drafts that wait for you to approve or dismiss | [pages.md](pages.md) |
| Inbox by email | Pages mailed to you; a reply presses a button | [email.md](email.md) |
| Identity | The daemon's name and personality | below |
| Chat | Talk to the daemon in a chat tab | [below](#talk-to-the-daemon-and-see-its-state) |
| Inbox, crons, services and log pages | The app's lists of what the daemon does | [below](#the-inbox-crons-services-and-log-pages) |

[Communication](communication.md) covers how memory reaches agent sessions and how several devices share one daemon. [Storage](storage.md) lists every file. [Lifecycle](lifecycle.md) covers the service, boot and shutdown.

## Name the daemon and set its personality

`identity.md` holds the daemon's name and personality. The `name` in the frontmatter labels the `.daemon` folder in the file tree, the daemon's chats, and the `You are <name>.` line every daemon session starts with. The body is the personality: every cron and page session has it in its system prompt, and every [chat](#talk-to-the-daemon-and-see-its-state) has it from the first message.

```markdown
---
name: daemon
---

A persistent personal-assistant daemon for this Bismuth vault, running continuously in the
background with durable memory.
```

Run **Edit daemon identity** from the command palette to open it, and edit it like any note. The body is read fresh for each session, so an edit applies to the next cron, page or chat. The name defaults to `daemon` when the file is missing or has no `name`. A new vault gets a default `identity.md`; the daemon never overwrites one that exists.

## Choose the backend: Claude or Codex

`daemon.backend` picks the agent CLI that runs a vault's daemon sessions: `claude` (the default) or `codex`. The key is a request, not a guarantee.
In a vault with a `hidden` or `chat-only` note, Codex runs under its own permission profile, which each run checks first; when the check refuses, that run goes to Claude and says why. Beside another vault that hides something it is kept from those notes and from nothing else ([visibility](../vault/visibility.md#which-ai-backends-can-honour-hidden-notes)).
The daemon logs it, and it appears in the result note of an approved page and in the notification of a cron with `notify: true`. Crons keep running.

Codex runs through your own installed `codex` command. The daemon gives Codex its own home in `~/.bismuth/daemon/codex/<id>`, outside the vault, whose `auth.json` links to yours. A login kept in the OS keyring is not used: set `cli_auth_credentials_store = "file"` in `~/.codex/config.toml` and run `codex login`. If you opt in with `codex.writeAgentsMd`, the daemon also keeps a managed block in the vault's `AGENTS.md`, for as long as the vault's daemon runs on Codex.

## Let daemon sessions use your own MCP servers

Daemon sessions get exactly one MCP server, Bismuth's, aimed at the vault. Your other MCP servers and plugins stay out because a cron runs unattended with permissions bypassed. Set `daemon.inheritUserMcp: true` to add the MCP servers and plugins from your own Claude Code user configuration (`~/.claude.json` and `~/.claude/settings.json`). Every cron then holds every tool those servers expose, with no confirmation prompt. Project and local scope are never loaded: a daemon session runs with the vault as its working directory, so a `.mcp.json` inside your notes would otherwise execute unattended.

## Talk to the daemon and see its state

Every [chat tab](../chat/overview.md) is a chat with the daemon: open one with **New chat** or the chat button in the tab rail toolbar. While `daemon.enabled` is on, the chat goes under the daemon's name and follows the personality in `identity.md`, with every chat backend. A personality over 8,000 characters is cut there, and over 1,000 on a local model whose loaded context window is under 66,000 tokens; the agent is told where the rest is. An `identity.md` [hidden from chat](../vault/visibility.md) gives the chat neither its text nor its name, and the chat answers as `daemon`. When the file is a link, or sits in a `.daemon` that leads to another folder of the vault, the chat is told to read it instead, held to what it may read, and gets neither text nor name from Bismuth. A file with a second name on disk (a hard link) is left out, name included, and the chat can say so. The chat is not the session that runs crons. To add a cron or a service, ask for it there and approve the command it runs.

The status bar's `daemon:` readout shows the state in one word: `off` (`daemon.enabled` is false), `not running` (enabled, but the service is not up; run `bismuth daemon setup`), `idle`, or `working` (a cron or an inbox page is running).

The daemon's mark is a bismuth crystal seen from above: square terraces stepping down into a pit. Ready is violet outside and gold in the middle; working and replying turn the colors around, gold outside, and while it works each color moves out a square at a time and then starts over in the middle. It is an indicator, with no face and no reaction to the pointer. It shows in the menu bar icon and its panel, beside the latest reply in a chat, and on the daemon's comments and inbox messages. In the menu bar and its panel it shows the state, first match wins: off (every other terrace gone) when switched off or not running; failed when a cron failed in the last 30 minutes; working while a cron or an approved page runs; to review (a solid block) when pages wait for review; ready otherwise. Inside the app off is grey, failed is red and to review is the warning color. The menu bar icon has one color in every state, the menu bar's own on a Mac and the theme's accent on Windows and Linux, so its [shape](../overview/bismuth-jots.md#the-daemons-crystal-in-the-menu-bar) tells the states apart. It follows within about five seconds, also while Bismuth's windows are hidden (on a Mac, from macOS 14). In a chat the crystal follows the reply: working until the text starts, then replying.

## The inbox, crons, services and log pages

Each list the daemon keeps is a page of its own, so it can sit in its own tab or split pane, or behind a [toolbar button](../settings/toolbar-commands.md). Open one with its command from the palette.

| Page id | Command | Rows | Actions |
|---|---|---|---|
| `::inbox` | **Open inbox** (`open-inbox`) | Status dot, title and age, and the first line of the text while a page waits for you | Click to open the page; `archive` on hover deletes it |
| `::crons` | **Open crons** (`open-crons`) | Name, schedule or watched path, last result | Click to open the definition; `run`, `off` or `on`; right-click; `browse templates` |
| `::services` | **Open services** (`open-services`) | One per background process, `on` or `off` | Click to open the definition; `off` or `on`; right-click |
| `::daemon-log` | **Open daemon log** (`open-daemon-log`) | Up to 500 activity events under day labels, newest first | `x` on hover; click a row to unfold it |

The inbox also opens from the inbox button in the sidebar toolbar, the status bar's `inbox:` readout and the line under the [waiting pages in the sidebar](pages.md#how-you-are-told-a-page-exists).
Its bar counts the pages that need you. Open pages come first (due, failed, working, then scheduled), and resolved pages follow under `resolved`. With nothing open it reads `nothing needs you`.

The crons page lists enabled crons with the ones that need you, such as a failed one, first. A schedule reads in words with its day and time (`sundays at 18:00`, `weekdays at 17:00`), and disabled crons sit behind `show N disabled`.
The row buttons show on hover, and right-click offers Run now, Enable or Disable, and Delete. A service's right-click offers Enable or Disable, and Delete. `browse templates` in the crons toolbar opens the [templates page](crons-and-processes.md#add-a-ready-made-cron).

A log row shows the time, name and what happened, then why (the run's trigger and model, a failure's reason, a skip's reason, the run's report line), and how many files a finished run changed. The doctor's repairs appear as `doctor` rows.
The hover `x` deletes the entry at once, with an undo toast.

A log row unfolds to show the event's time to the second, its kind, exact duration and cause, the log file it lives in (`.daemon/logs/activity-YYYY-MM-DD.jsonl`), and any detail text the daemon wrote, such as a failed run's error. Three actions act on that log file: `open` opens it in the editor, `copy path` copies its absolute path to paste into a chat or terminal, and `delete` removes this one entry from it at once, with an undo toast that writes it back. The cron or service and the other entries stay.

A finished cron, inbox page or button run also unfolds to the files it changed, each with a diff, and a `put back` button that undoes them all: [See and undo what a daemon run changed](run-changes.md).

With the daemon off, each of these pages shows `set daemon.enabled: true in .settings to wake it`. A page whose first read fails shows `couldn't read the daemon, trying again` until a read works; a read that fails later leaves the last list up.

## Print the daemon graph from the CLI

`bismuth daemon graph --vault <vault>` prints a JSON graph of the daemon: one hub (`::daemon`, labeled with the daemon's name), a `cron:<name>` node per cron, a `process:<name>` node per process, and a `supervises` edge from the hub to each. Each node carries its `enabled` and `running` state, and a cron also carries `schedule`, `on`, `watch` and `lastResult`. The app's graph view draws none of this. An agent with only the MCP server runs the same command through `bismuth_cli` with the arguments `["daemon","graph"]`; the [CLI reference](../cli/reference.md#daemon) lists the whole `daemon` group.

```bash
bismuth daemon graph --vault ~/vault --pretty
```

## How it works

### One runtime, many brains

There is one daemon process per machine. At boot it starts a "brain" for every registered vault with `daemon.enabled` true, and a reconcile loop re-checks every vault each minute, so flipping the key takes effect with no restart. A brain is a vault's processes, trigger watchers and file watcher; crons run from one scheduler that visits every enabled vault each tick. Disabling a vault pauses its brain and never deletes its files.

State is split in two. Machine state (device identity, the owner, the pid, the vault list) lives in `~/.bismuth/daemon`, resolved by `MACHINE_DIR` in `daemon/src/lib/config.ts` (override: `BISMUTH_DAEMON_DIR`). Each vault's brain lives under `<vault>/.daemon`, resolved by `vaultPaths(root)` into a `VaultContext` that every cron, process and session function takes, so two vaults never share state. [Storage](storage.md) has the file-by-file layout.

### How a daemon session is built

Every cron fire, approved page and similar run calls `sendMessage` in `daemon/src/daemon/session.ts` with `newSession: true`, so each starts its own session; the daemon holds no always-on conversation. `buildQueryOptions` assembles each Claude session:

- `cwd` is the vault root and `permissionMode` is `bypassPermissions`.
- The environment adds `BISMUTH_MEMORY_DIR` (this vault's `.daemon/memory`), an augmented `PATH`, `BISMUTH_VAULT` (this vault's root, so a flagless `bismuth` command and the visibility gate both resolve it), `BISMUTH_CLI` (the installed binary), `CLAUDE_ENV_FILE`, and `BISMUTH_AGENT_CHANNEL=daemon`, which marks the session's own `bismuth` calls as an agent's for the visibility gate. It drops the markers of any Claude Code session the daemon was started from (`HOST_CLAUDE_SESSION_VARS` in `core/src/claudeWhich.ts`), so the daemon's session is never treated as that session's child.
- `CLAUDE_ENV_FILE` names `~/.bismuth/agent-env.sh`, which puts the `bismuth` CLI on the PATH of the session's shell. `PATH` in the spawn environment alone does not reach the shell, because Claude Code's Bash tool replaces it with the PATH of its snapshot of your login shell, and it sources `CLAUDE_ENV_FILE` after that snapshot before every command. The file prepends `~/.bismuth/bin` to `PATH`, then sources the `CLAUDE_ENV_FILE` you had set, which Bismuth carries as `BISMUTH_PREV_CLAUDE_ENV_FILE`. The chat and the app's terminal tabs use the same file ([storage](../overview/storage.md#what-is-in-bismuth)).
- The system prompt is the `claude_code` preset with the persona from `buildDaemonPersona` appended: `You are <name>.`, the `identity.md` body, the CLI note (`AGENT_CLI_NOTE`), when notes are restricted a line that says so without naming them, then the brain block (see [The persona carries the vault brain](#the-persona-carries-the-vault-brain)). The CLI note tells the session that the `bismuth` CLI does everything Bismuth does, that no `--vault` is needed inside the vault, that `bismuth --help` and `bismuth docs search` / `bismuth docs read` are the way to learn it, that the `bismuth calendar` commands read and change a calendar's events, never to run anything inside Bismuth.app, whose binary opens a second window, and not to open a note with a `#` heading repeating the title the editor already shows. Claude and Codex sessions both get it. When the `bismuth` MCP server is wired, `MEMORY_TOOLS_NOTE` follows the persona: it names the memory tools by their ids (`mcp__bismuth__remember`, `mcp__bismuth__recall`, `mcp__bismuth__forget`), says a prompt's bare `remember`, `recall` or `forget` means them, and has the session load them with ToolSearch before the first call, because Claude Code defers MCP tools.
- The model defaults to `haiku`, run through your own installed `claude` binary with its login (no API key). A cron's `model` and `effort` keys override the model and effort, and its `tier` key picks them by name (see [Cron tiers](#cron-tiers-map-per-backend)).
- `mcpServers` holds one `bismuth` server: `~/.bismuth/bin/bismuth-mcp` with `BISMUTH_VAULT`, `BISMUTH_MEMORY_DIR`, `BISMUTH_DOCS_DIR`, `BISMUTH_CLI`, and the two channel stamps. `settingSources` is `[]`, or `['user']` when `daemon.inheritUserMcp` is true. The programmatic `bismuth` entry wins a name collision with your own, so the vault stamps hold either way.
- When the vault restricts any note, the options add `managedSettings.permissions.deny` and a sandbox with `denyRead` on the restricted files. `Grep`, `Glob` and the `bismuth_cli` tool stay on ([searches in such a vault](../vault/visibility.md#can-an-ai-session-still-search-a-vault-with-hidden-notes)).

The MCP path is absolute because launchd's `PATH` is minimal. If the bundled tools are not installed, the session gets no MCP block, logs an error line for each send, and has no `remember`, `recall` or `forget` tools. `settingSources` stays pinned on that path. `cronMemoryInstruction` in `daemon/src/daemon/cronPrompt.ts` appends the memory directory to every cron prompt and tells a session without `remember` to write nothing.

An owner check opens `sendMessage`: a device that is not the owner throws, so only one device's daemon drives sessions. See [communication](communication.md#which-device-runs-the-daemon).

### The persona carries the vault brain

`buildDaemonPersona` ends the persona with the brain block: the user profile, the `now` note when the vault has one, the vault map and the memory index, composed for the daemon channel, which leaves out hidden and chat-only notes. Every cron fire and approved page therefore starts knowing the vault. Claude sessions receive the block through the system-prompt append and Codex sessions through `developer_instructions`. [The vault map](../vault/map.md) describes what the block holds.

A cold vault map is waited for up to 30 seconds (`DAEMON_BRAIN_WAIT_MS`). If the build fails or returns nothing, the persona goes out without the block and the session still runs.

The daemon's file watcher drops the cached map after every debounced batch of file events, including a batch made only of `.settings` or `.daemon/` changes. A cached map older than 5 minutes is rebuilt on the next session.

### Cron tiers map per backend

A cron's `tier` key (`fast`, `balanced` or `deep`) is resolved by `resolveTier` into the model and effort of the backend that runs the session, so no backend receives another's model name. [Crons and processes](crons-and-processes.md) lists the key with the other cron keys.

| Tier | Claude | Codex |
|---|---|---|
| `fast` | model `haiku` | effort `low` |
| `balanced` | model `sonnet` | effort `medium` |
| `deep` | model `opus` | effort `high` |

Codex tiers set only the effort; the model stays whatever your Codex configuration defaults to. An explicit `model` or `effort` in the cron wins over the tier's value. A cron with neither a tier nor a model keeps the `haiku` default on Claude. The tier resolves after the backend downgrade, so a Codex request that runs on Claude gets Claude's mapping. An unknown tier is ignored with a logged warning.

### Backend selection and Codex

`resolveDaemonBackend` is the one place a backend is chosen. A backend outside `DAEMON_BACKENDS_WITH_VISIBILITY_GATE` with a restricted note count above zero returns `claude` plus a refusal string. A Codex run that `sendCodexOrRefuse` cannot hold goes to Claude with one too. `sendMessage` returns that string as `backendRefusal` for callers to show.

The Codex path (`daemon/src/daemon/codexSession.ts`) spawns `codex exec` directly, with `--sandbox workspace-write` (or, in a vault that hides something, the permission profile in its place), `--cd <vault root>`, `approval_policy="never"` and `developer_instructions` set to the same persona text, on every call. Thread continuity is `<vault>/.daemon/codex-session-id`, separate from Claude's `session-id`. `CODEX_HOME` is `codexHomeDir`, a per-vault folder in the machine directory, where `linkCodexLogin` links `auth.json` to your own, and `buildCodexEnv` always sets `BISMUTH_MEMORY_DIR`, `BISMUTH_VAULT` and `BISMUTH_AGENT_CHANNEL`. The effort values are `minimal`, `low`, `medium`, `high` and `xhigh`. A run under a profile resumes a thread only when it ran under the same hidden set, and the records of earlier Codex threads are closed to it.

### How the app reads the daemon

Core reads and lightly writes the daemon's files; it never calls the daemon process. `daemonSnapshot()` in `core/src/daemonGraph.ts` reads a vault's crons, processes and identity for `GET /daemon/snapshot`, and `daemonGraph()` turns the same snapshot into the CLI graph. Liveness is machine-level (`daemon.pid` plus a signal-0 check), while crons and processes are per vault. A process's `running` field is always false in the snapshot, so the app shows a service as live when it is enabled and the daemon is up. Every reader returns an empty value instead of throwing, so a daemon that has never run does not break core.

The crons and services pages poll `GET /daemon/snapshot` every 4 seconds, and `DaemonLogPage.tsx` polls `GET /daemon/logs` every 5 seconds (`createDaemonPoll`). A poll runs only while its page is mounted and the daemon is enabled, and skips ticks while the document is hidden. The inbox page reads the app-wide `GET /daemon/pages` poll.

### Install and update

The bundled app ships the compiled daemon. On every launch it links `~/.bismuth/bin/bismuth-daemon` to that build (a copy on Linux or outside `/Applications`) and runs it with `--ensure-installed` (`core/src/daemonInstall.ts`). Deleting the app removes the daemon's service (`daemon/src/lib/appRemoval.ts`). The daemon updates with the app. [Lifecycle](lifecycle.md#install) has the details.

Source: `daemon/src/daemon/{index,session,codexSession,persona,tier,fileWatch,cron,cronPrompt,seeds}.ts`, `daemon/src/lib/{config,registry,owner,childEnv,appRemoval}.ts`, `daemon/src/lib/coreBrain.js`, `core/src/brain.ts`, `core/src/{daemon,daemonGraph,daemonInstall,agentEnvFile,agentCliNote,installedTools,claudeWhich}.ts`, `core/src/schema/settingsSchema.ts`, `app/src/daemon/{DaemonListPage,DaemonInboxPage,DaemonCronsPage,DaemonServicesPage,DaemonLogPage,createDaemonPoll,DaemonLog,DaemonLogRow,logDetail,activityLine,DaemonCrystal,daemonCrystalModel,daemonState}.ts*`
