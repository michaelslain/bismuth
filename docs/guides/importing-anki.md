# Importing an Anki deck

The Anki import turns an Anki package (`.apkg` or `.colpkg`) into flashcard bases in your vault, with every card's schedule and review history. In the app, press the sidebar's `[+]` and choose **Import from Anki…**; in a terminal, run `bismuth import anki <file>`. Reviews of the imported cards run on FSRS, from Anki's own memory estimates; see [Flashcards and spaced repetition](../flashcards/srs.md#how-are-reviews-scheduled).

```bash
bismuth import anki ~/Downloads/Spanish.apkg --dry-run --pretty
bismuth import anki ~/Downloads/Spanish.apkg --pretty
```

## Export the deck from Anki

1. In Anki, open the deck's menu and choose **Export**, or **File > Export** for everything.
2. Pick **Anki Deck Package (.apkg)** for one deck, or **Anki Collection Package (.colpkg)** for the whole collection. Both the current format and the one for older Anki versions work.
3. Turn on **Include scheduling information** and **Include media**. Without the first, every card arrives as new.

## Import the deck in the app

1. Press the sidebar's `[+]` and choose **Import from Anki…**. The command palette and the File menu have it too, and dropping the file on the sidebar's file list opens the same dialog, set to the folder you dropped it on (`Anki` when that is no folder).
2. Press `[browse]` and pick the file you exported.
3. Read what the dialog lists: each deck with its card count, the past reviews and media that come along, and anything that does not. Nothing is written yet.
4. Change **into folder** if you want another folder than `Anki`, then press `[import … cards]`. The first deck opens.
5. Review the deck. Every card is scheduled with FSRS from the schedule it arrived with.

The dialog needs the desktop app or the browser build. In the browser build a file above 100 MB cannot be browsed or dropped; type its full path instead.

## Import the deck from a terminal

1. Run the command with `--dry-run`. It writes nothing and prints what the import would do.
2. Read the result: `cards` and `reviews` against Anki's own numbers, `skipped`, and `media.missing`.
3. Run it again without `--dry-run`. Decks land in the `Anki` folder; `--into <folder>` picks another.
4. Open a deck in the app. Cards that are due in Anki are due here.
5. Review the deck. Every card is scheduled with FSRS from the schedule it arrived with.

```json
{
  "into": "Anki",
  "decks": [{ "path": "Anki/Spanish/Verbs.base.jsonl", "cards": 5, "due": 1 }],
  "cards": 5,
  "reviews": 14,
  "media": { "copied": 2, "reused": 0, "missing": [] },
  "skipped": {}
}
```

## What each part becomes

| In Anki | In Bismuth |
|---|---|
| A deck, `Spanish::Verbs` | A flashcards base, `Anki/Spanish/Verbs.base.jsonl` |
| A card | A row with `front` and `back` as markdown. A note with two templates gives two rows |
| A cloze card | One row per cloze number: `[...]` (or the hint in brackets) on the front, the answer in bold on the back |
| Due date, interval, ease | `due`, `interval`, `ease` |
| FSRS memory state | `dueStability`, `dueDifficulty`. A card without one gets them by replaying its reviews |
| Review history | `dueReviews`, one `date:grade` per review |
| A new card | A row with no schedule, due at once |
| A suspended card | A row in `<deck> (suspended).base.jsonl`, so it does not come up in the deck |
| Tags | A `tags` list on the row |
| Images and sounds | Files in the vault's attachments folder, embedded in the card. A sound plays from the card's play button |
| `\( \)`, `\[ \]` and `[latex]` math | `$…$` and `$$…$$` |

Card styling (the note type's CSS and scripts), deck options and daily limits do not carry over. Image occlusion cards are skipped and counted in `skipped`.

## Failure modes

- If a base the import would write exists with different content, the import stops before writing anything and names it. Choose another folder (`--into <folder>` in a terminal). This includes importing the same deck a second time after reviewing it here.
- If the import stops half way, for example because the disk is full, it removes the files it wrote and says why.
- If the import is interrupted, run the same import again. Files it finished count as done, and nothing is duplicated.
- If a deck has many cards you have never studied, all of them are due on the first day: Bismuth has no daily limit on new cards.
- If files are listed as not in the package (`media.missing`), the package holds no copy of them or the copy is damaged; the card shows the file's name. Export again with **Include media** on.
- If every card arrives as new, the package was exported without scheduling information.
- If an agent runs the import, it is refused when the target folder, the attachments folder or the package itself is hidden from agents; see [visibility](../vault/visibility.md).

## Verify

```bash
bismuth base validate "Anki/Spanish/Verbs.base.jsonl"
bismuth base read "Anki/Spanish/Verbs.base.jsonl" --pretty
```

The first prints no problems. The second prints each card's row, with its `due` matching the date Anki shows in its card browser.

## How it works

`core/src/ankiImport/` reads, converts and writes: `package.ts` reads the zip, the collection (the older schema with JSON note types, or the current one compressed with zstd and protobuf) and the media list; `render.ts` fills Anki's templates; `htmlToMarkdown.ts` turns the result into markdown; `convert.ts` groups rows into bases. `run.ts` chooses names, checks every target and writes media before bases, each file by temporary name and rename, and removes what it wrote if a write fails.

The app's dialog calls `POST /import/anki` twice: once with `dryRun` for the list, once to import. `core/src/ankiImportRunner.ts` runs each call in its own worker, so a large collection does not hold up the rest of the app.

Deck and media names come from a stranger's file, so `cleanName` reduces each to one safe path level. Anki counts due days from the collection's creation date, and a review after midnight but before the collection's rollover hour belongs to the day before. Reviews done in a filtered deck count only when they rescheduled the card.

Source: `core/src/ankiImport/package.ts`, `core/src/ankiImport/render.ts`, `core/src/ankiImport/htmlToMarkdown.ts`, `core/src/ankiImport/convert.ts`, `core/src/ankiImport/run.ts`, `core/src/ankiImportRunner.ts`, `core/src/routes/ankiImport.ts`, `app/src/AnkiImportModal.tsx`
