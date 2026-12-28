# Broken and lonely notes

The broken and lonely notes base lists every link in the vault that leads nowhere and every note that no link reaches, with a suggested fix for each to accept or refuse. Run the command `broken and lonely notes` from the command palette to open it; the first run makes the base at the vault root.

```json
{"type":"base","view":"table","source":"links where !ignored","order":["file.name","note.link","note.fix","note.reason"],"groupBy":{"property":"note.problem","direction":"ASC"},"columns":["broken link","lonely note"]}
```

That line is the whole of `broken and lonely notes.base.jsonl`. It is an ordinary base, so rename it, move it, filter it or give it another layout.

## What counts as a problem?

A row of the base is one problem, of one of two kinds:

| `problem` | Meaning |
|---|---|
| `broken link` | A `[[link]]` or `![[embed]]` in a note that matches no note, file, base or folder. A note that names the same missing target several times gives one row. |
| `lonely note` | A note that no other note links to and that has no link leading anywhere. |

A link resolves here by the rule a click uses ([how a link finds its note](./wikilinks-tags.md#how-does-a-link-find-its-note)). Links inside code and template placeholders such as `[[{{title}}]]` are skipped. Base files and the companion notes of images, PDFs and epubs are never listed as lonely. A note whose only links are broken appears under both kinds.

## Which fixes can be suggested?

A suggestion is one of these fixes, shown in the `fix` column with its `reason` beside it:

| `fix` reads | Accepting it |
|---|---|
| `link to <note>` | Points every copy of the broken link in that note at `<note>`. The words you read stay the same. |
| `make the note <name>` | Creates the missing note, empty. |
| `turn into plain text` | Keeps the words and drops the brackets. |
| `relate to <note>` | Adds `<note>` to the lonely note's `related` property. |
| `leave as it is` | Nothing to accept. `ignore` takes the row off the list. |

A move or rename in the app or with `bismuth move` [takes the links along](./wikilinks-tags.md#what-happens-to-links-when-a-note-moves-or-is-renamed), so a link breaks when a note moves some other way, such as in Finder. A broken link whose note only moved to another folder gets its fix at once, with no ai. Every other fix comes from the ai set by `chat.provider`: press `suggest fixes` in the base's toolbar, or let the [daemon](../daemon/crons-and-processes.md#skip-runs-when-nothing-changed) ask while the vault has a `links` base. The button shows only when an ai agent is installed and a listed problem has no fix.

## Accept, refuse or undo a fix

Each row's buttons act on that one problem:

- `accept` applies the fix. The message that follows has an `undo`, which puts the note back byte for byte.
- `refuse` or `ignore` takes the row off the list and leaves the note alone. The refusal is remembered, so the problem is never suggested again.
- `restore` brings an ignored row back. To see ignored rows, change the base's source to `links`.

A fix is checked before anything is written. The note is left alone, with a message, when it changed while the fix was prepared, when the result would still hold the problem, when another property would change, or when the file is not plain UTF-8 text. `undo` is refused once the note has been edited after the fix, so the edit is kept.

## Use it from the command line

The `bismuth links` commands do everything the base does:

```bash
bismuth links list
bismuth links suggest --limit 20
bismuth links accept <id>
bismuth links ignore <id>
```

`links list` prints each problem with its id. Every flag is in the [CLI reference](../cli/reference.md).

## What does the ai see?

A suggestion request holds the note's path, the line around the link (or the opening of a lonely note) and a numbered list of notes it may point at. A note hidden from chat or from the daemon by [visibility](./visibility.md) is never sent to the ai, never named as a fix and never gets an ai suggestion. You still see its row, and Bismuth offers its own fix there when the link only points at an old folder. A saved reason that names a hidden note is not shown. The ai picks a number from the list, so it cannot point a link at a note that does not exist.

## What can go wrong?

| Symptom | Cause |
|---|---|
| A row stays at `no fix yet`. | The ai found no fix for it, or the note is hidden from ai. Fix the note by hand, or `ignore` the row. |
| No `suggest fixes` button. | Every listed problem has a fix or is hidden from ai, or no ai agent is installed. |
| `the note changed since, so it was left alone` | The note was edited after the fix, so `undo` would have lost the edit. |
| A row cannot be dragged, renamed or edited. | A row is a problem, not a note. Only its buttons write. |

## How it works

`findLinkProblems` (`core/src/linkFix/problems.ts`) is pure: it takes the notes' text and the vault's file list and returns the problems. A problem's id is a hash of the note's path and the link's target. `buildLinkRows` (`rows.ts`) turns problems into rows of the [`links` source](../bases/sources.md), and sets `Row.linkFix`, which marks a row as a problem: no view writes to such a row as if it were the note it names.

`acceptLinkFix` and `undoLinkFix` (`service.ts`) own every write to a note. They decode the note strictly as UTF-8, compute the new text with `rewrite.ts`, run the problem finder on the result, compare the properties, read the note once more and write it atomically. `suggestFor` (`suggestService.ts`) picks the problems to ask about and `suggestLinkFixes` (`suggest.ts`) runs the turns. Neither `service.ts` nor `rows.ts` may import them, because they run in the in-process (mobile) backend, which has no agents.

Suggestions and refusals live in `.daemon/link-fixes.jsonl`, one line per problem. Each rewrite holds a lock shared by every process on the machine, since the app's server and the CLI both write it. Any read failure other than a missing file stops the write. Deleting the file brings every refused row back.

After an incremental cron's check, the daemon runs `bismuth links suggest --if-shown --fast --limit 20` (`daemon/src/daemon/linkFixRefresh.ts`), which is one ai turn in most runs and does nothing unless a `links` base shows a problem that was never tried.

Source: `core/src/linkFix/problems.ts`, `core/src/linkFix/rows.ts`, `core/src/linkFix/rewrite.ts`, `core/src/linkFix/service.ts`, `core/src/linkFix/store.ts`, `core/src/linkFix/suggest.ts`, `core/src/linkFix/suggestService.ts`, `core/src/linkFix/linksBaseConfig.ts`, `core/src/routes/links.ts`, `cli/src/commands/links.ts`, `daemon/src/daemon/linkFixRefresh.ts`, `app/src/bases/LinkFixCell.tsx`, `app/src/bases/SuggestFixes.tsx`, `app/src/bases/linkFixActions.ts`
