# Visibility controls

Visibility marks a note or folder off-limits to Bismuth's own AI sessions, the daemon and the in-app chat, without changing your own access to it.
Read this page to mark things, to learn what each level blocks and which AI backends can honour it, and to see where the boundary holds and where it does not.

A hidden note limits that note, never the vault: with one note hidden, every command, setting and agent tool works as with none hidden, and only what would show or change the hidden note leaves it out.
The few places where hiding costs more are listed in [what a hidden note still switches off](#what-a-hidden-note-still-switches-off).

```yaml
# In a note's frontmatter
---
visibility: hidden
---

# In the vault's .settings, for folders
folderVisibility:
  Private: hidden
  drafts/wip: chat-only
```

A `.base.jsonl` base carries the same key as a field of its line-1 config object: `{"type":"base","visibility":"hidden"}`.

## What do the three levels mean?

| Level | Daemon (crons, memory) | In-app chat | You |
|---|---|---|---|
| `all` (the default) | reads | reads | full access |
| `chat-only` | blocked | reads | full access |
| `hidden` | blocked | blocked | full access |

A level never restricts you. You can still open, edit and search a hidden note in the editor, the file tree, the graph and the `bismuth` CLI from your own shell.

A note with no `visibility` key inherits from its folders. That is why an absent key means "inherit", not "visible". An explicit `visibility: all` always wins over a restricted folder.

## How do I mark a note or folder?

- Sidebar: right-click a note or folder, choose **Visibility**, then pick **Visible to Daemon + Chat**, **Chat only** or **Hidden from both**.
  The active row has a check mark.
  Picking the first row clears the override; it does not write `visibility: all`.
  When an ancestor folder forces a stricter level, a disabled row at the top reads `Effective: Hidden — inherited from 'Private/'`.
- By hand: add `visibility: hidden` or `visibility: chat-only` to a note's frontmatter, or `"visibility":"hidden"` to the line-1 object of a `.base.jsonl` base.
- CLI: `bismuth prop set "Private/secret.md" visibility hidden` marks a note.
  `bismuth prop set "Private/Trips.base.jsonl" visibility hidden` marks a `.base.jsonl` base by editing line 1 and leaving its rows as written.
  `bismuth folder-visibility Private hidden` marks a folder, and `bismuth folder-visibility Private --clear` removes the rule.
  An AI session can run `folder-visibility` to hide more, never to show what is hidden ([what an agent may change](#what-may-an-agent-change-in-the-settings)). A session can set the level of a note it may read and write, since the level is a line of that note.
- Settings file: edit `folderVisibility` in `.settings` directly.

A folder you rename or move in the app, or with `bismuth move`, keeps its level: its rule, and the rules of the folders inside it, go to the new path. A folder moved into a stricter one takes the stricter level. When the rule cannot be written, such as when `.settings` is not valid YAML, the folder does not move and the message says why. A folder moved outside Bismuth, such as in Finder, leaves its rule on the old path, so set the level again on the new one.

A row in the sidebar shows a small badge for a restricted level, including a note that is restricted only by its folder. The tooltip says who it is hidden from.

The daemon builds its deny list again for every message, so it sees any edit on its next message.
An open Claude chat builds its deny list when it starts.
It re-reads the list on the next turn after you set a level in the app, and after any change of the folder or chat rules in `.settings`: a `bismuth folder-visibility` run, a `bismuth move` that carries a folder's rule, or an edit by hand that leaves the file valid YAML. Deleting or moving a hidden note counts as well, so the note stays closed where it is now. A script that moves one and puts another file in its place at the same moment is not noticed.
It does so too after [another vault](#what-another-vault-hides) on this computer hides or shows a place that a link of this vault leads to, and after a link in a linked folder outside the vault is made, removed or leads elsewhere, or a hidden file or a file with a second name (a hard link) arrives there. A note outside that a link leads to counts when an edit hides or shows it. The same holds for the folders of the vault whose names start with a dot, such as `.git` and `.obsidian`, which the watcher says nothing of.
The chat then restarts its sandbox with the new rules and resumes the same conversation.
A hand edit of a note's own level, a `bismuth prop set` run, and a visible note moved into a restricted folder do not re-gate an open chat; start a new chat to apply them.

## What another vault hides

A folder that one of your vaults hides stays hidden from the agents of your other vaults when a link there leads to it. With `Private: hidden` in the vault `Work`, a link in the vault `Home` to `Work/Private`, to a folder in it or to one note of it is closed to the agents of `Home`, and what is made there later is closed too. The levels are the same: a `chat-only` folder is open to a chat of `Home` and closed to its daemon.

An agent of `Home` that names a path in `Work` by itself, with no link, is refused too where `Work` hides it, by a rule or by the note's own `visibility`:

- `bismuth` commands and `bismuth_cli` refuse it.
- The file tools of a Claude chat and of the daemon refuse it, and no search of theirs returns it.
- The sandbox that a vault with hidden notes of its own gives its sessions closes it to the shell and to the other chat backends.
- In a vault that hides nothing itself, the shell of a Claude chat and of the daemon is kept out of it as well, and so is opencode, Goose, Gemini, a recent Cline or Hermes on macOS. An opencode that does not say its version runs as in a vault with nothing hidden anywhere. [The shell of a vault that hides nothing](#the-shell-of-a-vault-that-hides-nothing) says what that shell can and cannot do.
- The file tools of a Claude chat and of the daemon refuse a change of another vault's settings that would change what is hidden there, in any permission mode. All else in those settings can be changed.
- A second name of a hidden note (a hard link) in a folder outside every vault is refused to a `bismuth` command that is given its path, such as `render`. The Read tool and the shell open it.

What counts as hidden there:

- Bismuth knows the vaults listed in `vaults.json` in its daemon folder.
- What [the trash](#what-does-an-agent-read-of-the-trash) of a vault closes counts as hidden, and a link to any file in the trash of a vault with hidden folders is judged as one into them. So does a folder outside both vaults that a link in a hidden folder leads to: a link to it that worked before is closed once the other vault hides that folder.
- A link to a single file is closed as well when a file beside it with the same name before the first dot has a `visibility` that hides it, such as the drawing that a picture was exported from.
- A note with `visibility: all` of its own is open there as well.
- However many notes another vault hides one by one, the file tools refuse each by itself and open the notes beside them. The rules of a session have room for a few hundred such notes. Past that, `Grep` and `Glob` refuse a folder that holds one without a rule, while they still search the folders beside it, and a chat message that points at such a note with `@` is not sent.
- The sandbox of a session in a vault that hides something itself takes about 200 places of other vaults (60 on macOS). Past that, its shell finds the folders around those notes closed. Hide a folder in place of single notes to keep the rest open.
- A chat that is open takes up a changed folder rule of another vault at its next message, and so it does a `visibility` set or removed in a single note there.
- A vault inside another one keeps what it hides when an agent works in the outer one. While `vaults.json` cannot be read, each inner folder with a `.settings` or a `settings.yaml` of its own is closed whole.
- A vault whose rules cannot be read is closed whole to a path that an agent of another vault names. While `vaults.json` cannot be read, no Claude chat or daemon run starts, and an agent's command that names a path outside its vault is refused.
- While the `.settings` or a hidden folder of another vault cannot be read, every link that leads outside this vault is closed to agents, and so is any new file that a command of theirs would make outside, because nothing tells what is hidden.
- On Linux a name can hold bytes that are not UTF-8, and no rule can name such a file or folder. Bismuth judges it by those bytes. One that holds nothing hidden changes nothing: a file that its folder, its own `visibility`, a second name (a hard link) or a file of the same name does not hide, a folder with only such files, and a link with such a name, whose target is judged like any link's. One that is hidden, or cannot be read, closes the nearest folder above it with a readable name, whole, with every note in it, also one that shows itself. A link that leads to such a name outside the vault closes the folder around its target in the same way. No folder can be closed for one at the top of the vault or directly in `.daemon`, or behind a link into the home folder, the temp folder or a folder around the vault. There no chat or daemon run with a shell starts until you rename it. The chat's message names the folder and the readable part of the name, and the daemon's names the folder alone. Commands of `bismuth` and file tools take names as text, so they cannot open such a file and keep working.
- On Linux a link can also lead to a place whose path is longer than the system takes. No rule can name that place, so the link is closed.

### The shell of a vault that hides nothing

The shell of a Claude session in a vault that hides nothing, beside another vault that hides something, runs in a light sandbox. It asks you nothing and closes only this, note by note, however many there are. A note beside a hidden one stays open. With very many hidden notes a command starts later: on Linux about a second for 1,500.

- The notes and chats that the other vault hides, with the records of its daemon runs. They can neither be read nor written, moved or linked.
- Writing the settings of that vault, which say what is hidden. The agent's file tools can change them, all but what they hide.
- What Bismuth keeps of that vault outside it: its summaries, page and handwriting texts, search indexes, records of moves and of saves during a run, and app key.

The network, your other files, git, and programs and apps the agent starts work as they do with no sandbox. These do not:

- A program that starts a sandbox of its own, such as Chrome with its sandbox on, fails on macOS inside another one. `swift build` works.
- `sudo` does not work.
- A folder of the other vault that holds a hidden note cannot be renamed or removed. On macOS neither can a folder around that vault.
- On Linux a file goes into or out of such a folder by a copy, as between two disks, so a program that can only rename fails there. `mv` works.

What holds hidden text among much else stays open to the shell, because closing it would take the rest away too: the git history of the other vault, what else is in its git worktrees, the error log and the doctor's backups.

The sandbox is macOS's own, and `bwrap` (bubblewrap) on Linux. Where none starts, such as on Windows or a Linux without `bwrap`, or where it does not keep a hidden file shut when it is tried, the shell runs as it is (so does a Linux that starts no sandbox inside another, from about 1,000 hidden notes on), and only the file tools and the `bismuth` commands are held. Bismuth's log says so. With Claude Code's own sandbox switched on in your settings, that one closes the hidden places in its place, and what your settings let run outside it does.

An app that the agent opens, a tool server and a Claude Code hook run outside this sandbox, one that the agent wrote in its own vault too. On Linux a command that is still running when you save a hidden note can read that note until it ends, one that locks and unlocks a folder of the notes over and over can open it to another, a folder around the other vault or its chats can be renamed, which puts the notes where Bismuth does not know them, and where the settings of that vault are in a link or in an older `settings.yaml`, a new `.settings` can be put there. Where Bismuth runs as root, as in a container, a command that looks through other processes can read past the sandbox. Hiding is [a boundary for Bismuth's own agents](#what-does-visibility-protect-and-what-does-it-not), not a lock.

## How does inheritance work?

A note's level is its own `visibility` value if it has one. Otherwise it is the setting of the nearest ancestor folder that has a rule, not necessarily the immediate parent. With no rule anywhere, it is `all`.

| Path | Own frontmatter | Folder rules | Effective |
|---|---|---|---|
| `Private/a.md` | none | `Private` is `hidden` | `hidden` |
| `Private/exposed.md` | `visibility: all` | `Private` is `hidden` | `all` |
| `Private/Drafts/b.md` | none | only `Private` is `hidden` | `hidden` |
| `notes/c.md` | `visibility: chat-only` | none | `chat-only` |
| `d.md` | none | none | `all` |

The explicit override has a cost: a `visibility: all` copied from a template into a note inside a hidden folder exposes it. The **Effective** row in the sidebar menu is where you see this.

Moving a note into or out of a restricted folder changes its level, because levels are worked out from the current path whenever the deny list is built.

These silent traps all fail toward more restriction:

- A `visibility:` value that is not exactly `all`, `chat-only` or `hidden` (`Hidden`, a list, a number) reads as `hidden`.
- A closed frontmatter block whose YAML does not parse, and whose text contains the word `visibility`, reads as `hidden`. A broken block that never mentions `visibility`, such as `reference: [site](https://example.com)` (a markdown link is not valid YAML), carries no rule and inherits.
- A file with more than one name on the disk (a hard link) is as hidden under each name as under the strictest one, a name in the trash or in a hidden folder of [another vault](#what-another-vault-hides) included. While what another vault hides cannot be read, a file is hidden when this vault does not hold all of its names. To show the file, give it its own `visibility: all`.
- A note saved as UTF-16 has its `visibility` read like any other.
- A `.base.jsonl` file whose line 1 is not valid JSON, is not a JSON object or is longer than 64 KiB reads as `hidden`, even when the file holds no `visibility` key. So does one that opens with `---` and holds no closed frontmatter block. A base file with nothing in it, as a note with nothing in it, carries no value and inherits. A line 1 without `visibility` inherits as usual, and a `visibility` value that is not exactly `all`, `chat-only` or `hidden` reads as `hidden`.
- A `folderVisibility` entry with another value, such as `hiden`, or a `folderVisibility` that is not a map, makes the vault unavailable to AI sessions until you fix the file.

An empty `visibility:` counts as absent and inherits.

## How do I hide a past chat?

A past chat takes the same three levels as a note, so you can keep a conversation away from the daemon or from both AI channels while you still read and resume it yourself.

```yaml
# In the vault's .settings
chatVisibility:
  default: chat-only                              # every chat without a level of its own
  3f2a8c1e-5b7d-4e19-9a0c-2d6f8b1e4c7a: hidden    # one chat, by session id
  9b1c4d2e-7a3f-4c8b-8e5d-1f0a6b9c3d2e: all       # one chat kept visible under the default
```

- History dialog: right-click a chat, choose **Visibility**, then pick **Visible to Daemon + Chat**, **Chat only** or **Hidden from both**. **Manage chats** in the dialog's header, then **Default for all chats**, sets the default.
  A chat inheriting a restricting default shows a disabled `Effective: Hidden — inherited from the chat default` row; picking **Visible to Daemon + Chat** there stores an explicit `all` instead of clearing the chat's level.
  A restricted chat shows the sidebar's badge.
- CLI: `bismuth chat visibility <id> hidden`, `bismuth chat visibility <id> --clear`, or `bismuth chat visibility --default chat-only` ([CLI reference](../cli/reference.md#chat)).
  An AI session may run these to tighten a level (`all`, then `chat-only`, then `hidden`), never to loosen one, and not while [`agents.lockSettings`](#what-may-an-agent-change-in-the-settings) is on.

A chat's own level wins; a chat with none takes `default`, and with no `default` it is `all`.
An explicit `all` on one chat keeps it visible under a restricting default, the way `visibility: all` keeps a note visible inside a hidden folder.

A chat hidden from a channel loses that channel three ways:

- its session file is on the channel's deny list, so the agent's tools and Bash cannot read it;
- `bismuth history` run by that agent leaves it out, and `bismuth history show <id>` refuses it;
- a chat hidden from the daemon is never copied into memory, and setting the level removes its transcript note if the `dream` cron has not processed it yet. Facts the dream already took from it stay.

A `chatVisibility` that is not a map, or holds a value other than `all`, `chat-only` or `hidden`, makes the vault unavailable to AI sessions until you fix the file.
A chat started after an open chat built its deny list is not covered there until that chat re-gates; the daemon rebuilds its list for every message.

## What does visibility protect, and what does it not?

Visibility is an honesty boundary, not a security boundary.
This is its threat model: it stops Bismuth's own agent sessions from reading a marked file through their normal tool calls and through the local surfaces Bismuth exposes (the HTTP API and the `bismuth` CLI).
It does not defend against a process that is determined to get around it, for example by planting a program outside the vault that you run later.

It restricts:

- the daemon's crons, its memory recall and its tool calls;
- the in-app chat's tool calls and the editor-context text added to each message;
- a `bismuth` command or HTTP request made by one of those sessions, which sees the vault minus the hidden notes;
- the vault's git history, which holds earlier plaintext copies, because the agent's sandbox cannot read the git folder of the vault, of a repository around it, or of a repository inside it that holds a hidden file or sits in a hidden folder;
- what the daemon's runs changed: their records are denied like a hidden note, and `bismuth daemon changes` gives an agent [only what holds nothing hidden](#agents-and-what-a-daemon-run-changed);
- the app's own ai features, run by you included: `ask ai` search, find, `bismuth ask`, note summaries, link suggestions, cluster names, ai page matching, transcription with `ai` and image descriptions send nothing of a hidden note to a backend.

It does not restrict:

- you, in the editor, tree, graph or CLI;
- your own terminal sessions, including a bare `claude` in a Bismuth terminal tab. They run as you and are never marked as an agent channel;
- content copied elsewhere before a note was hidden, such as text already captured into a memory note, or a copy of the file with its `visibility` line removed;
- the existence of a hidden file. Its name, size and modified time still show in a directory listing, a refusal message and the sidebar badge. When an agent moves or renames a file, Bismuth itself fixes the links in hidden notes, so a changed size or modified time can show which hidden note links to that file;
- a selection made in a base view. Text you select there goes to the chat tagged with the base file's path, so a hidden note's row content that a base you can see displays can reach the chat if you select it. Selecting inside the hidden note itself is filtered;
- a change made during a turn. A note hidden mid-turn is not covered until the turn ends.

## What a hidden note still switches off

A hidden note costs more than the note itself only where nothing can tell the note's text apart from the rest, or where nothing can hold the program that would read it.

| Switched off | Why |
|---|---|
| `git` in an agent's own shell, in the vault and the repositories around it | The history holds earlier text of the note, under any name it ever had. |
| Folders of another vault with many notes hidden one by one, in the shell of a session whose own vault hides something too | The sandbox takes its rules on one command line, which has room for about 200 places (60 on macOS). |
| A chat or daemon run with a shell, while a hidden file at the top of the vault has a name that is not valid UTF-8 (Linux) | No rule can name the file, and its folder is the vault. Rename it. |
| Agents reading or restoring what nothing shows to have been visible before it went to `.trash/` ([the trash](#what-does-an-agent-read-of-the-trash)) | A trashed file by itself says nothing of the folder it came from. |
| `bismuth serve`, for agents | A server an agent starts would answer it as the owner. |
| An agent's shell writing outside the vault, temp folders and `~/Downloads` | A program written there can run outside the sandbox and read the note. |
| The shell segments of `bismuth settings status-bar`, for agents | A command's output cannot be checked for the note. |
| OpenClaw, and Claude Code and Codex over ACP | Nothing holds where their tools run. |
| Other agents than Claude Code and Codex on Linux, and every agent on Windows | No OS sandbox there holds them. |
| A skill added after a Claude chat started, on Linux | Claude Code runs a skill's hooks outside the sandbox. |
| The file tools writing `.claude` code files and `.mcp.json` (a chat in the mode that asks, asks) | They start programs outside the sandbox. |
| Worktree copies and workflows, while you have a `WorktreeCreate` hook of your own | Your hook would copy the vault, hidden notes included. |
| An agent switching on a [mod](../guides/mods.md) that reads notes | A mod that is on reads every note. |
| A mod that asks to read notes and that you have not switched on with all it asks ([mods](../guides/mods.md#what-mods-run-in-a-vault-that-hides-notes)) | A mod that is on reads every note. |
| An agent turning [`daemon.inheritUserMcp`](../settings/reference.md#daemon) on | The MCP servers of your own `claude` CLI run outside the sandbox. |

### What does an agent read of the trash?

A note you delete from a visible folder reads for an agent as it did before, and the agent can restore it. In a vault that hides `Journal/`, deleting `Ideas/plan.md` leaves it open in the trash, and deleting `Journal/monday.md` leaves it closed.

Bismuth keeps a record of each delete in `~/.bismuth/trash/`, which agents can neither read nor write. While the vault hides anything from an agent, a trashed file is open to it only when the record, the folder rules as they are now, the file's own `visibility` and the files beside it in the same deleted entry all show it. These stay closed:

- what was hidden when you deleted it, also after its rule is changed or removed;
- what is in `.trash/` with no record, such as a file put there by hand or by a script;
- a file deleted while another file with the same name before the first dot stays beside it, such as `plan.md` beside `plan.png`;
- what was reached through a link or has a second name on the disk;
- a whole folder that holds a link, a file with a second name, a vault of its own, or a folder with a rule of its own, and a folder in the trash that something else was moved into.

An agent cannot restore a folder while anything in it is closed. A `bismuth` command that runs inside an agent's sandboxed shell cannot read the record either, so for it the whole trash is closed.

## Which AI backends can honour hidden notes?

A vault with hidden notes keeps working with most agents in the chat: the agent runs, and only the hidden files are unreadable to it. A vault that restricts nothing works with every backend.

| Backend | In-app chat | Daemon | How it is held in the chat |
|---|---|---|---|
| Claude Code | works, hidden files blocked | works, hidden files blocked | its own sandbox and deny rules |
| opencode, Goose, Gemini CLI, Cline, Hermes Agent | works on macOS, hidden files blocked | cannot run the daemon | Bismuth starts it inside a macOS sandbox |
| Codex | works, hidden files blocked (tested on macOS) | works when its sandbox passes the start-up check, else that run goes to Claude Code | its own sandbox, given the list of hidden files |
| OpenClaw, and the Claude Code and Codex ACP adapters | refused | cannot run the daemon | nothing holds it yet |

The evidence for each row is in [Visibility acceptance](visibility-acceptance.md#other-backends).

In opencode, Codex and the ACP agents, hiding or unhiding a note applies from the next message, and the conversation carries on. An open Claude chat picks up only the changes listed under [how to mark a note](#how-do-i-mark-a-note-or-folder); after any other change, start a new chat.

Before an agent starts, Bismuth tries to open every hidden file the way that agent would. If one opens, or the check cannot run, the chat does not start.

OpenClaw is refused because its tools run in its own long-lived Gateway, which Bismuth does not start and cannot hold.

A refused chat shows `<backend> can't honour this vault's hidden notes`, a message that gives only a count of restricted notes and never their names, and a **use claude code instead** button. Pick another agent, or unhide the notes.

In a vault with hidden notes, a Claude Code session's shell writes only in the vault, temp folders and `~/Downloads`.
Its file tools write there without a question, and [ask you](#when-an-agent-wants-to-write-outside-the-vault) for any other place.
It changes `.settings` with its file tools under [the same checks as every agent write](#what-may-an-agent-change-in-the-settings).
It does not write `.daemon/processes`, or the `.claude` settings, hooks, skills and agents of the vault or of a folder in it; a chat set to ask before each write asks you about such a file instead.

Some more things work differently in a Claude Code chat there:

- Its shell cannot change anything in the `.claude` folder of a subfolder, so a script that unpacks a project with such a folder in it, such as `git clone`, can fail there on macOS.
- On Linux it runs the skills it started with and none of a subfolder, because the shell there can make one. Keep a skill in the `.claude/skills` at the top of the vault, and open a new chat after you add one.
- On macOS, with a Claude Code older than 2.1.229 and more than about a hundred notes hidden one by one, its shell reads the vault and cannot write in it. The chat still changes notes with its file tools and `bismuth_cli`. Update Claude Code, or hide the folders that hold the notes, to give the shell its writes back.
- An agent or workflow that asks for a git worktree gets a copy of the vault without the hidden notes, in a temp folder, because a worktree would check out every committed note. The copy has no `.git`, `.daemon`, `.trash` or `.settings`, and what the agent changes there stays there until someone copies it back or the computer clears its temp folder. A note hidden later is taken out of the copy when a session next starts. Which vault a copy is of is recorded in `~/.bismuth/copies/`, which agents can neither read nor write. With a `WorktreeCreate` hook in your own Claude Code settings, or in a plugin that is on, no copy is made and the agent is told why, because your hook would copy the hidden notes.
- It opens nothing in the other git worktrees of the vault's repository, wherever they are, the visible notes in them included, except in one that holds the vault, your home folder, the temp folder or `~/Downloads`, where only its copies of the hidden notes are closed. A `bismuth` command it runs is refused when `--vault`, `--dir`, `--memory` or a path names another checkout of the repository, or `--vault` a folder above the vault. The vault of the chat itself is always taken, whichever folder the command runs in. A worktree you add while a chat runs is closed from the next chat on.
- A main checkout made with `git init --separate-git-dir` is closed to a chat in one of its worktrees only when Bismuth finds it, because git does not record where it is. Bismuth looks in the folders above the vault and above the git folder, and in each for a folder named as the git folder is: `notes` for `notes.git` or `notes/.git`. Keep the main checkout at such a place, or its copies of hidden notes stay readable there.
- On Linux a script it runs can replace a `.settings` or `.daemon/processes` that is a link to a place elsewhere, and so change what is hidden, or what the daemon runs, from the next session on. Keep the real file and folder in the vault to prevent that.

In a vault with hidden notes, opencode, Goose, Gemini CLI, Cline and Hermes Agent work inside narrower limits than usual:

- They write only in the vault, a temp folder of their own, and the files where they keep their sign-in and conversations.
- They connect only to the web (ports 80 and 443), to git servers over SSH, and to the model, MCP and proxy addresses set up for them.
- They can read but not change the files that decide what they may do: `.settings`, `.mods`, `.daemon/processes`, and project config such as `.opencode`, `.codex`, `.claude`, `.gemini` and `.mcp.json`. Codex cannot change these either.
- They cannot make a file or folder with one of those names anywhere they may write, below the vault's top level or in their temp folder, so a tree holding them cannot be built elsewhere and moved into the vault.

So some things do not work for them there:

- `bismuth app …` commands, which drive the open window
- installing tools for the whole Mac, such as `brew install` or `npm install -g`
- `git commit` in the vault's own repository, whose history holds the hidden text
- `tmux`, `screen`, Docker, and web servers running on your Mac
- changing their own settings or saving new skills

In a Codex chat, your Codex hooks and plugins are off, and its MCP servers and notify program write only in the vault.

Cline needs version 3.0.76 or later. Codex is refused when several hundred hidden files are scattered across the vault; putting them in one hidden folder avoids that.

Bismuth refuses the chat when it cannot read the vault's `.settings` file, also when that is a link that leads to nothing, to an empty file or to a folder with no settings in it, and treats a note it cannot read as hidden.

The daemon never throws on this. With `daemon.backend: codex` in a vault with a restricted note, each run first builds Codex's permission profile and checks that no hidden file opens, as the chat does. When the check refuses, that run uses Claude Code instead, and the reason is written at the top of the inbox page the run produces and in the cron's desktop notification.
Any other backend that cannot hold the hidden files is replaced by Claude Code the same way.

The mechanism behind each value is described under [Per-backend/per-channel enforcement](#per-backendper-channel-enforcement).

## Can I use hidden notes on Windows?

No chat starts on Windows in a vault that hides a note, a folder or a chat from it, with any backend; a hidden folder with nothing in it yet counts too. Windows has no OS sandbox to keep an AI session's shell away from the hidden files, and the permission rules alone stop only the file tools, so Bismuth refuses instead of running unprotected. The chat shows a `visibility-refused` message that gives only a count, or says a hidden folder blocks the chat when there is nothing in it to count: unhide them, or open the vault on macOS or Linux.
A vault with no hidden note, or only `chat-only` ones, chats as usual, because `chat-only` notes are visible to chat. The daemon is not available on Windows ([Daemon setup](../daemon/setup.md)).

On Windows a hidden note stays hidden from the HTTP API under every spelling Windows accepts for it: either slash, any case, a `C:\…` or `\\?\` form, a `name::$DATA` stream suffix, trailing dots and spaces, and an 8.3 short name such as `PRIVAT~1`.

## Can an AI session still search a vault with hidden notes?

Yes. A session searches a restricted vault with `grep`, `rg` and `find` through its shell tool, and the sandbox refuses to open each hidden file. The search returns every other note's matches, plus a `cannot read <file>: Operation not permitted` warning for each hidden file it skipped.

```text
$ grep -rn budget .
ugrep: warning: cannot read Private/salary.md: Operation not permitted
notes/plan.md:4:budget for the trip
```

A hidden file's contents never appear in a result. Its name does: `find` lists it and the warning line names it, which matches the [threat model](#what-does-visibility-protect-and-what-does-it-not).

Claude Code's `Grep` and `Glob` tools stay on. From Claude Code 2.1.358 they leave a hidden file out of a search by themselves. With an older version, on Windows, or when the version cannot be told, a search of a folder that holds a hidden file is refused, and the shell's `grep` or `rg` is the way; a narrower folder works too. A search that names a hidden place is refused with every version.

The `bismuth_cli` MCP tool works in such a vault, in the chat and the daemon alike: it runs through the same [visibility gate](#agents-and-the-bismuth-cli-filtered-not-refused) as `bismuth` in the session's own shell. It is also how such a session reaches the running app for anything but its windows, PDF rendering, search and settings. The sandbox denies the folder holding the app's port and owner token. The chat's shell instead gets a key that opens the app's window routes, its PDF rendering, its blended search, the writing of settings and `ask` and `find`, and nothing else. Search through that key leaves out every note hidden from the chat. A window list or reply sent to that key leaves out every pane showing a hidden file, and a hidden file cannot be opened with it.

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
| `api` | Core answers it as its channel ([API routes](#closing-the-ambient-surfaces)). It may only `GET`. An answer a core does not mark as filtered is not printed. |
| `chat` | Every past chat but those hidden by their own level or [naming or quoting a hidden note](#which-past-chats-can-an-agent-search). `list` and `delete --all` say in `leftOut` how many. `visibility` only tightens. |
| `export` | An embed or base of a hidden note comes out as a missing one, and the output never lands on a hidden file. |
| `summary build` | Summarises only what it may read, and keeps the stored summaries of the rest as they are. |
| `theme`, `image describe` | A file that is hidden, or a link to a hidden note, reads as a missing one. |
| `mod` | A mod whose files are hidden reads as not there. `mod enable` refuses a mod that asks to read notes. |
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
A chat that quotes a deleted note is left out too when [the trash](#what-does-an-agent-read-of-the-trash) keeps that note closed.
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

Hide such a chat [by hand](#how-do-i-hide-a-past-chat).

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
- `.trash` follows the record. While anything is restricted for a channel, what is under `.trash/` is closed unless its item's record shows it ([the trash](#what-does-an-agent-read-of-the-trash)). `noteTrashed` writes the record after each move into `.trash/`: a line in one JSON Lines file per vault, under `~/.bismuth/trash/`, with mode `0600`. A vault that restricts nothing keeps zero restricted entries, so a full trash never causes a refusal. `POST /restore` and `POST /move` on an agent channel refuse to take a closed file, or a folder that holds one, out of `.trash/`.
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

Known gap: `settings get` and `GET /settings` print the whole merged settings, including the `folderVisibility` map that names hidden folders.

## The deny-list preflight (`settings deny-list`)

An agent in a restricted vault can ask whether and how much is restricted without triggering a refusal. `bismuth settings deny-list [--channel chat|daemon]` reports the vault's restricted set for a channel; the default is `daemon`, the stricter one.

What it returns depends on who asks, so the command is never an enumeration oracle:

- You, from your own shell: `{ "channel": "daemon", "determined": true, "count": 12, "entries": ["Private/secret.md", ...] }` with the full path list.
- Any AI session (`chat` or `daemon` channel, or a CLI started by the MCP server): `{ "channel": "daemon", "determined": true, "count": 12 }`. The `entries` key is absent. It gives a count and never a path.
- When the walk fails: `{ "channel": "daemon", "determined": false, "reason": "..." }`. The reason names why the walk failed, never a path, so it is shown in full to everyone.

The count and the list leave out the folder of run records, which is denied beside the notes.

`settings` always runs, so the gate lets this command through even in a heavily restricted vault; the count-only branch is what protects an agent caller.
Every `settings` subcommand is in the [CLI reference](../cli/reference.md).

## What may an agent change in the settings?

An AI session may change every setting of a vault, hidden notes or not, with `bismuth settings set` and `unset`, `folder-visibility`, `folder-icon` or its file tools on `.settings`.
Only these changes are refused:

| Refused change | Why |
|---|---|
| One that loosens `folderVisibility` or `chatVisibility` | It would show the agent what you hid. |
| Turning [`agents.fullAuto`](../settings/reference.md#agents) on | Only you turn the questions off. |
| Turning [`daemon.inheritUserMcp`](../settings/reference.md#daemon) on, in a vault that hides something | Those MCP servers run outside the sandbox, so they can open a hidden note. |
| Any change while `agents.lockSettings` is on | You locked the settings. |
| Turning on a mod that asks to read notes, by writing `mods.<id>` with a file tool or `bismuth settings set` | Use `bismuth mod enable`, which refuses such a mod only in a vault that hides a note. |
| A file-tool edit whose result cannot be worked out, such as one whose old text is not in the file as written | Nothing could tell what it would leave. Read the file and give the exact text, or use `bismuth settings set`. |
| One that would leave the settings unreadable, or one made while they do not read | Nothing could tell what the vault hides. |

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

This covers `bismuth` commands and the memory tools, and in a vault with hidden notes the file tools of a Claude Code session (`Write`, `Edit`, `NotebookEdit`). A shell is held by its own permission mode and [sandbox](#how-it-works).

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

### Per-backend/per-channel enforcement

Each backend's `capabilities.visibilityGate` in the agent-backend catalog is an object with a value per channel, `{ chat, daemon }`. A value claims that a mechanism is wired and that it was verified live on that specific backend, never that it should work because it resembles one that does.

| Value | Meaning |
|---|---|
| `native` | The CLI's own sandbox enforces it, given the deny list. Claude Code and Codex on both channels. |
| `wrapper-macos` | Bismuth wraps the spawned process in an OS read-deny sandbox (Seatbelt). Where that is unavailable, it refuses at run time. |
| `none` | Nothing enforces it. A vault with any restricted note refuses this backend on this channel. |

A backend added to the catalog starts at `none`, so it is refused until a live acceptance test changes its entry. What each value rests on is in [Visibility acceptance](visibility-acceptance.md).

### Resolving a note's level

`core/src/visibility.ts` is the one resolver and walk for every caller: core, the CLI and the daemon, which imports it and passes the `daemon` channel.

```typescript
type Visibility = 'all' | 'chat-only' | 'hidden'

resolveVisibility(path, fileVisibility, folderVisibility)   // own value, else nearest ancestor, else 'all'
resolveFolderVisibility(path, folderVisibility)             // a folder's own entry counts as the deepest ancestor
isVisibleToChat(v)   // v !== 'hidden'
isVisibleToDaemon(v) // v === 'all'
```

A file's value is stored in its frontmatter (line 1 for a `.base.jsonl` base), written through the generic `POST /set-property` and `POST /delete-property` routes.
A folder's value is stored in `.settings` under `folderVisibility`, written by `POST /folder-visibility` (`setFolderVisibility` in `core/src/settings.ts`).
Every visibility check reads the folder and chat rules through `readVaultSettingsDoc` (`memory/src/vaultSettings.ts`): the `.settings` file, else a `.settings/settings.yaml` folder, else a vault-root `settings.yaml`, first readable wins. A vault the app has not opened since its settings moved is therefore read the same by core, the CLI and the daemon. A shape that is present but does not parse makes the vault undetermined (`readFolderVisibilityResult` in `core/src/folderVisibility.ts`), and so does one that is a link leading to nothing, as when a folder on its way is missing, to an empty file or to a folder with no settings in it (`lostSettingsLink`). A linked file that holds only comments sets nothing, and hides nothing. Bismuth writes no settings through such a link, since a new file there would say that nothing is hidden (`initializeSettings` in `core/src/settings.ts`).
A write through those routes re-gates open chats through `invalidateChatVisibility()`, and so does a change of `folderVisibility` or `chatVisibility` that the watcher finds in `.settings` (`followRules` in `core/src/server/invalidation.ts`). A hidden note that left its place has the chats whose list named it, or all of them when a folder rule hides that place, make it again (`followHiddenNotes` in `core/src/chat.ts`).
The rules of another vault have no watcher here: before each message, `changedElsewhere` (`core/src/visibility.ts`) compares the folder rules of the other vaults and asks again about the places outside that the chat's list was made from, and the remembered lists for requests and recall ask the same. For a chat it then walks each other vault too, and takes a note there that is hidden and not in the list, or shown and still in it, for a change.
A folder's move carries its rules in `moveEntrySynced` (`core/src/gcal/moveSynced.ts`) through `carryFolderRules` (`core/src/movedFolderRules.ts`): the rules are written under the new path before the folder moves and taken off the old path after it, so a crash between the two leaves the folder hidden. A rule already under the new path belongs to a deleted folder, and it never loosens what moves in: the stricter level stays. A rule that cannot be written stops the move with `409 RULE_NOT_MOVED`; an icon or a property set that cannot be written stays on the old path. `POST /move` and `POST /restore` refuse an agent's request for a folder that holds a rule hiding it from that channel, an empty folder included.
`GET /tree` stamps each entry with its resolved `visibility` and its `ownVisibility`; the sidebar badge and the enforcement gate call the same resolver, so the badge cannot disagree with what is enforced.
Memory notes under `.daemon/memory` carry their own `visibility` field (`memory/src/graph.ts`), have no folder cascade, and are gated by that field alone. A second name of a hidden file is the exception: `loadShownMemory` (`core/src/shownMemory.ts`) leaves it out.

`buildDenyPaths(root, channel)` resolves every file's level and returns the restricted subset as `DenyEntry` objects (`rel`, `abs`, and `aliases` for other absolute spellings).
Entries are per file, so an explicit `all` inside a hidden folder is honoured by emitting no entry.
`resolveDenyPlan` wraps it with a third state, `determined: false`, for a vault it could not read, which every fail-safe consumer treats as restricted.
It is recomputed each time, with no cache.

### Resolving a chat's level

`memory/src/chatVisibility.ts` holds the chat rules for every workspace: `readChatVisibility` reads `chatVisibility` from the same settings shapes as the folder rules and `readChatVisibilityFrom` parses it (failing closed), `resolveChatVisibility(id, rules)` returns the chat's own level or the default, and `restrictedChatFiles` lists each restricted chat's `<id>.jsonl` and `<id>/` subagent folder under the agent CLI's `projects/<encoded vault>` directory and its `.bismuth-trash/`, for both spellings of the vault root.
`buildDenyPaths` appends those files as `DenyEntry` objects with `kind: 'chat'` and the absolute path as `rel`, so the sandbox, the managed-settings deny rules, the CLI gate and `isDeniedPath` deny them like a hidden note.
Chat entries never restrict `.trash`, and a vault that restricts only chats keeps its `.git` readable (`sandboxDenyRead`).
The non-Claude refusal message counts notes and chats separately.

`core/src/chatLogs.ts` writes the rules (`setChatVisibility`, through `setChatVisibilityEntries` in `core/src/settings.ts`), removes the transcript notes of chats hidden from the daemon (`removeAutoNotes`), deletes chats into a `.bismuth-trash/` folder beside their session files (`deleteChats`, `deleteChatsInScope`), restores them (`restoreChats`), purges the trash after `CHAT_TRASH_TTL_MS` (`purgeChatTrash`), and calls `invalidateChatVisibility()` so open chats re-gate.
`GET /chat/sessions` and `POST /chat/search` stamp each row with `visibility` and `ownVisibility` from `chatVisibilityFields`.
Memory capture checks the level before writing: `captureToMemory` in `core/src/chat/memoryCapture.ts` for in-app chats and `collectTranscript` in `relay/lib/memory.ts` for terminal sessions.

### The discovery walk

`listVisibilityFiles` visits every regular file under the vault, any extension, in every directory including dot-directories.
It skips only `.git`, `.daemon/logs/runs` and `.daemon/state` (each denied as its own subtree) and `.settings`.
Symlinked directories are followed, with the chain of canonical directory paths catching cycles and `MAX_WALK_ENTRIES` (200,000) bounding fan-out; a vault that hits the bound is undetermined, not empty.
A directory that cannot be read is undetermined too, with two exceptions: one that disappeared mid-walk, and one that the sandbox the command itself runs in has shut and that a rule hides from the channel, or that has no rule on it or in it in a vault where a git folder or a folder a rule hides is shut as well, which is a linked worktree. The command gets that folder as one `DenyEntry` with `kind: 'folder'`, which denies everything under it.
A link that cannot be looked at because a folder on its way is shut (`endOfLink`) makes the vault undetermined too, unless another user shut it: a script could shut a folder of yours for a moment to have the link passed by.
The vault listings in `core/src/files.ts` step over such a folder for an agent.

1. The folder cascade is resolved first with no file I/O, memoised per directory.
2. A file's own frontmatter is read on every file, not only `.md`: a 512-byte head, re-read up to 64 KiB only when truncated without a closing fence. A file that does not start with `---` costs one small read. A fence still open at 64 KiB reads as `hidden`.
   A `.base.jsonl` file is read as JSON instead: its own `visibility` comes from line 1, and a line 1 that is unparseable, not an object or longer than 64 KiB reads as `hidden`, while an empty file is read once more 50 ms later, since a base saved in place is empty for a moment, and has no value of its own when it still is. Any other file that starts with `{` counts only when line 1 is an object with `type: base`; otherwise it has no value of its own.
3. Stem inheritance: a file with no explicit value whose name before its first dot matches a restricted sibling in the same folder inherits the strictest such value.
   Names match the way the vault's disk matches them, so on a disk that ignores case `Scan.png` inherits from a hidden `scan.png.md`.
   `sketch.draw.png` inherits from a hidden `sketch.draw`.
   It is deliberately over-inclusive, since a non-markdown file cannot opt back out.
4. When anything is restricted for the channel, a file in `.trash/` takes the strictest of its own level, what
   the record of its item (`core/src/trashOrigins.ts`) holds and what the folder rules give that place now.
   Without a record it is `hidden`. Memory notes skip the folder cascade.

### Closing the ambient surfaces

A per-backend lock is useless beside an open window. These surfaces leak on every backend, so they are closed first.

- Local HTTP API.
  A per-boot random owner token (`core/src/ownerToken.ts`), sent as `X-Bismuth-Token`, identifies the app and CLI, and core refuses every request that lacks it.
  A caller holding it can lower itself to a channel (`X-Bismuth-Channel: chat` or `daemon`), which gets the same per-path filter as Claude's own tools.
  Every `GET` route has a class in `AGENT_GET_ROUTES` (`core/src/server/agentRoutes.ts`): open, filtered or owner. An owner route refuses an agent with `403` in every vault, a route missing from the table is refused while the vault hides anything, and a filtered answer carries `x-bismuth-filtered`.
  Free text with no note's path (daemon logs and pages, crons, the relay list) and the `GET /events` stream are filtered in `core/src/server/agentFeeds.ts`.
  A route that changes a file answers 403 when a path it checks is hidden from that channel (`refuse` in `core/src/server/mutatingHandler.ts`). A folder that holds a hidden file is refused like the file, and a pass over the whole vault (`POST /tasks/archive` with no `path`, `POST /replace`) leaves the hidden notes out.
  `PUT /file` refuses to write a restricted path, or anything in `.settings`, `.daemon/` or `.mods/`, on a lowered channel.
  The server listens on `127.0.0.1` only, so its callers are processes on this machine.
- The token files.
  `~/.bismuth/run/<vault>.json` holds the token of one running core at mode `0600`, which does not stop an agent running as the same user.
  `buildSandboxDenyPaths` adds the whole `run` folder, in both its spellings, to every channel's read-deny list, so the files of other open vaults are covered too.
  It also adds the other stores under `~/.bismuth` that hold text of a vault: `cache/summaries`, `cache/pdf-text`, `cache/ink-text`, `cache/vault-vectors`, `cache/chat-vectors`, `cache/recall`, `cache/cluster-names`, `layout-cache`, `gcal`, `doctor-backups`, `moves`, `user-writes`, `copies`, `outside-writes.json` and the daemon's `definition-notes` and `started-processes` (`machineDenyPaths`). The vector stores key their entries by a note's path or a memory's name, and cluster names are written from note titles.
  The CLI takes a folder it cannot open for an empty one: file commands work as usual, and a command that needs the app reports that it could not reach one.
- The `bismuth` CLI as a subprocess.
  The gate in `core/src/visibilityCliGate.ts` is hooked at the CLI's single dispatch point (`cli/src/index.ts`) and at the MCP server (`mcp/src/cli.ts`).
  An agent is a process with `BISMUTH_AGENT_CHANNEL` or `BISMUTH_MCP_CHANNEL` set, and every place Bismuth spawns an agent sets one.
  With neither set the caller is the owner.
- Git history.
  `gitHistoryPaths` puts `<vault>/.git` and the `.git` of every folder above the vault in every channel's deny list, so `git show` and `git log -p` fail while a visible file still reads, even when the vault sits inside a bigger repository.
  A `.git` that is a file or a link (a worktree, a submodule or a separate git folder) is followed through its `gitdir:` line and its `commondir` to the shared git folder, which is denied too.
  For a vault in a `.claude/worktrees` folder the parts of the shared git folder that hold text are denied by themselves too, because Claude Code opens that folder again for its shell.
  What it names is denied only when it is a git folder. One that also holds other things, such as a bare repository with the vault inside it, has only its history denied, so the vault itself stays readable.
  A repository nested inside the vault is denied when it holds a hidden file or sits in a folder a rule hides, and any other keeps its git. The object stores a repository borrows from (`objects/info/alternates`) are followed from one to the next, as far as git follows them.
  A vault in a repository therefore has no working git for an agent, and a home folder that is itself a repository is held the same way.
  `.daemon/logs/runs` and `.daemon/state` are too, because run records name hidden files and the git ids of their old contents, and `.daemon/state` notes the paths the app saves while a run records: `buildDenyPaths` adds each as a `DenyEntry` with `kind: 'runs'` once a note is restricted.
  `judgeRun`, `gitNotItsOwn` and `ownerOnlyRunPath` in `core/src/daemonRuns/hiddenFiles.ts` hold the rules of `daemon changes` and `daemon undo`.
  A folder that a rule hides and that holds no file when the chat starts, such as a disk not mounted yet, is denied by every spelling it can be reached at (the rule's own, the resolved root's, and where a link at it leads; of a long chain of links, where it ends), with its `.git`, so what appears there later stays closed to that chat. A vault whose only hidden item is such a folder lists no hidden note, and still starts its agents confined with those paths denied.
  History is not rewritten, because it is the owner's backup.
- Case, Unicode and `..` spellings.
  `isDeniedPath` compares paths after resolving `.` and `..`, collapsing slashes, normalising Unicode to NFC and case-folding.
  `foldCase` in `core/src/diskNames.ts` is the one case fold. It goes past lower case, as the macOS disk does: `ſ` is `s`, `ß` is `ss`, `ς` is `σ` and `ﬁ` is `fi`.
  It also matches anything under a restricted entry.
  A `folderVisibility` key is matched to a folder the way the vault's disk matches names: Unicode forms are one name, and case is ignored when a probe of the vault's disk shows it ignores case (`nameFoldFor` in `core/src/diskNames.ts`). `folderRestricted`, the check behind an agent's write into a folder, also resolves a link on the way to the folder it leads to. The Seatbelt profile matches a folder on a case-insensitive disk in any case and Unicode form. The sidebar badge and the daemon's memory match a key the same way, and setting or clearing a folder's level removes a key that names it in another spelling, so a folder holds one rule. Some disks keep `Maße` and `Masse` as two folders, so before a rule is moved, replaced or cleared for such a pair, `areApart` asks the disk whether they are two.
  A raw string comparison is never used for a live check.
  On Windows `normalizeForCompare` also folds `\` to `/`, drops a drive letter or `\\?\` prefix to a rooted key, resolves `.` and `..` on the segments as written, and then strips a `:stream` suffix and trailing dots and spaces from each segment (`winSegment`), dropping a segment that is left empty.
  An 8.3 short name cannot be expanded from a string, so `findDeniedEntry` refuses a name of that shape that could stand for a hidden path at the same depth.
  The file routes and `PUT /file` refuse a short name that resolves to nothing.
  `PUT /file` applies the same segment rules to the owner-guarded areas (`normalizeVaultRel` in `core/src/writeGate.ts`).
- Symlinks.
  A path that reaches a file through a link, the link itself or a folder on the way, is at least as hidden as the file at its own place (`applyLinkTargets` in `core/src/visibility.ts`), so a link in a visible folder to a note in a hidden one is hidden too.
  The note and the drawing beside a linked picture, PDF or epub (`x.png.md`, `x.png.draw`) are as hidden as the file it leads to (`applyToCompanions`), unless the note has a `visibility` of its own.
  A file link in a hidden folder does not hide the visible file of the vault it leads to.
  A file outside the vault is as hidden as the strictest path that leads to it: a visible link beside a hidden one does not open it, because an agent can make such a link. A hidden link in the trash still counts, until the trash is emptied. To show the file, give it its own `visibility: all`.
  A place outside that [another vault hides](#what-another-vault-hides) is taken as if a rule of this vault hid the linked folder (`hiddenElsewhere` in `core/src/visibility.ts`, `otherVaultsCheck` in `core/src/strayLink.ts`), a linked `.daemon/memory` included. What a link deep in a hidden folder of the other vault leads to is remembered for a few seconds, unless a folder or link there changes while it is looked up: then it is looked up again, a fixed number of times, and not remembered while it still changes (`recalled` in `core/src/strayLink.ts`). The folders that the walk passes by, `.git`, a `.settings` below the top, `.daemon/logs/runs` and `.daemon/state`, are looked through for links that lead outside alone. A folder in them that you own and that cannot be opened makes the vault undetermined, as an ordinary folder does. A folder of another user that can be passed through and not listed is closed by itself, and so are `.daemon/logs/runs` and `.daemon/state` when they cannot be opened. A link there to a folder that holds the vault too, such as the root of the disk, is not looked through: all that other vaults hide is closed where it is, notes that hide themselves included, which takes a walk of each of those vaults. When a hidden folder holds the vault, all beside the vault in it is closed, and the links that the vault was opened by stay open. A file there with a name that is not UTF-8 cannot be closed by itself, so no chat or daemon run with a shell starts until it is renamed.
  `outsideLinks` (`core/src/outsideLinks.ts`) takes in, during the walk, where each link outside leads and which links each linked folder outside holds. It takes in the folders of the vault whose names start with a dot as well, since the watcher drops those names: of `.git` only the links and folders, and of `.trash` and `.daemon` no ordinary new file, because the app puts files there all the time. `changedElsewhere` compares that with the disk before a remembered list is used again, by the change time of each folder, so a link made there later counts at the next request, and so does a new file there that is hidden: by itself, by a note of the same name beside it, or by the rule of a folder. A file there with a second name (a hard link) that is new, or that took the place of another file, counts too, since it may be hidden by that name. An edited file counts when its text gives it another level than it had. An ordinary new note does not count, and neither does an edit that leaves the level as it is, because each change starts an open chat again. A route that answers with a file's text checks that file itself. A list is made again, up to a fixed number of times, when a link or folder outside moves while the walk runs. When it still moves after that, the list counts as changed at the next request.
  A path with no link to it is the business of `withOtherVaults`, which gives a session's list the lists of the other vaults without making entries of them, with the ones that have a rule (`ruled`) and, for the sandbox of a shell, the folders around many of them (`folded`). `guardSearches` and `guardWrites` check each call against all of them. Counts, the refusal of a backend and the sandbox go by what the vault itself hides. For a command it is `hiddenByOtherVault` in `core/src/visibilityCliGate.ts`. `shutPlacesOfOthers` has the paths that the shell of a vault that hides nothing is kept from.
  `readDeniedPath` (`core/src/readDenied.ts`) also checks each read as the file system resolves it, on every platform, which covers a link made after the rules were read.
- Hard links.
  The walk notes the device and inode number of each file with more than one name, and `applyFileNames` (`core/src/visibility.ts`) gives all names the strictest level. Names it did not find are looked for among all that the other vaults hide (`hiddenFilesIn`, asked for each list that is made). The folder there that holds another name of such a file is taken in by `outsideLinks`, so a note of the same name that is made or hidden there later counts at the next request. macOS tells the real place of such a file by the name that any process looked it up by last, so every real path that visibility goes by passes `ownPlace` (`core/src/ownName.ts`), which follows the name that was asked for. The app's server takes a file with a second name (`hasSecondName`) from a list made after the read. `secondNameOutside` (`core/src/visibilityCliGate.ts`) compares the number of a file outside every vault that a command is given with those of the hidden files.
- MCP tool coverage.
  The MCP `bismuth_cli` tool and the raw CLI share one gate.
  Every spawner sets `BISMUTH_MCP_CHANNEL`, and an unset value defaults to `daemon`.

An installed `bismuth-mcp` binary is a compiled copy (`core/src/bismuthInstall.ts`). If it predates a gate change, relaunch the app or run `bismuth install`; `bismuth install --status` shows the installed version.

`GET /asset` applies the same per-channel filter to the bytes it serves. A native `<img>` or `<video>` element cannot send the owner token header, so the app signs its address with a `sig` query parameter; a signed request is the owner, unless it carries a channel header.
The check runs on the symlink-resolved path as well as the requested one, so a symlink inside the vault that points at a hidden file is denied like the file itself. A symlink whose target is outside the vault is denied when that place is hidden, by this vault or by another, and served otherwise.

### Writes that land outside the vault

A process that works for an agent calls `guardOutsideWrites` with the vaults it works in (`agentWriteRoots`), and the code that writes to the vault calls `checkOutsideWrite` (`core/src/outsideWrite.ts`) first, for a move or a delete with every sidecar that goes along. The check follows links as the system does, a link to nothing included, and throws `OUTSIDE_VAULT` when the write would land outside the vault's real folder, whether a link leads there or the path itself does. A path outside is asked about in the first of those vaults. A writer that also keeps Bismuth's own files, such as `writeFileAtomic`, passes `own` and is checked only for paths in a vault. So a command that takes an output path calls `checkOutsideWrite` with it, and writes with `writeChecked`. A process that works for the person has no guard, so the check does nothing there.

- A folder inside a vault, or the far end of a link in one, does not count as a vault when a command names it with `--vault` or `--dir`, or the environment with `BISMUTH_VAULT` or `BISMUTH_MEMORY_DIR`. A folder that is no vault gets no writes.
- The check lets a new file at a place that `isFreePlace` (`core/src/freePlace.ts`) names through, and a file this command has made itself (`madeHere`). The write then makes the file and never replaces one that appeared since the check (`mustMake` in `core/src/checkedWrite.ts`). A move passes `moves`, for which no place is free. Nor is one where a link keeps the `.daemon` of a vault Bismuth knows, or a folder in `KEPT_BY_DAEMON` (`isDaemons`), nor one that another link in a `.daemon` leads to, or a link of a vault inside this one (`isBehindDaemon`), by whichever path the command names it.
- One question holds every place the command was refused at (`blockedWrite`). A command that writes one place after another checks all of them before it writes the first: `checkOutsideWrite` takes a list, `askTogether` with `holdChecks` (`core/src/noteWriteLock.ts`) covers notes it will hold in turn, and `checkFilling` covers a folder it fills.
- The check never waits, because a writer may hold the note's lock. `runAsking` (`cli/src/outsideWrite.ts`) catches the refusal, asks, and runs the command again on a yes. When the command had already written something else, it is not run again by itself: the agent is told to look at what was done first.
- `POST /outside-write` shows the card (`askInChat`), in the chat `BISMUTH_CHAT_ID` names, else in the running chat last written to. It works out each landing itself, and answers `moved` when one is not where the command found it. The card is a `permission` frame of Bismuth's own, so it shows in every permission mode, Bypass included.
- `fileOutsidePage` files the inbox page and keeps the whole command: its arguments, its folder and what was piped to it. The page has the daemon call `bismuth link-writes run <question>`, which stands for that command, so the agent types none of it again. A command too long to read can only be allowed with its places. `~/.bismuth/outside-writes.json` keeps a hash of the page, and a button on a page that reads otherwise allows nothing. Only a press by the person counts, never a reply the daemon reads or an agent's `page resolve`.
- The same file keeps the answers: the places always allowed, by vault, a folder with a separator at its end, and each one-time yes under a hash of its command, with all the places it was given for. The next run of the command takes that yes, also when an always lets it through, and puts it back when it stops to ask for another place. `link-writes forget` drops each unused one for the place. A yes given in a chat lasts an hour, one given in the inbox 90 days. A question lasts as long as its page, so a no there takes back what the page allowed, but not an always that was given elsewhere. A process that runs many commands, such as the MCP server, takes none. A file that cannot be read allows nothing, and is kept as `outside-writes.json.broken` at the next yes. No agent command may name it.
- A change of a background process goes the same way: `checkProcessChange` throws `ASKS_FIRST`, and `POST /process-change` or `fileOutsidePage` asks. The yes is kept under a key that holds a hash of the process's file, so it counts only for the file the person was shown. `asMayBeShown` takes the settings out for a file that is hidden from the agent.
- `core/src/fullAuto.ts` reads `agents.fullAuto`, and every check that would ask goes by it (`fullAutoOf`, `mayWriteOutside`). It counts only while `~/.bismuth/outside-writes.json` notes that the person turned it on: a save in the app, `POST /set-setting` or their own `bismuth settings set`. The note goes once the setting is seen off or `.settings` has been missing for a few seconds from a vault that has files, which the app, the CLI and the daemon's minute tick each look for.

`mayCopyFrom` (`core/src/visibilityCliGate.ts`) decides whether an agent's command may copy a folder, before anything found in it is written or printed, a dry run included. It refuses Bismuth's own machine folder, whatever the vaults hide, and when the rules of a vault cannot be read. `Kinship` (`core/src/repoKinship.ts`) asks git whether two repositories share a commit, and which renames and copies their commits hold. Git runs there with every program and download that the config of the repository names switched off.

A script can lead a link elsewhere between the check and the write. So a process that works for an agent writes standing in the very folder that was checked, by a bare name, and follows no link at that name (`atChecked` in `core/src/checkedWrite.ts`). The atomic writers, the jot, the import and the exports all go through it. The lock files under `.daemon/locks` are checked like any other write; a `.daemon` that is a link as a whole is the person's own arrangement, and locks are made there. Such a write opens nothing but a plain file, never a pipe.

- A folder made on the way to a file is made in the one above it while the process stands there (`makeFolderFor`, and `makeHeld` in `core/src/heldFolder.ts`).
- A move or a delete holds both of its folders and renames between those ([Storage](../overview/storage.md#how-it-works)).
- What a command holds to write, make, move or delete is looked up once (`pinLanding`), and that place is judged, a file that it is told to write with `--out` too (`cli/src/writeOut.ts`). Until the hold ends, a write that would land elsewhere is refused. Two names that differ in case are one place only where the disk opens the same entry by both (`core/src/samePlace.ts`).
- An import that fails takes back what it wrote standing in the folder it wrote in. Where another folder is at that path by then, it touches nothing there and names the file (`core/src/writtenFiles.ts`).
- No folder is made through a link that leads to nothing, such as one to a disk that is not connected.
- A new note goes into the folder whose place was judged, in a process that works for the person too (`writeNew` in `core/src/newNoteFile.ts`).

The daemon process writes outside every sandbox, so its own files have a check too (`daemon/src/lib/ownFolder.ts`, on `core/src/daemonFolders.ts`): the state of crons, pages and buttons, what the email bridge keeps, the crons it adds, the pid files and output of background processes, the activity log, the run records, the kept transcripts and the session ids. The daemon also makes its folders and first files only there (`daemon/src/daemon/vaultDirs.ts`). Where a link leads one of those folders out of the vault or to another folder of it, the daemon leaves these out and files an inbox page that says how to allow it with `link-writes allow`. A `.daemon` that is a link as a whole counts as your own arrangement, unless it leads to a hidden folder (`daemonPlaceKind` in `core/src/strayLink.ts`).

### Claude Code enforcement

For a restricted vault, `spawnChatQuery` in `core/src/chat/spawn.ts` and `buildQueryOptions` in `daemon/src/daemon/session.ts` configure the session with all of these together.

- `managedSettings.permissions.deny` (`buildAgentDeny`): a `Read` and an `Edit` rule for each hidden path. `Edit` covers `Write` and `NotebookEdit` too. The paths are the hidden files and folders, the session files of hidden chats and the stores `machineDenyPaths` lists.
  - Each rule is written `//path`, from the root of the disk, which also holds for a path the model gives relative to the vault. A file reached through a link has a rule at its real place, and so has a hidden folder that holds nothing yet.
  - Claude Code reads a rule's path as a pattern, so a `[`, `]`, `*`, `?`, `!`, `#` or backslash in a name is written as `?`, any one character, and each path is written in both Unicode forms. A neighbour whose name differs only at such a character is denied too.
  - `.claude/worktrees` has rules in the vault, in each repository around it and in the one whose worktree the vault is, there or not, because a git worktree is a second copy of every committed note. In a `.claude/worktrees` folder that the vault itself is in, each worktree beside the vault's own has rules, and so has every name that starts with `agent-`, which Claude Code gives the worktree of an agent whose own file says `isolation: worktree`. A vault whose own worktree has such a name gets no rule for that pattern.
  - Every other worktree that git lists for a repository of the vault has a rule for the whole folder (`linkedWorktrees`), so a note that a branch keeps at another path is closed too. The list is git's own, a record per worktree in the shared git folder, and what the worktree's own `.git` says is not asked. When a folder that holds both the repository and the worktree is moved or copied, the worktree is found at its new place by the end of its recorded path and the name in its `.git`. One moved by itself is not found until `git worktree repair` runs there. A folder that git lists and that has files but no `.git` is closed only where an agent's script can write, because elsewhere it is an ordinary folder: a worktree whose `.git` you delete by hand is not closed. A repository in the vault that holds a hidden note has its worktrees closed too.
  - When the vault is in a git worktree itself, each hidden file and folder is closed at the same path in the main checkout too (`otherCheckoutForms`), and so it is, wherever the vault is, in a worktree that holds the vault, the home folder, the temp folder or `~/Downloads`, which cannot be closed whole. A copy that has another path there, such as a note moved on one branch, stays readable. A hidden link there is closed at the place it leads to as well. The main checkout is the folder around a shared `.git`, the one a submodule's `core.worktree` names, or, for a separate git folder, one found by name (`mainCheckouts`).
  - On macOS a path through a link has no rule when the place it leads to has one (`closedAgain`), because Claude Code and its sandbox judge that place too, and hundreds of links to one hidden folder would make each shell command too long to start. For a place outside the vault, one link that leads straight there keeps its rule, and so does every link on the way from one that a rule hides, because the next session finds the place through them.
  - On Linux a rule names the real place of a file and no link to it. Claude Code follows a link before it reads a rule.
  - Claude Code gives its shell sandbox the same rules.
- `sandbox.filesystem.denyRead` (`claudeSandboxDenyRead`): the OS-level deny for the same files, `.git` and the token files. This is what stops a Bash `cat`, `python3 -c` or `bismuth read`; `managedSettings` only covers the tool-call convention.
- `sandbox.filesystem.denyWrite` (`sandboxDenyWrite`): the hidden files, the git folders and the run records, because a path that only `denyRead` names can still be overwritten by a script. It also holds `.settings` and `.daemon/processes`, whose commands the daemon starts outside any sandbox. A daemon session's list adds the rest of `vaultWriteProtectedPaths`, such as `.mods` and the config files of AI tools. The `.claude` folders below the top of the vault are in it for both: on macOS as patterns that also cover one made later, in the vault, a temp folder or `~/Downloads` (`nestedPatterns`), on Linux those that are there when the session starts. On macOS it also keeps `~/Downloads` and `.daemon/memory` from being replaced by a link. A `.daemon/memory` that is a link to a place more than 32 folders deeper than the vault is closed to the shell's writes there.
  On Linux a path that does not exist cannot be held: a script can make a `.settings`, `.mods` or `.mcp.json` that is missing, or a `.claude` in a subfolder.
  A link cannot be held there either, because the sandbox holds a path by a mount, so a script can replace one of these paths that is a link. Holding the folder around it would stop every write of the shell in the vault. A Claude Code older than 2.1.358 starts no command in such a vault.
  Where the vault's own `.claude` is a link to an absolute path, the shell of some Claude Code versions starts on Linux for no command. The daemon makes `.daemon/processes` before its first run.
- `sandbox.filesystem.allowWrite` (`sessionAllowWrite`): `~/Downloads`, where an export lands by default. Files already there can be changed or deleted too. A restricted session's shell can write to the vault, temp folders and `~/Downloads`, and nowhere else. The list never holds the home folder or `~/Library`: a file written to `~/Library/LaunchAgents` or a shell rc file runs outside the sandbox, where it could read the hidden notes. On Linux each path of the list is a mount, which a script cannot rename, so there the list also names `.daemon`, `.goose` and, for a Claude Code older than 2.1.358, every folder of the vault above a hidden path. Without them a script could move a folder that holds a hidden note, and the next command would read the note at its new path. From that version on Claude Code holds these folders itself (`core/src/claudeSettings.ts`).
  - Nothing can be renamed out of or into such a folder: `mv` copies instead, and `bismuth move` and `bismuth delete` fail and name `bismuth_cli`, which runs outside the sandbox.
  - Two kinds of folder are left out, and a script can still move them there: one with a `[`, `]`, `*` or `?` in its name, which Claude Code takes no path for, and one that a `Read` or `denyRead` rule of your own Claude Code settings closes, which the list would open again.
  - Hidden notes spread over many hundreds of folders make the shell's command line too long to start.
- `hooks.PreToolUse` (chat and daemon, `guardWrites` in `core/src/agentWriteGuard.ts`): the sandbox holds the shell alone, so this check holds `Write`, `Edit` and `NotebookEdit` to the same places (`core/src/agentWriteReach.ts`). It goes by where the write lands, so a link in the vault does not open the folder outside that it leads to, a `.daemon/memory` kept elsewhere included. A write of `.settings` goes by `settingsToolVerdict` (`core/src/settingsGuard.ts`), and a write outside goes by `writeVerdict`, which asks through `reach.ask` in a chat. The check comes before the write, so a script that swaps a folder for a link between the two can still get one through. A session with no such reach, in a vault that hides nothing, gets `guardSettings` alone, which also refuses a write that has the daemon run another command ([background processes](../daemon/crons-and-processes.md#when-an-agent-changes-a-background-process)).
  - It refuses the git history, the run records and, in a daemon session, `vaultWriteProtectedPaths`. In a chat it refuses what the chat's shell may not write either: `.daemon/processes`, and the Claude Code project files that can start programs, such as `.claude/settings.json`, `.claude/hooks`, `.claude/skills` and `.mcp.json`. A chat can still write a mod.
  - In both it refuses those project files in every folder below the top too, a temp folder included, from where a script could move them in.
  - On Linux it refuses the `Skill` tool in a chat for any skill that the chat did not start with (`core/src/sessionSkills.ts`): Claude Code adds the skills of a subfolder while the chat runs, and runs their hooks outside the sandbox. That includes a skill of the vault with `paths`, which is added later too. Skills of Claude Code itself, of plugins and of your own config folder run. One you type yourself as a command still runs.
  - A chat may also write Claude Code's plans and its notes on the project (`plans` and `projects/<vault>/memory` in the Claude Code config folder, or the folder `autoMemoryDirectory` names), and nothing else there.
  - A chat in the mode that asks before each write asks about these writes too, even after an "always allow". In every other mode they are refused.
- `hooks.WorktreeCreate` (`makeCopy`): in place of `git worktree add`, makes a copy without the hidden notes (`core/src/hiddenFreeCopy.ts`) in `bismuth-copies-<uid>/<channel>` in the temp folder, which the session's sandbox may write. A daemon session cannot read the chat's copies. With a `WorktreeCreate` hook of your own, or in a plugin that is on, both the hook and `worktreeRefusal` refuse (`core/src/claudeWorktrees.ts`). The record of each copy is a file under `~/.bismuth/copies/<channel>` (`copyRecordsDir`), and no file beside a copy says anything of it. Every removal first checks that the copies folder and the copy are folders of this user and no links, and follows no link; a copy is moved beside the channel folders, which the sandbox does not open, while something in it is removed. The record names that place first, so a removal that did not end is finished when a session next starts, and what an agent wrote meanwhile is in the copy as `made-meanwhile-<id>`.
- A search check in the same `PreToolUse` hook refuses a `Grep` or `Glob` that names a hidden place, and below the version `claudeSearchesSkipHidden` (`core/src/claudeRules.ts`) vouches for, one of a folder that holds a hidden file.
- `managedSettings` and a `PreToolUse` check of `Grep` and `Glob` (`guardSearches` in `core/src/agentWriteGuard.ts`) keep a session from what another vault on this computer hides, also when its own vault hides nothing.
- A `PreToolUse` check of the tools that write files (`guardOthersSettings`, same file) reads what a write would leave in a settings file of another vault that keeps something from agents (`settingsOfOthers` in `core/src/visibility.ts`), by any path, link or second name, and refuses it when `folderVisibility` or `chatVisibility` would differ. It refuses any write to the folder of the scripts below.
- `CLAUDE_CODE_SHELL` (`closedShell` in `core/src/closedShell.ts`), only when the vault hides nothing and another one does: Claude Code starts its shell through a script in `~/.bismuth/shell`, which runs it under `sandbox-exec` with `buildShellProfile` or under `bwrap`. MCP servers, hooks and Claude Code itself run outside it. The script sets `BISMUTH_OTHER_VAULTS_SHUT`, by which a `bismuth` command knows that it cannot look at hidden files (`inShutShell`), with the numbers of the hidden files that have a second name. It is given in the session's settings as well, because a variable in your own Claude Code settings wins over the environment. Each script is tried on every place it closes before a session gets it. On Linux every folder from the top of the vault down to a closed place is a mount of its own, so none can be renamed, and the ssh settings that belong to root are mounted as copies of the person (`sshIncludes`), because ssh takes no file of anyone else. `keptFromOthers` in `core/src/agentBackends/confinement.ts` starts the other agents whole under the same profile.
- `sandbox.failIfUnavailable`: `true` whenever anything is restricted, so a sandbox that cannot start refuses the session instead of running it unprotected. An unrestricted vault omits the whole sandbox block.
- `sandbox.allowUnsandboxedCommands: false`: the model cannot switch its sandbox off with the Bash tool's `dangerouslyDisableSandbox` parameter.
- `canUseTool` (chat): an in-process check that denies, with no prompt and no "always allow", any tool whose `file_path`, `notebook_path` or `path` is restricted.
- Environment: `BISMUTH_AGENT_CHANNEL` and `BISMUTH_MCP_CHANNEL` set to `chat` or `daemon`.

A turn that `ask` or `find` runs for an agent is held by `holdTurn` in `core/src/agentBackends/confinement.ts`, keyed by the temporary folder made for it: `resolveConfinement` and `createSession` take the hidden set from the held vaults and channel instead of from the folder. The app runs one for a sandboxed agent at `POST /ask` (`core/src/askRoute.ts`) and `POST /find-ai`. `turnThroughApp` (`cli/src/agentTurn.ts`) sends the request with the key the agent was handed: a Claude chat's shell uses its app key, and an agent that runs whole in the sandbox reads `agentAskKey` from the file `BISMUTH_ASK_FILE` names, in its own temp folder. That key opens those two routes and no other, as the chat channel (`core/src/server/access.ts`), and the agent's sandbox opens the port of the app serving its vault for it (`shareAsk` in `core/src/agentBackends/agentReach.ts`). A held Claude turn starts with `HELD_TURN_OPTIONS` and `HELD_TURN_ENV` (`core/src/chat/spawn.ts`) and no sandbox, because it has no shell.

On macOS the sandbox's rules travel on the command line of each shell command, and a list that is too long keeps every command from starting. The lists are kept short there:

- A folder that a rule hides, with nothing visible in it, is one rule (`wholeFolders`). `.daemon` and `.trash` are never closed this way, because an agent works in the first and deletes to the second.
- The hidden files of the trash are a few patterns over the time of deletion that starts their names (`trashNames`). The patterns end before the oldest deletion that something is open of, and at the newest hidden file when nothing is open, so what an agent deletes later it can still restore. Hidden files deleted after that are named one by one, and a folder of the trash with nothing open in it is one rule.
- Each path is a pattern from its first letter on (`early`), which keeps Claude Code from repeating rules for every folder above it. One path per folder is given as it is (`heldFolders`), and that one keeps a script from renaming the folders above a hidden file. A path that goes through a link in the vault is given only as far as that link, and one that leads more than 32 folders (`DEEPEST`) below the depth of the vault is closed as its folder at that depth, because macOS starts no command whose arguments are longer than 1 MB (`toFirstLink`, `cutDeep`). A folder with a `[`, `]`, `*` or `?` in its name also gets a pattern that matches the folder alone (`pinnedFolders`), so visible notes in it stay writable.

Notes hidden one by one, by their own `visibility` key, still cost rules each. Claude Code from version 2.1.229 on names them all in a few rules. Versions 2.1.45 to 2.1.228 write several rules for each note and each folder above it, and a hundred such notes can be too many. For those `claudeRules` (`core/src/claudeRules.ts`) works out how long the rules get, and when they leave too little room it gives shorter lists:

- Each hidden path is named once, as a `Read` rule, which also closes it to the shell.
- The whole vault is closed to the shell's writes, in place of a rule for each hidden path and the folders above it. A script can then neither overwrite a hidden note nor move its folder. Hidden places outside the vault keep rules of their own.
- The check before each tool call (`holdHidden` in `core/src/agentWriteReach.ts`) keeps `Write`, `Edit` and `NotebookEdit` from hidden notes, in every permission mode.
- The system prompt tells the agent that its shell cannot write in the vault (`READ_ONLY_SHELL_NOTE`).

A shell starts that way in a vault with a hidden note in each of 600 folders. Near a thousand, or in a version before 2.1.45 at a somewhat higher number, it does not; hide a folder of them instead. The lists stay whole when the version of `claude` cannot be told.

The sandbox and `managedSettings` are fixed when the session starts, so a visibility change respawns the chat's `query()` with fresh rules and resumes the same conversation (`respawnSession`). A change that lands while a session is being created respawns it before its first message.
If the new rules cannot be determined, the session ends with a `visibility-refused` error rather than continuing on the old list.
The daemon builds its deny list again for every message.
The daemon's persona also gets an advisory note naming off-limits notes; that is never counted as enforcement.

### How one agent process is held

`resolveConfinement(backendId, cwd, bin)` in `core/src/agentBackends/confinement.ts` answers how a process is kept from this vault's hidden files.
Every chat driver calls it at every spawn and every turn, so a turn that skips the chat router (`headlessTurn.ts`) is held the same way.

| Result | Meaning |
|---|---|
| `open` | The vault restricts nothing from the chat channel. The agent is spawned as is. |
| `wrapped` | `confineArgv` puts the command behind `sandbox-exec` with a generated profile. |
| `codex` | Codex gets `--config permissions.bismuth` in place of `--sandbox workspace-write`. |
| `refused` | Nothing is spawned. The message becomes a `visibility-refused` frame. |

`confinementKey` changes when the hidden set or the agent's limits change, and not when a Bismuth window opens or closes.
A driver whose running process holds a different key replaces that process before the next prompt: opencode moves the chat to a `serve` process for the new set, an ACP agent is restarted and reloads its session, and Codex starts one process per turn anyway.

The rules and the paths they are tested on come from one list, made from every hidden file. The rules are that list with each folder that is hidden whole in place of what is inside it.

Each profile is proved before its first use: a shell started through it must open a control file and fail to open every hidden path. A path that joins the list later is tried then, even when the rules stay the same. The time allowed grows with the number of paths.

### The macOS sandbox profile

`core/src/agentBackends/sandboxWrapper.ts` wraps a spawn in `/usr/bin/sandbox-exec` with a generated Seatbelt profile. The kernel applies it to the whole process tree, so a read tool and a shell command are blocked alike.
The wrapper is available when the host is macOS, `sandbox-exec` exists, and the backend applies no Seatbelt profile of its own (`selfSandboxes` in the catalog). Profiles do not nest: the inner one fails with exit 71, which counts as a refusal and is never retried unwrapped.

The profile:

- denies reading, writing and linking each hidden path, the git folders `gitHistoryPaths` lists and the folder of the owner-token files;
- denies renaming every folder above such a path, because a path rule stops matching once the file sits somewhere else;
- denies every write, then allows the vault, the agent's own temp and cache folders, and that agent's state files;
- denies the rule files listed in `vaultWriteProtectedPaths` and `homeWriteProtectedPaths` (`core/src/visibility.ts`) inside what it allows, so an agent cannot lift its own limits;
- denies every connection, then allows ports 443, 80, 53 and 22, the ports of the model, MCP and proxy addresses the agent is configured with, and the sockets that name lookup and SSH keys need. Port 22 stays closed while this Mac accepts SSH logins. The port of another agent's server is never allowed;
- denies starting programs through launchd, LaunchServices or Apple events, which would run outside the profile;
- denies the Spotlight index service (`com.apple.metadata.mds`), which answers `mdfind` queries by file name or by word without opening a file.

`core/src/agentBackends/agentReach.ts` holds the allowed folders, files, ports and sockets for each agent. Package managers are pointed at the agent's own cache folder, so a cache it writes is not used by programs you run later.
`core/src/agentBackends/agentTemp.ts` makes the temp and cache folders (`bh-…` in the system's temp folder) and marks them as used at every turn, and every hour while an agent stays open between turns. The app removes those that no turn has used for three days, when it starts and at most once an hour while agents run.

### The Codex permission profile

Codex sandboxes its own commands, so it carries the same paths as a permission profile passed on its command line, which wins over the user's `config.toml`.
Codex reads `*`, `?` and `[` in a path as a pattern, so `codexConfinementArgs` escapes them.
Codex starts its MCP servers and its `notify` program outside its sandbox, so in a restricted vault each one runs through the macOS wrapper, and Codex hooks and plugins are off.

### The chokepoint, and why it lives in the router

`resolveVisibilityGate(backendId, channel, root)` in `core/src/agentBackends/visibilityGate.ts` is the single decision: may this backend serve this channel for this vault?
The chat router calls it from its session-creating verbs in `core/src/chatProviders/index.ts`.
It allows everything when nothing is restricted, and refuses in three more cases: the walk is undetermined, the backend id is unknown (validated before `backendOf()` could substitute the default backend's answer), and the catalog says `none` for that channel.

The router refuses a backend whose catalog entry is `none` before its driver runs, and the driver's own `resolveConfinement` call holds the ones that pass.
When the backend's catalog value is `native` but the platform has no OS sandbox (`osSandboxAvailable`, false on Windows), the gate refuses with `noSandboxRefusalMessage`; `createSession` in `core/src/chat.ts` applies the same check to a Claude chat.
`core/test/agentBackends/visibilityGate.test.ts` pins this.
The refusal reaches the app as a `visibility-refused` `ChatFrame` error carrying the backend id and a count built by `visibilityRefusalMessage`; `app/src/chat/ChatSetupGate.tsx` renders it.

For the daemon, `resolveDaemonBackend` in `daemon/src/daemon/session.ts` holds the matching rule: only backends in `DAEMON_BACKENDS_WITH_VISIBILITY_GATE` (derived from the catalog's `visibilityGate.daemon` column: those marked `native`) keep their place; any other backend with a restricted vault degrades to Claude Code. A Codex run also builds and proves its profile at every send (`daemon/src/daemon/codexSession.ts`), and one that does not hold goes to Claude Code.

### Memory recall

`searchMemory` (`memory/src/search.ts`) and the structured `query` (`memory/src/query.ts`) drop any memory note whose own `visibility` is `chat-only` or `hidden`, using `isMemoryNoteVisibleToDaemon` in `memory/src/graph.ts`.
Recall is a daemon-facing operation, so the stricter rule applies on every channel.
Memory frontmatter is parsed by hand; a duplicate `visibility` key resolves to the strictest value, and a malformed head counts as `hidden`.
`clearedChats` (`core/src/clearedChats.ts`) keeps the check's verdicts for recall and meaning search. A verdict holds until the chat's log changes or anything hidden does, and counts only while both match; the pass that makes verdicts yields to the server's other work.
Recall drops a note hidden a moment ago at once: the server clears its cached deny plans before it takes in any change, its own writes and the file watcher's alike.

`POST /rows` and `GET /vault-data` work their rows out under the list of hidden notes through `underDenyList` (`core/src/server/denyMemo.ts`), which reads the list again afterwards and starts over when it differs, so an answer never holds a note hidden while it was being made. An answer read from the disk rather than from a cached feed (`GET /tasks`, the flashcard routes, `POST /search`, rows scoped by `from`) is filtered by a list worked out after that read (`denyEntriesAfterRead`), which also covers a note hidden outside the app. A route that answers with one file's content (`GET /file`, `GET /meta`, `GET /base`, `GET /transcript`, an epub's chapters, a PDF's highlights) then checks that file as it is on the disk (`hiddenNow`): its own `visibility`, its folder's rule and its namesakes, without a walk of the vault (a path through a link, and one in `.trash` or `.daemon`, gets a new list instead), and answers 403 for one hidden a moment ago. The text it read counts too, so a hidden note deleted meanwhile stays unread. Routes that change, move or copy a file ask the same first, and those that go over the whole vault (`POST /replace`, `POST /tasks/archive`) start from a new list; a save through `PUT /file` is let through by the remembered list alone, and the text it answers on a conflict is checked like a read. The hybrid and meaning searches and `POST /ask` start from a list worked out for that request. A hidden note that is deleted or opened up stays on the list until the feeds have taken the change in.

Source: `core/src/visibility.ts`, `core/src/outsideLinks.ts`, `core/src/server/agentRoutes.ts`, `core/src/server/agentFeeds.ts`, `core/src/settingsGuard.ts`, `core/src/hiddenFreeCopy.ts`, `core/src/closedOwnFiles.ts`, `core/src/hiddenInTexts.ts`, `core/src/ownName.ts`, `core/src/checkedWrite.ts`, `core/src/heldFolder.ts`, `core/src/samePlace.ts`, `cli/src/writeOut.ts`, `core/src/closedShell.ts`, `core/src/repoKinship.ts`, `core/src/newNoteFile.ts`, `daemon/src/lib/ownFolder.ts`, `core/src/daemonRuns/hiddenFiles.ts`, `core/src/hiddenInChats.ts`, `core/src/clearedChats.ts`, `core/src/readDenied.ts`, `core/src/trashOrigins.ts`, `core/src/winSegment.ts`, `core/src/writeGate.ts`, `core/src/chatLogs.ts`, `memory/src/chatVisibility.ts`, `relay/lib/memory.ts`, `cli/src/commands/history.ts`, `core/src/ownerToken.ts`, `core/src/askRoute.ts`, `cli/src/agentTurn.ts`, `core/src/visibilityCliGate.ts`, `core/src/findVaultRoot.ts`, `core/src/visibilityFilter.ts`, `core/src/agentBackends/catalog.ts`, `core/src/agentBackends/confinement.ts`, `core/src/agentBackends/sandboxWrapper.ts`, `core/src/agentBackends/agentReach.ts`, `core/src/agentBackends/visibilityGate.ts`, `core/src/agentWriteReach.ts`, `core/src/agentWriteGuard.ts`, `core/src/claudeRules.ts`, `core/src/linkedWrite.ts`, `core/src/outsideWrite.ts`, `core/src/outsideWriteStore.ts`, `core/src/outsideWritePage.ts`, `core/src/chatProviders/outsideAsk.ts`, `cli/src/outsideWrite.ts`, `core/src/strayLink.ts`, `core/src/{keptFolder,standIn,shownMemory}.ts`, `core/src/buttons/buttonSidecar.ts`, `core/src/daemonPages.ts`, `daemon/src/daemon/definitionGuard.ts`, `mcp/src/memory.ts`, `core/src/claudeSettings.ts`, `core/src/chat.ts`, `core/src/chat/spawn.ts`, `core/src/chat/memoryCapture.ts`, `core/src/chatProviders/index.ts`, `core/src/routes/vault.ts`, `core/src/vaultEmbed.ts`, `core/src/vaultMap.ts`, `core/src/settings.ts`, `core/src/folderVisibility.ts`, `core/src/movedFolderRules.ts`, `memory/src/vaultSettings.ts`, `daemon/src/daemon/session.ts`, `memory/src/graph.ts`, `memory/src/search.ts`, `memory/src/query.ts`, `mcp/src/cli.ts`, `cli/src/index.ts`, `cli/src/http.ts`, `cli/src/semantic.ts`, `cli/src/commands/settings.ts`, `app/src/FileTree.tsx`, `app/src/VisibilityBadge.tsx`, `app/src/chat/ChatSetupGate.tsx`
