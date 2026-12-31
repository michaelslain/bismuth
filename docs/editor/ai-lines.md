# Lines ai wrote

A thin iridescent line runs under every line of a note that ai wrote, so you see at a glance which lines are yours. It covers what the [daemon](../daemon/overview.md), a [chat](../chat/overview.md), Claude Code in a [terminal](../terminal/overview.md) tab and an agent that runs `bismuth` commands write into a note.

```yaml
editor:
  aiLines: false # hide the lines; true is the default
```

The note's file holds nothing of this: no marker, no property. Another app that opens the note sees plain markdown.

## Which lines are underlined?

A line is ai's when it wrote more than half of the letters and digits in it. Bullets, checkboxes, a task's `[done …]` and other fields, and the address behind a link do not count, so ai can tick your task and the line stays yours. The rest of the note is yours, and so is everything written before Bismuth started to keep this.

- A note that ai wrote whole has one underline, under its title. A note that shows no title of its own has it under its first line.
- A table has it under each row that ai wrote.
- A part drawn as one block, such as a callout or a diagram, has one line under it when at least half of its lines are ai's. Click into it to see which.
- A line that is moved, or cut and pasted within the note, keeps its author. So does one that an undo brings back.
- A note that a daemon run, a chat or an agent in a terminal copied, moved or renamed is not ai's, nor is the new name in the links to it. Text that a command such as `git pull` brought in is not either.
- A line of yours that ai changed a little stays yours.
- Frontmatter is never underlined.

Hiding the lines with `aiLines: false` does not forget them: turn it on again and they are back.

## Take an underline away

Rewrite the line, and it is yours once half of it is. To clear it as it stands, right-click:

- `Clear ai mark` clears the line you clicked, or `Clear ai marks here` every one in the selection or the block.
- `Clear ai marks in note` clears the whole note.

An undo does not bring a cleared mark back. Clearing changes no word of the note.

## Read the marks from a command

`bismuth note ai-lines <note>` prints each line that ai wrote, with who wrote it and when:

```bash
bismuth note ai-lines "Reading Group"
```

```json
{"path":"Reading Group.md","lines":[{"line":4,"by":"daemon","name":"weekly tidy","at":"2026-12-29T08:00:00.000Z"}]}
```

`by` is `daemon` for a run of a cron, a page or a button, `chat` for a chat, and `ai` for an agent in a terminal or one that ran a command. `--clear` takes the marks away, all of them or with `--line <n>` one; it is refused to an agent. Every flag is in the [CLI reference](../cli/reference.md#note).

## What is not marked?

- What an agent in a [terminal](../terminal/overview.md) tab writes with a shell command of its own, such as `sed` or `echo`, and what an agent other than Claude Code writes there with its file tools. A `bismuth` command that either runs is marked.
- What a daemon run writes with its own file tools in a vault where [runs are not recorded](../daemon/run-changes.md).
- What a chat's shell command writes in a note that Bismuth has not read since you last saved it, or in more than a few dozen notes at once.
- A chat's edit that put in words the note had already, when you saved the note meanwhile: which of the two is ai's is not known.
- Lines in files that are not notes: bases, sheets, drawings, and the files of `.daemon/`.

When another app changes a note, the lines it left alone keep their marks and the rest is yours.

## How it works

Core keeps one ledger per note in `.daemon/state/ai-lines/<hash of the note's path>.json`. It holds a fingerprint of each line, which characters of it are ai's, and who wrote them, and never the words. A short line can be guessed from its fingerprint, so the folder is closed to agents in a vault that [hides a note](../vault/visibility.md), as all of `.daemon/state` is. The files stay on this machine: they are out of the file tree and out of the vault's backup.

`core/src/aiLines/spans.ts` is the pure part. `advance` takes a note before and after a write, matches the lines that are in both, then the words of the lines that are close to each other, and gives what is left to the writer. `aiLinesOf` reads a ledger against the text as it is now, so a line it does not know is the person's. It remembers for an hour the lines of ai's that were taken out, for one that is pasted or undone back.

`store.ts` keeps the ledgers. `writeNote` in `core/src/files.ts` and `createNewNote` call `noteWrote` with the text before and after. `aiWriter` says who writes: a process that works for an agent, or a request to the server on an agent's channel (`writingAs`). A daemon run, a chat and an agent in a terminal use file tools of their own, so they tell it afterwards: `runLines.ts` from the [run's snapshots](../daemon/run-changes.md#recording), once the run's record is written, into the folder where the ledgers were as the run began (`markingAt`), and `chatLines.ts` from the chat's tool calls that worked. For Claude Code in a terminal tab, the relay plugin's `PostToolUse` hook sends each `Write` and `Edit` that worked to `POST /relay/tool-write`, with the file's text before, and `markToolWrite` in `chatLines.ts` marks what is different; where the text before is not known, nothing is marked. `othersText.ts` tells a copy of another note, and a command that only brings in text. `moveLedgers` follows a renamed note or folder, and `noteLinksFollowed` the links that a rename changes in other notes. A ledger that cannot be written is logged and never fails a save, a move or a run.

`app/src/editor/aiLines.ts` draws the lines. It asks for the ledger when a note opens and when the server says it changed, turns it into character ranges and carries those through what you type (`aiLineMarks.ts`), so a line stops being underlined as you rewrite it and not only at the next save. The same plugin runs in the editor of each side by side column, with its lines counted from the start of the note. A table and any other block widget get a `data-ai-part` mark on their element.

Source: `core/src/aiLines/{spans,store,place,runLines,chatLines,othersText}.ts`, `core/src/routes/{aiLines,relay}.ts`, `relay/bin/tool-write-hook.ts`, `core/src/daemonRuns/recorder.ts`, `core/src/chat/chatToolWrites.ts`, `app/src/editor/{aiLines,aiLineMarks,contextMenu,tableWidget}.ts`, `app/src/NoteTitle.tsx`, `cli/src/commands/note.ts`
