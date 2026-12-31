# Old copies of hidden notes

A note you hide can have old copies: earlier versions in the vault's history, in what the doctor saved before a repair, and in lines of the error log that name or quote it. When you hide a note or folder that has some, Bismuth asks whether to keep or delete them.

```bash
bismuth old-copies                              # what there is, for each hidden note and folder
bismuth old-copies "Letter to Anna.md" --keep
bismuth old-copies "Letter to Anna.md" --delete
```

## What happens when a note is hidden?

A dialog lists where the old copies are, how many, and from when:

| Place | What is in it |
|---|---|
| vault history | the versions of the note in the vault's [snapshots](../overview/storage.md) |
| repair backups | the note as it was before a [doctor repair](../overview/doctor.md#restore-what-a-destructive-repair-removed) |
| error log | lines of `bismuth errors` that name or quote the note |

- `keep` leaves them where they are. Closing the dialog keeps them too.
- `delete` takes them out for good. The note itself stays, and so does every copy of every other note.

Each note is asked about once. A folder you hide is one question for all that is in it, and so are several notes hidden at the same moment. It does not matter how the note was hidden: from its menu, by typing `visibility: hidden`, by an agent, or while Bismuth was closed. A question you have not answered comes back at the next start. A `chat-only` note is not asked about.

## Who can read a copy that is kept?

You can, as before: `git log`, `git show` and [putting a run back](../daemon/run-changes.md) work on every version. The shell of an agent cannot, in this vault or in another one, whether you answered or not. An agent of another vault still reads the rest of the history, the other backups and the other lines of the log.

A repair backup is one archive of several files. One that holds a hidden note is closed as a whole.

An old copy is closed from the moment Bismuth has seen that the note is hidden, and each later snapshot puts the note's text in the closed place at once. A vault that you have not opened is looked at while another one is open. After you delete a hidden note, or show it again, its earlier versions stay closed: they may say what you took out before you showed it.

A git pack that you marked to be kept (a `.keep` file) is left as it is, so what it holds is not closed.

## What does a delete change?

A delete in the vault history makes the snapshots anew without the note, from the first one that has it. Each keeps its time, its message and everything else in it, and has another id. Bismuth's own checkpoints follow. A daemon run that changed the note cannot be put back for that note.

A delete takes only what is that note's alone. One name can be of several notes in turn, such as `Untitled.md`, so Bismuth follows each note through its renames and not the name. What it cannot tell stays, closed, and is not counted:

- a version that another note also has, word for word;
- versions from before a snapshot in which no more than half of the text was kept, headings aside, or in which another file was as near to the old text;
- versions under an earlier name, when the text was also changed between the two snapshots around the rename;
- versions of a deleted note, in a hidden folder too, since it may be a note that is elsewhere now;
- a text that is in no snapshot, such as one a daemon run saw or a repair backup has.

One case is not told apart: a note deleted and another one of the same name made from the same text between two snapshots, where more than half of the text is the same. Bismuth takes the second for a new version of the first.

In a hidden folder, a note that you show with `visibility: all` keeps its versions, and so does one that was moved out.

The history stays as it is where it is your own git repository: one with a remote, a second worktree, a tag with a message, a branch or a merge, or commits under your own name. The dialog says so, and the copies there are kept and closed. Bismuth never rewrites it.

In the repair backups the note is taken out of the archive and the rest of the archive stays. An archive where another file is a hard link to the note stays whole and closed. The commits after it have other ids, so find an archive by its file name.

Copies elsewhere are not looked at: a clone, Time Machine, a sync service, or a repository around the vault.

A clone made by path borrows the closed copies from the vault, so a delete leaves it without them and moving the vault does too. To make one that stands alone, use `git clone --no-local <vault>`.

## How it works

`followVault` (`core/src/oldCopies/follow.ts`) looks at the vault at the start, after a change that may hide something, and after each snapshot. It asks every minute whether another vault of this computer has a new snapshot, and less often whether it hides other notes. `nextState` (`state.ts`) compares what is hidden with the last look and makes the questions, which are kept in `~/.bismuth/old-copies`. The window hears of one by an `asks` event, which no agent's stream carries, and reads `GET /old-copies`.

`followLines` (`lines.ts`) tells which note each version is of: from the newest commit back, through renames, with a line that ends where the name was another note's. From each version to the one before it the texts are compared, and so are the other files of that snapshot (`isSettled`).

Keeping changes no commit. `closeObjects` (`gitObjects.ts`) moves the git objects with the text of hidden notes into two folders of the git folder, which git reads through `objects/info/alternates`:

| Folder | Holds | In a sandbox |
|---|---|---|
| `bismuth-old` | old versions | closed as a folder |
| `bismuth-now` | the version in the index | closed as a folder, with an empty file for each object, because `git commit` asks whether it is there |

`shutPlacesOfOthers` (`core/src/visibility.ts`) names both. `git gc` leaves them alone. `storeBeforeSnapshot` (`after.ts`) writes the hidden notes there before `git add` runs, and git writes no object twice. One process at a time works in a git folder (`withGitLock`); its lock, the list of what a delete is about to take and the other files of a delete are in `~/.bismuth/old-copies/git`, where no agent writes.

An object that is closed is opened again only when a visible file on the disk has the same text. What a commit, the index or a name says is no reason, since an agent can write those. For the same reason objects are taken from this repository alone, never from one that `alternates` names (`copyInto`), and nothing is written in a git folder that leads out of the vault (`assertInside`).

Deleting is `rewrite` (`rewrite.ts`): `git fast-export` without file contents, the note's lines taken out, `git fast-import`, a check that every snapshot differs by that note only and has its time, its message and its place in the order, and one transaction that moves all refs. The versions go last, and only what nothing names. The snapshots as they were have no text of the note any more, and `git gc` takes them in time. A stop at any point leaves the old history or the new one, and the next look finishes the rest.

Source: `core/src/oldCopies/`, `core/src/routes/oldCopies.ts`, `app/src/oldCopies/`, `cli/src/commands/oldCopies.ts`
