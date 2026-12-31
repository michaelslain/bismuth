# Bismuth CLI reference

`bismuth` is the shell interface to a vault: read and write notes, query and edit Bases, manage calendars, tasks and flashcards, run the daemon, and drive an open app window. It suits scripts, agents, and working without the app.

Commands that touch files run headlessly against the vault directory, and a running app's file watcher picks the writes up live.
A few commands call a running server instead; [Which commands need a running server](#which-commands-need-a-running-server) lists them.
For where the CLI sits among the workspaces, see [architecture](../overview/architecture.md).

```bash
export BISMUTH_VAULT=~/vault
bismuth search "neural net" --pretty
bismuth task toggle "Projects/Todo.md" 12
bismuth calendar add Calendar.md --date 2026-11-02 --title "Dentist" --start 09:00 --end 10:00
```

## Set the vault and other global flags

Most commands need a vault. The vault comes from the first of these that applies:

1. `--vault <dir>`
2. The `BISMUTH_VAULT` environment variable
3. The vault the working directory sits in: the nearest ancestor directory (or the directory itself) holding a `.settings` file

With none of the three, the command exits `1` with `error: no vault — run inside a vault, pass --vault <dir> or set BISMUTH_VAULT`. Only `.settings` marks a vault for this lookup; a `settings.yaml` does not.

Inside a vault, run `bismuth` with no vault flag:

```bash
cd ~/vault/Projects
bismuth task list --pretty
```

The visibility gate for agents checks the same root when no `--vault`, `--dir` or `BISMUTH_VAULT` is given, so an agent's shell in a vault is gated on that vault.

| Flag or variable | Applies to | Effect |
|---|---|---|
| `--vault <dir>` | nearly every command | Vault directory. Wins over `BISMUTH_VAULT` and the working directory. |
| `BISMUTH_VAULT` | nearly every command | Vault directory when `--vault` is absent. Wins over the working directory. |
| `--memory <dir>` | `graph`, `serve` | Memory (3rd brain) directory. Falls back to `BISMUTH_MEMORY`. The `memory` commands take `--memory` too but fall back to `BISMUTH_MEMORY_DIR`. |
| `--pretty` | every command that prints JSON | Indents JSON with two spaces. |
| `--api <url>` | server commands | Base URL of a running server. See [Which commands need a running server](#which-commands-need-a-running-server). |
| `--json` | `backends`, `backends setup-free`, `backends update`, `doctor` | Prints JSON instead of a readable report. |
| `--json '<body>'` | `api`, `row add`, `row update`, `row set`, `calendar` writes | A JSON object value for the command's body. A different flag from the one above. A number too large to keep every digit of, such as `9007199254740993`, is refused and nothing is written: write it as text. `row update` takes one that the row already holds in that field. |
| `BISMUTH_DAEMON_DIR` | `daemon` | Machine-level daemon directory. Default `~/.bismuth/daemon`. Per-vault crons and processes live under `<vault>/.daemon` and are addressed with `--vault`. |
| `BISMUTH_EMAIL_CONFIG` | `daemon email` | The email bridge's mail-account file. Default `~/.bismuth/email.json`. |
| `BISMUTH_MEMORY_DIR` | `memory` | Memory directory when `--memory` is absent. The app's terminal tabs set it. |
| `BISMUTH_DOCS_DIR` | `docs` | Directory of doc pages to read. Falls back to the repo's `docs/`, then `~/.bismuth/docs`. |
| `BISMUTH_INSTALL_SRC` | `install` | Source directory when `--src` is absent. |

`bismuth`, `bismuth --help` and `bismuth help` print every command with its summary, then the hint `most commands need a vault: run inside one, pass --vault <dir> or set BISMUTH_VAULT.`. `--help` or `-h` after a command prints that command's summary, usage and flags and runs nothing, such as `bismuth memory remember --help`. After words that only start commands, it prints the commands they start, at any depth: `bismuth task --help`, `bismuth daemon process --help`. `bismuth help <words>` prints the same as `bismuth <words> --help`. An unknown command prints `unknown command: …` plus the full list and exits `1`.

## Which commands need a running server

These commands call a running core server (the app, or `bismuth serve`) and fail with `could not reach a running Bismuth server at <url>` when none answers. Every other command works on files alone.

| Commands | Why a server |
|---|---|
| `api` | Calls any route. |
| `backends open` | Opens a terminal tab in the running app. |
| `app windows`, `app tabs`, `app open`, `app close`, `app focus`, `app rename`, `app pin`, `app reorder`, `app split`, `app scroll`, `app zoom`, `app run` | Drive a window through the server's `/ui/*` channel. `app commands` is the exception: it prints a list and needs nothing. |
| `chat list`, `chat read`, `chat search` | Read chat history through owner-only routes. |
| `gcal status`, `gcal connect`, `gcal sync`, `gcal disconnect` | The OAuth and sync lifecycle lives in the server. `gcal targets` and `gcal health` are headless. |
| `relay list` | The relay registry is in-memory in the server process. |
| `render pdf` | Only in a chat's sandboxed shell, where Chrome cannot start: the app renders the page. Anywhere else it renders on its own. |
| `update status`, `update apply`, `update cancel`, `update switch` | Self-update runs in the server. |

The server address resolves in this order:

1. `--api <url>`
2. `BISMUTH_API`
3. `CLAUDE_RELAY_URL` (set inside the app's terminal tabs)
4. The run registry in `~/.bismuth/run`, matched by the vault from the resolution order above (`--vault`, `BISMUTH_VAULT`, or the vault the working directory sits in; a relative path, a trailing slash or a symlink matches the same vault), else the single running core
5. `http://localhost:4321`

Inside a vault, `bismuth app tabs` therefore reaches the app serving that vault, even with several apps running.

A non-2xx reply fails with `<METHOD> <path> → <status>: <message>`, using the reply's `error` text when it has one.

## Understand owner identity on server commands

A server command presents itself as the vault owner when it can. It attaches an `X-Bismuth-Token` header holding the running core's per-boot secret, read from the core's run record in `~/.bismuth/run` (mode `0600`).

The token attaches only when the target host is loopback (`localhost`, `127.0.0.1`, `::1`) and a run record with the same port carries a token.
In every other case the CLI sends no header, the server refuses the request with `401`, and the CLI prints `the running Bismuth refused the request because the CLI could not find its token — restart Bismuth, or run this command as the same user that started it`.

In the shell of an agent whose vault hides nothing while another one does, the record is one in `~/.bismuth/run-shell`, with the [shell key](../api/http-reference.md#access) in place of the token.

Attaching the token does not check who is asking. The line between a person's shell and a Bismuth-spawned agent is the `BISMUTH_AGENT_CHANNEL` variable plus an OS-sandbox deny-read on the run record, covered in [visibility](../vault/visibility.md).

## Read the output

Every command prints through one helper.

| The command returns | Printed |
|---|---|
| Nothing | Nothing. |
| A string | The string as-is, such as `ok` or `wrote out.pdf`. |
| An object or array | One line of JSON, or two-space indented with `--pretty`. |

Errors print `error: <message>` to stderr and exit `1`. `base validate`, `theme validate`, `daemon setup`, `daemon update`, `daemon stop`, `daemon restart`, `daemon email status`, `daemon email test`, `backends setup-free` and `backends update` also exit `1` when their result reports failure, after printing it.

## Use the CLI as an AI agent

A process is an agent when `BISMUTH_AGENT_CHANNEL` is set to a non-empty value (`chat`, or anything else, which counts as `daemon`) or `BISMUTH_MCP_CHANNEL` is set. Bismuth sets these when it spawns an agent or the MCP server. A person's own shell sets neither and is never filtered.

The MCP tool `bismuth_cli` runs the same CLI in the agent session's working directory, through the same gate as `bismuth` typed in the session's shell. A flagless command there finds the vault the session sits in.

Channel `chat` hides notes marked `hidden`; channel `daemon` hides `hidden` and `chat-only`. A hidden note limits that note and never the vault: every command below runs in a vault that restricts something, and the CLI sorts them by how:

| Tier | Commands | Behaviour |
|---|---|---|
| Always runs | `backends` (except `backends update`, `backends config` and `backends open`), `backup`, `daemon` (except `daemon changes` and `daemon undo`), `docs`, `doctor`, `errors`, `feedback`, `sample`, `link-writes`, `old-copies`, `update`, `folder-icon`, `folder-visibility`, `settings`, `install`, `memory`, `page`, `uninstall`, `app`, `checkpoint advance`, `checkpoint ref` | Prints no hidden note's text; refuses or leaves out what is the person's alone. An agent's `checkpoint advance` and `checkpoint ref` still run only on a vault Bismuth knows or its memory folder. |
| Path-scoped | `read`, `write`, `move`, `delete`, `restore`, `mkdir`, `prop` (except `prop check`), `render`, `ocr`, `highlights`, `pdf`, `book`, `transcribe`, `transcript`, `button`, `plot`, `import anki` | Refused when an argument names a restricted note or folder. |
| Filtered | `tree`, `templates`, `graph`, `search`, `replace`, `rows`, `row`, `base`, `task`, `card`, `calendar`, `gcal`, `relay`, `note`, `daily`, `map`, `brain`, `checkpoint diff`, `prop check`, `jot`, `comment`, `clip`, `links`, `find`, `ask`, `history`, `chat`, `api`, `serve`, `export`, `summary`, `theme`, `mod`, `image`, `import obsidian`, `daemon changes`, `daemon undo` | Run, with what would show or change a restricted note left out. |
| Refused | a command nobody has classified | Exit non-zero with a reason. |

Three rules apply on top of the tiers. [Visibility](../vault/visibility-for-agents.md#what-does-each-filtered-command-leave-out) says what each filtered command leaves out.


- The vault's `.settings` file, `settings.yaml` and `.daemon/processes` are off-limits to every command that takes their path for an agent, even in a vault that restricts nothing.
- When visibility cannot be determined, such as an unparseable `.settings`, a command exits non-zero with no output instead of printing unfiltered results.
- A path argument naming a restricted note is refused with `Refused: "<path>" is marked off-limits…`.

The full model and the reason for each tier are in [visibility](../vault/visibility.md).

## Avoid argument-parsing traps

The shared parser is simple, and a few cases fail silently.

- A value flag takes the next token, or the text after `=`: `--q=a=b` gives `a=b`. A bare value flag in last position has no value and is treated as absent. If a flag appears in both spellings, the first wins.
  A long flag such as `--vault` is never taken as that value: the command exits `1`, so write `--content=--word` (or use stdin) to pass such text.
- A boolean flag is true only as the exact token `--name`. `--pretty=1` is not true.
- Positional parsing skips the token after any `--flag` unless that token starts with `--` and a letter, or is `--` itself. `---` and text such as `--- x` are values, and everything after `--` is positional.
  Put boolean flags last, or use the listed boolean flags (`--pretty`, `--off`, `--clear`, `--regex`, `--case`, `--word`, `--dry-run`, `--no-template`, `--ready-made`, `--no-snapshot`, `--no-frontmatter`, `--no-commit`, `--new-tab`, `--markdown-syntax`, `--installed`, `--pdf`), which never swallow a positional.
- Values are not type-coerced. `prop set` and `settings set` parse the value as JSON and fall back to the raw string, so `true` becomes a boolean and `"true"` a string. Quote values containing spaces or shell characters.

## api

Calls any server route and prints the reply. The method is upper-cased. JSON replies print as JSON and anything else prints as text. It needs a running server.

| Command | Arguments and flags | What it does |
|---|---|---|
| `api` | `<GET\|POST\|PUT> <path> [--json '<body>'] [--api <url>]` | Sends the request. `--json` is parsed first, so malformed JSON fails before any request is made. |

An agent may only `GET`, and core answers it as its channel: restricted notes are left out, and owner routes answer `403`. An answer a core does not mark as filtered is not printed where the vault restricts something.
An agent is also refused any path under `status-bar/trust` (approving a status-bar command is the owner's decision), `doctor` and `doctor/…` (repairs go through `bismuth doctor`), `agents/provider` and every route under it (a provider's settings are the owner's), and any path naming a protected file.
The path is normalised the way the request URL is, so `./doctor/fix`, `%2e/doctor` and `a/../doctor` are caught.
The routes themselves are in the [HTTP reference](../api/http-reference.md).

## app

Drives the tabs of a running app window.
These commands need a running app; `--window <id>` targets one window.
Without it the single open window is used, and a request with no window or several windows fails with the server's `404` or `409` message.
Run `app windows` for window ids and `app tabs` for tab ids.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `app windows` | `[--api <url>]` | Lists open windows: id, label, active tab, tab count. | yes |
| `app tabs` | `[--window <id>]` | Lists the open tabs and panes in a window. A pane showing a PDF or image carries `preview`: `page`, `pageCount`, `zoom` (1 is fit width) and `mode`. | yes |
| `app open` | `<content> [--pane <leafId>] [--window <id>]` | Opens a vault file of any type (vault-relative path) or a page such as `::graph`, `::inbox`, `::crons`, `::services`, `::daemon-log`, `::templates`, `::mods`, `::mod:<mod>:<page>` or `::term:<uuid>`: into the pane `--pane` names, else into the focused pane when it is empty, else in its own tab. `.settings` opens as text in the editor. A path that names no file exits `1`. | yes |
| `app close` | `<tabId> [--window <id>]` | Closes a tab. | yes |
| `app focus` | `<tabId> [--window <id>]` | Activates a tab. | yes |
| `app rename` | `<tabId> <name> [--window <id>]` | Sets a custom tab label. | yes |
| `app pin` | `<tabId> [--off] [--window <id>]` | Pins a tab to the start of the strip. `--off` unpins. | yes |
| `app reorder` | `<tabId> <index> [--window <id>]` | Moves a tab to a 0-based position. | yes |
| `app split` | `<content> [--pane <leafId> \| --tab <tabId>] [--side right\|left\|down\|up] [--size <0-1>\|<n>%] [--window <id>]` | Opens a file or page in a new pane beside a pane (default the active tab's focused pane) and prints the new pane's id. | yes |
| `app scroll` | `[<tabId>] [--pane <leafId>] [--by <px> \| --pages <n> \| --to top\|bottom\|<0-1>] [--window <id>]` | Scrolls a pane in the active tab and prints its position; no motion flag only reads it. | yes |
| `app zoom` | `[<tabId>] [--pane <leafId>] [--in \| --out \| --fit \| --to <pct>] [--window <id>]` | Zooms the PDF or image preview in a pane of the active tab and prints its page, page count, zoom and reading mode; no motion flag only reads them. `--in` and `--out` step by 1.2, `--to 150` is 150%, `--fit` is fit width (100%). | yes |
| `app run` | `<commandId> [--window <id>]` | Runs a UI command by id. Chat and heavyweight commands are blocked. | yes |
| `app commands` | `[--vault <dir>]` | Lists the ids `app run` accepts, then `mod:<mod>:<command>` for every command and `mod:<mod>:<page>` for every page of a mod that is on in the vault. | no |

The same commands are reachable from the MCP server, covered in [app control](../mcp/app-control.md).

## backends

Reports which agent CLIs are installed on this machine and which surfaces each supports (chat, terminal, relay, daemon, MCP, memory, local models). `backends` itself never runs an agent turn, authenticates, or writes config.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `backends` | `[--json] [--installed] [--latest]` | Prints a table, or JSON with `--json`. `--installed` hides backends that are not installed. `--latest` also asks npm or GitHub for the newest version of each installed one. | no |
| `backends update` | `<id> [--json]` | Updates one agent CLI with what installed it, and exits `1` when that fails. Refuses an AI session. | no |
| `backends config` | `<id> [--path] [--content <text> \| --stdin]` | Prints the CLI's own config file, or its path with `--path`. `--content` or `--stdin` saves it. Refuses an AI session. | no |
| `backends open` | `<id> [--window <id>] [--api <url>]` | Opens a terminal tab with the CLI running in it. Refuses an AI session. | yes |
| `backends setup-free` | `[--json]` | Downloads opencode into `~/.bismuth/agents/bin` so chat can run on free models without an account. Verifies the download against the release's sha256 digest and exits `1` on failure. | no |

Registering Bismuth's MCP server with an agent CLI is `install --mcp`, not a backends command. The backend catalog is in [backends](../chat/backends.md).

## base, row and rows

Reads, validates and edits Bases, and resolves a source to rows. A base is a `<name>.base.jsonl` file or a `type: base` markdown note; the file formats are in [bases overview](../bases/overview.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `base create` | `<path> --view <layout> [--source <spec>] [--group-by <property>] [--lat <property>] [--lng <property>] [--x <property>]` | Creates a base with one layout. A path with no `.md` or `.base.jsonl` extension gets `.base.jsonl` appended; an explicit `.md` path writes a markdown base. Fails if the path exists. | no |
| `base read` | `<path>` | Prints the parsed config and the table rows. | no |
| `base validate` | `<path>` | Checks that every row and the config can be read, then the layout, property defaults, sources, filters, formulas and stat expressions. Prints `{ok, errors}` and exits `1` when `ok` is false. | no |
| `base render` | `<path>` | Resolves the rows and runs the layout's grouping, sorting and summaries. The charts (`bar`, `line`, `stat`, `heatmap`) return a computed series. | no |
| `base migrate` | `<basePath> \| --all [--dry-run]` | Converts a markdown base to `<name>.base.jsonl` and moves the `.md` to the vault trash. `--all` converts every markdown base in the vault. `--dry-run` prints the plan and writes nothing. | no |
| `base migrate-queries` | `[--dry-run]` | Rewrites `query` blocks whose `tasks:` holds Tasks-query text into `tasks:` plus `where:` and `sort:`. | no |
| `rows` | `[--of '[[Base]]' \| --where EXPR \| --files [EXPR] \| --tasks EXPR \| --links [--where EXPR]]` | Resolves one source to rows. `--files` lists every file the sidebar lists (images and PDFs too), filtered by an optional expression. `--links` returns one row per broken link or lonely note, and `--where` filters those rows. Without a selector it returns every note. | no |
| `row add` | `<basePath> --json '{...}'` | Appends a row to a collection. | no |
| `row update` | `<basePath> <index> --json '{...}' [--was '{...}']` | Replaces the row at a 0-based index. Fields given the value they had keep their text. | no |
| `row set` | `<basePath> --match <field>=<value> --json '{...}'` | Merges the fields into the one row of a collection whose `<field>` equals `<value>` and keeps the fields it does not name. A number with more digits than JavaScript holds, such as `9007199254740993`, is compared by the digits in the file. A rounded number matches every row that rounds to it. A `null` value removes that field. Exits `1` when no row or several rows match, or when the base is a view. | no |
| `row delete` | `<basePath> <index> [--was '{...}']` | Removes the row at an index. | no |
| `row reorder` | `<basePath> <from> <to> [--was '{...}']` | Moves a row between indices. | no |

`--was` on a `row` command or `card review --file` is the row as you read it. The command writes to the row that still reads so, at whatever place in the file, and exits `1` without writing when no row reads so. Without `--was` it writes to whatever row is at the index.

`base create` writes a blank value and lists the key under `missing` when its layout needs configuration it was not given: `kanban` needs `--group-by`, `map` needs `--lat` and `--lng`, and `bar`, `line`, `stat` and `heatmap` need `--x`. `source` defaults to `notes`.

A `<basePath>` or `<path>` argument to `base read`, `base validate`, `base render`, `base migrate`, every `row` command, every `calendar` command and `card review --file` is used as written when it ends in `.md` or `.jsonl`. With no extension it resolves to `<path>.base.jsonl` when that file exists, otherwise to `<path>.md`.

`base migrate` prints one line per base, `migrated <from> -> <to> (<n> rows)`, or `would migrate …` under `--dry-run`. Numbers keep every digit they have in the markdown file, and `.inf` and `.nan` become text. JSON Lines has no comments, so a base with YAML comments loses them: the parentheses read `(<n> rows, dropped <k> comments)`, and a line per comment follows, `  line <l>: # <text>`, with its line in the markdown file. A markdown base whose table has a header and no rows migrates as an empty base, and the parentheses read `(0 rows, dropped the table header (no rows))`. It carries a base's Google Calendar sync settings and sync state onto the new file, including a `googleCalendar.basePath` setting written as `./Calendar.md` or `Calendar.md`. The write, the sync re-key and the trash of the markdown file run under one sync lock, and a failed write leaves no `.base.jsonl` behind. It refuses, with a non-zero exit, when the target `.base.jsonl` already exists, when the file is not a `type: base` markdown note, when the body does not read in full (a YAML error, a list entry that is not a row, or text outside the table), and when the base has Google sync state and a sync is running. A base or target hidden from an agent is refused as `not available: <from>`. With `--all`, a refused base prints `skipped <path>: <reason>` and the run continues; with no markdown bases it prints `no markdown bases to migrate`.

```bash
bismuth base migrate Trips.md --dry-run --vault <vault>
bismuth base migrate --all --vault <vault>
```

`base validate` reads the raw config (frontmatter or line 1), because the normal parser silently turns an unknown `view:` into `table`. It also reports a YAML comment that truncated a value (`#` after a space starts a comment inside a plain scalar) and a base that lists more than one layout.

A hidden `--of` base answers like a missing one: no rows, no refusal. `base migrate-queries` and `--dry-run` print `{changed, files, unconvertible, degraded, skipped}`; blocks that already carry their own `where:` or `sort:` are left alone and counted under `unconvertible`.

## book

Lists a book base's pages. Headless. Reading the pages into their companion notes is [`transcribe`](#transcribe). The base's view is in [book view](../bases/views/book.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `book pages` | `<base> [--json] [--vault <dir>]` | Prints the base's page files in the view's sorted order, one per line; `--json` prints `{file, kind, rowIndex}` objects. | no |

`book` is path-scoped; for an agent a hidden page file reads as missing.

## button

Lists and presses the buttons of a note's ` ```button ` fences, headless like `page`. Button syntax and statuses are in [buttons](../editor/buttons.md). The note path is vault-relative.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `button list` | `<note> [--vault <dir>] [--pretty]` | Prints `[{fence, index, label, type, key, status}]`. `status` is `idle` until a prompt button is pressed. An invalid fence is one entry with `error`. | no |
| `button press` | `<note> <label> [--vault <dir>] [--pretty]` | Presses the prompt button with that label, matched without regard to case, and prints the result. Exits `1` when the press is refused. | no |

`button press` refuses an ambiguous label, a label that matches nothing, and a `send` or `command` button, which runs in the app. A refused press prints `{ok: false, reason, message}` where `reason` is `running`, `not-found`, `invalid` or `daemon-off`.

## calendar

Edits a calendar base (`type: base`, `view: calendar`) without hand-editing YAML or JSON. Every write keeps the whole config and changes only events and categories, in the format the file already has. Event and recurrence fields are described in the [calendar overview](../calendar/overview.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `calendar bases` | none | Lists calendar bases: path, title, event count, category names. A calendar with an unparseable line is listed with `events` `0` and `error` `unparseable`, and the listing continues. A calendar with `mode: tasks` draws the vault's checkbox tasks rather than events: its entry adds `mode` `tasks`, its `taskFile` when set, and a `hint` that a task shows on it once it carries a `[scheduled …]` or `[due …]` date and that `calendar add` does not apply. When the calendar stores its own rows, the `hint` gives the `row add` command instead. | no |
| `calendar create` | `<basePath> [--title '...']` | Creates an empty calendar. A path with no `.md` or `.base.jsonl` extension gets `.base.jsonl` appended; an explicit `.md` path writes a markdown calendar. Fails if the path exists. | no |
| `calendar list` | `<basePath> [--from YYYY-MM-DD --to YYYY-MM-DD]` | Lists stored events, recurring masters unexpanded, with real ids. | no |
| `calendar range` | `<basePath> <from> <to>` | Lists concrete instances in a date range, recurrences expanded. | no |
| `calendar day` | `<basePath> <date>` | Lists one day's instances. | no |
| `calendar get` | `<basePath> <id>` | Prints one event as stored. | no |
| `calendar search` | `<basePath> <text> [--from … --to …]` | Searches title, description, location and category. With both dates it searches expanded instances. | no |
| `calendar overlaps` | `<basePath> <date>` | Finds overlapping timed events on a day. | no |
| `calendar plan` | `[<basePath>] [--days N] [--hours …] [--weekdays …] [--gap N] [--set '[…]'] [--again]` | Prints the free time, the tasks to plan and the planned blocks; `--set` writes the blocks. See [below](#calendar-plan). | no |
| `calendar add` | `<basePath> --date YYYY-MM-DD --title '...' [--start HH:MM --end HH:MM] [--location] [--link] [--description] [--category] [--recurrence '{...}'] [--rrule '...'] [--json '{...}']` | Adds an event. Flags override `--json` fields. | no |
| `calendar move` | `<basePath> <id> [--date …] [--start …] [--end …] [other event flags]` | Edits an event's fields. Fails when nothing is given. | no |
| `calendar delete` | `<basePath> <id>` | Deletes an event. | no |
| `calendar override` | `<basePath> <id> <date> [--title] [--start] [--end] [--json '{...}']` | Changes one occurrence of a recurring event. | no |
| `calendar delete-occurrence` | `<basePath> <id> <date>` | Removes one occurrence of a recurring event. | no |
| `calendar categories` | `<basePath>` | Lists categories as `{name, color}`. | no |
| `calendar category add` | `<basePath> <name> [--color <c>]` | Adds a category. `--color` is any CSS colour or a theme token; default `accent`. | no |
| `calendar category update` | `<basePath> <name> [--rename <new>] [--color <c>]` | Renames (updating events) and recolours. | no |
| `calendar category remove` | `<basePath> <name> [--reassign <other>]` | Removes a category, clearing it from events or moving them to `--reassign`. | no |

Every command but `calendar bases`, `calendar create` and `calendar plan` needs the calendar file first. A date in its place, as in `bismuth calendar day 2026-11-02`, fails and points to `calendar bases`, unless a calendar has that name.

`calendar add` requires `--date`.

### calendar plan

`calendar plan` [puts open tasks into the free time of a calendar](../calendar/overview.md#plan-tasks-into-the-free-time-of-a-calendar). These are its flags:

| Flag | Default | Effect |
|---|---|---|
| `<basePath>` | the calendar with planned blocks, else the one with the most events | The calendar that takes the blocks |
| `--days <n>` | `14` | How many days to plan, today included; at most 90 |
| `--hours <spans>` | `09:00-18:00` | The hours to plan in; several with a comma: `09:00-12:00,13:00-18:00` |
| `--weekdays <days>` | `mon-fri` | The days to plan, like `mon-fri` or `mon,wed,sat` |
| `--gap <minutes>` | `0` | Minutes kept free before and after each event; at most 120 |
| `--set '<json>'` | none | Writes the blocks: a JSON list of `{"task","date","start","end"}` |
| `--again` | off | Lets tasks whose block you deleted be planned again |

An unknown flag is refused.
`--rrule` takes an iCal RRULE such as `FREQ=WEEKLY;BYDAY=MO`; `--recurrence` (a JSON object) wins when both are given.
When the date falls on a weekday the rule excludes, the event's date moves to the first matching day.
A recurrence without a `seriesId` gets a generated one.

`calendar override` and `calendar delete-occurrence` split the series around the date, and refuse a date the event does not occur on (`event <id> does not occur on <date>`). A `--date` flag on `override` is ignored, because the date is positional.

## card

Lists and reviews flashcards. Syntax, scheduling and the `flashcards` tag requirement are in [flashcards](../flashcards/srs.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `card all` | none | Lists every card parsed from the vault. | no |
| `card decks` | none | Lists decks with total and due counts. | no |
| `card due` | `[--deck <name>]` | Lists cards due today, optionally for one deck. | no |
| `card note` | `<path>` | Lists the cards in one note regardless of due date. | no |
| `card review` | `<id> <response>` | Reviews a markdown card. `<id>` is `notePath::cardIndex::subIndex`; `<response>` is `again`, `hard`, `good` or `easy`. | no |
| `card review` | `--file <base> --index <n> --response <again\|hard\|good\|easy> [--dueField <c> --easeField <c> --intervalField <c>] [--was '{...}']` | Reviews a base row and rewrites its scheduling columns. | no |

The row form activates when both `--file` and `--index` are present. The three field flags apply only when all three are given; otherwise the default column names are used.

## chat

Reads, hides and deletes the owner's chat history (terminal and in-app sessions). The routes are owner-only, so these commands rely on the [owner token](#understand-owner-identity-on-server-commands) and need a running server. A request without the token gets `401`, and one lowered to the `chat` or `daemon` channel gets `403`; an agent's command is filtered by the CLI itself.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `chat list` | `[--scope user\|daemon\|all]` | Lists past sessions (Claude Code, in-app opencode and Codex chats), each with its `provider`, `visibility` and `ownVisibility`. | yes |
| `chat read` | `<id> [--provider <p>]` | Replays one session's messages; an opencode id (`ses_…`) replays from opencode. | yes |
| `chat search` | `<query> [--scope user\|daemon\|all]` | Searches sessions by content. | yes |
| `chat visibility` | `<id> <all\|chat-only\|hidden>`, `<id> --clear`, or `--default <all\|chat-only\|hidden>` | Sets one chat's [visibility](../vault/visibility.md#how-do-i-hide-a-past-chat), clears it so the chat takes the default, or sets the default. | yes |
| `chat delete` | `<id…>` or `--all [--scope user\|daemon\|all]` | Deletes chats into a trash for 10 minutes, then for good; removes their unprocessed transcript notes at once. `--all` deletes every chat in the scope, `user` when omitted. Prints `{deleted, sessionIds}`. | yes |
| `chat restore` | `<id…>` | Puts deleted chats back from the trash within those 10 minutes. Prints `{restored}`. | yes |

For an agent, `chat` sees every chat except those hidden from it by level and those that [name or quote a hidden note](../vault/visibility-for-agents.md#which-past-chats-can-an-agent-search). `chat list` and `chat delete --all` report them in `leftOut` with a `note`. `chat visibility` only tightens a level, and is refused while `agents.lockSettings` is on.

## checkpoint

Bookmarks how far a periodic job has processed a git repository, using a ref named `refs/bismuth/<ref>`. The daemon's crons use it to handle only what changed since their last run.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `checkpoint diff` | `<ref> --dir <path> [--no-commit]` | Lists files changed since the checkpoint. | no |
| `checkpoint advance` | `<ref> --dir <path> [--no-commit]` | Moves the checkpoint to HEAD and prints `{ref, head}`. | no |
| `checkpoint ref` | `<ref> --dir <path>` | Prints `{ref, sha}`; `sha` is `null` when unset. | no |

The repository is `--dir`, else `--vault`, else `BISMUTH_VAULT`.
`diff` and `advance` first commit pending changes with a `checkpoint snapshot` message so the result reflects what is on disk; `--no-commit` skips that.
`checkpoint diff` prints paths and a status letter, never file contents. An agent runs the three commands only on a vault Bismuth knows or its memory folder, and its `diff` leaves out every path the vault restricts, deleted hidden notes included ([what agents may read](../vault/visibility.md)).

## clip

Saves a web page as a new note. Headless; the page is downloaded and converted on this machine. The app has the same save in its command palette; see [Save web pages](../vault/web-clips.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `clip` | `<url> [--title <text>] [--folder <dir>] [--images link\|download] [--vault <dir>] [--pretty]` | Downloads the page, converts it to markdown and writes a new note. Prints `{path, title, words}`, plus `images` (the saved pictures) when pictures are downloaded. | no |

The note opens with YAML frontmatter, then the page as markdown. The keys are `title`, `source` (the address after redirects), `author`, `site`, `published` and `saved` (today); a value the page does not state is left out.
The file is named after the title with characters that are unsafe in a file name or a wikilink removed. A page with no usable title takes its host name, and a name already taken gets ` 1`, ` 2` and so on. An existing note is never changed.
The folder is `--folder`, else `clip.folder` in `.settings` (default `clippings`, empty for the vault root). It must stay inside the vault and cannot be a dot-folder.

`--images download` saves the page's pictures into the attachment folder and points the note at them; `--images link` keeps them on the web. Without the flag, `clip.images` in `.settings` decides (default `link`).

For an agent, `clip` refuses a folder or path that is not visible to it with `refused: that path is not visible to this agent`.

## daemon

Manages the daemon, the machine process behind crons, background processes and the 3rd brain.
Machine-level commands read `~/.bismuth/daemon` (or `BISMUTH_DAEMON_DIR`) and need no vault.
Commands that touch crons, processes, logs or the graph need `--vault`, because those live in `<vault>/.daemon`.
Setup is in [daemon setup](../daemon/setup.md) and the file formats in [crons and processes](../daemon/crons-and-processes.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `daemon status` | none | Prints liveness, this device's id and the current owner. | no |
| `daemon devices` | none | Lists heartbeating devices, flagging the owner and this device. | no |
| `daemon owner` | `[<deviceId>]` | Prints the owner device, or claims `<deviceId>` as owner. | no |
| `daemon install` | none | Prints install status. Read-only. | no |
| `daemon setup` | none | Runs the idempotent, adopt-only setup and prints the result. Exits `1` unless the daemon is running afterwards. | no |
| `daemon update` | none | Same body as `setup`: re-registers the bundled service. | no |
| `daemon stop` | none | Unloads the service (`launchctl unload`, or `systemctl stop` plus `disable`). It does not restart on its own. Exits `1` on failure. | no |
| `daemon restart` | none | Restarts the service in place without rewriting its config. Exits `1` unless a new daemon process comes up. | no |
| `daemon graph` | `--vault <dir>` | Prints the vault's daemon graph (daemon hub, crons, processes). | no |
| `daemon logs` | `--vault <dir> [--limit n] [--kind cron\|process\|daemon\|session\|doctor\|page\|button] [--name <name>] [--since <iso>]` | Prints the activity log, newest first. | no |
| `daemon errored` | `--reason "<what went wrong>" [--session <id>] [--vault <dir>]` | Marks an agent session as errored for a later debugging review. The session id defaults to `CLAUDE_CODE_SESSION_ID`. | no |
| `daemon errored list` | `[--since <iso>] [--vault <dir>]` | Prints the vault's errored-session marks, oldest first. | no |
| `daemon changes` | `<run> --vault <dir>` | Prints the run's `RunView` as JSON: files with diffs, and `others`. For an agent, a hidden file is counted in `leftOut`, and one whose text holds something hidden has `withheld: true` and no diff ([rules](../vault/visibility-for-agents.md#agents-and-what-a-daemon-run-changed)). | no |
| `daemon undo` | `<run> --vault <dir> [--redo]` | Puts back the run's files, or with `--redo` brings its changes back. Prints `{changed, already, left}`; exits `1` when a file was left. For an agent, files the vault hides stay as they are, are counted in `withheld` with a `note`, and exit `1`; a run that changed a protected file is refused ([rules](../vault/visibility-for-agents.md#agents-and-what-a-daemon-run-changed)). | no |
| `daemon cron templates` | none | Lists the ready-made crons: `id`, `name`, `when`, `does`, `uses`. | no |
| `daemon cron create` | `<name...> --vault <dir>` or `--template <id> --vault <dir>` | Creates a cron from a template, disabled; with `--template` adds a ready-made cron, switched on. A name with `--template`, or an unknown id, fails listing the ids. | no |
| `daemon cron delete` | `<name...> --vault <dir>` | Deletes a cron definition. | no |
| `daemon cron toggle` | `<name> --vault <dir> [--off]` | Sets the cron's `enabled` frontmatter. | no |
| `daemon cron run` | `<name> --vault <dir>` | Asks the daemon to run the cron now. | no |
| `daemon process create` | `<name...> --vault <dir>` | Creates a background process from a template, disabled. An agent's command [asks you first](../daemon/crons-and-processes.md#when-an-agent-changes-a-background-process), like the next two. | no |
| `daemon process delete` | `<name...> --vault <dir>` | Deletes a process definition. | no |
| `daemon process toggle` | `<name> --vault <dir> [--off]` | Sets the process's `enabled` frontmatter. | no |
| `daemon email init` | none | Writes the mail-account template to `~/.bismuth/email.json`, readable by your user only. Never overwrites. | no |
| `daemon email status` | none | Prints the mail account without passwords, or the first problem with it. Exits `1` on a problem. | no |
| `daemon email test` | none | Logs in to the SMTP and IMAP servers and prints whether each worked. Sends nothing. Exits `1` on failure. | no |

`create` and `delete` join all positionals into the name, so a multi-word name needs no quotes. The name is a display name; the file is its slug. `create` refuses an empty slug and an existing file.

`cron run` drops a trigger file the daemon polls, so it succeeds (prints `ok`) even when the daemon is not running, and nothing happens until it is. While [a link leads the crons folder out of the vault](../daemon/crons-and-processes.md#when-the-crons-folder-is-a-link) it prints `waiting: …` with the command that allows it, still exits 0, and the run starts once you allow it. `cron delete` refuses a cron the daemon has recorded as running.

`daemon email` manages the mail account of the [inbox by email](../daemon/email.md) bridge.

`daemon stop` and `daemon restart` call the daemon's service control directly, so they need no server. An agent may run the whole `daemon` group; `changes` and `undo` then answer by the vault's [visibility rules](../vault/visibility-for-agents.md#agents-and-what-a-daemon-run-changed).

## docs

Reads Bismuth's own documentation. The docs directory is `BISMUTH_DOCS_DIR`, else the repo's `docs/`, else `~/.bismuth/docs`.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `docs list` | none | Lists every page as `{path, title}`. Start here. | no |
| `docs search` | `<query…> [--limit <n>] [--vault <dir>]` | Prints ranked `{path, heading, snippet}` hits, blending keyword and meaning matches when the vault has `embeddings.enabled` on. `score` is the blended score, 1 for the best hit. | optional |
| `docs read` | `<path> [--section <heading>]` | Prints one page raw, or one `##` section. | no |

`docs search` finds the vault from `--vault`, `BISMUTH_VAULT` or the working directory. When embeddings are off, no vault is found, the docs index is still building or the build cannot run the model, it prints the keyword hits, writes `meaning search unavailable (<reason>): keyword results only` on stderr and exits `0`. A running server for the vault answers when there is one; otherwise the first search builds the docs index itself, which takes a while once and is cached after. A running server that answers with an error prints it and exits `1`.

An agent in a shell runs `bismuth docs search <words>` and `bismuth docs read <page> [--section <heading>]`. A host with no shell calls the MCP tool `bismuth_cli` with the same arguments, for example `{"args": ["docs", "read", "bases/overview.md"]}`.

## doctor

Checks the machine and, when a vault is given, the vault for leftovers from older builds, version skew and pending migrations. Findings and fixes are described in [doctor](../overview/doctor.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `doctor` | `[--fix] [--safe-only] [--only <id>[,<id>…]] [--section <id>[,<id>…]] [--vault <path>] [--json]` | Prints a report, or JSON with `--json`. `--fix` applies repairs. | no |

`--section` limits the run to the sections `legacy`, `install`, `daemon`, `runtime`, `vault` and `backends`. `--only` limits repairs to finding ids. `--safe-only` skips destructive repairs.

An agent always runs with safe repairs only, and the `vault` section is dropped in a vault that hides anything, because its finding ids carry note paths. The report ends with `agent mode // destructive repairs need the owner` when repairs were held back.

## errors

Reads the log of every error the app hit: uncaught errors, errors it caught, and backend `5xx` answers. Headless: it reads the log file, so no running app is needed. What is recorded is in [troubleshooting](../overview/troubleshooting.md#read-the-errors-the-app-hit).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `errors` | `[--since <iso>] [--limit <n>] [--all] [--vault <dir>] [--pretty]` | Prints this vault's entries oldest first, or every vault's with `--all` or outside a vault. | no |
| `errors clear` | `[--pretty]` | Empties the log, every vault's entries, and prints `{cleared}`. | no |

An agent gets no message text for an entry that names or quotes a hidden note, and in a shell whose sandbox closes the log both commands are refused ([visibility](../vault/visibility-for-agents.md#what-does-an-agent-read-of-the-error-log)).

## export and render

Turns a note, base, sheet or drawing into a file, and reads a PDF's highlights back out as text. Everything is headless. PDF and PNG of notes, bases and sheets drive a headless Chrome against the same HTML the app's exporter produces.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `export` | `<file> [--format md\|html\|png\|pdf\|csv] [--out FILE] [--mode data\|visual] [--cal-start YYYY-MM-DD] [--cal-span month\|week\|3day\|day] [--no-frontmatter] [--markdown-syntax] [--theme dark\|light] [--vault <dir>]` | Exports a file and prints `wrote <path>`. | no |
| `render` | `<file.draw> [--pdf] [--out FILE] [--theme dark\|light]` | Renders a drawing to PNG, or PDF with `--pdf`. | no |
| `render pdf` | `<page.html> [--out FILE]` | Prints an HTML page to PDF in headless Chrome, the way `chrome --print-to-pdf` would, and prints `{ok, path, bytes, files}`. `--out` defaults to the page's name with `.pdf`. | in a sandboxed shell |
| `highlights` | `<file.pdf\|file.epub> [--json] [--vault <dir>]` | Prints the text highlighted in a PDF or image, page by page, or the `==marks==` of an epub's transcript, chapter by chapter. Takes the file or its `.draw` sidecar. | no |
| `ink` | `<file> [--engine auto\|on-device\|ai] [--json] [--vault <dir>]` | Prints what is [written by hand](../vault/ink-text.md#read-one-file-on-demand) in a note, a drawing, or on a PDF or image, by page or line. Ink with no text yet is read now. | no |
| `highlights migrate` | `<file.pdf> \| --all [--vault <dir>]` | Moves a PDF's sidecar highlights into the PDF. `--all` does every vault PDF whose sidecar has highlights. | no |

`--format` defaults to `md`, or `png` for a `.draw` file. A `.draw` file exports only to `png` or `pdf` and needs no vault. `--theme` defaults to `dark`; any other value fails. `--out` defaults to a name derived from the input (`<file>.png` or `<file>.pdf` for drawings). An agent's `--out` outside the vault, here and in `render`, `render pdf` and `import obsidian`, [asks you first](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault), unless it is [a new file in a temp folder](../vault/visibility-for-agents.md#a-new-file-in-a-temp-folder).

`--mode`, `--cal-start` and `--cal-span` apply to bases. A value outside the listed ones, a date that does not exist or a flag with no value fails the run before anything is written.
`--no-frontmatter` drops the frontmatter from the output, and `--markdown-syntax` keeps Markdown markers in it.
Prose leading, code scale and fonts follow the vault's `editor.lineHeight` and `appearance` settings; colours use the built-in palette for the chosen theme, because no live theme is available headlessly.

`highlights` lists a PDF's own highlights, which are standard annotations inside the file, so highlights made in other PDF apps appear too. It also lists any still in the file's `<file>.draw` sidecar. An image has only the sidecar. Pages count from 1 and highlights run top to bottom within a page. A word hyphenated across a line break is joined. A PDF with neither prints `0 highlights`.
`--json` prints `{ path, sidecar, count, highlights: [{ page, id, color, text, store }] }`. `store` is `pdf` or `sidecar`, and `text` is null for a highlight over no text.

An epub's highlights are the `==marks==` in its transcript (`<file>.epub.md`), listed under their chapter as `chapter 3 // <title>: "<quote>"`; a chapter with no title prints `chapter 3: "<quote>"`. `--json` prints `{ path, sidecar, count, highlights: [{ chapter, title, id, text, store }] }` with `store` always `transcript`.

`highlights migrate` moves sidecar highlights into the PDF and prints one line per file: `<path>: moved N`, or `<path>: kept in sidecar (<reason>)` when the PDF cannot be written. The reason is `encrypted`, `signed` or `unreadable`. The sidecar keeps its ink and loses only the moved highlights.

```text
$ bismuth highlights "readings/week 8 reading 1.pdf"
readings/week 8 reading 1.pdf: 19 highlights

p. 1
- market data on land values have been notoriously piecemeal and subject to numerous measurement challenges
- Metropolitan Statistical Areas (MSAs)
```

`render pdf` is for a page a script or an agent built, such as a cheat sheet. The page prints at the size its own `@page` rule asks for, with its backgrounds. It loads the files beside it that it names by relative address (stylesheets, the files they import, images, fonts, scripts), and stylesheets, scripts or fonts from public `https` addresses, such as KaTeX from a CDN. It loads nothing else: no `file:` or plain `http` address, nothing on this machine or the local network, no file outside the page's folder, and no frames, workers, sockets or WebRTC. The app renders one page at a time. Its scripts run, and may read the page's own files but nothing on the web. `files` counts the files it brought along. In a chat's sandboxed shell, where Chrome cannot start, the running app renders the page from the files the shell read.

For an agent, `export` treats a hidden note or base as a missing one and never writes over a hidden file. `render`, `render pdf`, `highlights` and `highlights migrate` are path-scoped; for an agent, `render pdf` takes only a page inside the vault, and leaves out any file beside it that the vault hides from the agent or that leads outside every vault.

## feedback

Sends feedback to Bismuth's developer through the hosted relay. Headless. Refused for an AI agent, which drafts feedback for the app's feedback page instead. What is sent and the failure messages are in [feedback](../overview/feedback.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `feedback send` | `--title <t> --body <text> [--kind written\|interview] [--contact <email or handle>] [--attach-errors] [--pretty]` | Sends the feedback, with this machine's newest saved errors under `--attach-errors`, and prints `{sent, id, errors}`. | no |

## File commands

Creates, reads, moves and trashes vault entries. All need a vault.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `read` | `<path>` | Prints a note's raw contents. | no |
| `write` | `<path> [--content <text>]` | Writes a note from `--content`, or from stdin when omitted. Prints `{"ok":true}`. | no |
| `move` | `<from> <to>` | Moves or renames an entry. Carries the Google sync state of every synced calendar under it, and a folder's `folderVisibility`, `folderIcons` and `folderSchemas` entries, and the `fileThemes` entries of the files it moves. When the app is open on the vault, its tabs on the entry save and follow it, as after a rename in the app; a window that does not confirm its save prints a warning. [Links to it follow](../vault/wikilinks-tags.md#what-happens-to-links-when-a-note-moves-or-is-renamed). Prints `{"ok":true,"links":{"notes":[…],"left":[…]}}`: the files whose links changed, and those with a link that could not. | no |
| `delete` | `<path>` | Moves an entry to the trash and prints `{trashPath}`, where a very long name is shortened. | no |
| `restore` | `<trashPath> <to>` | Moves a trashed entry to a destination. | no |
| `mkdir` | `<path>` | Creates a directory. | no |
| `tree` | none | Prints the vault file tree as JSON. | no |

`move` keeps the Google sync links of a synced calendar base, or of a folder that holds one, by re-keying the sync state under the sync lock. `./Cal.base.jsonl` and a trailing `/` on a folder name are normalised. While a sync runs, `move` fails with `a Google Calendar sync is already in progress; retry when the sync finishes` and nothing moves. A move onto a path that already has sync state fails with `destination already has Google sync state`; when no calendar exists at that path, clear the leftover state with `bismuth gcal forget <to>` and move again. Details are in [Google Calendar sync](../gcal/overview.md#what-happens-to-the-sync-links-when-i-rename-or-move-a-synced-calendar).

`write` reads stdin whenever `--content` is absent, and fails, leaving the note unchanged, when stdin is empty; pass `--content ''` to empty a note. For an agent, `tree` omits hidden files and any hidden folder that holds no visible file.

## gcal

Syncs calendar bases with Google Calendar. The model, sign-in and conflict handling are in [Google Calendar sync](../gcal/overview.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `gcal status` | `[--api <url>]` | Prints whether Google is connected, whether credentials are missing, the account and the timezone. | yes |
| `gcal connect` | `[--client-id <id> --client-secret <secret>] [--api <url>]` | Stores the credentials when given, starts OAuth, and prints the consent URL. | yes |
| `gcal sync` | `<basePath> [--api <url>]` | Runs a two-way sync of one base and prints the pulled, pushed, deleted and conflict counts. | yes |
| `gcal disconnect` | `[--api <url>]` | Waits for a running sync, then revokes the token and wipes local sync state. After a reconnect the next sync links the events again. | yes |
| `gcal targets` | none | Lists calendar bases with Google sync enabled, using the scan the auto-sync ticker runs. | no |
| `gcal health` | `--vault <dir> [<basePath>]` | Prints each base's calendar id, last sync time, linked-event count and whether a sync token is held. | no |
| `gcal forget` | `<basePath> [--force] --vault <dir>` | Deletes the stored sync state for a calendar path, printing `forgot sync state for <path>` or `no sync state for <path>`. Refuses while that path is still a synced calendar unless `--force` is given. | no |

A person finishes `gcal connect` in a browser; the CLI cannot complete OAuth. Re-run `gcal status` afterwards. Passing only one of `--client-id` and `--client-secret` fails.

`gcal connect`, `gcal sync` and `gcal disconnect` are refused with `403` unless the core is the installed app or has `BISMUTH_GCAL_AUTOSYNC=1`, because the Google connection on a machine belongs to the real app and a core on a vault copy would otherwise sync the copy against the real calendar.
`gcal status` is always allowed.

`gcal health` reads `~/.bismuth/gcal/sync.json`, which lives outside the vault.
With no `<basePath>` it lists only bases recorded for this vault.
An entry from before sync records were keyed by vault has no vault association and shows only when you name its exact path, marked `legacy: true`.
Per-sync conflict counts are not stored; read them from `gcal sync` output.

An agent must pass `--vault` to `gcal sync`, and a hidden base is refused.

## map and brain

`map` prints the vault's structure, and `brain` prints the context a session starts with.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `map` | `[--folder <f>] [--around <note>] [--json] [--vault <dir>]` | Prints the vault map as markdown within 6000 characters: folders, clusters, hub notes, tags and surfaces. `--json` prints the map object. `--folder` limits folders, clusters and hubs to that subtree. `--around` prints one note's neighbourhood (cluster, links, backlinks, siblings, tags, memories) and exits non-zero when the note is not in the vault. When embeddings are on, `--around` also prints `similar:` with up to five semantically near notes within a two second budget, and `--json` adds a `similar` array. | optional |
| `brain` | `[--vault <dir>]` | Prints the profile, the `now` note when the vault has one, the vault map and the memory index an agent gets at session start. Without the daemon it prints the map section alone. | no |

```bash
bismuth map --around "Projects/Launch.md" --vault ~/vault
```

`similar` is best effort: with embeddings off, unavailable or slower than two seconds, the output is unchanged and the exit code stays `0`.
For an agent, restricted notes are absent from the map, the neighbourhood, the `similar` list and the brain. `BISMUTH_AGENT_CHANNEL=daemon` (or an MCP-spawned daemon channel) selects the narrower daemon view; every other caller gets the chat view.

## graph

Builds the knowledge graph and prints it as JSON.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `graph` | `[--vault <dir>] [--memory <dir>]` | Prints nodes and edges for the vault, plus the memory graph when `--memory` is given. | no |
| `graph names` | `[--ai] [--limit <n>] [--model <name>] [--json] [--vault <dir>]` | Prints every cluster's name with its size, broadest level first. `--ai` first has the chat provider name each cluster without an ai name (`--limit`: only the n biggest). | no |

For an agent, hidden notes disappear with their edges, tags used only by them, and community labels taken from their titles. An agent's `--memory` must be exactly `<vault>/.daemon/memory`; any other directory is refused because only that one can be visibility-checked.

`graph names` shows ai names when `graph.clusterNames` is `ai` or `--ai` is given, and marks them `ai`; `--ai` reports its progress and a summary on stderr. See [Labels and clusters](../graph/overview.md#labels-and-clusters).

```text
$ bismuth graph names
level 1 (broadest)
  The Fall  6
  The Alchemist  5
  school  3
```

## history

`history` searches past conversations in the vault by date and text, reading the agent CLI's own session logs rather than memory.
Memory holds the facts the `dream` cron distilled from a conversation; `history` returns what was said, so it answers "what did we talk about yesterday".

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `history` | `[query…] [--on <date>\|--since <date> --until <date>\|--days <n>\|--all] [--limit <n>] [--vault <dir>]` | Lists sessions, most recent first, with their dated turns. With query words, only turns containing every word. | no |
| `history show` | `<session-id> [--vault <dir>]` | Prints one session turn by turn. | no |

Run by an AI session, `history` leaves out the chats [hidden](../vault/visibility.md#how-do-i-hide-a-past-chat) from that session's channel, and `history show` refuses one.
In a vault that hides notes it also leaves out each chat that [names or quotes a hidden note](../vault/visibility-for-agents.md#which-past-chats-can-an-agent-search), and `leftOut` says how many of those fall in the date range.
In a shell that Claude Code sandboxes, the command is refused in such a vault and points the session at the `bismuth_cli` tool, which answers.

A date is `YYYY-MM-DD`, `today` or `yesterday`, in local time. With no date flag and no `--all`, the range is the last 30 days; `--limit` defaults to 10 sessions.
Each turn is `{at, you, claude}`: the prompt, its timestamp, and Claude's prose reply; tool calls and their output are left out, and so are subagent and cron sessions.
A listing without query words keeps the opening and closing turns of a long session and marks the omitted middle; `history show` keeps more of it.
Output stays near 9,000 characters: the most recent sessions are printed whole, and the rest are listed under `more` as `{id, date, turnCount, matched, opening}`, opened with `history show <id>`.

```bash
bismuth history bside --on yesterday
```

The logs read are Claude Code's, kept per working directory under `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`), so a session counts when it started in the vault folder: an in-app chat, an app terminal tab, or `claude` run there.
The session running the command is left out of its own results.

## image

Has Claude describe an image so semantic search and recall can find it. Headless; it uses the machine's own `claude` login. With `embeddings.describeImages` on, the server does the same for each new or changed image on its own.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `image describe` | `<file> [--force] [--vault <dir>]` | Writes a description of the image, including any visible text, into `description` in its companion note. Prints `{path, companion, description, skipped?}`. | no |

The reply carries `skipped` instead of a new description when the image is unchanged since the last description (`unchanged`; `--force` describes it again), over 5 MB (`too-large`), not a format Claude reads, which is png, jpg, gif or webp (`unsupported`), or [hidden](../vault/visibility.md) from the daemon (`hidden`).
The companion note is created when missing, and its other properties and body stay as they are. A file that is not an image fails, and so does a machine with no `claude` installed.

```bash
bismuth image describe photos/board.png
```

## import

Brings notes and cards over from another app. `import obsidian` makes a Bismuth copy of an Obsidian vault and needs no vault of its own; `import anki` writes into the vault named by `--vault`. Neither needs a running server. The Obsidian procedure and how to handle the report are in [converting an Obsidian vault to Bismuth](../guides/converting-obsidian-to-bismuth.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `import obsidian` | `<folder> [--out <dir>] [--dry-run] [--pretty]` | Copies the Obsidian vault in `<folder>` to `--out` (default `<folder>-bismuth`), applies every fixed rewrite, validates the result, writes the report and prints a JSON summary. | no |
| `import anki` | `<file> [--into <folder>] [--dry-run] [--pretty] [--vault <dir>]` | Imports an Anki package (`.apkg` or `.colpkg`) as flashcard bases, one per deck, with schedules, review history and media. | no |

### import obsidian

`<folder>` is the Obsidian vault's own folder, not a `--vault`. The command never writes to it, never follows a symbolic link in it, and never copies its top-level `.obsidian/`, `.trash/` or `.git/` folders. It reads `.obsidian/` for settings and the plugin list. A copied file keeps its modified date and, on a Mac, its Finder tags and coloured label; creation dates are the import time.

It refuses, with exit `1`, a `<folder>` that does not exist or is not a folder, an `--out` inside `<folder>`, and an `--out` that exists and is not empty. An `--out` that holds only Bismuth's own `.settings`, `.daemon`, `.git` or `.DS_Store` (the folder the app's first-run import creates) counts as empty: the command copies into it and writes settings onto its `.settings`.

The report is written beside the new vault as `<out>.conversion-report.md`, never inside it, except when an agent imports into its own vault: then it is in that vault, under the same name. Its sections, in order, are `Needs a decision`, `Converted`, `Lossy`, `Defaults taken`, `Left as is`, `Validation` and `Inventory`. Each item is a line `- <path>: <detail>` under a `### <area>` heading, and an empty section says `none`.

The command prints `{out, reportPath, counts, validation}`:

| Field | Meaning |
|---|---|
| `out` | The new vault's absolute path. |
| `reportPath` | The report's path, or `null` under `--dry-run`. |
| `counts` | Items per report section: `converted`, `decide`, `lossy`, `defaults`, `left`. |
| `validation` | `{ok, failures}` for the checks run on the written vault. |

`--dry-run` computes the same report and writes neither the vault nor the report file; the report text is then printed as `report` in the same JSON. The exit code is `0` whenever the conversion ran, even with items under `Needs a decision` or a failed check, so read `counts.decide` and `validation.ok`.

```bash
bismuth import obsidian ~/vaults/notes --dry-run --pretty
bismuth import obsidian ~/vaults/notes --out ~/vaults/notes-in-bismuth
```

An agent never writes a copy over or into a hidden file or folder, and in any vault `import obsidian` is refused to it for a `<folder>` that holds [files the agent may not read](../vault/visibility-for-agents.md#an-agents-obsidian-import). It brings over no `.settings`, `settings.yaml` or `.daemon/processes` of the source, and lists each under `Needs a decision`. Without `--out` the copy goes beside `<folder>`, which is usually outside the vault, so an agent's import asks you first. Into another vault that Bismuth knows, outside the one it works in, an agent's import is refused unless `--vault` names that vault or the command runs in it, and that vault has its `.settings`.

### import anki

`import anki` writes each deck under `--into` (default `Anki`) and the media its cards use into the vault's attachments folder. What each part of a deck becomes is in [importing an Anki deck](../guides/importing-anki.md). It prints:

| Field | Meaning |
|---|---|
| `into` | The vault-relative folder the decks are in. |
| `decks` | `{path, cards, due}` per base written; `due` counts cards due today, new cards included. |
| `cards`, `reviews` | Totals imported. |
| `media` | `{copied, reused, missing}`; `missing` names files the package does not hold or that cannot be read. |
| `skipped` | Cards left out, counted by reason. |

`--dry-run` prints the same JSON and writes nothing. The command refuses with exit `1`, before writing anything, when the file is missing, damaged or not an Anki package, when it holds no cards, and when a base it would write exists with different content. An agent is refused when the package, `--into`, a base it would write or the attachments folder is hidden from agents.

```bash
bismuth import anki ~/Downloads/Spanish.apkg --into Languages --vault ~/vault
```

## install and uninstall

Installs or removes the CLI and MCP server machine-wide. Neither touches the vault. The packaged app installs the CLI and MCP server itself on launch; see [install](../overview/install.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `install` | `[--src <dir>] [--status] [--dry-run] [--mcp <cli>[,<cli>…]\|all]` | Installs from `--src` or `BISMUTH_INSTALL_SRC`. Idempotent, and a no-op when binaries are unchanged. | no |
| `uninstall` | none | Removes the CLI symlink, the global MCP registration and `~/.bismuth`. | no |

`--status` prints the install state, including other agent CLIs detected on the machine. `--mcp` registers Bismuth's MCP server with the named agent CLIs (`all` for every detected one); it takes precedence over the other flags and is always opt-in.

## memory

Saves, searches and removes notes in the vault's memory graph (the 3rd brain). The MCP server exposes the same operations as `remember`, `recall` and `forget` in a vault whose daemon is on; see [the MCP server](../mcp/overview.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `memory remember` | `--name <n> --content <md> [--type <t>] [--tags a,b] [--folder <f>] [--description <text>] [--mode append\|replace] [--memory <dir>] [--vault <dir>]` | Saves a note. On a note that exists, `--mode append` adds to it and `--mode replace` replaces its text; without one the command fails and writes nothing. | no |
| `memory recall` | `<query…> [--folder <f>] [--memory <dir>] [--vault <dir>]` | Searches the graph. Queries accept `tag:`, `type:`, `keyword:`, `link:`, `after:` and `before:` filters. Prints the best matches whole and the next ones under `more` as pointers, up to about 6,000 characters or 40 pointers. `omitted` counts the matches in neither; when it is above zero a `hint` says to narrow the query. When no note holds every word, returns notes holding any of them, marked `matched: any word`; an empty result carries a `hint` naming `bismuth search`. | no |
| `memory forget` | `<name> [--memory <dir>] [--vault <dir>]` | Removes a note. The name may be folder-prefixed. | no |

The memory directory is `--memory`, else `BISMUTH_MEMORY_DIR` (set inside the app's terminal tabs), else `<vault>/.daemon/memory`. That last fallback applies only when the vault has the daemon enabled; otherwise the command fails with the same message the MCP server gives.

For an agent, `--memory` must be the vault's own `.daemon/memory`, and notes inside hidden folders are refused or left out of recall.

## note

Creates notes from templates, opens daily notes and checks a page's parts.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `note new` | `<path> [--template NAME] [--template-folder DIR] [--no-template]` | Creates a note and prints `{path, created: true}`. `.md` is appended when missing. | no |
| `jot` | `<text>` | [Bismuth Jots](../overview/bismuth-jots.md): adds the text, with the date and time, as a bullet at the end of the `jot.note` note (default `Inbox`), or as a new note in `jot.folder` when `jot.separateNotes` is on. Prints `{path}`. Creates the note or folder when missing. | no |
| `templates` | `[--template-folder DIR] [--ready-made]` | Lists the vault's note templates as `{name, path}`; with `--ready-made`, the templates that ship with Bismuth as `{name, summary}`, without those the vault has its own version of. | no |
| `daily` | `[--id <id\|n>]` | Opens today's daily note, creating it when missing. Prints `{path, created}`. | no |
| `note check` | `<note> [--vault <dir>] [--pretty]` | Finds the parts of a page that do not draw and the looks that do not follow the theme. Prints `{ok, path, parts, errors, warnings}`, each entry `{line, part, message}`; exits 1 when there are errors. See [authoring pages](../editor/page-authoring.md#verify). | no |
| `note ai-lines` | `<note> [--clear [--line <n>]] [--vault <dir>] [--pretty]` | Lists the lines [ai wrote](../editor/ai-lines.md). Prints `{path, lines}`, each line `{line, by, name?, at}`, with `by` one of `daemon`, `chat` and `ai`. `--clear` takes the marks away first, all of them or the one of line `--line`, counted from 1. | no |

`note new` fails when the path exists.
With `--template NAME`, the template matches by name or path inside the template folder (`--template-folder`, else `templates.folder` in `.settings`, default `Templates`) and is expanded with the current date and the note's title. Case and a trailing `Template` do not matter, so `book` finds `Book Template.md`. A name with no match there uses the ready-made template of that name.
Without `--template`, the vault's `templates.newNote` template is used when it is set and the file exists; `--no-template` skips that.

`daily` reads the daily-note types in `dailyNotes`.
`--id` is a 0-based index or a type's `id`; the default is the first type.
A vault that configures none gets one type with id `daily`, an empty folder and the file name `{{date}}`.
An id that matches nothing, or an index out of range, fails with the valid values.

For an agent, `jot` fails with `refused: the jot note is not visible to this agent` when the note is hidden from it, and with `refused: that path is not visible to this agent` when the jot folder is.

For an agent, a hidden template counts as missing, so names do not leak: `note new --template` uses the ready-made template of that name, or fails with `refused: that template is not visible to this agent`. A hidden default template yields a blank note and a `warning:` line on stderr.

For an agent, `note ai-lines` refuses a hidden note, and refuses `--clear` for every note.

For an agent, `note check` refuses a hidden note, and reports a hidden base or note that the page names as one that does not exist.

## ocr

Gives a PDF a selectable text layer. Headless; it drives `ocrmypdf` installed on the machine. Engines, output and failure modes are in [OCR](../vault/ocr.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `ocr` | `<file.pdf> [--force] [--lang <codes>] [--pages <spec>] [--vault <dir>]` | Adds the text layer to the PDF in place. Prints `{ok, path, layer}`. | no |

A path that is not a PDF is refused with a message pointing at [`transcribe`](#transcribe). Through the MCP tool `bismuth_cli`, this command has a [longer time limit](../mcp/overview.md#run-a-command-through-bismuth_cli). `ocr` is path-scoped.

## pdf

Rewrites a PDF's pages. Headless. `pdf pages` is in [Rewrite a PDF's pages](../vault/pdf-pages.md), `pdf merge` in [Merge a newer version of a PDF](../vault/pdf-merge.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `pdf pages` | `<file.pdf> [--order <spec> [--expect <of>]] [--vault <dir>]` | Rewrites the PDF to hold the pages `--order` lists, such as `1,3,2,blank,@scans/a.png`; highlights, ink, bookmarks and transcript follow their page. Without `--order` prints `{pages, of}`, the page count and the pages' fingerprint, and changes nothing; with `--expect <of>` a PDF whose pages changed since is refused. After a rewrite prints `{pages, of}` too. | no |
| `pdf merge` | `<file.pdf> <newer.pdf> [--method algorithm\|ai] [--write] [--vault <dir>]` | Plans merging the newer version in: every page takes the newer picture, pages you had keep their highlights and ink (and their text unless written on since), new pages are added, pages only `<file.pdf>` has are kept. `--method` picks what matches the pages (default: the one picked for this PDF in the app, else the `pdfMerge.method` setting); `ai` sends the page images to an agent backend. Prints the plan; `--write` also writes it. See [Merge a newer version of a PDF](../vault/pdf-merge.md). | no |

Through the MCP tool `bismuth_cli`, `pdf` commands have a [longer time limit](../mcp/overview.md#run-a-command-through-bismuth_cli). `pdf pages` and `pdf merge` are path-scoped; for an agent, a hidden PDF, companion, sidecar or `@` file reads as missing.

## plot

Checks the plots in a note before anyone opens it.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `plot check` | `<note.md \| spec.json \| ->` | Draws every ` ```vega-lite ` block of a note off screen, as the app would, and prints `{ok, path, plots, problems: [{line, error}]}`. `line` is the spec's first line, and `error` is the line the note would show in place of the plot. Any file that is not markdown is read as one spec, and `-` reads one from stdin. A block left open runs to the end of the note. A plot whose data names a [base](../editor/markdown.md#plot-a-bases-rows) reads that base's rows from the vault. Exits `1` when any plot cannot be drawn. | no |

```text
$ bismuth plot check notes/rates.md
{"ok":false,"path":"notes/rates.md","plots":2,"problems":[{"line":14,"error":"Unrecognized function: nope"}]}
```

`plot check` is path-scoped for an agent. A base hidden from agents reads as missing, and a hidden note's row is never read into a plot. Outside a vault, a plot that names a base reports that it cannot be read.

## page

Manages the daemon inbox, the pages under `<vault>/.daemon/pages`. All four commands work on files. Page format and states are in [daemon pages](../daemon/pages.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `page list` | `[--vault <dir>] [--retention-days <n>]` | Lists pages, each merged with its state sidecar. Retention defaults to 7 days. | no |
| `page create` | `<slug> [--title <t>] [--body <md>] [--actions '<json>'] [--source <s>] [--deliver-at <iso>] [--vault <dir>]` | Creates a page with validated frontmatter. `--actions` is a JSON array of action buttons. | no |
| `page resolve` | `<page-path> <actionId> [--vault <dir>]` | Presses an action. `approve` makes the daemon run the page's prompt; `dismiss` resolves it with no daemon. | no |
| `page reply` | `<page-path> <text...> [--vault <dir>]` | Answers a page in plain words. The daemon presses the button the reply means, rewriting the draft first if asked, or asks a question back. | no |
| `page mark-failed` | `<page-path> [--vault <dir>]` | Forces a stuck `working` page to `failed`. | no |

## prop

Sets and deletes frontmatter properties without disturbing YAML formatting.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `prop set` | `<file> <key> <value>` | Sets a property. The value is parsed as JSON, else kept as a string. A number keeps every digit you type. | no |
| `prop delete` | `<file> <key>` | Deletes a property. | no |
| `prop schema` | `<file>` | Prints the schemas the note follows and the merged property map it is checked against. | no |
| `prop check` | `[<file\|folder>]` | Checks a note, a folder or the whole vault against each note's schemas; prints `{ok, checked, problems}` and exits `1` on any error. | no |

On a `.base.jsonl` base both commands edit the config on line 1 and leave every row line as written; they need the full file name, because `prop` does not resolve an extensionless path.
An image or PDF has no frontmatter of its own, so both commands route it to its companion note, `<file>.<ext>.md` (for example `paper.pdf.md`).
`prop set` creates the companion on first use; `prop delete` on a missing companion succeeds without doing anything.
Both fail with `ENOENT` when the binary itself does not exist, so a typo cannot create an orphan companion.
`prop check` lists notes, so for an agent it runs in the filtered tier and leaves out notes the agent may not read.
See [frontmatter](../vault/frontmatter.md) and its [named schemas](../vault/frontmatter.md#hold-notes-to-a-named-schema).

## comment

Reads and writes comments inside a note. A comment is plain text in the note: `%%why this order?%%` sits at a spot, and `==the anchor words==%%why this order?%%` attaches to words. A reply starts with an author tag, `%%why? [ai] because lemma 2 comes first [user] ok%%`. Comments are numbered from 1 in document order, and code, math and frontmatter never hold one.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `comment list` | `[<path>] [--json]` | Lists the comments of one note, or of every visible note that holds any. | no |
| `comment add` | `<path> "<text>" [--on "<exact words>"] [--line <n>] [--job <name> [--about <n>]] [--as ai\|user]` | Adds a comment at the end of the note, at the end of line `n`, or attached to the first occurrence of the words. | no |
| `comment seen` | `<path> --job <name>` | Prints `{path, lines}`: the lines the job's comments were about, settled ones included, that have not changed since. | no |
| `comment reply` | `<path> <n> "<text>" [--as ai\|user]` | Appends a reply to comment `n`. | no |
| `comment resolve` | `<path> <n>` | Removes comment `n` and the marks around its words, keeping the attached words, the spaces and the line around it. | no |

`--as` defaults to `ai` when the CLI runs as an agent and to `user` otherwise.
`--on` takes the first occurrence outside link targets, frontmatter and existing comments, prefers whole words to a part of a longer one, and may span several lines.
Words that are only inside code or math get the comment on all of that code or formula. Without a match the command fails.
A line break in the text is kept, and in a table cell a `|` is escaped.
A cron that reads the same notes again passes `--job <name>`, and `comment seen` then lists the line; `--about <n>` lists another line, for a comment that cannot sit on the line it is about.
Only fingerprints of the line and the path are kept, in `.daemon/commented-lines`.
Adding a comment never starts an agent; an agent answers only when asked, through `comment reply`.
`comment list` reads many notes, so for an agent it runs in the filtered tier and leaves out notes the agent may not read, and an explicit hidden path is refused.

## relay

Reads the in-process registry of Claude Code sessions and subagents running in this vault's terminal tabs.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `relay list` | `[--api <url>]` | Prints the sessions and subagents live in the app's terminal tabs. | yes |

From an owner shell with the token attached, the snapshot includes each subagent's `lastMessage`. Without a token, and always for an agent, `lastMessage` is dropped and only bookkeeping fields remain (ids, types, timestamps, `cwd`, `backend`).

## sample

`sample` makes the [sample vault](../overview/getting-started.md#step-1-choose-your-vault) that the first-run intro offers: linked notes on the night sky with a board, a calendar, a marked-up PDF, flashcards and tasks, dated around today.

| Command | Arguments | What it does | Server |
|---|---|---|---|
| `sample` | `<folder> [--theme <name>] [--pretty]` | Makes the vault in a folder that is empty or not there yet, and prints `{vault, result}`: `made`, or `kept` when the folder is a vault already. Fails when the folder holds other files. Refused to an agent. | no |

```bash
bismuth sample ~/sky --theme paper
```

## search and replace

Full-text search and vault-wide find-and-replace. Both share three booleans: `--regex`, `--case` (case-sensitive) and `--word` (whole word).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `search` | `<query> [--limit n] [--json]` | Blends keyword and meaning ranking into one list of notes, PDFs, images and past chats. Prints one `path  score  excerpt` line per hit (a PDF adds `p.<page>`, an image `(image)`, a chat `chat <date> <session-id>`), or the hits as JSON. `--limit` defaults to `10`. | optional |
| `search` | `<query> --regex\|--case\|--word` | Literal modes: prints ranked matches with snippets, with no cap on results. | no |
| `find` | `<path> <query> [--ai] [--ask] [--case] [--json]` | Finds a query in one note: prints one `line:col  <line>` row per literal match, and when nothing matches literally (or with `--ai`), the passages the ai picks, each row marked `ai`. `--ask` answers the query as a question from the note, then prints the passages the answer rests on; with `--json` it prints `{answer, passages}`. A note hidden from ai fails with `<path> is hidden from ai`. | no |
| `ask` | `<question> [--limit n] [--model <name>] [--json]` | Answers a question that spans many notes or a stretch of time from the digests, memory notes and vault notes it reaches, then prints `sources` and one `path:line  <passage>` row per passage the answer rests on. `--limit` caps the vault search hits (default `10`). See [summary layers](../vault/summary-layers.md). | optional |
| `summary build` | `[--model <name> \| --fast] [--limit n] [--jobs n] [--if-built] [--json]` | Writes a one-sentence summary and its anchored points for every note whose text changed since its last summary, on the backend `chat.provider` picks. `--if-built` does nothing for a vault without summaries. | no |
| `summary show` | `<path> [--json]` | Prints a note's summary and one `path:line  <point>` row per point; warns when the note changed since. | no |
| `links list` | `[--ignored] [--json]` | Lists the broken links and lonely notes, one line each with its id, note, link and fix on offer. `--ignored` includes refused ones. | no |
| `links suggest` | `[--limit n] [--if-shown] [--fast] [--json]` | Asks the backend `chat.provider` picks for a fix to each problem that has none. `--limit` counts problems sent. `--if-shown` does nothing unless a `links` base shows the problem. | no |
| `links accept` | `<id> [--json]` | Applies the problem's suggested fix after checking the result; fails when the note changed. | no |
| `links ignore` | `<id> [--json]` | Refuses the fix: the problem leaves the list. | no |
| `links restore` | `<id> [--json]` | Brings an ignored problem back. | no |
| `links base` | `[--json]` | Prints the path of the vault's broken and lonely notes base, making it when there is none. | no |
| `old-copies` | `[<hidden note or folder>] [--keep \| --delete] [--pretty]` | Lists the [old copies](../vault/old-copies.md) of hidden notes, keeps them, or deletes those of the one that is named. Refused to an agent. | no |
| `link-writes list` | `[--pretty]` | Lists the places outside the vault where agents may [write](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault). Refused to an agent, like the next two. | no |
| `link-writes allow` | `<link in the vault \| path outside it>` | Lets agents write to the place that link leads to, or to that folder or file. For a folder in `.daemon` that is a link, such as [`.daemon/crons`](../daemon/crons-and-processes.md#when-the-crons-folder-is-a-link), it lets the daemon write there, also in another folder of the vault, but for the pages and buttons. A path that is not there yet is taken as a file, unless it ends in `/`. | no |
| `link-writes forget` | `<place>` | Has agents ask again before they write there. The place is a path from `link-writes list`, or one that leads there over a link. | no |
| `link-writes run` | `<question>` | Runs the command that waits in the [inbox](../daemon/pages.md#when-an-agent-asks-to-write-outside-the-vault) with that question, as it was typed. The daemon calls it after your yes. | no |
| `replace` | `<query> <replacement> [--scope <path>] [--no-snapshot] [--regex] [--case] [--word]` | Replaces across the vault, or in one note with `--scope`. Both arguments are required; pass `''` as the replacement to delete matches. Prints the result object. | no |

Without `--regex`, the literal modes are mid-word and typo tolerant.

The blended `search` uses the meaning side only when `embeddings.enabled` is `true` in the vault `.settings`.
It asks the running server for this vault when one is reachable, and otherwise embeds in the CLI process, indexing any new or changed notes before it ranks.
A server that is registered for a different vault is never asked, even when `--api`, `BISMUTH_API` or `CLAUDE_RELAY_URL` names it.
A server that does not answer within the model-load wait plus five seconds counts as warming, and the CLI does not start its own model beside it.
When embeddings are off, the index is still warming up, or the build cannot run the model, the command prints the keyword hits in the same shape, writes `meaning search unavailable (<reason>): keyword results only` on stderr and exits `0`. A running server that answers with an error prints it and exits `1`.
```bash
bismuth search "how do I plan a launch" --limit 5 --vault ~/vault
```
`find --ai` and `find --ask` run one turn on the backend `chat.provider` picks, so they take seconds where the literal match is instant. Every row it prints is located in the note's text, so a passage the ai invents never prints.
```bash
bismuth find "reading/Essay.md" "the bit about memory palaces" --vault ~/vault
```
`replace` commits a git snapshot of the vault first, so the change can be undone.
A failed snapshot prints a `warning:`. With `vault.backupOnSave` on (the default), `replace` changes nothing and names the files when the last snapshot does not hold a note it would rewrite.
`--no-snapshot` skips the snapshot and that check.
For an agent, restricted notes are never rewritten or named in the report.

## serve and backup

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `serve` | `[--port N] [--vault <dir>] [--memory <dir>]` | Starts the core HTTP server (default port `4321`) and prints `core listening on http://localhost:<port>`. | starts one |
| `backup` | `[--vault <dir>]` | Commits a local git snapshot of the vault. Prints `committed` or `nothing to commit`. | no |

`serve` stays running. It starts another core HTTP server, which is why an agent is refused it in a restricted vault: a server it started would answer it as the owner. The port is only settable with `--port`; the `PORT` variable does nothing. Snapshots never leave the machine. See [storage](../overview/storage.md).

## settings

Reads and writes the vault's `.settings`, and sets per-folder icons and visibility. Keys and defaults are in the [settings reference](../settings/reference.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `settings get` | `[<key.path> \| --key <key.path>]` | Prints the merged settings with defaults filled in, or the value at one dotted path (`settings get transcription.engine`). | no |
| `settings find` | `<words>` | Prints the settings that answer the words, best first, each with what it does, its value, its default and the values or range it takes. No match exits `1`. | no |
| `settings set` | `<key.path> <value>` | Sets a value at a dotted path, keeping comments and key order. The value is parsed as JSON, else kept as a string. An agent cannot turn [`agents.fullAuto`](../settings/reference.md#agents) on. | no |
| `settings unset` | `<key.path>` | Takes the value at a dotted path out of `.settings`, so that its default holds. | no |
| `settings schema` | none | Prints the vault's property and validation schema. | no |
| `settings deny-list` | `[--channel chat\|daemon]` | Prints the visibility deny plan for a channel; default `daemon`. | no |
| `settings status-bar` | none | Prints the evaluated segments of `statusBar:`. Runs only shell commands the owner already approved and never approves one; for an agent in a vault that hides something, their output reads `withheld`. | no |
| `folder-icon` | `<folder> <icon> [--clear]` | Sets or clears a folder's icon. | no |
| `folder-visibility` | `<folder> <chat-only\|hidden> [--clear]` | Sets or clears a folder's AI visibility. | no |

`settings get` with a path that names no setting exits `1` with `no setting "<path>"`.
`settings deny-list` returns the full path list to the owner, and only `{channel, determined, count}` to an agent, so it cannot be used to list hidden paths.
When the plan cannot be determined it returns `{channel, determined: false, reason}`.

When `.settings` has a YAML error or is a list, `settings set`, `folder-icon` and `folder-visibility` exit non-zero, say what to fix, and leave the file as it is.

An agent may run `settings set`, `settings unset`, `folder-visibility` and `folder-icon`, and is refused only [some changes](../vault/visibility-for-agents.md#what-may-an-agent-change-in-the-settings), such as one that loosens what is hidden. Status-bar approval and trust are covered in [status bar](../settings/status-bar.md).

## task

Lists and edits checkbox tasks. Line syntax is in [task syntax](../tasks/syntax.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `task list` | `[--query <expr>]` | Lists every checkbox task. With `--query`, prints `{tasks, errors}` filtered by a Bases filter expression; `errors` names a filter that cannot be read, or the part of one that is dropped. | no |
| `task toggle` | `<file> <line> [--status <char>]` | Toggles a task's done state at a 1-based line, or sets the status character. Prints `ok`. | no |
| `task archive` | `[<file>]` | Permanently removes done and cancelled tasks from one note, or the whole vault. Prints `{removed, files}`, plus `skipped: [{file, error}]` when a whole-vault run could not archive a note. | no |
| `task migrate` | `[--dry-run]` | Rewrites emoji signifiers to bracket fields across the vault. Prints `{changed, files, flagged, skipped}`. | no |

`--query` accepts a Bases expression such as `!note.resolved && note.due < today()`. Join conditions with `&&`: the word `and` is not an operator, and everything after it is dropped with no entry in `errors`.
Tasks-query text such as `not done` or `due before tomorrow`, with an optional `sort by …`, is translated first and the sort is applied.
`errors` lists parts that did not translate as `unrecognized filter: <leaf>`; those parts match everything, so a typo filters nothing instead of failing.

`task toggle` makes the same edit as [`POST /tasks/toggle`](../api/http-reference.md#tasks): resolved tasks sink below open ones within each run of task items.
A resolved task can therefore move, not just change its checkbox.
An open recurring task that is completed, or cancelled with `--status -`, inserts its next occurrence.
`--status` must be one printable character; control characters other than tab are rejected.
A line number below 1 or past the end fails.
`task toggle` takes a 1-based line, but the `line` field in `task list` output is 0-indexed, so add 1 when passing it on; the HTTP task routes take the 0-indexed value.

`task archive` has no confirmation prompt.
It takes a git snapshot of the vault first, for one note too, and removes nothing if that fails, or if, with `vault.backupOnSave` on, the snapshot does not hold a note it would change.

`task migrate` handles each file separately, so an unreadable file is reported under `skipped` and the rest proceed.
A line whose date cannot round-trip (such as `2026-02-30`) is rewritten with the date left as description text and listed under `flagged`.
`--dry-run` reports without writing.
The app also runs this once when it first opens a vault.

## mod

Manages the personal mods in `<vault>/.mods/<id>/`. Writing one is covered in [write a mod](../guides/mods.md). The commands run on files, so they work without the app; a running app loads or unloads the mod when `.settings` changes.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `mod list` | `[--vault <dir>]` | Lists every mod sorted by id as JSON: `id`, `dir`, `name`, `description`, `version`, `enabled`, `valid`, `state` (`on`, `off`, `crashed` or `invalid`), `problems`, `lastFault`, `permissions` and `adds`. A mod that [may not run](../guides/mods.md#what-mods-run-in-a-vault-that-hides-notes) is `off` and has a `reason`. | no |
| `mod check` | `<id> [--vault <dir>]` | Validates `mod.json` and the entry file and prints `{ id, valid, problems }`. Exits `1` when there are problems. | no |
| `mod enable` | `<id> [--vault <dir>]` | Sets `mods.<id>: true` in `.settings`, clears the mod's recorded fault and prints its entry. An invalid mod prints its problems and exits `1`; so does a `.settings` that cannot be edited. | no |
| `mod disable` | `<id> [--vault <dir>]` | Sets `mods.<id>: false` and prints the entry. | no |

An id with no folder in `.mods/` exits `1` with `no mod named <id> in .mods/`.

## theme

Manages custom colour themes in `<vault>/.themes/<name>.yaml`. The app repaints live on a write. Authoring is covered in [custom themes](../guides/custom-themes.md) and the token list in [tokens](../settings/tokens.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `theme tokens` | `[--group <group>] [--kind <kind>]` | Lists every overridable token: key, kind, group, default, doc. Needs no vault. | no |
| `theme list` | none | Lists built-in and custom themes with validity and override counts, plus the configured and active theme. | no |
| `theme show` | `<name>` | Prints a theme's label, `extends`, token overrides and diagnostics. | no |
| `theme create` | `<name> [--label <text>] [--from <theme>] [--extends <builtin>] [--force]` | Writes a minimal theme file, or with `--from` a complete commented copy of that theme. | no |
| `theme validate` | `[<name>]` | Validates one theme, or every file in `.themes/`. Prints `{ok, results}` and exits `1` on any error; warnings pass. | no |
| `theme use` | `<name> [--file <path>]` or `--file <path> --clear` | Validates a theme, then sets `appearance.theme` in `.settings`. With `--file`, gives that one file the theme, in its `theme` property or, for a file with no properties, in [`fileThemes`](../settings/reference.md#filethemes); `--clear` puts it back on the app's. | no |

A theme name uses lowercase letters, digits and dashes, starts with a letter or digit, and is at most 40 characters.
Built-in names cannot be created over.
`theme create` refuses an existing file without `--force`, and `--extends` must name a built-in theme.
`theme list` reports `ink` as the active theme when `appearance.theme` names an unknown or invalid one.

## transcribe

Reads an image, a handwritten scan, a PDF or an epub into its companion note, with math as LaTeX. An epub is read straight from its chapters, one `### Page N` section per chapter, with `transcribed: epub`; `--engine` and `--math` are ignored and `--pages` selects chapters. Headless; `transcribe` runs the same code as `POST /transcribe` in the calling process, and an app open on the vault lists it among what is running. Engines, math routing, output and failure modes are in [Transcribe pages and handwritten scans](../vault/transcription.md).

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `transcribe setup` | `[--vault <dir>]` | Installs Marker, the local math reader, into `~/.bismuth/tools` (uv, marker-pdf, llama-server; about 1.2 GB; Mac only) and waits, naming each step on stderr. Prints `{installed, missing, dir}`. See [Install Marker](../vault/transcription.md#install-marker). | no |
| `transcribe` | `<file> [--engine auto\|on-device\|marker\|ai] [--math careful\|fast\|ai] [--pages <spec>] [--book <base>] [--missing] [--progress] [--vault <dir>]` | Writes the transcript of an image, PDF or epub into `<file>.md`. Without `--engine` the `transcription.engine` setting decides. Prints `{ok, companion, engine, pages, skipped?, escalated?, math?, markerSkipped?, aiSkipped?}`. | no |
| `transcript checks` | `<file> [--vault <dir>]` | Lists the transcript lines flagged for review in `<file>.md`, each as `{page, line, level}`: `unsure` may hold a wrong word, `garbled` is mostly wrong or unread, and an empty `line` flags a page read as nothing. Prints `{ok, companion, checks}`. See [Review flagged lines](../vault/transcription.md#review-flagged-lines). | no |
| `transcript approve` | `<file> --page <n> [--line "…"] [--vault <dir>]` | Clears one review check, keeping the line's text: `--line` is the line as stored, and leaving it out clears a whole-page check. Prints `{ok, companion, checks}` with the page's checks left. See [Review flagged lines](../vault/transcription.md#review-flagged-lines). | no |
| `transcript set` | `<file> --page <n> (--text "…" \| --stdin) [--vault <dir>]` | Sets one page's transcript text in `<file>.md` as written, keeping the other pages and the `transcribed` stamp; empty text removes the page's text. Prints `{ok, companion, page}`. See [Edit a page's transcript by hand](../vault/transcription.md#edit-a-pages-transcript-by-hand). | no |

`--missing` reads only the PDF pages or epub chapters that hold no text yet. It skips an image whose companion already has `transcribed:`, and a file with nothing left to read, and the result carries `"skipped": true`. `--progress` writes one JSON line per page state change to stderr, such as `{"page":3,"status":"done","engine":"on-device","ms":1840}`, and Ctrl-C stops the run. Through the MCP tool `bismuth_cli`, `transcribe` has a [longer time limit](../mcp/overview.md#run-a-command-through-bismuth_cli). `transcribe` and the `transcript` commands are path-scoped; for an agent a hidden page file reads as missing.

## update

Checks for and applies a self-update. A build from source pulls `origin/main` and rebuilds; a downloaded copy installs the newest GitHub release ([how each works](../overview/self-update.md)). A dev run has no updater: `update status` reports `available: false` with a reason, and `update apply` reports an error phase.
When `update apply` cannot run its check, such as on an unreadable source repository or, for a downloaded copy, with GitHub unreachable, it reports phase `error` with the reason in `message`.

| Command | Arguments and flags | What it does | Server |
|---|---|---|---|
| `update status` | `[--api <url>]` | Reports whether this build is behind `origin/main`, or for a downloaded copy whether a newer release exists (in a `release` object). Always asks fresh. | yes |
| `update apply` | `[--api <url>]` | Updates and relaunches in the background, then returns immediately. Poll `bismuth api GET /update/progress` for progress. Owner only. | yes |
| `update switch` | `[--api <url>]` | Turns a build from source into a downloaded copy that updates from GitHub Releases, once the newest release holds this build's commit, then relaunches into it in the background. Owner only. | yes |
| `update cancel` | `[--api <url>]` | Cancels a running update and prints the progress once it has stopped: phase `cancelled`, or `installing` or `ready` when it was too late. Owner only. | yes |

Only a person starts, switches or cancels an update: an agent may ask for `update status`, in any vault. The flow is described in [self-update](../overview/self-update.md).

## How it works

The `bismuth` binary is the `cli` workspace, a thin wrapper over `@bismuth/core` that runs under Bun.
`cli/src/index.ts` dispatches over one merged registry keyed by the full command string.
`resolveCommand` tries the three-word phrase first (`daemon cron toggle`), then the two-word phrase (`task toggle`), then the single word.
Everything after the matched words is the command's `args`.

Each group lives in `cli/src/commands/<group>.ts` and exports a `CommandMap`; the merge order in `registry.ts` is load-bearing, because a later group's key overwrites an earlier one.
The same registry backs `cli/test/mcpParity.test.ts`, which requires every MCP tool to have a CLI twin, `cli/test/mcpArgParity.test.ts`, which pairs their arguments, and `cli/test/guideCommands.test.ts`, which checks that every `bismuth …` phrase in the agent guides resolves.

Argument parsing is in `cli/src/args.ts`; `optionalVault` there applies the vault order, with `findVaultRoot` in `core/src/findVaultRoot.ts` walking up from the working directory to the first `.settings`.
A command with an MCP twin declares its arguments in `args` (`CommandArgs` in `cli/src/types.ts`): its positionals by the MCP param they carry, and its flags as `'value'`, `'bool'` or `{ kind, param }` when the MCP param is spelled differently (`--off` carries `enabled`).
`cli/test/mcpArgParity.test.ts` scans the source of `run` (`cli/test/commandArgScan.ts`) and fails when the body reads a flag the declaration omits, declares a flag the body never reads, or hands `args` to a helper that `ARG_HELPERS` does not list.
`cli/src/baseResolve.ts` resolves an extensionless base path for `base`, `row`, `calendar` and `card review --file`.
The visibility gate in `core/src/visibilityCliGate.ts` runs once in `index.ts` before any command, so no invocation skips it.
Server commands share `cli/src/http.ts`: `resolveCore` picks the address and `call` attaches the owner token and turns failures into messages, a `401` into the refusal sentence under [owner identity](#understand-owner-identity-on-server-commands).
The run registry is `core/src/runRegistry.ts`; a core that exits removes only a record naming its own pid, and restores the record of a live core it had replaced for the same vault.
`history` parses each session log with `memory/src/sessionHistory.ts`, which reuses the turn folding in `memory/src/transcript.ts`.
`image describe` calls `describeImage` in `core/src/imageDescribe.ts`, which sends the bytes to Haiku through the Agent SDK, or to the vault's local model when `localModel` is on, and records a content hash in `describedHash`.
`cli/src/ocr.ts` builds the engine argv for `ocr`; Marker and engine lookup, shared with `transcribe`, are in `core/src/marker.ts`.
`cli/src/semantic.ts` serves the meaning commands: `search` posts to `/search/hybrid` on the vault's running server and falls back to `core/src/hybridSearch.ts` in process, and `map --around` posts to `/search/semantic` and falls back to `core/src/vaultEmbed.ts`.

Source: `cli/src/index.ts`, `cli/src/registry.ts`, `cli/src/args.ts`, `cli/src/baseResolve.ts`, `cli/src/http.ts`, `cli/src/semantic.ts`, `cli/src/ocr.ts`, `cli/src/renderAssets.ts`, `cli/src/plotFences.ts`, `core/src/render/renderPdf.ts`, `app/src/editor/vegaDraw.ts`, `core/src/marker.ts`, `core/src/findVaultRoot.ts`, `core/src/runRegistry.ts`, `core/src/imageDescribe.ts`, `cli/src/commands/*.ts`, `memory/src/sessionHistory.ts`, `core/src/visibilityCliGate.ts`
