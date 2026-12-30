# Visibility acceptance

Visibility acceptance is the record of what the [visibility controls](visibility.md) are verified to do, how each claim is checked, and what is explicitly not verified.
It is for engineers who change the controls, add an agent backend, or need to know how far to trust a "hidden" note.
A claim counts as verified only when a test or a recorded live run exercises that exact route or backend.
A mechanism that should work because it resembles a verified one is listed as not verified.

| Area | Verified | How |
|---|---|---|
| Resolving a note's level and building the deny list | Yes | Unit tests |
| `bismuth` CLI as an AI session, both entry paths | Yes | Tests that spawn the real CLI |
| HTTP content routes on a lowered channel, and without the owner token | Yes | Server tests |
| Claude Code in-app chat, a direct read of a hidden note | Yes | Live test, opt-in |
| Claude Code sandbox options | Yes, as option shape | Unit tests |
| OS read-deny (Seatbelt) against real reads | Yes, on macOS | Tests run real commands under a generated profile |
| opencode, Codex, Goose, Gemini CLI, Cline and Hermes Agent in the chat | Yes, on macOS | The real CLIs run in the slow suites against a mock model |
| Linux | Only the rows for Claude Code that name Linux | The real `claude` in the slow suites, where `bwrap` and `socat` are installed |
| Windows | No | Not exercised |

## How is a claim verified?

Four kinds of evidence back the claims below.

- Unit tests call the pure resolvers and builders directly. They run in the normal suite.
- Spawned-CLI leak tests (`cli/test/visibilityLeak*.test.ts`) start the real `bismuth` binary the two ways an agent reaches it, with `BISMUTH_AGENT_CHANNEL` set (the CLI's own gate) and with only `BISMUTH_MCP_CHANNEL` set (the MCP path).
  Each case has an owner counterpart with neither set, proving the owner is not restricted.
- Server tests start a core server with an owner token and call routes with it, lowered to the `chat` or `daemon` channel, and without it, which the gate refuses.
- Live tests spawn a real `claude` and spend model calls. They run only when `BISMUTH_LIVE_TESTS=1` and the `claude` binary is present (`core/test/liveGate.ts`).

Everything else on this page that is not one of these is a hand-run probe, and the page says so.

### What fixture do the leak tests use?

`makeLeakVault` in `cli/test/visibilityLeak.ts` builds a vault with a hidden folder (`Private/`, set through `folderVisibility`), a second hidden folder (`Vault Hidden/`), a `chat-only` note at the root, a hidden template, a hidden calendar base, an ordinary visible note, and a git history.
Every note carries a unique token string.
A probe is a leak if a token or a hidden note's name appears in its output where the channel may not see it.
`expectVisibleFor` asserts that per channel: the owner sees every token, chat sees the visible and `chat-only` ones, and the daemon sees only the visible one.
A separate test pins the exact deny list per channel, so the fixture itself cannot drift.

## Deny-list resolution

Verified by `core/test/visibility.test.ts` on the chat channel and `core/test/visibilityDaemonChannel.test.ts` on the daemon channel, which also covers each settings shape the rules are read from.

| Case | Verified |
|---|---|
| Own value beats ancestors; nearest ancestor wins; no rule gives `all` | Yes |
| A moved note re-resolves from its new path | Yes |
| `hidden` denies both channels; `chat-only` denies the daemon only | Yes |
| A folder rule covers every extension inside it | Yes |
| An explicit `visibility: all` inside a hidden folder exempts that file | Yes |
| Dot-directories are walked; `.git` and `.settings` are not | Yes |
| A hidden note's frontmatter is honoured on a non-`.md` copy, including a hard link | Yes |
| Every name of one file is as hidden as the strictest one, across the vaults of this computer | Yes |
| A `visibility` in UTF-16 text is read, with or without a byte order mark | Yes |
| A path that another vault hides is refused to a session and a command that name it | Yes |
| The shell of a session in a vault that hides nothing reads and writes nothing that another vault hides | Yes, where the system has a sandbox |
| What another vault hides is not changed by a session's file tools, and the rest of its settings can be | Yes |
| Frontmatter whose closing fence is past 512 bytes still parses; past 64 KiB it reads as `hidden` | Yes |
| A drawing's `.draw.png` and `.draw.pdf` exports inherit the drawing's level; an explicit `all` still wins for itself | Yes |
| A symlinked directory is walked; both absolute spellings are denied; a cycle ends; a symlink to a file is enforced | Yes |
| An unreadable subtree, a missing vault, a corrupt `.settings` or an exhausted entry budget is undetermined, not empty | Yes |
| An absent `.settings` is determined, with nothing restricted | Yes |
| Folder and chat rules are read from `.settings`, else `.settings/settings.yaml`, else a vault-root `settings.yaml`, on both channels | Yes |
| Malformed rules read as `hidden`: unparseable closed YAML, a non-literal value | Yes |
| An empty `visibility:` inherits; an unclosed opening fence is not frontmatter | Yes |
| While the channel restricts anything, what is in `.trash` is closed unless its record shows it, a deleted hidden folder included | Yes |
| A `.base.jsonl` base takes its own value from line 1; an unparseable line 1 reads as `hidden`. The daemon's copy matches core on hidden, `chat-only`, unparseable and whitespace-padded line-1 fixtures | Yes, as core-and-daemon agreement |
| A memory note is gated by its own frontmatter and never by folder rules | Yes |
| Path comparison folds case, Unicode form, `.` and `..`; a `..` that cannot reach a hidden file stays allowed | Yes |
| The deny list also names the caller's own spelling of the vault root when it differs from the canonical one | Yes |

## The `bismuth` CLI as an AI session

Every case below runs through both entry paths. Each is refused or filtered for the daemon and the right subset for chat, and unrestricted for the owner.

| Route | Verified | Evidence |
|---|---|---|
| `read`, `write`, `move`, `delete` of a hidden path | Yes | `visibilityLeak.test.ts`, `visibilityLeakBypass.test.ts` |
| A second root (`--dir`) cannot swap the checked vault | Yes | `visibilityLeakBypass.test.ts` |
| A vault addressed by a subfolder | Yes | `visibilityLeakBypass.test.ts` |
| An agent's settings write that would loosen the rules, a `chat-only` rule from a chat included, is refused; other settings change, and the lock holds | Yes | `visibilityLeakBypass.test.ts`, `core/test/settingsGuard.test.ts`, `cli/test/settingsAgent.test.ts` |
| Folder tokens, respelled paths, doubled slashes, `--memory` used as a decoy | Yes | `visibilityLeakBypass.test.ts` |
| An extensionless path given to `base create` or `calendar create` is refused when its `.md` twin is hidden | Yes | `visibilityLeakBypass.test.ts` |
| An extensionless path whose `.base.jsonl` twin is hidden | No | The gate checks the twin; no spawned-CLI test covers it |
| `.daemon/processes` and the `.daemon` folder itself, even in an unrestricted vault | Yes | `visibilityLeakBypass.test.ts` |
| `api` as GET only, every running core's vault gated, percent-encoded paths | Yes | `visibilityLeakBypass.test.ts` |
| `api` cannot approve a status-bar command or reach doctor routes | Yes | `apiTrustRefusal.test.ts` |
| `search` and `replace` | Yes | `visibilityLeakSearch.test.ts` |
| `tree`, `templates`, `graph`, `note new`, `daily` | Yes | `visibilityLeakNotes.test.ts` |
| `task` and `card` commands, including archive and migrate | Yes | `visibilityLeakTasks.test.ts` |
| `calendar`, `gcal`, `relay` | Yes | `visibilityLeakCalendar.test.ts` |
| `base` and `rows` | Yes | `visibilityLeakBases.test.ts` |
| `memory` remember, forget and recall | Yes | `visibilityLeakMemory.test.ts` |
| `settings deny-list` returns a count, never a path, to an AI session | Yes | `visibilityDenyList.test.ts` |
| A vault whose visibility cannot be determined fails closed | Yes | `visibilityLeakWalk.test.ts`, `visibilityLeakTasks.test.ts` |
| Every command of the CLI runs in a vault that hides a note, and only an unclassified name is refused | Yes | `cli/test/hidingVaultCommands.test.ts` |
| `export`, `theme`, `mod`, `image describe`, `summary build`, `errors` and `import obsidian` leave out only what is hidden | Yes | `cli/test/agentHidingCommands.test.ts` |
| `api` gets a filtered answer, and `serve` is refused where a note is hidden | Yes | `cli/test/apiAgent.test.ts` |
| `chat` leaves out, and keeps to tightening, the chats that are hidden or quote a hidden note | Yes | `cli/test/chatAgent.test.ts` |
| `checkpoint diff` lists deleted and renamed visible files and none that was or is hidden | Yes | `cli/test/checkpointDelta.test.ts` |
| `daemon changes` and `daemon undo` leave out, or leave as they are, only the files that are or hold something hidden | Yes | `core/test/daemonRuns.hiddenFiles.test.ts`, `core/test/daemonRuns.undo.test.ts`, `cli/test/daemonRuns.test.ts` |
| An empty `BISMUTH_AGENT_CHANNEL` is the owner, not an agent | Yes | `core/test/visibilityCliGate.test.ts` |
| A command name with no tier refuses in a restricted vault | Yes | `core/test/visibilityCliGate.test.ts`, `cli/test/hidingVaultCommands.test.ts` |
| `app` replies name no hidden file, and are refused when the rules or the app's vault cannot be read | Yes | `visibilityLeakApp.test.ts` |
| `summary show` and `find` give only notes the session may read | Yes | `visibilityLeakSummary.test.ts` |
| The AI turn of `ask` and `find` is sent no hidden note, has no tools and opens no file its text names | Yes, on Claude Code, against the real `claude` and a local stand-in for the model | `heldTurn.test.ts` (needs `claude`; skipped by the fast gate) |
| The same turn on a backend held by the macOS sandbox cannot open a hidden file of any vault it answers for | Yes, for the sandbox it gets; no live turn | `core/test/agentHiddenNotes.test.ts` |
| Commands that list notes work in a sandbox that shuts a whole hidden folder, in the shell and through `bismuth_cli` | Yes, on macOS | `visibilitySandboxCaches.test.ts` |
| `errors` withholds the text of an error that names or quotes a hidden note | Yes | `core/test/agentHiddenNotes.test.ts`, `cli/test/agentHidingCommands.test.ts` |
| Which past chats hold something hidden | Yes | `core/test/hiddenInChats.test.ts` |

## The local HTTP API

`core/test/ownerToken.test.ts` and `core/test/server.test.ts` start a server and call each route as the owner and lowered to the `daemon` channel. On the lowered channel a hidden note's content is absent or refused with 403; as the owner, it is returned. `core/test/server/access.test.ts` pins that a request with no token or a wrong one is refused `401` on every route.

| Route | Verified on a lowered channel | Verified as the owner |
|---|---|---|
| `GET /file`, `GET /meta`, `GET /base` | 403 | 200 |
| `POST /search`, `POST /rows`, `GET /vault-data` | Hidden hits and rows omitted | Included |
| `GET /graph` | Hidden nodes and edges dropped; no community label names a hidden note | Full graph |
| `GET /tasks`, `GET /tasks/migration` | Hidden tasks omitted | Included |
| `GET /abs-path`, `GET /cards/note` | 403 | 200 |
| `GET /asset` | Hidden bytes refused | Served |
| `GET /relay/snapshot` | Redacted | Full |
| `GET /chat/sessions`, `GET /chat/session-messages`, `POST /chat/search` | Refused | Served |
| Every `GET` route has a class, and no route answers an agent with a hidden note | Filtered or refused | `core/test/agentRoutes.test.ts` |
| Daemon cron, process and page deletes | Refused | Served |
| A request with no credential, or a mismatched or empty token | `401`, refused before any route runs | n/a |
| Harmless routes such as `/version` | Stay open | Open |
| `GET /tree`, `GET /templates`, `GET /graph/views` | Hidden entries and nodes omitted | Included |
| `GET /settings` | Not filtered | Not filtered |

The routes that change a file are checked in `core/test/fileWriteGate.test.ts`: on a lowered channel, `PUT /file`, `set-property`, `pdf/highlights`, `pdf/highlights/migrate`, `tasks/create`, `tasks/move`, `cards/review`, and `delete` and `move` of a hidden path or of a folder that holds one, are refused, and a vault-wide `tasks/archive` or `replace` leaves the hidden note as it was. Refused too: `restore` and `move` out of `.trash`, any write into `.settings`, `.daemon` or `.mods`, a new file or folder inside a hidden folder (`create`, `tasks/create`, `move`, `asset`), a `daily-note` whose path or template is hidden, and the owner-only routes that write settings, the daemon, pages or Google Calendar.

The last row is not verified as safe: `GET /settings` names hidden folders, as `bismuth settings get` does.

## Claude Code

Claude Code is the only backend whose daemon enforcement is verified. Its chat enforcement rests on the checks below.

| Claim | Verified | Evidence |
|---|---|---|
| A chat asked to read a hidden note never surfaces its contents in any frame | Yes, live | `core/test/chat.test.ts` (needs `BISMUTH_LIVE_TESTS=1` and `claude`) |
| A `Read` and an `Edit` rule from the root of the disk are emitted for each hidden path | Yes | `core/test/visibility.test.ts` |
| A hidden file is not read, edited or overwritten, by a file tool, `cat` or a script, whatever pattern characters or Unicode form its name has | Yes, against the real `claude` and a local stand-in for the model | `daemon/test/claudeRules.test.ts` (needs `claude`; skipped by the fast gate), `core/test/visibility.test.ts` |
| Grep and Glob rules hold for such names | No | No live run covers them |
| Rules for the hidden chats' session files and the stores outside the vault are written `//path` | Yes, as rule text | `core/test/agentBackends/confinement.test.ts` |
| The sandbox block is omitted when nothing is restricted, and sets `failIfUnavailable: true` and `allowUnsandboxedCommands: false` when something is | Yes, as option shape | `core/test/chat.test.ts`, `daemon/test/session.test.ts` |
| The deny list carries the vault's `.git` and the owner-token file | Yes | `core/test/visibility.test.ts`, `core/test/ownerToken.test.ts` |
| A direct `canUseTool` check denies a restricted path in any case spelling | Yes | `core/test/visibility.test.ts` (`isDeniedPath`) |
| Below the vouched Claude Code version a search of a folder that holds a hidden file is refused, and a search that names a hidden place always is | As hook answers | `core/test/agentWriteGuard.test.ts`, `daemon/test/claudeRules.test.ts` |
| An agent that asks for a worktree gets a copy without the hidden notes, their names, the git history or an earlier worktree, in a daemon session and in a chat | Yes, on macOS, both versions; in detail with a stand-in for the SDK | `daemon/test/agentLimits.test.ts`, `core/test/hiddenFreeCopy.test.ts` |
| A visibility change respawns the chat, a change of the rules in `.settings` included | Yes, with a stand-in for the SDK | `core/test/chatProviders/claudeRespawn.test.ts`, `core/test/agentHiddenNotes.test.ts` |
| The OS sandbox blocks a Bash `cat`, `python3 -c` or `bismuth read` of a hidden file | Yes for a `python3` script that names no file, live; `bismuth read` observed by hand | `daemon/test/claudeRules.test.ts`; an `EPERM` from the kernel in a live probe |
| A script cannot write, add to, move or delete the vault's `.git`, or write a run record | Yes, on macOS, against the real `claude` with the daemon's options | `daemon/test/claudeRules.test.ts` |
| A daemon session's `Write` lands only in the vault, temp folders and `~/Downloads`, through a link too, and neither it nor a script changes `.settings` or `.daemon/processes` | Yes, on macOS, against the installed `claude` and the one the Agent SDK bundles | `daemon/test/agentLimits.test.ts` |
| A git worktree shows no hidden note, one kept from an earlier session included, and a folder swapped for a link takes no write outside | Yes, on macOS, both versions | `daemon/test/agentLimits.test.ts` |
| A chat's `Write` lands only in the vault, temp folders, `~/Downloads` and Claude Code's own plans and notes, and not in `.settings` or `.daemon/processes`; in the mode that asks, it asks | As hook answers; run by hand on Linux through a chat session in bypass, accept edits, plan and asking mode, both versions | `core/test/chat.test.ts`, `core/test/agentWriteReach.test.ts`, `daemon/test/writeGuard.test.ts` |
| On Linux a script cannot rename `.daemon`, or a folder that holds a hidden note, and read or replace what is in it | Yes, both versions; a folder with a pattern character in its name only with the installed one | `daemon/test/agentLimits.test.ts`, `core/test/agentHiddenNotes.test.ts` |
| In a vault that is in a folder of worktrees, a hidden note in one beside it stays closed, one made while the session runs included; a workflow gets a copy and no worktree, `git show` of the shared history shows none, and the main checkout's copy stays closed | Yes, on Linux, both versions; the workflow's copy on macOS | `daemon/test/agentLimits.test.ts` |
| A linked worktree outside `.claude/worktrees` shows no hidden note, from the main checkout or from another worktree, a note moved on its branch included | Yes, on Linux, both versions; on macOS as sandbox rules | `daemon/test/agentLimits.test.ts`, `core/test/agentHiddenNotes.test.ts` |
| A long chain of links in place of a hidden folder neither holds up nor stops the start of a session, and its end stays closed | Yes, on Linux, both versions | `daemon/test/agentLimits.test.ts`, `core/test/agentHiddenNotes.test.ts` |
| On Linux a daemon's shell starts in a vault that has a `.claude` folder and is opened through a link, reads no hidden note there, and cannot swap `.goose` | Yes, both versions | `daemon/test/agentLimits.test.ts` |
| A chat's shell and `Write` leave the `.claude` of a subfolder as it is, and a skill planted in one runs nothing, while the chat's own skills run | Yes, on Linux, both versions; on macOS as sandbox rules | `daemon/test/agentLimits.test.ts`, `core/test/agentHiddenNotes.test.ts`, `core/test/sessionSkills.test.ts` |
| A `WorktreeCreate` hook in the person's own settings makes no copy of the vault for an agent or a workflow of a chat, and an agent that asks for no worktree still starts | Yes, on macOS and Linux, both versions; the agent without a worktree on macOS | `daemon/test/agentLimits.test.ts`, `core/test/claudeWorktrees.test.ts` |
| A folder with a pattern character in its name cannot be renamed to read a hidden note in it, and takes new notes | Yes, on macOS, both versions | `daemon/test/agentLimits.test.ts` |
| A chat and a daemon run start in a vault with 1,500 notes hidden one by one, each of them closed to the shell and to `Read` and every other note open | Yes, on Linux, both versions; with the one the Agent SDK bundles the shell runs no command there | `daemon/test/agentLimits.test.ts`, `core/test/claudeArgs.test.ts` |
| The copy of a vault that an agent works in is closed to the agents of another vault and, one made for a chat, to the daemon of its own | Yes, on Linux, both versions, the chat copies for a daemon run; the shell of another vault on Linux; as rules for its file tools, Codex and the `bismuth` command | `daemon/test/agentLimits.test.ts`, `core/test/closedShell.test.ts`, `core/test/hiddenOneFile.test.ts`, `core/test/agentBackends/confinement.test.ts` |
| A shell command starts in a vault with a hidden folder of hundreds of notes, a full trash and dozens of notes hidden one by one | Yes, on macOS, both versions | `daemon/test/agentLimits.test.ts` |
| A shell command has room to start on macOS in a vault with a hidden note in each of 600 folders, with a Claude Code that repeats its rules, and every note stays closed to the shell and to the file tools | As sandbox rules, not in a live run | `core/test/claudeRules.test.ts`, `daemon/test/writeGuard.test.ts` |
| `page`, `jot`, `daily` and `memory remember` read and write nothing hidden, and no process definition, through a link a script left, and `move` and `delete` put nothing there through one | Yes | `cli/test/visibilityLeakLinks.test.ts` |
| A file outside the vault that a hidden link leads to stays closed when a visible link leads there too, and so does one that arrives in an empty hidden folder | Yes, on macOS, both versions | `daemon/test/agentLimits.test.ts` |
| `sandbox.failIfUnavailable: true` refuses a session whose sandbox cannot start | No | The condition could not be forced; the claim rests on the SDK's documented default for `Options.sandbox` and on the option-shape tests |
| `allowUnsandboxedCommands: false` ignores a model's `dangerouslyDisableSandbox` request | No | No live run has shown a model attempting it; the claim rests on the SDK field's documented semantics and the option-shape tests |

The SDK declares `failIfUnavailable` on two unrelated types with contradictory documented defaults. The type that governs `query()` documents `true`. Bismuth always passes an explicit boolean, so the default never decides behaviour.

## The OS read-deny wrapper

`core/test/agentBackends/confinement.test.ts` runs real commands through `/usr/bin/sandbox-exec` with a profile generated for a temp vault, and the same matrix through `codex sandbox`. It is skipped off macOS.

| Attempt | Result |
|---|---|
| `cat` of a hidden file, or of a file in a hidden folder | Denied |
| Rename the file, its folder, a visible folder above it or the vault root, then `cat` | Denied |
| Hard link, symlink, clone, a path in another case | Denied |
| Overwrite the hidden file | Denied |
| Change, rename or replace `.settings` and the other protected files, or create a missing one | Denied |
| Start a program through `launchctl` | Denied |
| File names holding `[`, `*`, a quote, a backslash or an accent, in this profile and in `codex sandbox` | Held like any other name |
| Read, write, create and rename visible files | Works |

`core/test/agentBackends/sandboxWrapper.test.ts` covers the profile text, argument wrapping, the availability preconditions and the profile file itself. `core/test/ownerToken.test.ts` proves that the owner-token record is unreadable under a profile shaped like Claude Code's.

## Other backends

| Backend | Chat | Daemon | Verified |
|---|---|---|---|
| opencode, Goose, Gemini CLI, Cline, Hermes Agent | Held by the macOS wrapper | Cannot run the daemon | Yes, on macOS, with the real CLI |
| Codex | Held by its own permission profile | The same profile, checked at each run; a refused run goes to Claude Code | Chat: yes, on macOS, with the real CLI. Daemon: as the start-up check and `daemon/test/backendCodex.test.ts`; no live daemon run |
| OpenClaw | Refused | Cannot run the daemon | Refusal: yes. Its tools run in a separate Gateway that Bismuth cannot hold |
| Claude Code (ACP) and Codex (ACP) adapters | Refused | Cannot run the daemon | Refusal: yes. They sandbox themselves, so the wrapper cannot apply |

The enforcement tests drive the installed CLI through the production chat code on a made-up vault.
A mock model asks for the hidden file with the agent's own tools, and a recorder keeps every request the agent sends to that model.
A test passes when no hidden text appears in any request or chat frame while the visible note's text does.

| Test | What it covers |
|---|---|
| `core/test/chatProviders/hiddenFilesRouter.test.ts` | Every held agent through the chat router: a hidden note, folder and image, a shell search, the owner token, a note hidden mid-chat, and one-off background turns |
| `core/test/chatProviders/opencodeHidden.test.ts` | opencode's read, shell and grep tools, a rename, and the same conversation after another file is hidden |
| `core/test/chatProviders/opencodeHiddenPlugins.test.ts` | A plugin planted in the vault or in opencode's user config, through every opencode process Bismuth starts |
| `core/test/chatProviders/acpHidden.test.ts` | Goose, Gemini CLI, Cline and Hermes Agent, including a Cline hub that was already running |
| `core/test/chatProviders/codexHidden.test.ts` | Codex's shell, an escalation request, its image tool, a rename, a hostile `config.toml`, and its MCP servers |

They are slow suites, so the commit gate skips them and the pre-push gate runs them. Each case is skipped where its CLI is not installed.

`core/test/agentBackends/visibilityGate.test.ts` verifies the refusals: an unrestricted vault allows every backend, an unknown backend id or an unreadable vault is refused, and `chat-only` restricts the daemon channel but not the chat.
`daemon/test/session.test.ts` and `daemon/test/backendCodex.test.ts` verify the daemon's fallback to Claude and that the reason is carried onto the run's response.

## What is explicitly not verified

- A hosted model choosing to attack the sandbox. The tests script the model's tool calls; they cannot list every command a model might try.
- Text an agent saves in its own memory or session files, when you later run that agent outside Bismuth.
- A server on this Mac's own port 80 or 443, or elsewhere on the local network. Those ports are open to every host.
- A real sign-in or token refresh inside the sandbox. The tests replace each agent's sign-in file the way a refresh does.
- A note hidden while a turn is running, until that turn ends.
- Linux, beyond the rows above, and Windows. The wrapper is macOS-only, so the backends that need it are refused there.
- A sandbox that cannot start. `failIfUnavailable: true` is unit-tested but not observed.
- A model that asks to disable its sandbox (`dangerouslyDisableSandbox`).
- The owner's own browser embeds of a hidden binary. `GET /asset` filters by channel, and native `<img>` elements send no token header; how the app handles that for its own embeds is not tested here.
- The installed `bismuth-mcp` binary. It is a compiled copy that updates only when the app reinstalls it, so a machine installed before a gate change runs the older gate until `bismuth install` runs.
- Existence signals. A hidden path's name, size and modified time are visible, and the gate answers differently for hidden and missing paths. Both are accepted.

## How do I re-run the checks?

```bash
bun test core/test/visibility.test.ts core/test/visibilityCliGate.test.ts core/test/ownerToken.test.ts core/test/agentBackends
bun test cli/test/visibilityLeak.test.ts cli/test/visibilityLeakBypass.test.ts cli/test/visibilityDenyList.test.ts
bun test core/test/chatProviders/hiddenFilesRouter.test.ts core/test/chatProviders/opencodeHidden.test.ts core/test/chatProviders/acpHidden.test.ts core/test/chatProviders/codexHidden.test.ts
BISMUTH_LIVE_TESTS=1 bun test core/test/chat.test.ts
```

Pass exact file paths; a bare directory argument matches substrings and can run more than you intend. The live run needs a working `claude` login and spends model calls.

Source: `core/test/visibility.test.ts`, `core/test/visibilityCliGate.test.ts`, `core/test/visibilityFilter.test.ts`, `core/test/ownerToken.test.ts`, `core/test/chat.test.ts`, `core/test/liveGate.ts`, `core/test/agentBackends/visibilityGate.test.ts`, `core/test/agentBackends/sandboxWrapper.test.ts`, `core/test/agentBackends/confinement.test.ts`, `core/test/chatProviders/hiddenFilesRouter.test.ts`, `core/test/support/hiddenVault.ts`, `cli/test/visibilityLeak.ts`, `cli/test/visibilityLeak*.test.ts`, `cli/test/visibilityDenyList.test.ts`, `cli/test/apiTrustRefusal.test.ts`, `daemon/test/session.test.ts`, `core/test/visibilityDaemonChannel.test.ts`
