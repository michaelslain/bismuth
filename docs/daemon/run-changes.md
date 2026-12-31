# See and undo what a daemon run changed

Every cron, approved inbox page and pressed prompt button records the files it changed in your vault and in the daemon's memory. Open the run on the [daemon log page](overview.md#the-inbox-crons-services-and-log-pages) to read each change as a diff, put all of them back with one button, or bring them back again.

A finished run in the log:

```text
20:04  weekly review  finished success                   4 files  8s
       4 files changed [put back]
       > notes/weekly/2026-w50.md                          new +5
       > notes/weekly/index.md                                 +1
       > projects/plan.md                                   +3 -1
       > .daemon/memory/people/sam.md                          +1
```

Recording needs the vault's local snapshots, [`vault.backupOnSave`](../overview/storage.md#how-do-vault-snapshots-work), which are on by default. A run in a vault without them shows `changes were not recorded // turn on backups in settings`.

## See what a run changed

Click a finished run's row in the log to unfold it.

- A file's row ends with the lines added and removed, after `new` for a file the run created or `deleted` for one it removed.
- Click a file's row to read its diff. Green lines were added and red lines removed. `open plan.md` under the diff opens the file.
- `also changed while it ran // not put back` lists files that changed during the run through your own edits in the app, through your own `bismuth` commands, or through another run. They are never part of a put back. What a script of the run has the app write, by a `bismuth app` command or a request to the app's server, is the run's, also when the script does not wait for the answer.
- A file that is not text, such as an image, shows `not text // no preview`. It can be put back like any other.
- A long diff ends with `the rest is not shown // open the file`.
- `some changes could not be recorded` means git failed or was too slow at some point of the run. What is listed can still be put back.

A run that is still going lists its files as they change, and gets its `put back` once it ends.

## Put a run's changes back

Press `put back` next to `4 files changed`. Every file returns to what it was before the run: edited text is restored, a deleted file returns, and a file the run created moves to the [trash](../overview/storage.md). The toast offers `undo`, and the run then reads `changes put back` with a `redo` button that brings the run's changes back.

Your own later edits are kept. If you edited other lines of a file since the run, the two are merged. A file the run moved goes back to its old folder with your later edits in it. A file that cannot be put back safely stays exactly as it is, and a line under it says why:

| Line under the file | What happened |
|---|---|
| `left as it is // you edited the same lines since` | Your edit and the run's change are in the same place, or the file is not text and cannot be merged |
| `left as it is // you edited it since` | The run created the file and you edited it, or you deleted a file the run had edited |
| `left as it is // you moved or deleted it since` | The run moved the file, and it is not where the run put it |
| `left as it is // there is a file there now` | The run deleted the file and another one has its name |
| `left as it is // it could not be read` | The file or its recorded content could not be read or written |

A put back or a redo that was cut short, because the app or the command was closed in the middle, goes on when you ask for it again. A file it had finished is not touched a second time: one that came back from the trash stays, and an edit you made since is kept.

Runs are separate: putting one back leaves the changes of the runs after it in place.

## Put a run back from the command line

`bismuth daemon logs` prints a `run` id on each finished run. Use it to list the changes, put them back or redo them:

```bash
bismuth daemon logs --vault ~/vault --kind cron --limit 5 --pretty
bismuth daemon changes <run> --vault ~/vault --pretty
bismuth daemon undo <run> --vault ~/vault
bismuth daemon undo <run> --vault ~/vault --redo
```

`daemon undo` prints `{changed, already, left}` and exits `1` when it left a file.
For an agent, a file that the vault hides, or whose recorded text holds something hidden, stays as it is: it is counted in `withheld` with a `note`, the exit is `1`, and you can put it back in the daemon log. The files the agent did put back then stay as you left them. `daemon changes` counts hidden files in `leftOut` ([rules](../vault/visibility-for-agents.md#agents-and-what-a-daemon-run-changed)).
In any vault, only you can put back a run that changed settings, a cron or a service.

## What is not recorded

- Files git ignores in the vault, and files inside another git repository in the vault.
- The daemon's own logs and state files, also when `.daemon` is a link to a folder of the vault. Your own notes in that folder are recorded.
- Text you type to the daemon in its chat. Chat sessions are not runs.
- A symlink's change is listed under `also changed while it ran` and never put back.

While a run's shell command is open, a save from another program (a different editor, a sync client) cannot be told from the command's own work, so it counts as the run's. A file that both you and that command write is listed as yours. Saves made in Bismuth are always told apart, and so are what you write with a `bismuth` command and a chat's edits: a file a chat writes is the chat's, and while a chat runs a shell command, nothing changed then counts as the run's. When two runs have shell commands open at once, a file changed then is listed in both. A cron or process file that the daemon [puts back](crons-and-processes.md#what-a-cron-session-cannot-change) while the run goes on is not listed. `redo` restores anything a put back took with it.

Records are deleted with the activity log after 30 days, or kept for good with [`daemon.keepLogs`](storage.md#keep-every-log-with-daemonkeeplogs).

## How it works

### Recording

`beginRun` in `daemon/src/daemon/runHooks.ts` starts a recorder (`core/src/daemonRuns/recorder.ts`) for each cron, page and button run. Claude sessions report tool calls through the `PreToolUse` and `PostToolUse` hooks, subagents included; Codex sessions through the items of `codex exec --json`. The recorder takes a git tree of the vault and of the memory repository at the run's start, before and after each tool call that can write, and at its end. A throwaway index makes the trees (`openTreeSnapshots` in `core/src/backup.ts`), so nothing is committed or staged.

A change between two trees is the run's only when a tool call was open, that call could touch the path, and the path was not written for the person at that moment. `Write` and `Edit` name their one file; a shell command or an MCP tool can touch anything. Everything else goes to `others`.

Core and the daemon are two processes, so the app's writes travel through files: while a marker of a run exists, in `.daemon/state/recording/` or in the vault's folder under `~/.bismuth/user-writes/`, each process that writes for the person notes each write and its time range in a file of its own, `.daemon/state/user-writes-<pid>-<id>.jsonl` (`beginUserWrite` in `userWrites.ts`), so that two of them never replace each other's lines. Each note also goes to the shared `user-writes.jsonl`, which a daemon of an earlier version reads, and to the folder under `~/.bismuth/user-writes/`, which is there while a run is recorded. The recorder reads them all, the two places apart, so a save that either tells of is yours. A process adds to `.daemon/state` where the run's marker is, or where the daemon [may write](../vault/visibility-enforcement.md). When one cannot be read or written, holds a line that is cut off, or is shorter or gone since the last look, or when a marker is not the one the run began with, it takes every change for the person's, and leaves it in place when the run is put back. A route that writes vault files for the person goes through `mutatingHandler` or `ownerWrite` (`core/src/routes/ownerWrite.ts`), which take that note. A command of the person's notes each path as it is about to write it (`noteOwnWrites` in `cli/src/ownWrites.ts`, told by `tellWrite` in `core/src/outsideWrite.ts`), until the command ends. The note of a process that was killed ends when a reader first finds it gone. A command that an agent runs notes nothing, and neither does `serve`, whose routes do it. The note of a command also says what the command was started by, and the recorder passes over one that a session of the daemon [started](crons-and-processes.md#whose-change-it-was), so what a script of a run writes with `bismuth` is the run's. The same holds for what such a command has a window of the app write (`bismuth app`), and for what is asked of a server that the script started with `bismuth serve`, but for a calendar sync, which is always yours ([how it is told](crons-and-processes.md#whose-change-it-was)).

What the guard of a cron [puts back](crons-and-processes.md#whose-change-it-was) in the middle of a run is noted as such (`notePutBack`). Where a change leads back over the edits recorded so far, the recorder takes those edits off the record (`dropEdits`).

Recording never fails a run. Each git call of a snapshot has a time limit, and after two failed snapshots in a row the area is dropped for that run and the record says `unrecorded: "failed"`. An area whose [`.git` is refused](../overview/storage.md#when-is-a-folders-git-refused), or a memory folder that leads outside the vault, is not recorded, and a run in that vault says the same. A file whose filter is [not run](../overview/storage.md#which-programs-run-during-a-snapshot) is recorded, and putting it back leaves it as unreadable. A daemon killed in the middle of a run leaves a usable record, because it is rewritten after every change; the next boot adds the run's closing line to the log (`closeInterruptedRuns`).

The recorder also hands the notes a run changed to `markRunChanges` (`core/src/aiLines/runLines.ts`), which goes on after the run has ended and marks the [lines ai wrote](../editor/ai-lines.md).

### Records

A record is `.daemon/logs/runs/<id>.json` (`RunRecord` in `types.ts`): the run's kind and name, its `files` and `others`, each with the git blob before and after every edit, and `undone` after a put back. One ref per run, `refs/bismuth/run-<id>`, keeps those blobs from `git gc`. `<id>.done` beside the record is there only while a put back or a redo is unfinished: one line per file it has finished. `pruneRuns` drops all three.

### Putting back

`undoRun` in `undo.ts` reverses a file's edits newest first. A file still at the run's result becomes what it was before; one that differs is merged three ways, and a conflict leaves the whole file. The bytes being replaced are stored as blobs and the plan is written to `undone` before the first file changes, so a put back that is cut short is finished by running it again. Each file is noted in `<id>.done` once it is written, both ends of a move together, and the next try passes over it; a line that is cut off, or of an older put back, counts for nothing, and the file is then checked as any other. A file's ink and companion note travel with it when it is renamed back and are never replaced. `redoRun` is the same reversal over `undone.files`.

Source: `core/src/daemonRuns/{types,recorder,userWrites,store,view,undo,writePaths,hiddenFiles}.ts`, `core/src/{backup,commandWriter,connectionWriter}.ts`, `core/src/routes/{daemon,ownerWrite}.ts`, `daemon/src/daemon/{runHooks,commandOrigin}.ts`, `daemon/src/lib/activityLog.ts`, `cli/src/commands/daemon.ts`, `cli/src/ownWrites.ts`, `app/src/daemon/{RunChanges,DaemonLogRow,runChangesText,daemonRunStore}.ts*`, `app/src/ui/DiffView.tsx`
