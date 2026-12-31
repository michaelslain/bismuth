# Storage

Bismuth keeps your notes as plain files in your vault folder and everything else in four places: hidden files inside the vault, a machine directory at `~/.bismuth`, the app's own config directory, and the browser's `localStorage`. This page lists what lives where and which parts are safe to delete. The daemon's own two-tier layout is in [daemon storage](../daemon/storage.md).

| Location | Holds | Safe to delete? |
|---|---|---|
| `<vault>/` notes, drawings, sheets, attachments | Your content | No |
| `<vault>/.settings`, `<vault>/.themes/` | Your settings and custom themes | No |
| `<vault>/.mods/` | Your personal mods and the last fault each one hit | No |
| `<vault>/.trash/` | Notes and folders you deleted | Yes, if you do not need them back |
| `<vault>/.git/` | Local snapshot history | Yes; snapshots restart empty |
| `<vault>/.daemon/` | The daemon's brain for this vault | See [daemon storage](../daemon/storage.md) |
| `~/.bismuth/layout-cache/` | Computed graph layouts | Yes; rebuilt on demand |
| `~/.bismuth/` (everything else) | Machine-wide install, daemon state, tokens, caches | See [What is in `~/.bismuth`?](#what-is-in-bismuth) |
| App config directory | The last vault you opened | Yes; the app asks for a vault again |
| Browser `localStorage` | Tab layout and instant-paint caches | Yes; the app rebuilds them |

## What does Bismuth store inside a vault?

A vault is any folder you point Bismuth at. The sidebar lists the file types below; every other file stays on disk, untouched, and can still be embedded in a note. [Vault structure](../vault/structure.md) covers the sidebar and file operations.

| Item | Path | Notes |
|---|---|---|
| Notes, bases, templates | `**/*.md` | UTF-8 markdown with optional YAML frontmatter. Dot-folders are never indexed |
| Drawings | `*.draw` | JSON Lines: a header line, then one line per inked page; see [drawing](../drawing/overview.md) |
| Sheets | `*.sheet` | A JSON spreadsheet snapshot |
| YAML files | `*.yaml`, `*.yml` | Listed in the sidebar |
| Images, PDFs and epubs | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.bmp`, `.ico`, `.svg`, `.heic`, `.heif`, `.tif`, `.tiff`, `.pdf`, `.epub` | Carry tags in a companion note `<file>.md` and ink in a `<file>.draw` sidecar |
| Settings | `.settings` | One hidden, extensionless YAML file; see [settings](../settings/overview.md) |
| Custom themes | `.themes/<name>.yaml` | Only top-level YAML files are listed |
| Personal mods | `.mods/<id>/` | A folder with `mod.json` and one `.js` entry file. Hidden from the sidebar, the graph and search; snapshots include it |
| Mod faults | `.mods/.faults.json` | The last fault per mod id. Dot-named, so it is never a mod and copying a mod folder never carries it |
| Attachments | `attachments/` by default | Set by `attachments.folder`; see [attachments](../vault/attachments.md) |
| Templates | `Templates/` by default | Set by `templates.folder` |
| Trash | `.trash/<epoch-ms>-<name>` | Deleting moves here; restoring moves back |
| Daemon brain | `.daemon/` | Shown in the sidebar only while `daemon.enabled` is on |

A companion note and a `.draw` sidecar are hidden in the sidebar while the image or PDF they belong to exists, and the export artifacts `*.draw.png` and `*.draw.pdf` are never listed. A move, delete or restore carries a file's sidecars with it. A `<file>.pdf.pages-save` file exists only while a PDF's pages are being [rewritten](../vault/pdf-pages.md).

`.settings` holds nothing secret. Google Calendar credentials and tokens live in `~/.bismuth/gcal`, outside every vault.

### How does Bismuth keep a file inside the vault?

Every path a request names is resolved inside the vault root. A path that climbs out with `..`, or an absolute path outside the root, is rejected with `EINVAL` (`path escapes vault: <path>`).

### What happens when I delete a note?

Delete moves the file or folder to `.trash/<epoch-ms>-<name>`. A name too long to fit the time stamp in front of it is shortened there, and its extension stays; undoing the delete gives the full name back. A deleted folder moves whole. The trash is a dot-folder, so deleted items vanish from the sidebar, the graph and search, and the sidebar's delete undo (or `POST /restore`) moves them back to their original place.

A synced Google Calendar base keeps its sync state through a delete and a restore, so the restored base does not duplicate its events. Delete and restore answer `409` while a Google Calendar sync holds its lock and a synced base is under the path; retry once the sync finishes.

### What happens when a save is cut short?

A save replaces the whole file at once: the new text goes to a temporary file beside the note, which then takes its name. A full disk, a crash or a power cut in the middle leaves the note as it was. On a Mac the note keeps its Finder tags and created date.

If you rename a note in Finder or with `mv` while it is open, the next save goes to the renamed note, and the open tab follows it, also when another file has already taken the old name. The caret stays where you were typing. A drawing works the same way: its ink goes to the renamed drawing. If the note was moved out of the vault or to the trash, the save makes it again at its old path.

### What happens when two programs write one note?

A write that reads a note and writes it back whole (a save from the editor, a task toggle, a jot, a `bismuth` command, a Google Calendar sync, a daemon run being put back) waits for any other such write of that note to land first, whichever program makes it. Each holds a lock file in `.daemon/locks/` while it reads and writes, so the second writer reads the first one's result instead of writing over it. A lock left by a program that died is taken over after 10 seconds; a writer that waits 15 seconds without getting the lock fails with `FILE_LOCKED` and writes nothing. A writer whose lock was taken over while it stood still (the machine slept) writes nothing either: a row edit is made again on the note as it reads by then, and any other write fails with `HOLD_LOST`. Moving, renaming or deleting a note, or a folder with every file in it, waits the same way, so an edit under way lands before the note moves. A `bismuth` command that stops on an error releases its locks as it exits. In the in-process backend for [mobile](../mobile/overview.md) the app is the only program writing the vault, and its writes of one note wait for each other without a lock file.

## How do vault snapshots work?

Bismuth keeps a local-only git repository in the vault and commits to it as you edit. It never adds a remote and never pushes.

- With `vault.backupOnSave` on (the default), each editor save asks for a snapshot. Saves are coalesced: the commit happens about 30 seconds after the last save, and at least every 5 minutes during continuous editing.
- A snapshot stages every change and makes one commit named `vault snapshot YYYY-MM-DD HH:MM` (UTC). With nothing changed, no commit is made.
- A path git cannot take, such as a folder holding a repository with no commit, is left out and recorded in the error log (`bismuth errors`). A snapshot that fails is recorded there too.
- A `.gitignore`, a `.gitattributes` or a file git keeps in `.git` that is a named pipe (`mkfifo`) stops the snapshot, because git would wait on it for ever. The error names it; remove it to have snapshots again. One in a folder git ignores does not matter. A named pipe in the place of a note or any other file holds nothing up: it is left out.
- A lock that a crashed git left in `.git` (`index.lock`, `HEAD.lock` or the current branch's) is removed before the next snapshot once it is older than 10 minutes and no git process works in the vault.
- A new repository gets the identity `Bismuth <vault@local>`. An existing git repository you use as a vault keeps your identity.
- `.settings`, `.themes/`, `.mods/` and the vault's notes are tracked. Inside `.daemon/`, only `identity.md`, `PAGES.md`, `link-fixes.jsonl` (the [broken-link](../vault/broken-links.md) suggestions and refusals) and the `.md` definitions in `crons/`, `processes/` and `pages/` are tracked; runtime files and the memory repo are excluded.
- `.trash/` is not excluded, so deleted items are committed unless you add a `.gitignore`.
- The 3rd-brain memory directory is its own repository. Memory writes are snapshotted separately with `memory snapshot YYYY-MM-DD HH:MM` messages.
- A memory folder that leads outside the vault, through a link or a `.git` that names a repository elsewhere, gets no snapshots (a git submodule or worktree does): Bismuth makes no repository there, commits nothing, and records that in the error log.
- A memory folder that links to a folder of notes in the vault gets no repository of its own, unless the vault ignores that folder: the vault's snapshots hold those notes, and with `vault.backupOnSave` on a memory write asks for a vault snapshot. In a repository of yours inside the vault, only what you commit there is kept, and the error log says so. One that already has a `.git` keeps it. A rule such as `brain/` ignores the folder. With one that ignores only files in it, such as `brain/*` or `*.md`, the ignored notes have no history, and the error log says so.
- Git hooks and a `core.fsmonitor` program do not run during a snapshot, whether they come with the vault or from your own git configuration. A `post-commit` hook of yours runs on the commits you make yourself, not on Bismuth's.
- A snapshot never downloads objects a repository lacks.

### Which programs run during a snapshot?

A snapshot runs a filter or signing program that your own git configuration names (`git config --global`), and never one that only the vault's or memory folder's `.git/config` names, because that file comes with a folder someone else made. The stock git-lfs, git-crypt, `gpg`, `gpgsm` and `ssh-keygen` commands installed on your machine are the exception: they run wherever they are set up, so `git lfs install --local` works. Git-lfs then keeps its files in the vault's `.git/lfs`, whatever the folder's `lfs.storage` says.

When a program only the folder names is not run, the error log (`bismuth errors`) says which, and:

- a file with that filter is stored as it is on disk
- a filter marked `required` makes the snapshot fail, so a file meant to be encrypted is never stored plain
- a commit that program would sign is made unsigned; if you sign all your commits, your own signing program is used, and the commit is unsigned only when that fails
- a bulk replace or a task archive is refused for a file committed through that filter earlier, and the message names the filter: name the program yourself, or change and save the file so it is stored as it is
- a daemon run's change to a file with that filter cannot be put back, also for the time before you name the program yourself

To have the program run, name it in your own configuration:

```bash
git config --global filter.myfilter.clean "my-filter --clean"
```

### When is a folder's `.git` refused?

A vault or memory folder gets no snapshots, and the error log says why, when its git folder would make git write or read somewhere else:

- a link inside `.git` leads out of it, such as `logs/HEAD`, `info/exclude`, `objects`, `refs`, `worktrees` or `lfs` (linked `hooks`, `info/attributes` and git-annex objects are fine)
- a `commondir` file names another repository, and the folder is not a worktree that repository made
- `core.worktree` names another folder
- its index names a file outside the folder
- `.git` as a whole, a link or a `.git` file, leads to the repository of another folder, where the snapshots would be commits in that project
- its git settings hold a name that is not readable text, a value with another setting after a line break, or an `extensions.refStorage` that names a place

A vault whose repository is kept elsewhere for it alone is snapshotted: a `git worktree`, a submodule, or a git folder in a place of its own, such as `git init --separate-git-dir` makes. A repository counts as another folder's when it is the `.git` of a folder that holds other files, or a worktree checked out somewhere else. Deleting the vault's `.git` link or file gives the vault a new repository of its own, with an empty history. When the repository is the vault's after all, run `git config core.worktree "$PWD"` in the vault, or `git worktree repair .` for a worktree; in another project's repository either one breaks the project's own checkout. A git folder kept elsewhere that names no folder is taken to be the vault's, and so is a worktree whose checkout does not exist, since a moved vault looks the same.

### Which files does a snapshot leave out?

The exclusion rules live in the repository's `info/exclude` and are kept current on every snapshot. Lines you add by hand are left alone. In a vault whose `.git` is a file, such as a git worktree, a submodule or a separate git dir, they go in the `info/exclude` of the repository it names.

There, Bismuth writes one block at the top, marked with its name, once the vault has a `.daemon` folder. Your own lines stand below it, so they win. Git worktrees of one repository share the file, so the block holds in your other checkouts too.

A rule does not reach a file already in the history. To stop keeping one, run `git rm --cached <file>`.

## What is in `~/.bismuth`?

`~/.bismuth` is the machine-wide Bismuth home. `bismuth uninstall` removes the daemon service, the CLI link and the MCP registrations, then deletes this whole directory.
The `BISMUTH_HOME` environment variable puts the home in another folder, and [install and uninstall then stay inside it](#what-do-install-and-uninstall-do-with-bismuth_home-set).

| Path | Holds | Safe to delete? |
|---|---|---|
| `bin/`, `docs/`, `.version` | The installed `bismuth` CLI, `bismuth-mcp`, `bismuth-daemon` and the docs tree | Yes; the app reinstalls them on launch. On Windows the binaries are `bismuth.exe` and `bismuth-mcp.exe`, there is no daemon, and no symlink: `bin/` stays the CLI's home and you add that folder to `PATH` once (`bismuth install` prints the PowerShell command) |
| `layout-cache/` | One JSON layout per graph signature, plus a warm-start seed per vault | Yes; layouts recompute |
| `daemon/` | Machine identity and daemon state | See [daemon storage](../daemon/storage.md) |
| `run/` | One record per running core: port, vault, pid, the owner token (mode `0600`) and, when a second core serves the same vault, the other live cores under `others` | Yes while no core is running |
| `run-shell/` | The same records for the shell of an agent in a vault that hides nothing, with a [key of its own](../vault/visibility.md#the-shell-of-a-vault-that-hides-nothing) in place of the owner token | Yes while no core is running |
| `logs/app-errors.jsonl` | Every error the app hit (uncaught, caught, and backend `5xx` answers), one JSON line each, each stamped with the build that hit it, read by `bismuth errors`; past 512 KB it keeps its newest entries, at most 500 and at most 256 KB | Yes; `bismuth errors clear` empties it |
| `gcal/` | Google OAuth credentials, tokens and the sync manifest | Deleting disconnects Google Calendar |
| `chat/models.json` | The model last used in each chat session | Yes; sessions fall back to their default model |
| `tmp/` | Pasted files staged for chat | Yes; entries older than 24 hours are pruned at boot |
| `outside-writes.json` | Where you let agents [write outside a vault](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault), per vault, whether you turned on [`agents.fullAuto`](../settings/reference.md#agents) there, and the questions that wait (mode `0600`) | Yes; agents ask again |
| `moves/` | What recent moves and renames changed in the notes that link to them, one file per vault (mode `0600`), so that [moving back](../vault/wikilinks-tags.md#what-happens-to-links-when-a-note-moves-or-is-renamed) restores those links | Yes; a move back then follows links like any move |
| `keys/` | The keys you typed into `.settings`, such as `localModel.apiKey`, each with its vault and [the address it is for](../settings/overview.md#where-does-a-key-that-you-type-into-settings-go) (mode `0600`) | Avoid; each key has to be typed again |
| `mods-agreed/` | The permissions and a hash of each file of each [mod](../guides/mods.md#what-a-mod-reads-in-a-vault-that-hides-notes) you agreed to by switching it on, one file per vault (mode `0600`) | Avoid; the mods that are on at the next look then count as agreed to |
| `user-writes/` | Which runs are being [recorded](../daemon/run-changes.md#recording) and what you saved meanwhile, one folder per vault (mode `0700`), deleted when the last run ends | Yes while no run is going |
| `copies/` | Which vault each [copy made for an agent's worktree](../vault/visibility.md) is of, one file per copy (mode `0600`), so that a note hidden later is taken out of it | Avoid; a copy without its record is not kept up with what you hide later |
| `private-chats/` | One empty file per [private chat](../chat/overview.md#how-do-i-keep-a-conversation-private), named by its session id (mode `0600`), so the daemon does not [learn from it](../daemon/memory.md#learn-from-chats) | Avoid; a private chat whose record was not erased could then be read |
| `trusted-commands.json` | Approved `run:` status-bar commands per vault | Yes; each command asks for approval again |
| `models/`, `cache/recall/` | The embedding, relevance and speech models and the memory vectors for recall | Yes; they download or recompute |
| `cache/pdf-text/` | The text read from each vault PDF, one file per PDF in a folder per vault, so semantic search does not read every PDF again at boot | Yes; PDFs are read again |
| `cache/ink-text/` | The text read from [ink drawn in Bismuth](../vault/ink-text.md), one file per vault | Yes; the ink is read again |
| `cache/vault-vectors/`, `cache/chat-vectors/`, `cache/docs-vectors/` | The vectors [semantic search](../vault/semantic-search.md) ranks by, for notes, past chats and the docs | Yes; the text is embedded again |
| `cache/summaries/` | The [note summaries](../vault/summary-layers.md), one file per vault | Costs AI turns: `bismuth summary build` writes them again |
| `cache/cluster-names/` | The graph cluster names the AI wrote, one file per vault | Yes; naming them again costs an AI turn |
| `cache/vision/` | The text-recognition helper a build from source compiles on macOS | Yes; it is compiled again |
| `email.json` | The [email bridge's](../daemon/email.md) mail account, with its password in plain text | Deleting stops the bridge until you write the file and password again |
| `imports/` | What an [Obsidian import](../guides/converting-obsidian-to-bismuth.md#failure-modes) that is running, or was killed, has written so far, with each file named by a hash (mode `0600`) | Yes while no import is running; the output folder of a killed one must then be emptied by hand |
| `owned-processes/` | One record per opencode server Bismuth runs, and which process it belongs to, so that the next start stops one that was left behind | Yes while Bismuth is closed |
| `doctor-backups/` | A git repository holding what each destructive [doctor repair](doctor.md#restore-what-a-destructive-repair-removed) removed or rewrote | Only once you need no repair undone; these can be the only copies |
| `codex-lean/` | The short base prompt Codex gets on a [local model with a small window](../chat/local-models.md), with the daemon's personality. One over a day old is deleted when the next is used | Yes; it is written again |
| `goose-home/` | A stand-in home folder of links for goose on such a model | Yes; it is rebuilt. It is read-only, so run `chmod u+w` on it first |
| `agents/bin/` | The free agent's binary | Yes; set it up again from the chat setup |
| `agent-env.sh` | The shell snippet Claude Code sources before every Bash command in a session Bismuth starts (the chat, daemon sessions, `claude` in a terminal tab): it puts `~/.bismuth/bin` on `PATH` and then sources your own `CLAUDE_ENV_FILE`. Core rewrites it whenever it differs | Yes; the next session writes it again |
| `shell/` | The scripts and sandbox profiles that keep an agent in a vault that hides nothing out of [what another vault hides](../vault/visibility.md#the-shell-of-a-vault-that-hides-nothing). One folder for each set of hidden places | Yes, with no chat open; the next session writes what it needs |
| `agent-settings/` | The rules of a Claude session in a vault with so many hidden notes that they do not fit on its [command line](../vault/visibility-enforcement.md#claude-code-enforcement) (mode `0600`). They name hidden notes. One unused for 30 days is deleted when the next is written | Yes while no chat or daemon run is open; it is written again |
| `notifier` | The path of the notification helper inside the installed app | Yes; the app rewrites it on launch |
| `.daemon-installed`, `.mcp-registrations.json` | Install markers and the MCP registration ledger | Avoid; the install logic reads them |

Environment variables can relocate several of these; the names are listed under [Machine directory](#machine-directory).

### What do install and uninstall do with `BISMUTH_HOME` set?

When `BISMUTH_HOME` names a folder other than `~/.bismuth`, `bismuth install` writes only inside that folder: it makes no `PATH` link and registers the MCP server with no agent CLI.
`bismuth uninstall` then leaves the daemon service, the `PATH` link and the agent registrations as they are, and removes only that folder.

- A folder named `.bismuth` is deleted whole. A link of that name to a folder with another name counts as a folder with another name.
- A folder with any other name may hold files of yours, so uninstall removes only the `bismuth` and `bismuth-mcp` binaries and `.version`, leaves the rest, the `bismuth-daemon` binary included, and says so in its warnings. The files Bismuth put there are listed in `.bismuth-installed`. Install changes nothing when a file that is not on that list has the name of one it would write, and uninstall changes nothing in a folder without the list. The app places its daemon there under the same rule: a `bin/bismuth-daemon` it did not put there stays as it is, and core logs why.
- A relative path, your home folder, or a folder that holds your home folder is refused: install and uninstall change nothing and report why.

The app starts the daemon at launch only when the machine's daemon service already runs from that folder, so a trial run leaves your own daemon alone. `bismuth daemon setup` registers the service for that folder when you want it there.

Uninstall answers `removed: true` only when nothing it had to delete is left; otherwise a warning names what stays. The [doctor](doctor.md#what-does-the-doctor-check-with-bismuth_home-set) stays inside the folder too.

### Can `~/.bismuth` be a link?

Yes, for example to a folder on another disk or in your dotfiles.

- Uninstall removes the link and names the folder it leads to, which stays.
- When that folder has another name than `.bismuth`, it may hold files of yours. Install lists what it writes there in `.bismuth-installed`, adds its `docs` to the ones there and deletes none. When a file that is not on the list has the name of one it would write, such as your own `bin/bismuth`, install changes nothing and names the file. An earlier version installed there without a list: the next update still goes through, and moves any file that may be yours to `replaced-by-bismuth/` in the same folder, with a `README.md` that says why. Uninstall deletes the list along with the link.
- When the link leads to a folder that is not there, such as one on a disk that is not connected, install changes nothing and says where the link leads. Connect the disk and open Bismuth again.

## What does the app store outside the vault?

The desktop app keeps these files in its config directory, which Tauri derives from the app identifier `com.bismuth.app` (on macOS, `~/Library/Application Support/com.bismuth.app/`).

| File | Holds |
|---|---|
| `config.json` | `{ "vault": "...", "memory": "..." }`, the vault the next launch reopens. Memory is always `<vault>/.daemon/memory` |
| `intro-seen` | A one-byte marker. While it is absent, the app shows the first-run intro |
| `window.json` | The main window's last position and size in points. The next launch opens there; without the file, the window opens at 1200 by 800 |

A saved window position that no connected screen can show is moved and shrunk to fit one that is connected. Full screen and minimized are not saved, so the app reopens at the size the window had before. Windows opened with **New window** or **Open folder** always start at 1200 by 800.

## What does the browser store?

The app caches view state in `localStorage` so the next launch paints instantly. All access is guarded: with storage blocked or full, the app still works and only loses these conveniences. None of these keys belongs in `.settings`, because they are per-window or per-browser choices.

| Key | Holds |
|---|---|
| `bismuth-tabs-v1` | This window's tab and pane layout, and when each tab was last on screen. Other windows use `bismuth-tabs-v1:<window id>` |
| `bismuth-closed-tabs-v1` | This window's Reopen closed tab list: closed tabs and panes, newest last. Other windows use `bismuth-closed-tabs-v1:<window id>` |
| `bismuth-closed-sessions-v1` | The tab layouts of closed second windows, for Reopen closed tab once a window's own list is empty |
| `bismuth-sidebar-visible-v1`, `bismuth-tab-rail-pinned-v1` | Sidebar and tab-rail visibility |
| `bismuth-tree-cache-v1::<api base>`, `bismuth-graph-cache-v3::<api base>` | The last sidebar tree and graph, scoped to one backend so vaults do not mix |
| `bismuth-tree-undo-v1::<vault>` | The last deletes, moves and renames in the sidebar, at most a day old, so the undo key takes them back after a restart; scoped to one vault as `bismuth-preview-view` is. Other windows use `bismuth-tree-undo-v1::<window id>::<vault>` |
| `bismuth-settings-cache-v1` | The last settings, so theme and fonts paint on the first frame |
| `bismuth-theme-vars-v1` | The active theme's CSS variables, applied by an inline script before the bundle loads |
| `bismuth:graph:viewMode`, `bismuth:graph:clusters`, `bismuth:graph:miniClusters`, `bismuth:graph:detail` | The graph's 2D/3D flag, cluster toggle, the mini graph's own cluster toggle and slider place (0 to 1, or `none` for no groups; absent on `auto`) |
| `bismuth:ui:zoom` | The UI zoom percentage |
| `bismuth-frecency-v1` | Decayed use counts that rank the command palette and the switcher |
| `bismuth-folds:<note path>` | Fold blocks locked open in one note |
| `bismuth-preview-view::<vault>` | Where each PDF, image and epub was left: how it is read (pages, text or side by side; scroll or flip), zoom, place and the bookmarks panel, scoped to one vault (its path in the desktop app, its backend address in a browser) |
| `bismuth-pane-scroll-v1::<vault>` | Where each pane was scrolled, per pane and per file (note, PDF or chat), so every pane of a split reopens at its own place after a restart; scoped like the row above |
| `bismuth:table-size:<note path>` | Resized table column widths and row heights |
| `bismuth.chat.*`, `bismuth-chat-sessions-v1`, `bismuth-chat-colors-v1`, `bismuth-chat-names-v1` | Last chat provider, model, effort and permission mode, and each chat's session id, tint and `/rename` name |
| `bismuth.export.destFolder`, `bismuth.export.calSpan` | The export pane's last folder and calendar span |
| `three-brains.harper` | The spell checker's personal dictionary and ignored lints |
| `bismuth-first-run-powerups`, `bismuth-first-run-agent` | The intro's choices, read and removed once after the first vault opens |

The Bases row cache is held in memory only and clears when the server version advances.

## How it works

### Vault IO

`core/src/files.ts` resolves every path through `resolveInVault`. `listTree` decides what the sidebar shows: the extension allow-list is `isTreeListedName` in `core/src/fileKinds.ts`, shared with the mobile file layer and the preview surface, and a per-note icon and visibility cache is keyed by mtime so only changed notes are re-parsed. `deleteEntry` stamps the trash name (`trashName` keeps it, and what a sidecar adds, within 255 bytes), `deleteEntrySynced` and `moveEntrySynced` (`core/src/gcal/moveSynced.ts`) carry Google sync state to the trash path and back under one sync lock, and `carrySidecars` moves companion notes, ink sidecars and a daemon page's state file alongside. Every one of these renames is `renameInVault`. On macOS and Linux that is `renameHeld` (`core/src/heldRename.ts`): it has both folders open, looks at each, and asks the system to rename between those two, so what a path leads to by then changes nothing. It never replaces a file: on a disk that cannot refuse a taken name, it takes the name of a file first with an empty one of its own. Windows has no such call, so there it is `renameGuarded` (`core/src/guardedRename.ts`), which looks at both ends once the rename is done, and puts everything back when a script led a folder to a protected file in between. A protected file that such a rename could replace is held in memory (`core/src/protectedCopy.ts`) and written again as a new file, so a second name a script made for it leads to nothing. A `RefusedMove` says in `nowAt` where the entry is when another file has its old name by then, and the sync state and folder rules follow it there. `listMarkdown` globs `**/*.md` with `dot: false`.

A save of your own file goes through `replaceFileAtomic` (`core/src/atomicWrite.ts`), which writes in place where a replacement would lose something: a file with a second hard link, a folder that takes no temp file, a Mac disk that cannot clone. `core/src/noteIdentity.ts` remembers the file behind each note the editor reads or saves, so a save that finds its note gone, or another file at its name, can look for it under another name. The app names the file its text was read from in each save, because the old name may hold, and have been read as, another file by then. A move made by the app leaves a pointer at the old name for a window that missed it, and a new note at that name says it is one ([`PUT /file`](../api/http-reference.md#put-file-and-the-basetext-guard)).

`holdNote` (`core/src/noteWriteLock.ts`) is the hold every read-and-write-back of a note runs inside: a queue per note within the process, then a lock file `.daemon/locks/.<hash>.lock` through `FileAccess.lock` (`withFileLock` in `core/src/files.ts`), renewed every 3 seconds while the work runs. `writeNote` asks `checkHoldKept` just before it replaces the file and throws `HOLD_LOST` when the hold was taken over; `editNote` (`core/src/noteEdits.ts`) then reads and edits the note again. Every spelling of a path (separators, `.` and `..`, Unicode form, case, an absolute path into the vault) names one hold. A process that exits while holding a lock removes it (`process.on('exit')` in `withFileLock`). A vault where the lock file cannot be made (a read-only disk) runs the work under the queue alone. A holder never takes the same note's hold again, because the second hold would wait for the first. `moveEntrySynced` and `deleteEntrySynced` hold the entry and every text file under a folder (notes, bases, sheets, drawings), in lock-name order, listed when the move starts. Through links in the folder a file can have any number of further names; past `MAX_LINKED_ENTRIES` of them, the move waits until no note in the vault is held by anyone else. The editor's saver follows a note that moved while its save ran ([markdown editor](../editor/markdown.md#how-it-works)).

### Snapshots

`core/src/backup.ts` runs every git call with the repo-location variables (`GIT_DIR`, `GIT_WORK_TREE` and similar) removed, with hooks, `core.fsmonitor` and downloads of missing objects switched off (`gitEnv`). A call that writes, or reads a file through its filters, passes its folder: `onlyOwnPrograms` (`core/src/gitPrograms.ts`) then reads which settings only that folder's config makes, replaces each program they name, for the repositories nested in it too, and checks that git took the replacement. A new git setting that names a program needs a rule there. `assertTargets` refuses to commit when git resolves the vault to a different work tree, and `snapshotsLeaveFolder` keeps daemon checkpoints and the run recorder out of a folder whose snapshots would leave it, with `gitDirLeak` (`core/src/gitDirReach.ts`) finding the links and `otherOwner` a repository that is another folder's. `ensureExclude` rewrites `.git/info/exclude` from `EXCLUDE_LINES`, an allow-list for `.daemon`, because a deny-list fails open when the daemon starts writing a new runtime file. The order of those lines is load-bearing: git cannot re-include a file whose parent directory is excluded. `commitVault` runs one commit at a time per vault within a process, and `core/src/staleGitLock.ts` decides when a lock is left over. A bulk edit whose only undo is the snapshot checks through `core/src/snapshotGuard.ts` that the commit holds each file it is about to change. `scheduleBackup` debounces per repository; its timing can be overridden with `BISMUTH_BACKUP_DEBOUNCE_MS` and `BISMUTH_BACKUP_MAX_WAIT_MS`.

### Machine directory

`bismuthHome()` in `core/src/bismuthHome.ts` returns `~/.bismuth[/...]`, or the same path under `BISMUTH_HOME`, never with a slash at the end. `core/src/machineHome.ts` tells whether that is a moved folder (`isMoved`) or behind a link that leads nowhere (`brokenLink`); what install and uninstall do then is in `core/src/bismuthInstall.ts` (`refusedHomeReason`, `ownsWholeFolder`, `keepsList`). Several subdirectories accept an override variable (`BISMUTH_RUN_DIR`, `BISMUTH_GCAL_DIR`, `BISMUTH_CHAT_DIR`, `BISMUTH_TMP_DIR`, `BISMUTH_TRUST_FILE`, `BISMUTH_DAEMON_DIR`, `BISMUTH_LAYOUT_CACHE_DIR`). The layout cache stays outside the vault because a write inside it would trip the file watcher and loop invalidate, rebuild and rewrite; once it holds more than `BISMUTH_LAYOUT_CACHE_MAX_ENTRIES` files (default 1000), it is pruned, oldest first, to nine tenths of that. The cache key and warm-start seeds are explained in [knowledge graph](../graph/overview.md#layout-cache-and-warm-starts). Run records are written atomically with mode `0600` because they carry the owner token (`core/src/runRegistry.ts`). `writeFileAtomicSync` and `writeFileAtomic` in `core/src/atomicWrite.ts` write `<dir>/.<key>.<pid>.<random>.tmp` and rename it over the target. The random number, and an open that fails on a name that is taken, keep a script from planting a link there for the write to follow. `<key>` is 16 hex digits of a hash of the target's name, so the temp name stays short whatever the target is called, and a daemon run still knows which file it is about to become (`core/src/daemonRuns/userWrites.ts`). The dot prefix keeps the temp file out of the vault tree walk. On Windows a rename over a file another process holds open (a virus scanner, the search indexer) fails for a moment with `EPERM`, `EACCES` or `EBUSY`, so the write retries the rename for up to about 0.6 seconds before it fails with the original error; other platforms never retry (`renameWithRetry`). `vaultCacheKey` is the sha1 hex of the vault path, the key for a vault's per-vault cache entries under `cache/`.

### App config

`app/src-tauri/src/lib.rs` reads and writes `config.json` through `app_config_dir()` and derives memory with `vault_memory_dir`. A record is valid only if its vault is an existing directory. The `intro-seen` marker is separate from `config.json` so replaying the intro never touches the saved vault.

`app/src-tauri/src/window_frame.rs` writes `window.json` when the main window loses focus, closes or the app quits, and fits it to the connected screens on launch. A dev build uses `window-dev.json`, so it never moves the installed app's window.

### Browser keys

`app/src/viewCache.ts` wraps every `localStorage` access in `try`/`catch` and scopes caches with `scopedKey(key, apiBase)`. `localStorage` is shared by every window of one origin, which is why the tab layout is keyed by window id (`app/src/windowId.ts`) and the tree and graph caches by backend. The theme-variable key is declared in `app/src/storageKeys.ts` and read by the inline script in `app/index.html`. `writeKept` stores what cannot be rebuilt: when storage is full it drops a cached tree or graph to make room. Bump `GRAPH_CACHE_KEY` in `app/src/viewCache.ts` whenever the layout `CACHE_VERSION` changes.

`app/src/paneScrollMemory.ts` keys each pane's scroll spot by its leaf id and kind and keeps the file path beside it, so a pane now showing another file starts at that file's own place. Leaf ids are minted again on every load, so `App.tsx` hands it the old-to-new id map that `deserializeTabs` returns and the stored spots are re-keyed. Writes are debounced and merged into what storage holds, so two windows keep each other's spots. A note's spot is a document position and an offset (`app/src/editor/scrollSpot.ts`), so it survives lines above it changing height.

Source: `app/src/paneScrollMemory.ts`, `app/src/editor/scrollSpot.ts`, `core/src/files.ts`, `core/src/heldRename.ts`, `core/src/guardedRename.ts`, `core/src/protectedCopy.ts`, `core/src/noteWriteLock.ts`, `core/src/fileKinds.ts`, `core/src/gcal/moveSynced.ts`, `core/src/atomicWrite.ts`, `core/src/noteIdentity.ts`, `core/src/backup.ts`, `core/src/gitPrograms.ts`, `core/src/gitDirReach.ts`, `core/src/staleGitLock.ts`, `core/src/snapshotGuard.ts`, `core/src/bismuthHome.ts`, `core/src/machineHome.ts`, `core/src/layout-cache.ts`, `core/src/runRegistry.ts`, `core/src/appErrors.ts`, `core/src/tmpFiles.ts`, `core/src/chatModelStore.ts`, `core/src/statusBarTrust.ts`, `core/src/bismuthInstall.ts`, `core/src/agentEnvFile.ts`, `core/src/notifierPointer.ts`, `core/src/gcal/manifest.ts`, `core/src/schema/settingsSchema.ts`, `app/src-tauri/src/lib.rs`, `app/src-tauri/src/window_frame.rs`, `app/src/viewCache.ts`, `app/src/windowId.ts`, `app/src/storageKeys.ts`, `app/src/App.tsx`, `app/src/settings.ts`
