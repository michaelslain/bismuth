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
| Daemon page | The app's view of all of it | below |

[Communication](communication.md) covers how memory reaches agent sessions and how several devices share one daemon. [Storage](storage.md) lists every file. [Lifecycle](lifecycle.md) covers the service, boot and shutdown.

## Name the daemon and set its personality

`identity.md` holds the daemon's name and personality. The `name` in the frontmatter labels the `.daemon` folder in the file tree, the daemon page, and the `You are <name>.` line every daemon session starts with. The body is the personality, added to the system prompt of every cron and page session.

```markdown
---
name: daemon
---

A persistent personal-assistant daemon for this Bismuth vault, running continuously in the
background with durable memory.
```

Edit the file like any note, or hover the daemon's name on the daemon page and choose **edit**. The daemon reads the body fresh for each session, so an edit applies to the next cron or page. The name defaults to `daemon` when the file is missing or has no `name`. A new vault gets a default `identity.md`; the daemon never overwrites one that exists.

## Choose the backend: Claude or Codex

`daemon.backend` picks the agent CLI that runs a vault's daemon sessions: `claude` (the default) or `codex`. The key is a request, not a guarantee. Only Claude Code can enforce [the vault's visibility settings](../vault/visibility.md) on an unattended session, so a vault with any `hidden` or `chat-only` note runs on Claude whatever the key says. The daemon logs the downgrade, and it appears in the result note of an approved page and in the notification of a cron with `notify: true`. The refusal does not stop crons. Clear the vault's hidden notes to run Codex.

Codex runs through your own installed `codex` command. The daemon gives Codex its own home in `~/.bismuth/daemon/codex/<id>`, outside the vault, whose `auth.json` links to yours. A login kept in the OS keyring is not used: set `cli_auth_credentials_store = "file"` in `~/.codex/config.toml` and run `codex login`. If you opt in with `codex.writeAgentsMd`, the daemon also keeps a managed block in the vault's `AGENTS.md`.

## Let daemon sessions use your own MCP servers

Daemon sessions get exactly one MCP server, Bismuth's, aimed at the vault. Your other MCP servers and plugins stay out because a cron runs unattended with permissions bypassed. Set `daemon.inheritUserMcp: true` to add the MCP servers and plugins from your own Claude Code user configuration (`~/.claude.json` and `~/.claude/settings.json`). Every cron then holds every tool those servers expose, with no confirmation prompt. Project and local scope are never loaded: a daemon session runs with the vault as its working directory, so a `.mcp.json` inside your notes would otherwise execute unattended.

## Daemon page

The daemon page is the tab with id `::daemon`. Open it with the **Open daemon** command, the inbox button in the sidebar toolbar, the status bar's inbox readout, or the **Review** action on a "pages ready for review" toast.

The left column is the daemon: a face, its name, and a chat. The right column has these boxes.

| Box | Rows | Actions |
|---|---|---|
| inbox | One line per open page: status dot, title, age | Click to open the page; `[ archive ]` on hover deletes it |
| crons | Name, schedule in words with its day and time (`sundays at 18:00`, `weekdays at 17:00`) or watched path, last result | Click to open the definition; `[ run ]` and `[ off ]` (`[ on ]` when disabled) on hover; right-click for Run now, Enable or Disable, Delete; `[browse templates]` opens the [templates page](crons-and-processes.md#add-a-ready-made-cron) |
| services | One per background process, `on` or `off` | Click to open the definition; `[ off ]` or `[ on ]` on hover; right-click for Enable or Disable, Delete |
| log | Recent activity events, newest first: time, name, what happened, then why (the run's trigger and model, a failure's reason, a skip's reason, the run's report line), and how many files a finished run changed. The doctor's repairs appear as `doctor` rows | Hover a row for its `[x]`, which deletes the entry at once with an undo toast. Click a row to unfold its detail; from there `[ open ]`, `[ copy path ]` and `[ delete ]` on the log file |

A log row unfolds to show the event's time to the second, its kind, exact duration and cause, the log file it lives in (`.daemon/logs/activity-YYYY-MM-DD.jsonl`), and any detail text the daemon wrote, such as a failed run's error. Three actions act on that log file: `[ open ]` opens it in the editor, `[ copy path ]` copies its absolute path to paste into a chat or terminal, and `[ delete ]` removes this one entry from it at once, with an undo toast that writes it back. The cron or service and the other entries stay.

A finished cron, inbox page or button run also unfolds to the files it changed, each with a diff, and a `[put back]` button that undoes them all: [See and undo what a daemon run changed](run-changes.md).

Click a box heading to open that section across the whole page; Esc or **close** returns. Rows that need you (a due or failed page, a failed cron) sort first, and a box too short for its rows ends with a `+N more` line that opens the section. A trailing `N resolved` line opens resolved inbox pages, and disabled crons sort last, collapsed behind a `show N disabled` line that expands them in place. To add a cron, pick one on the templates page, or ask the daemon in its chat for a cron or a service and approve the command it runs.

The status at the top right is one of:

| Status | Meaning |
|---|---|
| `asleep // daemon is off` | `daemon.enabled` is false |
| `asleep // daemon not running` | Enabled, but the service is not up; run `bismuth daemon setup` |
| `waking // reading the daemon` | The page has not received its first snapshot |
| `working // dream +1` | A cron is running now, with a count of the others |
| `working // inbox page` | An inbox page is mid-run and no cron is |
| `watching // last: dream 12m ago` | Idle; the most recent run |
| `watching // nothing has run yet` | Idle; nothing has fired |

The status bar's `daemon:` readout shows the same state in one word: `off`, `not running`, `idle` (a `watching` status) or `working`.

The face changes with the same state, first match wins: asleep when off or not running; talking or thinking while the chat replies; waiting while you type in the chat; hurt when a cron failed in the last 30 minutes; busy while a cron or an approved page runs; alert when pages wait for review; idle otherwise.

The chat under the face is an ordinary Bismuth chat shown under the daemon's name. It is not the session that runs crons, and it does not use `identity.md`. Opening the page starts no session: the chat starts when you click or focus its composer, or move the pointer onto the controls row under it, so an agent that opens the page through app control cannot start one. Each start is a new conversation, except after `Mod+Shift+T`: reopening a closed daemon tab whose chat was running brings that conversation back. With the daemon off, the page shows the sleeping face and `set daemon.enabled: true in .settings to wake it`.

Once the chat holds a conversation, its controls row carries an `open in chat` icon (`↗`). It moves the conversation into its own chat tab, where it continues, and the daemon page goes back to its resting face so your next message there starts a new conversation. A reply that is still streaming moves with it and keeps streaming in the tab, and messages you queued behind it go too.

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
- The system prompt is the `claude_code` preset with the persona from `buildDaemonPersona` appended: `You are <name>.`, the `identity.md` body, the CLI note (`AGENT_CLI_NOTE`), when notes are restricted an advisory list of them, then the brain block (see [The persona carries the vault brain](#the-persona-carries-the-vault-brain)). The CLI note tells the session that the `bismuth` CLI does everything Bismuth does, that no `--vault` is needed inside the vault, that `bismuth --help` and `bismuth docs search` / `bismuth docs read` are the way to learn it, that the `bismuth calendar` commands read and change a calendar's events, never to run anything inside Bismuth.app, whose binary opens a second window, and not to open a note with a `#` heading repeating the title the editor already shows. Claude and Codex sessions both get it. When the `bismuth` MCP server is wired, `MEMORY_TOOLS_NOTE` follows the persona: it names the memory tools by their ids (`mcp__bismuth__remember`, `mcp__bismuth__recall`, `mcp__bismuth__forget`), says a prompt's bare `remember`, `recall` or `forget` means them, and has the session load them with ToolSearch before the first call, because Claude Code defers MCP tools.
- The model defaults to `haiku`, run through your own installed `claude` binary with its login (no API key). A cron's `model` and `effort` keys override the model and effort, and its `tier` key picks them by name (see [Cron tiers](#cron-tiers-map-per-backend)).
- `mcpServers` holds one `bismuth` server: `~/.bismuth/bin/bismuth-mcp` with `BISMUTH_VAULT`, `BISMUTH_MEMORY_DIR`, `BISMUTH_DOCS_DIR`, `BISMUTH_CLI`, and the two channel stamps. `settingSources` is `[]`, or `['user']` when `daemon.inheritUserMcp` is true. The programmatic `bismuth` entry wins a name collision with your own, so the vault stamps hold either way.
- When the vault restricts any note, the options add `managedSettings.permissions.deny`, a sandbox with `denyRead` on the restricted files, and `disallowedTools` for `Grep` and `Glob`, because an unscoped whole-vault scan returns a hidden file's lines. The `bismuth_cli` tool stays available: it runs through the same visibility gate as `bismuth` in the session's own shell.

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

`resolveDaemonBackend` is the one place a backend is chosen. Only `claude` is in `DAEMON_BACKENDS_WITH_VISIBILITY_GATE`, so any other request with a restricted note count above zero returns `claude` plus a refusal string. `sendMessage` returns that string as `backendRefusal` for callers to show.

The Codex path (`daemon/src/daemon/codexSession.ts`) spawns `codex exec` directly, with `--sandbox workspace-write`, `--cd <vault root>`, `approval_policy="never"` and `developer_instructions` set to the same persona text, on every call. Thread continuity is `<vault>/.daemon/codex-session-id`, separate from Claude's `session-id`. `CODEX_HOME` is `codexHomeDir`, a per-vault folder in the machine directory, where `linkCodexLogin` links `auth.json` to your own, and `buildCodexEnv` always sets `BISMUTH_MEMORY_DIR`, `BISMUTH_VAULT` and `BISMUTH_AGENT_CHANNEL`. The effort values are `minimal`, `low`, `medium`, `high` and `xhigh`.

### How the app reads the daemon

Core reads and lightly writes the daemon's files; it never calls the daemon process. `daemonSnapshot()` in `core/src/daemonGraph.ts` reads a vault's crons, processes and identity for `GET /daemon/snapshot`, and `daemonGraph()` turns the same snapshot into the CLI graph. Liveness is machine-level (`daemon.pid` plus a signal-0 check), while crons and processes are per vault. A process's `running` field is always false in the snapshot, so the app shows a service as live when it is enabled and the daemon is up. Every reader returns an empty value instead of throwing, so a daemon that has never run does not break core.

`app/src/daemon/DaemonPageHost.tsx` polls `GET /daemon/snapshot` every 4 seconds and `GET /daemon/logs` every 5 seconds while the page is mounted and the daemon is enabled, and skips ticks while the document is hidden. The inbox list is the app-wide `GET /daemon/pages` poll. The chat is armed by a trusted pointer or focus event on its composer, or a trusted `pointerover` on the controls row (`daemonChatArming.ts`); the row is `inert` until then. Arming forgets the remembered daemon session unless `resumeDaemonChat` marked the page, which `reopenClosedTab` does for a tab closed with the chat armed (`daemonChatArm.ts`). The `open in chat` icon moves the live session: in one `batch`, `moveChatSession` (`app/src/chat/chatSessions.ts`) re-keys the retained `ChatSession` from `daemon` to a new chat id, the host dispatches `bismuth-open-chat` so App opens the `::chat:<id>` tab, and `disarmDaemonChat` drops `daemon` from the retained set. The session keeps its socket and backend chat id, so the server's session and any turn in flight carry on. `ChatSession.moveTo` moves the per-chat state keyed by the id (title, name, origin, colour, busy/composing/speaking activity) and `moveConversationPrefs` (`app/src/chat/chatHandoff.ts`) moves the stored session id, provider and model. The next daemon session binds to a fresh backend id while the moved one still holds `daemon` (`initialBackendChatId`), because binding to it would rebind the server's session to the new socket.

### Install and update

The bundled app ships the compiled daemon. On every launch it links `~/.bismuth/bin/bismuth-daemon` to that build (a copy on Linux or outside `/Applications`) and runs it with `--ensure-installed` (`core/src/daemonInstall.ts`). Deleting the app removes the daemon's service (`daemon/src/lib/appRemoval.ts`). The daemon updates with the app. [Lifecycle](lifecycle.md#install) has the details.

Source: `daemon/src/daemon/{index,session,codexSession,persona,tier,fileWatch,cron,cronPrompt,seeds}.ts`, `daemon/src/lib/{config,registry,owner,childEnv,appRemoval}.ts`, `daemon/src/lib/coreBrain.js`, `core/src/brain.ts`, `core/src/{daemon,daemonGraph,daemonInstall,agentEnvFile,agentCliNote,installedTools,claudeWhich}.ts`, `core/src/schema/settingsSchema.ts`, `app/src/daemon/{DaemonPage,DaemonPageHost,DaemonHub,DaemonLog,DaemonLogRow,logDetail,activityLine,daemonFaceModel,daemonPageModel}.ts*`, `app/src/chat/{chatHandoff,chatSessions}.ts`
