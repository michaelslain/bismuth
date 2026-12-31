# Visibility for agents

What an AI session's `bismuth` commands and requests leave out, refuse and ask about in a vault that hides notes.
Read this page when an agent's command is refused, or before you let an agent change settings or write outside the vault. [Visibility controls](visibility.md) says how a note or folder is hidden.

```text
$ bismuth read Private/salary.md      # by an agent
Refused: "Private/salary.md" is or leads to a note marked off-limits to AI sessions by this vault's visibility settings.
```

## Agents and the `bismuth` CLI: filtered, not refused

When an AI session runs a `bismuth` command, hiding a note costs it that one note and nothing more.
A command that lists or aggregates notes (`search`, `map`, `tree`, `graph`, `task`, `rows`, `base render`, `export` and others) returns its normal result minus the notes hidden from that session's channel.
An explicit path to a hidden note, such as `read Private/secret.md`, is refused.
Your own shell is never gated.

Which notes are hidden depends on the channel: the daemon loses `hidden` and `chat-only` notes, and chat loses `hidden` ones. A hidden folder hides everything under it.

The gate classifies every command by name. Every command of `bismuth --help` runs in a vault that hides notes; only a command nobody has classified is refused there.

| Tier | Commands | Agent behaviour |
|---|---|---|
| Always runs | `backends` `doctor` `errors` `docs` `install` `uninstall` `update` `app` `daemon` (except `changes` and `undo`) `agent-graph` `folder-icon` `folder-visibility` `settings` `feedback` `sample` `link-writes` `backup` `page` `memory` `checkpoint advance` `checkpoint ref` | Runs. None prints a hidden note's text. Each leaves out or refuses on its own what is yours alone. |
| Path-scoped | `read` `write` `move` `delete` `restore` `mkdir` `prop` (except `prop check`) `render` `plot` `ocr` `highlights` `ink` `pdf` `book` `transcribe` `transcript` `button` `import anki` | Runs unless an argument names a restricted path. |
| Filtered | `tree` `templates` `graph` `search` `history` `map` `replace` `rows` `row` `base` `task` `card` `calendar` `gcal` `relay` `note` `daily` `jot` `brain` `comment` `clip` `links` `find` `ask` `chat` `api` `serve` `export` `summary` `theme` `mod` `image` `import obsidian` `checkpoint diff` `prop check` `daemon changes` `daemon undo` | Runs with hidden notes left out; an explicit restricted path is still refused. |

For an AI session, `app` replies leave out panes showing a hidden file, and the command is refused when the rules, or the vault the app shows, cannot be read.

`memory` runs without the argument scan and protects itself: `remember` and `forget` on a hidden memory note are refused for an agent, `recall` hides memory notes marked `chat-only` or `hidden` whatever the channel, and an agent's `--memory` must be exactly `<vault>/.daemon/memory`. The folder of another checkout of the vault, which may hold older copies, is refused.

### What does each filtered command leave out?

Each of these commands runs for an agent in a vault that hides notes, and leaves out only what would show or change a hidden one.

| Command | What an agent gets |
|---|---|
| `api` | Core answers it as its channel ([API routes](visibility-enforcement.md#closing-the-ambient-surfaces)). It may only `GET`. An answer a core does not mark as filtered is not printed. |
| `chat` | Every past chat but those hidden by their own level or [naming or quoting a hidden note](#which-past-chats-can-an-agent-search). `list` and `delete --all` say in `leftOut` how many. `visibility` only tightens. |
| `export` | An embed or base of a hidden note comes out as a missing one, and the output never lands on a hidden file. |
| `summary build` | Summarises only what it may read, and keeps the stored summaries of the rest as they are. |
| `theme`, `image describe` | A file that is hidden, or a link to a hidden note, reads as a missing one. |
| `mod` | A mod whose files are hidden reads as not there. One that asks to read notes, switched on by an agent, runs [without the hidden ones](../guides/mods.md#what-a-mod-reads-in-a-vault-that-hides-notes). |
| `import obsidian` | Copies [only what the agent may read](#an-agents-obsidian-import), and never over or into a hidden file or folder. |
| `errors` | Every entry, without the free text of one that [names or quotes a hidden note](#what-does-an-agent-read-of-the-error-log). |
| `settings status-bar` | Every segment, with the output of a shell command withheld. |
| `serve` | Refused: a server it starts would answer it as the owner. It runs where nothing is hidden. |

### How do `ask` and `find` stay inside the rules?

Both send note text and the agent's own words to an AI turn, and those words could tell it to open a hidden note.

- What is sent leaves out every note hidden from the agent or from chats, and every stored summary older than its note.
- The turn runs in an empty folder and is held to what the vault hides from the agent, and from the vault its session is in when it names another with `--vault`. On Claude Code it has no tools, no MCP servers and no way to open a file its text names. Any other backend runs it in the sandbox a chat on that backend gets, and a backend that cannot be held is refused.
- A sandboxed shell cannot start another agent, so there `ask`, and `find` when no literal match exists, send the question to the running app, which gathers the notes under the chat's rules and runs the turn held the same way. That covers an agent whose every process runs in the sandbox, such as opencode or Goose, its `bismuth_cli` included. With no app serving that vault they are refused, and `bismuth search` still works.

### What does an agent read of the error log?

An error can quote the line it failed on, or name the file. `bismuth errors` gives an agent every entry, and leaves out the free text of one that names or quotes a hidden note of its vault, or whose vault cannot be read or is not named.
The log file itself is closed to a sandboxed shell, where `errors` is refused and names `bismuth_cli`.

### Which past chats can an agent search?

`bismuth history` and `bismuth chat` give an agent the past chats that hold nothing hidden from it, and says in `leftOut` how many others fall in the date range.
You get every chat from your own shell.

A chat is left out when its log, tool calls and subagents included, does one of these:

- names a hidden file by its path, or by a file name that no visible file shares. This catches a chat that read the note and put it in other words.
- names anything inside a hidden folder, a note deleted since included.
- holds seven words in a row, or a whole shorter line, from a hidden file. A heading, a lone number, and a line of one or two words with no digit do not count, and neither do words that a visible file also holds. In a script written without spaces, such as Chinese, each character counts as a word.
- names a chat that is hidden from the agent.
- was held in another folder. Two folders with nearly the same path (`My Vault` and `My-Vault`) share one log folder.

For `history`, `leftOut` depends on the dates and never on the words searched; `chat search` gives no count.
A chat that quotes a deleted note is left out too when [the trash](visibility.md#what-does-an-agent-read-of-the-trash) keeps that note closed.
An agent that names another folder with `--vault` is still held to the rules of the vault its session is in.

The check reads the hidden notes, so it needs a process that may open them. In a sandboxed shell `history` is refused and names the `bismuth_cli` tool, which runs outside the sandbox.
It is also refused while a hidden folder is missing, such as one on a disk that is not mounted: bring the folder back or remove its rule.

Some other commands read a store that the sandbox keeps closed. In such a shell `summary show`, `gcal health`, `gcal forget` and `base migrate` of a calendar are refused too and name `bismuth_cli`.

A chat can still be shown in these cases:

- It put a hidden note in other words, and names the note only by its title, without folder or extension.
- It repeats a heading, a lone number or a one or two word line of a hidden note, such as a person's name, and does not name the file.
- It put a hidden note in other words, and the note has been renamed or moved since.
- It quotes words that have since been edited out of the note, and does not name it.
- It quotes words that a visible note holds as well, one written later included.
- It describes what a hidden image or PDF shows and does not name the file. Those are matched by name only.

Hide such a chat [by hand](visibility.md#how-do-i-hide-a-past-chat).

`bismuth search` and [memory recall](../daemon/communication.md#files-past-chats-and-docs-beside-memory) apply the same check to the chats they show an agent. A search waits for it. Recall answers inside a prompt, so it shows only chats checked already and has the others checked for a later prompt. Where the hidden notes cannot be opened, both show no chats.

### What counts as a leak

Link text inside a visible note is visible content: `[[secret]]` written in `open.md` shows, because the agent can read `open.md`. What must not leak is anything derived from a hidden note.

| Derived surface | What an agent gets |
|---|---|
| Graph nodes and edges | A hidden note's node, and every edge touching it, is dropped. |
| Backlinks | A hidden note's link to a visible one is not a backlink. |
| Tag nodes and counts | A tag used only by hidden notes is dropped. A tag a visible note also uses stays. |
| Community labels | Communities are computed again on the filtered graph, so no label is a hidden note's title. |
| Tree entries | A hidden file is omitted, and so is a note Bismuth cannot read; the listing goes on past it and never prints its path. A folder is omitted when it is restricted, when it held a hidden file, or when an ancestor is omitted, unless a visible file sits beneath it. |
| Search hits, rows, tasks, cards, calendar events | Dropped before counting, grouping or sorting, so no total includes a hidden note. |
| Semantic search hits | `bismuth search` with embeddings on, `POST /search/hybrid`, `POST /search/semantic` and the `similar:` line of `bismuth map --around` never return a hidden note, or for the daemon a `chat-only` one, as a hit, a neighbour or an excerpt. Denied notes are dropped before the result is cut to its limit, so a hidden best match takes no slot. A hidden note used as the `--around` anchor returns nothing. See [Semantic search](semantic-search.md). |
| Map neighbourhood memories | The `memories:` list of `bismuth map --around` leaves out a memory note by its own `visibility`: `hidden` always, `chat-only` unless the session is chat. It gives the same answer for any spelling of `--vault` (trailing slash, `./`). |
| Aggregates | Base summaries, charts, deck totals and match counts cover visible notes only. |
| Template bodies | A hidden template is never pulled in by name. A hidden and a missing template give the same message. |

If visibility cannot be determined for an agent (an unparseable `.settings`, an unreadable subtree), the command exits non-zero with no output and never falls back to unfiltered results.

### Gate rules for agents

These apply to the CLI's own dispatch and to the MCP `bismuth_cli` tool alike. They share one decision function. The owner, with neither `BISMUTH_AGENT_CHANNEL` nor `BISMUTH_MCP_CHANNEL` set, is never gated.

- Every candidate vault is checked. The gate collects each value of `--dir`, `--vault` and `BISMUTH_VAULT`, builds the deny list for each, and refuses if any refuses. Pointing `--dir` at an empty folder does not swap which vault is checked.
- The working directory's vault is checked when no root is named. With none of `--dir`, `--vault` or `BISMUTH_VAULT` set, the gate checks the nearest ancestor directory of the working directory that holds a `.settings` file, the same vault the CLI falls back to. An agent whose shell sits in a vault is gated on that vault with no flags.
- A subfolder cannot stand in for the vault. Outside the always-run tier, a root inside a vault that holds the `.settings` file is refused, because it would drop the vault's folder rules. A root at or under `<vault>/.daemon/memory` is exempt.
- A root outside the vault gives nothing hidden. In a vault that hides something, a `--vault`, `--dir` or `--memory` that is not the session's own vault is refused, for the always-run commands too, when the folder is closed to the session or holds a link, at any depth, to a hidden note, a hidden folder or a protected file. `checkpoint advance` and `checkpoint ref` skip this, because they print no text of a note. `doctor` still runs on a folder whose settings cannot be read, and leaves its notes alone there. A command that is given a path is also refused for one that leads through a link in the vault to a protected file or, when the vault hides something, to the app's own files, such as its key. So is a path whose name, or a name the command makes from it (`x.png.draw` for `highlights x.png`), is a link to a hidden note or into a hidden folder. `render` and `plot check` take a path from the working directory, and are judged there too.
- Rule files and runnable definitions are off-limits. `.settings`, `settings.yaml`, `.daemon/processes` and the `.daemon` folder itself are refused for every command that names them and is not always-run, even in a vault that restricts nothing. The commands that write settings are [judged by what they would change](#what-may-an-agent-change-in-the-settings). A process definition is code the daemon runs outside any sandbox.
- A place a command picks by itself is checked where a link leads it. A closed place there is a hidden note, a hidden folder, `.settings` or `.daemon/processes`, and in a vault that hides something also the app's own files and the config files of AI tools.
  `page` commands, and the `daemon` commands other than `changes` and `undo`, are refused when a folder they keep, `.daemon/pages`, `.daemon/crons` or `.daemon/logs`, or `.daemon/identity.md`, is a link to a closed place, and when an argument names a file there that is one. One other file in those folders that leads to a hidden note is passed by alone, by the commands, the app's routes and the daemon's crons. `page list` leaves out a page that is hidden by its own `visibility` or its folder's rule. To `page resolve`, `page reply` and `page mark-failed` a hidden page is not there, and `page create` makes the page under the next free name (`mail-2`) where a hidden page or a link has the name asked for.
  A command that picks the note it writes, such as `jot`, `daily` or `memory remember`, is refused with `refused: a link there leads to files that are off-limits to this agent` when that note is a link to a closed place, and writes nothing.
  Where `.daemon/memory` is a link to a closed place, no agent gets the notes there: not from the `recall` tool, `memory recall` or `map --around`, and not in what Bismuth puts in by itself (the session-start brain, recall in a prompt, `ask`, and the brain report and facts of a cron). A script that swaps the folder for a link meanwhile gets none either.
  A note is written through any other link in the vault. Through one that leads outside it, an agent writes [only on your yes](#when-an-agent-wants-to-write-outside-the-vault).
  `delete`, `move`, `restore`, `links` and `base` are refused while `.trash` is a link to a closed place.
  Your own commands and clicks are held to less, because no note is hidden from you. The app still does not follow a link in these places:
  - A trigger file replaces a link in its place, and a folder replaces `.daemon/pages/.state` or `.daemon/buttons/.state` when that is a link to another place of the vault or to a hidden folder kept outside it. A folder outside counts as hidden also when a hidden folder leads to it over a second link, or to one file in it, and when another vault on this computer hides it. While `.settings` or a hidden folder, of this vault or of another, cannot be read and the state is kept outside the vault, a press and an archive are refused and the daemon leaves the presses it was given waiting. In a state folder kept outside the vault, a file of your own that has the name of a page's or a button's, such as `package.json`, is not written over: the press is refused and names the file.
  - While `.daemon/pages` is a link to another place of the vault or to a hidden folder kept outside it, one that another vault on this computer hides included, the notes there are no pages, and an agent of this vault cannot read them there: the inbox lists none, no notification or email names one, none is archived, cleaned up or answered, and no page is made there. Remove the link to have an inbox again. The same holds for `.daemon` as a whole when it is a link to a hidden folder, of this vault or of another, and the daemon then saves nothing there and starts no cron. While it cannot be told what is hidden, the daemon goes by the last answer it had, and without one it saves nothing there either. A `.daemon` that you keep anywhere else is yours, also when a rule of this vault hides `.daemon` by its name. It holds as well while `.settings` or a hidden folder, of this vault or of another, cannot be read and the link leads outside the vault. The trash of another vault that hides something counts as hidden too. In a folder outside that is no hidden one, a note with a `visibility` of its own other than `all` is no page either, and in a `.daemon` kept elsewhere it is one only when its `type` is `daemon-page`. Nor is a hard link to a note, a second name of the same file: a page that has another name on the disk counts only when its `type` is `daemon-page`, its own `visibility` hides nothing and no hidden folder holds the other name. The approved action of a page that is a link itself, or is behind such a link, is not run, and a reply to it changes nothing.
  - The daemon takes away a link in place of a `.triggers` folder, and runs and deletes nothing in the place it led to.
  - `links base` and `links accept` make no file where a link leads to nothing: the base gets the next free name, and the note is not made.
  - Nothing is moved to a `.trash` that is a link to the settings or the process definitions of any vault.
  - While `.daemon/crons` is a link to another place of the vault or to a hidden folder, no cron is run by hand, switched, made or deleted, and no trigger is written there, until you [allow it](../daemon/crons-and-processes.md#when-the-crons-folder-is-a-link). The commands for background processes go by the same rule, but for `.daemon/processes` leading to another folder of the vault that is not hidden: they work there.
  - Where `.daemon` as a whole leads to a folder of your notes, a note in its `crons` or `processes` folder that hides itself with a `visibility` of its own, and has no `schedule`, `watch` or `command`, is no cron and no process: no command switches or deletes it.
  - A run is not put back or redone while its records are behind a link to a hidden folder or to another folder of the vault.
  - A cron that is a link to another file of the same vault, or to such settings or definitions, cannot be switched on or off.
  - A page is not moved, restored or deleted while the folder of its state or its trigger is such a link.
  - Nothing is moved, restored or deleted through a linked folder when that would change such settings or definitions, move a link that they need, or take a folder that holds them.
  - The end of a cron run [puts definitions back](../daemon/crons-and-processes.md#what-a-cron-session-cannot-change) without following a link the run left.

  The settings and definitions of another vault are known by the paths `.settings` and `.daemon/processes`. Those of a vault listed in `vaults.json` are also known where a link of that vault keeps them under another name, and anywhere below a folder that is moved.
  A move, restore or delete is refused when a script swaps the folder of either end, `.trash` included, for a link while it runs. A definition or a settings file that was taken goes back, one that would be replaced stays, and your file returns to its folder. If the script swaps that folder too, the file stays under a name that ends in `.refused`, which the daemon does not run, and the message says where. For the companion note or ink of a moved or deleted file, Bismuth's log says it.
- Folder arguments are checked.
  A folder that is an ancestor of a hidden note, an ancestor of a restricting `folderVisibility` key, or itself restricted is refused by path-scoped commands.
  `move "Vault Hidden" Pub` and `delete "Vault Hidden"` are refused.
  Moving a folder that holds nothing hidden is not.
- The extension twins are checked. Every argument is checked as written, with `.md` appended and with `.base.jsonl` appended, because `calendar create` and `base create` add `.base.jsonl` after the gate looks, and `base`, `row` and `calendar` commands resolve an extensionless path to either form.
- `bismuth api` allows only GET for an agent, because a path inside a JSON body has no boundary for the gate to scan.
- HTTP-routed commands (`api`, `chat`, `gcal`, `relay`) are gated against the vault of every running core, not only the one named.
- Spellings are normalised. `..`, doubled slashes, symlinks, percent-encoding and case differences collapse to the real folder before the check.
- `.trash` follows the record. While anything is restricted for a channel, what is under `.trash/` is closed unless its item's record shows it ([the trash](visibility.md#what-does-an-agent-read-of-the-trash)). `noteTrashed` writes the record after each move into `.trash/`: a line in one JSON Lines file per vault, under `~/.bismuth/trash/`, with mode `0600`. A vault that restricts nothing keeps zero restricted entries, so a full trash never causes a refusal. `POST /restore` and `POST /move` on an agent channel refuse to take a closed file, or a folder that holds one, out of `.trash/`.
- Channel precedence. With both variables set, the stricter wins: `chat` only if both say `chat`, otherwise `daemon`. A garbled value counts as `daemon`. An empty `BISMUTH_AGENT_CHANNEL` counts as unset, so a stray `export BISMUTH_AGENT_CHANNEL=` does not lock you out.

### Agents and what a daemon run changed

`bismuth daemon changes <run>` and `bismuth daemon undo <run>` read old file contents out of the vault's git, so in a vault that hides notes they work file by file for an agent.
Your own shell and the daemon log keep both in full.

| File in the run | `daemon changes` for an agent | `daemon undo`, with or without `--redo` |
|---|---|---|
| Visible, and its recorded contents hold nothing hidden | Name, line counts and diff | Put back |
| On disk and visible, but its recorded contents hold something hidden | Name and counts, `withheld: true`, no diff | Left as it is, counted in `withheld` |
| Hidden, or gone from disk and possibly a hidden one | Left out, counted in `leftOut` | Left as it is, counted in `withheld` |

- `daemon undo` with `withheld` files says so in `note` and exits `1`. The run stays partly put back, so you can put the rest back in the daemon log.
- The other end of a move, and the ink or companion note that moves with a file, stay with the file that is left.
- `note` in `daemon changes` says when the hidden notes cannot be opened from a sandboxed shell, which then shows no old text. `daemon undo` is refused there. Run it through the `bismuth_cli` tool.
- An agent cannot put back a run that changed a protected file: `.settings`, `settings.yaml`, `.daemon/processes`, `.daemon/crons`, `.mods` and every other dot-file or file in a dot-folder, except notes in `.daemon/memory` and `.daemon/pages`. Only you can.
- A vault whose `.git`, or whose memory folder's `.git`, is missing, a symlink or a file pointing elsewhere, or that is not a vault Bismuth knows, gets no diffs and no put back for an agent. Bismuth knows the vaults listed in `vaults.json` in its daemon folder.
- While the vault holds a hidden note, the records in `.daemon/logs/runs` and the notes of the app's own saves in `.daemon/state` are denied to agents, through a link too. A sandboxed shell then answers `no run <id>`; the `bismuth_cli` tool answers.
- `checkpoint diff`, `checkpoint advance` and `checkpoint ref` refuse a name of the form `run-<run id>`, which holds a run's old contents.
- An agent's `checkpoint diff`, `checkpoint advance` and `checkpoint ref` take a `--dir` that is a vault Bismuth knows, or that vault's `.daemon/memory` folder, whose `.git` is its own folder or not made yet; any other folder is refused. `checkpoint diff` leaves out a file that was hidden when it was last committed and a file in a restricted folder; a deleted or renamed file that was visible is listed.

### Accepted existence signals

An agent can still tell whether a path it already guessed exists.
The gate answers `Refused` for a hidden path and `ENOENT` for a missing one, because the refusal must say why.
`memory remember` and `memory forget` answer `refused` for a hidden memory note and `{ok:false}` for a missing one.
Both reveal only a name the agent supplied itself.

Known gap: `settings get` and `GET /settings` print the merged settings with the `folderVisibility` map, which names hidden folders.

## The deny-list preflight (`settings deny-list`)

An agent in a restricted vault can ask whether and how much is restricted without triggering a refusal. `bismuth settings deny-list [--channel chat|daemon]` reports the vault's restricted set for a channel; the default is `daemon`, the stricter one.

What it returns depends on who asks, so the command is never an enumeration oracle:

- You, from your own shell: `{ "channel": "daemon", "determined": true, "count": 12, "entries": ["Private/secret.md", ...] }` with the full path list.
- Any AI session (`chat` or `daemon` channel, or a CLI started by the MCP server): `{ "channel": "daemon", "determined": true, "count": 12 }`. The `entries` key is absent. It gives a count and never a path.
- When the walk fails: `{ "channel": "daemon", "determined": false, "reason": "..." }`. The reason names why the walk failed, never a path, so it is shown in full to everyone.

The count and the list leave out the folder of run records, which is denied beside the notes.

`settings` always runs, so the gate lets this command through even in a heavily restricted vault; the count-only branch is what protects an agent caller.
Every `settings` subcommand is in the [CLI reference](../cli/reference.md).

## What may an agent read of the settings?

An AI session reads the settings with `bismuth settings get` or `GET /settings`, hidden notes or not. A key that is set, `localModel.apiKey` or the `apiKey` of a server in `chat.opencodeServers`, reads `(set and kept on this computer)`, which is also all that the file holds: the key is [kept outside the vault](../settings/overview.md#where-does-a-key-that-you-type-into-settings-go). A session that writes that text back with `bismuth settings set` leaves the key as it was, and one that writes it where no key is set is refused.

`GET /file`, a search and [`bismuth daemon changes`](../daemon/run-changes.md) give a session no text of the settings file, also where `.settings` is a link to a note of the vault.

## What may an agent change in the settings?

An AI session may change every setting of a vault, hidden notes or not, with `bismuth settings set` and `unset`, `folder-visibility`, `folder-icon` or its file tools on `.settings`.
Only these changes are refused, in the settings of any vault:

| Refused change | Why |
|---|---|
| One that loosens `folderVisibility` or `chatVisibility` | It would show the agent what you hid. |
| Turning [`agents.fullAuto`](../settings/reference.md#agents) on | Only you turn the questions off. |
| Turning [`daemon.inheritUserMcp`](../settings/reference.md#daemon) on, in a vault that hides something | Those MCP servers run outside the sandbox, so they can open a hidden note. |
| Any change while `agents.lockSettings` is on | You locked the settings. |
| Another `url` for a server whose `apiKey` is still written out in the file | The key would be sent to that address. |
| A file-tool edit whose result cannot be worked out, such as one whose old text is not in the file as written | Nothing could tell what it would leave. Read the file and give the exact text, or use `bismuth settings set`. |
| One that would leave the settings unreadable, or one made while they do not read | Nothing could tell what the vault hides. |

An agent may change the `url` of a server whose key is kept outside the file. The key stays with [the address you gave it for](../settings/overview.md#where-does-a-key-that-you-type-into-settings-go), so nothing is sent to the changed one.

`agents.lockSettings` is off by default. Turn it on to stop agents changing your settings:

```yaml
agents:
  lockSettings: true
```

Only you can turn it off, in Bismuth or with `bismuth settings set agents.lockSettings false` in your own terminal. Bismuth notes on this computer that you turned it on, and holds to that note even when the file says otherwise.

An agent's shell in a vault that hides nothing has no sandbox, so there the lock holds against `bismuth`, the file tools and the app's routes, not against a script that writes `.settings` itself. A script that writes `false` does not lift the lock for those three, once you turned it on in Bismuth.

In a sandboxed shell, which cannot write `.settings`, `bismuth` has the running app write the change under the same checks (`POST /agent/settings`); with no app to ask, run the command through `bismuth_cli`.
A `run:` command of the status bar still waits for your click on `[ allow ]`, whoever wrote it.

## When an agent wants to write outside the vault

A link in your vault can lead to a folder you keep elsewhere, or to a file such as `~/.zshrc`. A command can also name a place outside the vault itself, as with `--out`. When an agent's `bismuth` command would write, move or delete something in such a place, Bismuth asks you first and shows the exact place. Nothing is written until you say yes. A new file in a temp folder is made [without a question](#a-new-file-in-a-temp-folder).

- In a chat, a card names the command, the file it would land in, and the link that leads there or the folder it is in. The command waits, and runs again on a yes.
- A command that needs several such places, such as a move with the ink beside the file, asks once and lists all of them. Your answer is for the whole list. Only a place that comes up after your yes is asked about by itself.
- When you do not answer within a minute and a half, the command ends and the card stays. A later yes counts for an hour, when the agent runs the same command again.
- When nobody is there, as in a cron run, the question waits in the [inbox](../daemon/pages.md#when-an-agent-asks-to-write-outside-the-vault). In a vault whose daemon is off, the agent is told what you can run to allow it.

| Answer | Effect |
|---|---|
| allow, allow once | That one command writes there, once. |
| always allow in this folder, always allow this file | Agents in this vault write there without asking. For a place the command named itself, the folder is the one the file is in. For several places the button reads always allow in these folders, these files or these places, and is for each of them. |
| deny, don't allow | Nothing is written, and the agent is told not to try another way. |

A yes is for the place, not for the link: a link that leads somewhere else later is asked about again. Your home folder as a whole, and the folder Bismuth keeps its own files in, can be allowed only one command at a time. A question that lists one of these has no always button.

A file outside the vault can also have a second name in it (a hard link), which is no link that shows. An agent's write to such a name changes only the vault: the file there gets a copy of its own first, and the one outside keeps its text.

What you do yourself, in the app or with `bismuth` in your own terminal, is never asked about. To see, add or take back the places agents may write to:

```bash
bismuth link-writes list
bismuth link-writes allow Archive            # a link in the vault
bismuth link-writes allow ~/Documents/Trips  # a folder or file outside it
bismuth link-writes forget ~/Documents/Archive
```

This covers `bismuth` commands and the memory tools, and in a vault with hidden notes the file tools of a Claude Code session (`Write`, `Edit`, `NotebookEdit`). In a vault without hidden notes those tools write anywhere but in Bismuth's own folder, a [background process](../daemon/crons-and-processes.md#when-an-agent-changes-a-background-process) that is on, and [the settings that only you change](#what-may-an-agent-change-in-the-settings). A shell is held by its own permission mode and [sandbox](visibility-enforcement.md).

For a file tool:

- In a chat, the card shows in every permission mode. An unanswered card leaves the write undone, and a later yes lets the agent's next try through. When the path leads somewhere else by the time you say yes, the write is refused.
- In a daemon run nobody is asked. The refusal names the `bismuth link-writes allow` command that lets it through next time.
- A new file in a temp folder, a place you always allow and `~/Downloads` need no question. A place whose programs run or obey outside every sandbox, such as a name starting with a dot, `~/Library` or `~/bin`, needs an always for that file or its folder; `agents.fullAuto` does not cover it.
- No yes opens Bismuth's own folder, a hidden place, or another vault's settings and processes. The `bismuth daemon process` commands ask [in the same way](../daemon/crons-and-processes.md#when-an-agent-changes-a-background-process), and [`agents.fullAuto`](../settings/reference.md#agents) turns all of these questions off. A session that belongs to no vault works in the vault it names with `--vault`: a folder with a `.settings` file, or one that Bismuth lists or has open. The same holds for the vault that `BISMUTH_VAULT` names. Anywhere else there is nobody to ask, so the write is refused. An output name that is a link to a vault's `.settings` or `.daemon/processes` is refused in every case, and so is a process file that is itself a link, by whichever name the command gives it, and moving or deleting a folder where a vault keeps one of them through a link. A setting that names a process file, such as `jot.note`, gives an agent no way to write it. While Bismuth's list of your vaults cannot be read, an agent's command writes nothing, in the vault or outside it. To bring a damaged list back, open each of your vaults in Bismuth.

### A new file in a temp folder

An agent's `bismuth` makes a new file in a temp folder without asking, by its path or through a link, because the agent's own shell may write there too. The temp folders are `/tmp` and `/var/tmp`, on macOS also your user's own temp folder, on Windows `AppData\Local\Temp`. `$TMPDIR` does not change which.

Every other folder asks, `~/Downloads` included. To let agents export there without a question, answer always allow in this folder once, or run `bismuth link-writes allow ~/Downloads`. That covers the files already there too.

It still asks there before it:

- replaces, changes, moves or deletes a file that is already there, unless the same command made it
- moves something there from elsewhere, such as a note of your vault
- makes a file or folder whose name, or a folder on the way to it, starts with a dot, or imports a vault that has such files (the `.settings` and `.daemon` that an import makes itself do not count)
- writes in another vault that is kept there
- writes where a link in a `.daemon` leads, or the link that keeps the whole `.daemon` elsewhere, also in a vault inside this one

### An agent's Obsidian import

`bismuth import obsidian` copies a folder from anywhere on the disk. For an agent it copies only one whose files the agent may read: by the rules of its own vault, of every vault around or inside that folder and every other vault Bismuth knows, and of the notes there. A copy of a vault that git made, a worktree or a clone, is known by its remotes, its shared objects or a commit that both have. A file in it is closed when the same file in the vault is hidden: the one at its path, the one that a commit of either renamed or copied it to or from, or one with the same text. When the vault has a hidden note that is in no commit, such as one that git ignores, and the file is missing where the last commit has it, the copy is refused too. Of a vault whose git history cannot be read, only a file with the same text counts. A file or folder there that a script swaps for a link while the import runs stops it, with nothing copied. It copies nothing from Bismuth's own folder on this computer (`~/.bismuth`), nor from the chats Claude Code keeps (`~/.claude/projects`).

## How it works

`core/src/visibilityCliGate.ts` decides about each command before it runs, and `core/src/visibilityFilter.ts` leaves hidden notes out of what a command answers. `core/src/settingsGuard.ts` judges a change of the settings and `core/src/outsideWrite.ts` a write outside the vault. [Visibility enforcement](visibility-enforcement.md) says how the sessions themselves are held.

Source: `core/src/visibilityCliGate.ts`, `core/src/visibilityFilter.ts`, `core/src/settingsGuard.ts`, `core/src/outsideWrite.ts`.
