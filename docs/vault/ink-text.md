# Search and ask about your handwriting

Bismuth reads the ink you draw on a note, a drawing, a PDF or an image into text, so search, chat and the daemon find what you wrote by hand. The ink itself stays as you drew it, and no text is written into your files.

```bash
bismuth ink "sketches/floor plan.draw"
```

```text
page 2
desks by the window, offsite room upstairs
```

Pages that are scans or photos of handwriting are read by [transcription](transcription.md) instead: this page is about ink drawn in Bismuth.

## Find a handwritten word

Open the switcher and type the word. A match in handwriting shows a pen where a typed match shows its line number, and `p.2` when it is on a page of a drawing or a PDF. Pick it and the drawing or the PDF opens at that page, or the note opens at the line the ink is drawn on.

`bismuth search` finds the same words. With [`embeddings.enabled`](semantic-search.md) on, handwriting is also found by meaning. A page of a drawing is a hit of kind `drawing`, and ink on a PDF page or an image counts as part of that page or image.

## Ask about your handwriting

A chat, the daemon and [`bismuth ask`](summary-layers.md#ask-a-question-across-notes) get the handwriting of the files a question leads them to. An agent reads the ink of one file with `bismuth ink <file>`.

## When is ink read?

With the app open on a Mac, ink is read in the background a few seconds after you stop drawing, and once for the whole vault when it opens. Each drawing is read once and again when its strokes change. The background reading uses only the text recognition built into macOS, so nothing leaves the computer.

Set `transcription.auto` to `false` in `.settings` to turn the background reading off. Text read earlier stays searchable. Set it back to `true` and the ink drawn meanwhile is read.

On a computer without that recognition, ink is read only when you run `bismuth ink`.

## Read one file on demand

`bismuth ink <file>` prints the text by page, or by line for a note. It takes the note, the drawing, the PDF or image, or its `.draw` file.

| Flag | Effect |
|---|---|
| `--engine on-device` | Reads all of the file's ink again with the recognition built into macOS |
| `--engine ai` | Reads it all again with the ai backend that `transcription.provider` names; a picture of the strokes is sent to it |
| `--engine auto` | Reads it all again on-device first, then with ai where the first reading is empty or unsure |
| `--json` | Prints `[{page, line, text, engine, confidence}]`, each entry with a page or a line |

With no `--engine`, ink that has a text prints it, and the rest is read by the [`transcription.engine`](transcription.md#settings) setting. When that is `auto` or `ai`, ink the first reading got as nothing or was unsure of is sent to ai. Under `marker`, which reads printed pages, ink is read on-device only.

If on-device recognition misreads your hand, run `--engine ai` once on the file: that text replaces the first one in search too, until the strokes change.

## What can agents not see?

The text of hidden ink is as hidden as the file. When a PDF or image, its companion note or its `.draw` file is hidden from an agent, its handwriting appears in no hit, count or answer for that agent, and `bismuth ink` refuses the file. Ink of a file hidden from ai chat is never sent to an ai. [Visibility controls](visibility.md) explains the levels.

## Failure modes

- If a word is not found, run `bismuth ink <file>`: the text it prints is what search has. `(nothing readable)` means the strokes were not taken for words, as with a sketch.
- On-device, ink is read in the languages macOS is set to, in System Settings, General, Language & Region. Another language is tried only where those read nothing, and kept only when the recognition is sure of it. Add the language there if its words are misread.
- Highlighter strokes are not read, and neither is ink on an epub.
- If ai cannot read ink that on-device recognition was unsure of, the first text is kept and the reason is printed on stderr.
- In an agent's sandboxed shell the stored text and the engines are out of reach. The command says so; run it through the `bismuth_cli` tool.

## How it works

`core/src/inkText.ts` keeps the text in `~/.bismuth/cache/ink-text/`, one JSON Lines file per vault, keyed by a hash of the pen strokes. A moved or copied drawing therefore keeps its text, and changed strokes have none until they are read. The text of ink that is in no file is kept for 30 days, so a file restored from the trash has its text back. The pictures handed to an engine wait beside it, in a folder for each vault, while it reads them. All of it is closed to every agent's shell (`machineDenyPaths` in `core/src/visibility.ts`).

`core/src/inkRead.ts` reads ink. `syncInkText` is the background pass, called at boot and by `core/src/server/invalidation.ts` on file changes; `readInk` serves the command. `core/src/drawing/inkRaster.ts` draws the pen strokes black on white and cuts tall ink into bands, and `readInkPicture` in `core/src/transcribe.ts` hands each picture to the engine that reads scans. On-device, `recognizeInk` in `app/src-tauri/vision/main.swift` picks the language.

The text joins the keyword index in `core/src/search.ts` and the vector index in `core/src/vaultEmbed.ts`. A note is indexed with each drawing's strokes swapped for their text, line for line (`noteWithInk`), so line numbers hold. A note stores writing that crosses several paragraphs as one piece per paragraph; `joinInkPieces` in `core/src/drawing/inkPieces.ts` puts the pieces back together where strokes were cut, except along a line drawn down the margin, so the writing is read whole and its text stands at the first piece. A snippet from ink carries `ink` and, outside a note, `page`. `filterDocuments` in `core/src/visibilityFilter.ts` drops a found document when the file, its companion or its ink file is denied.

In the app, `app/src/searchPlace.ts` turns a snippet into a place and `app/src/pendingPage.ts` hands the page to the pane: `app/src/drawing/DrawingPage.tsx` for a drawing, `app/src/PreviewView.tsx` for a PDF. In a note, `placeBesideInk` in `app/src/editor/ink/inkBlocks.ts` finds the place in the text the ink is drawn beside.

Source: `core/src/inkText.ts`, `core/src/inkRead.ts`, `core/src/drawing/inkPages.ts`, `core/src/drawing/inkPieces.ts`, `core/src/drawing/inkRaster.ts`, `core/src/transcribe.ts`, `core/src/search.ts`, `core/src/vaultEmbed.ts`, `core/src/visibilityFilter.ts`, `cli/src/commands/ink.ts`, `app/src/searchPlace.ts`, `app/src/pendingPage.ts`, `app/src/editor/ink/inkBlocks.ts`
