# Merge a newer version of a PDF

A merge brings a newer copy of a PDF into the one in your vault. Every page takes the newer copy's picture, new pages are added where the newer copy has them, and each page you already had keeps your highlights, ink and bookmarks. A page with nothing new written on it keeps its transcript too. Use it when a notebook you scan grows and the scanner exports the whole notebook again, or when lecture slides you annotated come out again with more pages.

```bash
bismuth pdf merge "self/notebook.pdf" "incoming/notebook v2.pdf" --vault ~/vault
```

```json
{"method":"algorithm","of":"3f9c…","steps":[{"kind":"keep","page":0,"from":0},{"kind":"keep","page":1,"from":1},{"kind":"update","page":2,"from":2},{"kind":"add","from":3}],"pages":4,"kept":2,"updated":1,"added":1,"only":0}
```

Without `--write` the command prints the plan and changes nothing. With `--write` it writes the plan into `self/notebook.pdf`. In a terminal it shows `comparing pages 37%` on its error stream while it compares, or `ai is matching pages`; piped, it prints only the JSON.

`--method ai` has an agent backend match the pages instead of the algorithm, for this merge. [Choose what matches the pages](#choose-what-matches-the-pages) says when that helps and how to make it the default.

## Choose what matches the pages

Two methods can tell which old page each newer page is. The `pdfMerge.method` setting names the default, and a PDF can have its own.

| Method | How it matches | Pages moved or left out of the newer copy | Where it runs |
|---|---|---|---|
| `algorithm` (default) | looks for each old page's writing on the newer pages | matches them | on this machine |
| `ai` | an agent backend looks at both versions side by side | matches them | the page images go to the backend |

```yaml
pdfMerge:
  method: ai
```

Use `ai` when the same notes were written out again by hand, or when many pages look almost the same, such as slides that build up one line at a time. To give one PDF its own method, open it, press the sliders button (`display`) in its toolbar and pick `algorithm` or `ai` in the `merge by` row. The pick is remembered for that PDF alone, and `bismuth pdf merge` follows it too. `--method` picks one for a single run of the command.

`pdfMerge.provider` picks the backend and `pdfMerge.model` its model; by default `ai` uses the backend chat uses, and your [local model](../chat/local-models.md#how-do-the-ai-features-fit-a-local-model) when `localModel` is on, which must read images. The [settings reference](../settings/reference.md#pdfmerge) lists the keys. A PDF hidden from ai, or whose companion note is, is refused by `ai` and merged by `algorithm`.

## Merge from the page sorter

In the app, open the PDF on its own, switch to the book reader, and open the page sorter (`edit pages`). Then:

1. Press `merge a new version` and pick the newer PDF. While the pages are compared, the head reads `comparing pages with notebook v2.pdf // 37% // about 15 s left` beside moving dots, and every control but `cancel` waits. With `ai` the head reads `ai is matching pages with notebook v2.pdf // 24 s`, counting how long it has taken. `cancel` stops the comparison and closes the sorter with nothing changed. The comparison goes on when you open another page: the [running list](../overview/status-messages.md#what-is-running) in the status bar shows it, and coming back to the PDF opens the sorter where it was, with the pages you moved, added or removed since the merge was laid out. Closing the PDF's last tab ends it. When the comparison ends, the sorter lays out the merged pages. Nothing is written yet.
2. Read the head line, such as `merging notebook v2.pdf // 1 updated // 2 new`, and the captions under the pages: `6 // updated` marks a page that replaces the old one, and `7 // new` marks a page added from the newer copy.
3. To match the pages with the other method instead, press `cancel`, change `merge by` in the display panel and merge again.
4. Drag, remove or add pages as in any sorter. If the merge is wrong, press `undo merge`: the pages return to how they were before it, and the sorter stays open.
5. Press `save` to write the merge, or `cancel` to leave the PDF as it was.

One merge of a PDF is open at a time: a second pane on the same PDF cannot start another until the first is saved or cancelled.

`merge a new version` is disabled while the sorter holds changes that are not saved yet. Save or cancel them first. While a merge is laid out, `undo merge` takes its place.

## What happens to each page

Each page of the merged PDF is one of four kinds.

| Kind | Which page | Highlights, ink, bookmarks | Transcript |
|---|---|---|---|
| kept (`keep`) | the newer copy's picture of a page you had, with nothing new written on it | move over from the old page | stays |
| updated (`update`) | the newer copy's picture of a page you had, written on since | move over from the old page | dropped, so the page is read again |
| new (`add`) | a page only the newer copy has, where the newer copy has it | none | none |
| only here (`only`) | a page only the vault's copy has, after the page it followed | stay | stays |

A merge never deletes a page: a page the newer copy lacks stays where it was. The merged pages follow the newer copy's order. With `transcription.auto` on, opening the book reads the updated and new pages. A highlight moved onto a newer picture keeps its place on the page, even when the newer page is a different size, so on a page framed differently it can sit a little off its words.

## How the algorithm matches pages

The algorithm matches two pages only when the old page's writing is found again on the newer one, stroke for stroke. Where a page sits never counts: a page that moved is matched in its new place, and an old page the newer copy leaves out stays in yours with its highlights, ink and transcript.

It cuts the old page into small blocks, about a word or two of handwriting each, and looks for every block near the same spot on the newer page. A page scanned again, cropped or framed differently, greyer or cleaned up, still matches its old scan, because the newer page is moved and scaled onto the old one first. The share found is then held against what the other pages of the two PDFs score, so typed pages or slides that share a template do not match each other for the template alone. The closest pair is matched first, and no page is matched twice.

Pages that are the very same drawing, such as sheets of blank ruled paper, are told apart by the pages around them: each old copy matches the newer copy that sits between the same neighbours. Copies whose neighbours settle nothing match in page order.

A blank page has no writing to find, so a blank old page matches only a blank newer page between the same neighbours. A written page never takes its place, because you may have drawn on it: it is added beside the blank one.

A matched page counts as written on when, once lined up, it has a patch of ink the old page has nowhere near: a line written under the last one, a note in the margin. A word crossed out adds ink on top of old ink and may not count, so its transcript stays as it was.

Highlights and other annotations are left out when pages are compared, so a page you highlighted still matches its unmarked copy.

## How ai matches pages

The backend gets both PDFs as numbered pictures of their pages, six to a picture, and answers which old page each newer page is and whether something new is written on it. No old page is given to two newer ones, and an answer that leaves a page out or names one that does not exist is asked for once more, then refused. A page that is only in your copy stays after the page it followed. Highlights and other annotations are left out of the pictures.

The backend is not given the PDF itself, its transcript or any other file of the vault, and it is allowed no tools.

## Failure modes

- If the PDF's pages change on disk between the match and the save, such as a page added by another app, nothing is written and the message reads `notebook.pdf changed since its pages were matched, so nothing was saved; merge again`. Highlighting a page does not count as a change.
- If `ai` fails on a merge you just started (the backend is not installed, is logged out, or gives no usable answer), the message offers `use the algorithm`, which matches the same file.
- A PDF of several hundred pages is refused by `ai` with `the pdf is too long for ai to match`, because the pictures of the old pages must fit in one turn. The algorithm can match it.
- If no page of the newer copy matches (every page was photographed again at an angle, or the newer copy holds only new pages), every newer page is added after the old ones and no old page is replaced. The head reads `no page matched, added at the end`. When the newer copy was a rescan of the same pages, remove the old copies in the sorter before you save, or press `undo merge`.
- A page whose writing is not found again, such as one erased and rewritten, or one whose only line was cut off by the scan, is added beside the old one instead of replacing it. Remove the one you do not want in the sorter before you save.
- If two pages are nearly the same, such as two steps of one slide, and the newer copy has only one of them, the other can match it. The sorter shows it before anything is written: press `undo merge` to leave the pages as they were.
- A page photographed with a dark band across it, such as the edge of the page beneath it, can read as written on, so its transcript is dropped and read again.
- If the vault's PDF is encrypted or signed, saving fails with `409 PDF_NOT_WRITABLE` and nothing is written, as for any [page rewrite](pdf-pages.md).

## Verify

```bash
bismuth pdf merge "self/notebook.pdf" "incoming/notebook v2.pdf" --vault ~/vault
```

After a merge is written, this prints `"kept"` plus `"only"` equal to `"pages"`: every page of the newer copy is now in the vault's PDF, and the pages only the vault's copy had are still there.

## How it works

`planPdfMerge` in `core/src/pdfMerge.ts` runs the method it is given, else the one `defaultMergeMethod` finds (the `mergeMethod` of the PDF's `.draw` sidecar, else `pdfMerge.method`), and returns the same plan shape for both: `method` is the one that ran and `of` is the fingerprint of the old PDF's pages.

`pagesFingerprint` in `core/src/pdfFingerprint.ts` hashes each page's whole drawing state in order: its boxes, rotation and content streams, and everything its resources reach (fonts, images with their masks, patterns, forms), never its annotations, because the app writes highlights into the PDF right before it saves. The `q` and `Q` streams pdf-lib wraps around a page's contents when it saves draw nothing and are skipped. `rewritePdfPages` takes the fingerprint as `expect` and throws `PDF_CHANGED` before writing anything when the pages on disk have another one; it reads the PDF once more just before the first write and throws `PDF_CHANGED` if the bytes changed meanwhile. The page sorter sends `expect` with `POST /pdf/pages`, and `mergePdf` passes it on every write. Before it returns a plan, `planPdfMerge` compares each PDF's page count as the reader reports it with the count of its page tree and refuses a PDF whose `/Count` disagrees with `PDF_UNREADABLE`.

## How it works: ai

`aiMatchPages` in `core/src/pdfMergeAi.ts` draws both PDFs into labelled JPEG contact sheets and sends them through `runHeadlessTurn` (`core/src/chatProviders/headlessTurn.ts`) from an empty temp folder. Every old sheet goes in every turn; newer sheets that do not fit one turn's images or bytes go in the next, told which old pages are taken. `readReply` checks an answer in full: every newer page once, each old page at most once, `changed` true or false. `planFromMatches` in `core/src/pdfMergePlan.ts` turns the answers into steps that hold every page of both PDFs exactly once. `refuseHiddenFromAi` runs before either PDF is read for the turn. A stop aborts the turn through the run's signal. `bench/pdfMergeMethods.ts` scores both methods on a pair whose page matches you give.

## How it works: the algorithm

The algorithm draws every page of both PDFs with pdf.js and `@napi-rs/canvas`, without annotations, 200 px wide. pdf.js draws a scanned page's image through scratch canvases from `PdfjsCanvasFactory` (`core/src/drawing/pdfHighlightText.ts`), because its own Node factory `require`s `@napi-rs/canvas` at runtime, which the compiled core in the desktop app cannot resolve; `core/test/pdfMergeCompiled.test.ts` draws a scanned PDF inside a compiled binary. If a page still fails to draw, the plan fails with `400 cannot draw the pdf pages` and core logs the cause under `[pdf merge]`. `pageLooks` measures each pixel's darkness against the brightest pixel near it (the paper there) and averages it down to two maps of ink, 40 x 60 to line pages up and 200 x 300 to tell one line of writing from another.

`oldPage`, `newPage` and `pageLikeness` in `core/src/pdfPageLikeness.ts` compare two pages. A coarse pass over scales and shifts finds the moves that line the 40 x 60 maps up best. Each inked 25-dot block of the old page is then looked up within 8 dots of its place on the newer page, as the page stands and after each of those moves, and the likeness is how well the blocks are found. `mergeEvidence` scores every pair once, then looks again at the few likeliest pages for each with more moves. A page is blank only when every pixel of it has one colour, so a page with one pale word on it is never taken for an empty one. `addedInk` takes the densest 3 x 3 patch of ink the newer page has where the old page, grown by a cell, has none.

`planMerge` in `core/src/pdfMergePlan.ts` turns each likeness into how far it stands out (`standOut`) from the middle score of the other pages, and never from less than `UNLIKE`. Pairs with the very same drawing and no other candidate are taken first, then pairs that reach `SAME_MIN` among pages with no copy, closest first and one to one, and among equally close ones the pair between the same pages. A page that is closer to a copied form than to its own match waits for the copies, unless its own writing beyond the form is found on the match, by the same `SAME_MIN`. The same holds where no blank copy is there: when an old page is found on another new page as well (another sheet of the same form, filled in differently), the most it is found on any other page is taken as its form, and a pair that would update it is made only when the match holds its own writing beyond that, so a filled-in sheet never stands in for one filled in differently. A pair that keeps the old page, and a sheet with nothing on it but the form, lose nothing and pair as before. `pairTwins` then gives each copy to the candidate with the most matching neighbours, and after that in page order, and any page still free is paired by `SAME_MIN` again. A match whose `addedInk` reaches `ADDED_MIN` is an update. `bench/pdfMergeFit.ts` fits the cuts on a scanned notebook, each page scanned again by simulation with and without a line written in, plus a real pair of versions whose pages are known (`--fit-pair`, `--truth`), and checks them on real pairs held out of the fit (`--pair` and `--expect`, repeated).

## How it works: the write and the run

The write is `rewritePdfPages` in `core/src/pdfPages.ts` with order entries `{with, marksOf?, textOf?}`, which take pages from the newer PDF given as `with`. `marksOf` names the old page whose ink, bookmarks and highlights the page takes, and `textOf` the old page whose transcript it keeps; without `textOf` the transcript is dropped. `mergeOrder` turns a plan into that order, and `mergePdf` plans and writes in one call.

The plan reports each step through `onProgress` (each page of both PDFs drawn, then each newer page compared with the old ones and each old page looked at closer). It hands the event loop a turn after every page drawn and whenever comparing has run for `BUSY_MS`, and asks `stopped` then: the work runs on the server's thread, so without a turn the server answers no other request until the plan ends. `core/src/pdfMergeRuns.ts` keeps the runs in memory by the `id` the app sends, for `POST /pdf/merge/progress` and `POST /pdf/merge/stop`. The app polls the progress every 250 ms while the sorter says `comparing`; `compareReadout` and `compareEtaMs` in `app/src/bases/mergeProgress.ts` word it, the time left extended from the pace since the first counted poll.

The routes are `POST /pdf/merge/plan`, `POST /pdf/merge/progress`, `POST /pdf/merge/stop` and `POST /pdf/pages` in `core/src/routes/transcribe.ts` ([HTTP reference](../api/http-reference.md)). The in-process (mobile) backend in `core/src/localBackend.ts` writes a merge order but refuses the plan. In the app, `BookView` lays out the plan in `BookPageEditor`, applies the staged pages through `saveBookRows` (`app/src/bases/book/saveBookRows.ts`) and reads the picked file's pages through `holdPdfBytes` in `app/src/bases/bookFaces.ts`. `bench/pdfMergeE2E.ts` drives the whole flow in a headless browser, on real files with `--old` and `--new`, with either method (`--method`), set in `.settings` or picked in the display panel (`--pick`). `mergeLayout.ts` in `app/src/bases` turns a plan into staged pages and words the head. `MergeMethodToggle` is the `merge by` row; `PreviewView` reads and writes the pick through the annotation store with `core/src/drawing/mergeMethod.ts`.

`app/src/running/mergeMatches.ts` holds the one match of each PDF outside the view that started it, so it outlives the page. A view holds a match by its id; one that no view holds is taken by the next view on that PDF, with the sorter as it was left. `endClosedMerges` ends the ones no view holds whose PDF is open in no tab, and `moveMergeMatches` follows a rename. The pages are matched once more when the PDF's own pages changed since the match began. While a merge is being saved no other view takes it; a save that fails gives it back.

Source: `core/src/pdfMerge.ts`, `core/src/pdfMergeAi.ts`, `core/src/chatProviders/headlessTurn.ts`, `app/src/bases/mergeLayout.ts`, `core/src/pdfMergePlan.ts`, `core/src/pdfPageLikeness.ts`, `core/src/pdfFingerprint.ts`, `core/src/pdfMergeRuns.ts`, `app/src/bases/mergeProgress.ts`, `core/src/drawing/pdfHighlightText.ts`, `core/src/pdfPages.ts`, `core/src/routes/transcribe.ts`, `core/src/localBackend.ts`, `cli/src/commands/pdf.ts`, `app/src/running/mergeMatches.ts`, `app/src/bases/BookView.tsx`, `app/src/bases/book/saveBookRows.ts`, `app/src/bases/BookPageEditor.tsx`, `app/src/bases/bookFaces.ts`
