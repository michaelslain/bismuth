# Visibility controls

Visibility marks a note or folder off-limits to Bismuth's own AI sessions, the daemon and the in-app chat, without changing your own access to it.
Read this page to mark things, to learn what each level blocks and which AI backends can honour it, and to see where the boundary holds and where it does not.
[Visibility for agents](visibility-for-agents.md) says what an AI session's `bismuth` commands leave out and refuse, and [Visibility enforcement](visibility-enforcement.md) how the notes are kept closed.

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
  An AI session can run `folder-visibility` to hide more, never to show what is hidden ([what an agent may change](visibility-for-agents.md#what-may-an-agent-change-in-the-settings)). A session can set the level of a note it may read and write, since the level is a line of that note.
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
- In a vault that hides nothing itself, the shell of a Claude chat and of the daemon is kept out of it as well, and so are a Codex chat, and opencode, Goose, Gemini, a recent Cline or Hermes on macOS. Codex keeps the hooks, plugins, network and folders you gave it. An opencode that does not say its version runs as in a vault with nothing hidden anywhere. [The shell of a vault that hides nothing](#the-shell-of-a-vault-that-hides-nothing) says what that shell can and cannot do.
- The file tools of a Claude chat and of the daemon refuse a change of another vault's settings that would change what is hidden there, in any permission mode. All else in those settings can be changed.
- The copies of `Work` that its agents work in, in the temp folder, are closed to the agents of `Home`, and so are copies that were made before a vault was renamed or moved. In a vault that has the temp folder in it, no list, search or graph takes those copies for notes.
- A vault that is itself in a folder that `Work` hides is hidden with it: `bismuth` commands of `Home` do not work in it, and its copies, its settings and what Bismuth keeps of it are closed as those of `Work` are.
- A second name of a hidden note (a hard link) in a folder outside every vault is refused to a `bismuth` command, a file tool or a shell command of Claude that is given its path. A search of the folder around it, by `Grep` or by `grep -r`, `rg` or `find -exec` in the shell, is asked to leave that one file out by its name and then runs, and later sessions find the file closed. A search is looked through for up to 20,000 files and folders. Another program that opens each file of a folder by itself, such as a script or a `for` loop over what `find` lists, is not stopped the first time.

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
- The copies of that vault that its agents work in.
- Writing the settings of that vault, which say what is hidden, and the rules its sessions start with. The agent's file tools can change them, all but what they hide.
- What Bismuth keeps of that vault outside it: its summaries, page and handwriting texts, search indexes, records of moves and of saves during a run, and app key. The app's folder of graph layouts, one for all vaults, is closed too. The shell has a key of its own, with which `bismuth` commands reach the app and hold it to the rules of an agent.

The network, your other files, git, and programs and apps the agent starts work as they do with no sandbox. These do not:

- A program that starts a sandbox of its own, such as Chrome with its sandbox on, fails on macOS inside another one. `swift build` works.
- `sudo` does not work.
- A folder of the other vault that holds a hidden note cannot be renamed or removed. On macOS neither can a folder around that vault.
- On Linux a file goes into or out of such a folder by a copy, as between two disks, so a program that can only rename fails there. `mv` works.

What holds hidden text among much else stays open to the shell, because closing it would take the rest away too: the git history of the other vault, what else is in its git worktrees, the error log and the doctor's backups.

The sandbox is macOS's own, and `bwrap` (bubblewrap) on Linux. Where none starts, such as on Windows or a Linux without `bwrap`, or where it does not keep a hidden file shut when it is tried, the shell runs as it is (so does a Linux that starts no sandbox inside another, from about 1,000 hidden notes on), and only the file tools and the `bismuth` commands are held. Bismuth's log says so. With Claude Code's own sandbox switched on in your settings, that one closes the hidden places to the shell in its place. A command that it does not hold, because it does not start or because your settings let the command run outside it, runs in the light sandbox.

A Claude Code hook that is one command line runs inside this sandbox as well. So do a tool server that a file of the vault names, and an `apiKeyHelper` and the other settings of the vault that name one command. The tool servers and commands that you set up yourself in Claude Code run outside it, as does Bismuth's own. One of those servers runs inside when its program is a file in the vault, or when it is started by `npx`, `uvx`, `python` or the like and the vault has files at its top that such a program goes by, such as `node_modules` or `.npmrc`. A `node_modules` in a folder above the vault is not looked at. An app that the agent opens, a hook with `args`, and the `headersHelper` of a web tool server run outside it too, one that the agent wrote in its own vault included. On Linux a command that is still running when you save a hidden note can read that note until it ends, one that locks and unlocks a folder of the notes over and over can open it to another, a folder around the other vault, its chats or the temp folder can be renamed, which puts the notes where Bismuth does not know them, and where the settings of that vault are in a link or in an older `settings.yaml`, a new `.settings` can be put there. Where Bismuth runs as root, as in a container, a command that looks through other processes can read past the sandbox. Hiding is [a boundary for Bismuth's own agents](#what-does-visibility-protect-and-what-does-it-not), not a lock.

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
  An AI session may run these to tighten a level (`all`, then `chat-only`, then `hidden`), never to loosen one, and not while [`agents.lockSettings`](visibility-for-agents.md#what-may-an-agent-change-in-the-settings) is on.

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
- what the daemon's runs changed: their records are denied like a hidden note, and `bismuth daemon changes` gives an agent [only what holds nothing hidden](visibility-for-agents.md#agents-and-what-a-daemon-run-changed);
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
| The shell of a Claude chat and of the daemon on Linux, from about 3,000 notes hidden one by one, or about 1,000 with a Claude Code older than 2.1.358 | The sandbox takes no more places at once. The file tools and `bismuth_cli` keep working. Hide a folder in place of its notes to have the shell back. |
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
Its file tools write there without a question, and [ask you](visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault) for any other place.
It changes `.settings` with its file tools under [the same checks as every agent write](visibility-for-agents.md#what-may-an-agent-change-in-the-settings).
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

The daemon never throws on this. With `daemon.backend: codex` in a vault with a restricted note, each run first builds Codex's permission profile and checks that no hidden file opens, as the chat does. When the check refuses, that run uses Claude Code instead, and the reason is written at the top of the inbox page the run produces and in the cron's desktop notification. In a vault that hides nothing, beside one that does, a run on Codex keeps its hooks, plugins, network and folders, and is kept from the hidden notes alone.
Any other backend that cannot hold the hidden files is replaced by Claude Code the same way.

The mechanism behind each value is described under [Per-backend/per-channel enforcement](visibility-enforcement.md#per-backendper-channel-enforcement).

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

The `bismuth_cli` MCP tool works in such a vault, in the chat and the daemon alike: it runs through the same [visibility gate](visibility-for-agents.md#agents-and-the-bismuth-cli-filtered-not-refused) as `bismuth` in the session's own shell. It is also how such a session reaches the running app for anything but its windows, PDF rendering, search and settings. The sandbox denies the folder holding the app's port and owner token. The chat's shell instead gets a key that opens the app's window routes, its PDF rendering, its blended search, the writing of settings and `ask` and `find`, and nothing else. Search through that key leaves out every note hidden from the chat. A window list or reply sent to that key leaves out every pane showing a hidden file, and a hidden file cannot be opened with it.

## How it works

`core/src/visibility.ts` resolves the level of every note and builds the list of what is closed to a channel. [Visibility enforcement](visibility-enforcement.md) says how each kind of session is held to that list, and [Visibility acceptance](visibility-acceptance.md) which of those ways were tried.

Source: `core/src/visibility.ts`, `core/src/folderVisibility.ts`, `core/src/clearedChats.ts`.
