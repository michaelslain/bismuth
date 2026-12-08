# Merge a newer version of a PDF

A merge brings a newer copy of a PDF into the one in your vault. Every page takes the newer copy's picture, new pages are added where the newer copy has them, and each page you already had keeps your highlights, ink and bookmarks. A page with nothing new written on it keeps its transcript too. Use it when a notebook you scan grows and the scanner exports the whole notebook again, or when lecture slides you annotated come out again with more pages.

```bash
bismuth pdf merge "self/notebook.pdf" "incoming/notebook v2.pdf" --vault ~/vault
```

```json
{"steps":[{"kind":"keep","page":0,"from":0},{"kind":"keep","page":1,"from":1},{"kind":"update","page":2,"from":2},{"kind":"add","from":3}],"pages":4,"kept":2,"updated":1,"added":1,"only":0}
```

Without `--write` the command prints the plan and changes nothing. With `--write` it writes the plan into `self/notebook.pdf`. In a terminal it shows `comparing pages 37%` on its error stream while it compares; piped, it prints only the JSON.

## Merge from the page sorter

In the app, open the PDF on its own, switch to the book reader, and open the page sorter (`edit pages`). Then:

1. Press `merge a new version` and pick the newer PDF. While the pages are compared, the head reads `comparing pages with notebook v2.pdf // 37% // about 15 s left` beside moving dots, and every control but `cancel` waits. `cancel` stops the comparison and closes the sorter with nothing changed. When the comparison ends, the sorter lays out the merged pages. Nothing is written yet.
2. Read the head line, such as `merging notebook v2.pdf // 1 updated // 2 new`, and the captions under the pages: `6 // updated` marks a page that replaces the old one, and `7 // new` marks a page added from the newer copy.
3. Drag, remove or add pages as in any sorter. If the merge is wrong, press `undo merge`: the pages return to how they were before it, and the sorter stays open.
4. Press `save` to write the merge, or `cancel` to leave the PDF as it was.

`merge a new version` is disabled while the sorter holds changes that are not saved yet. Save or cancel them first. While a merge is laid out, `undo merge` takes its place.

## What happens to each page

Each page of the merged PDF is one of four kinds.

| Kind | Which page | Highlights, ink, bookmarks | Transcript |
|---|---|---|---|
| kept (`keep`) | the newer copy's picture of a page you had, with nothing new written on it | move over from the old page | stays |
| updated (`update`) | the newer copy's picture of a page you had, written on since, or the page in its place | move over from the old page | dropped, so the page is read again |
| new (`add`) | a page only the newer copy has, where the newer copy has it | none | none |
| only here (`only`) | a page only the vault's copy has, after the page it followed | stay | stays |

A merge never deletes a page: a page the newer copy lacks stays where it was. The merged pages follow the newer copy's order. With `transcription.auto` on, opening the book reads the updated and new pages. A highlight moved onto a newer picture keeps its place on the page, even when the newer page is a different size, so on a page framed differently it can sit a little off its words.

## How pages are matched

Pages are compared by their ink: how much darker than the paper each part of the page is. A page scanned again, cropped or framed differently, greyer or cleaned up, still matches its old scan, because the newer page is moved and scaled onto the old one before they are compared. Once lined up, two pages are judged only where both have ink, so two half-empty pages with different notes in the same place do not match because of the blank paper they share. The pages that match line up in order, the order with the most likeness winning, so a sparse page that looks like a later one does not pull the pages apart. Between two matched pages, the leftover old and new pages pair up by position as updates, counted from the matched page before them; extra new pages are added there, and extra old pages stay. Before the first matched page, the leftovers count back from it instead: a newer copy that starts a few pages into the notebook pairs its first page with the old page just before the match, and the old pages ahead of it stay. One page alike is not a run of pages in common: two half-empty pages with a few lines at the top can look alike, so lining pages up in order needs at least two matched pages. Without two, nothing pairs by position: a page that matches its old page far more closely than any two different pages do still replaces that old page, and every other old page stays where it is, with the newer copy's other pages added after the last one. That is what a newer copy holding the pages written since gives, including one that also carries an older page scanned again after you changed it, such as a list with its items crossed out.

A matched page counts as written on when, once lined up, it has a patch of ink the old page has nowhere near: a line written under the last one, a note in the margin. A word crossed out adds ink on top of old ink and may not count, so its transcript stays as it was.

Highlights and other annotations are left out when pages are compared, so a page you highlighted still matches its unmarked copy.

## Failure modes

- If the two PDFs share fewer than two matching pages (every page photographed again, or a newer copy of only new pages), every newer page is added after the old ones and no old page is replaced. The head reads `no page matched, added at the end`. When the newer copy was a rescan of the same pages, remove the old copies in the sorter before you save, or press `undo merge`.
- A newer copy whose one shared page changed past matching, or matches only as closely as two different pages can, adds that page again beside the old one instead of replacing it. Remove the old page in the sorter before you save.
- A page that changed past matching (most of it rewritten) with another page added beside it can be paired with the wrong page by position. The sorter shows it before anything is written: press `undo merge` to leave the pages as they were.
- A page photographed with a dark band across it, such as the edge of the page beneath it, can read as written on, so its transcript is dropped and read again.
- If the vault's PDF is encrypted or signed, saving fails with `409 PDF_NOT_WRITABLE` and nothing is written, as for any [page rewrite](pdf-pages.md).
- On the iPad the plan cannot be made: the toast reads `merging a newer version needs the desktop app`.

## Verify

```bash
bismuth pdf merge "self/notebook.pdf" "incoming/notebook v2.pdf" --vault ~/vault
```

After a merge is written, this prints `"kept"` plus `"only"` equal to `"pages"`: every page of the newer copy is now in the vault's PDF, and the pages only the vault's copy had are still there.

## How it works

`planPdfMerge` in `core/src/pdfMerge.ts` draws every page of both PDFs with pdf.js and `@napi-rs/canvas`, without annotations, 200 px wide. pdf.js draws a scanned page's image through scratch canvases from `PdfjsCanvasFactory` (`core/src/drawing/pdfHighlightText.ts`), because its own Node factory `require`s `@napi-rs/canvas` at runtime, which the compiled core in the desktop app cannot resolve; `core/test/pdfMergeCompiled.test.ts` draws a scanned PDF inside a compiled binary. If a page still fails to draw, the plan fails with `400 cannot draw the pdf pages` and core logs the cause under `[pdf merge]`. `pageInk` measures each pixel's darkness against the brightest pixel near it (the paper there) and averages it down to a 40 x 60 map of ink. `pageMatch` in `core/src/pdfMergePlan.ts` searches scales and shifts of the newer page: a coarse pass by the correlation over the whole page, where ink against paper counts against a move, then finer passes down to half a cell by the correlation over the cells inked on both pages, which is the likeness (`same`); then takes the densest 3 x 3 patch of ink the newer page has where the old page, grown by a cell, has none (`added`). `planMerge` lines up the pairs with `same` at least `SAME_MIN` in the order with the most likeness, pairs the rest by position between them (counting back from the first match before it), and keeps a matched page unless its `added` reaches `ADDED_MIN`. Fewer than two lined-up pairs pair nothing by position: only pairs with `same` at least `LONE_MIN` match, best first, one old page each. `bench/pdfMergeFit.ts` fits the three cuts on a scanned notebook, each page scanned again by simulation with and without a line written in (`--twice` names its pages that are one page scanned twice), plus a real pair of versions whose pages are known (`--fit-pair`, `--truth`), and checks them on real pairs held out of the fit (`--pair` and `--expect`, repeated). `LONE_MIN` sits over every pair of different pages it measures, the notebook's pages against each other's rescans and the fit pair's.

The write is `rewritePdfPages` in `core/src/pdfPages.ts` with order entries `{with, marksOf?, textOf?}`, which take pages from the newer PDF given as `with`. `marksOf` names the old page whose ink, bookmarks and highlights the page takes, and `textOf` the old page whose transcript it keeps; without `textOf` the transcript is dropped. `mergeOrder` turns a plan into that order, and `mergePdf` plans and writes in one call.

The plan reports each step through `onProgress` (each page of both PDFs drawn, then each page of the vault's PDF matched against the newer ones) and asks `stopped` before each one. It hands the event loop a turn after every step: pdf.js draws on the server's thread, so without one the server answers no other request until the plan ends. `core/src/pdfMergeRuns.ts` keeps the runs in memory by the `id` the app sends, for `POST /pdf/merge/progress` and `POST /pdf/merge/stop`. The app polls the progress every 250 ms while the sorter says `comparing`; `compareReadout` and `compareEtaMs` in `app/src/bases/mergeProgress.ts` word it, the time left extended from the pace since the first counted poll.

The routes are `POST /pdf/merge/plan`, `POST /pdf/merge/progress`, `POST /pdf/merge/stop` and `POST /pdf/pages` in `core/src/routes/transcribe.ts` ([HTTP reference](../api/http-reference.md)). The iPad's in-process backend in `core/src/localBackend.ts` writes a merge order but refuses the plan. In the app, `BookView` lays out the plan in `BookPageEditor`, applies the staged pages through `saveBookRows` (`app/src/bases/book/saveBookRows.ts`) and reads the picked file's pages through `holdPdfBytes` in `app/src/bases/bookFaces.ts`. `bench/pdfMergeE2E.ts` drives the whole flow in a headless browser, on real files with `--old` and `--new`.

Source: `core/src/pdfMerge.ts`, `core/src/pdfMergePlan.ts`, `core/src/pdfMergeRuns.ts`, `app/src/bases/mergeProgress.ts`, `core/src/drawing/pdfHighlightText.ts`, `core/src/pdfPages.ts`, `core/src/routes/transcribe.ts`, `core/src/localBackend.ts`, `cli/src/commands/pdf.ts`, `app/src/bases/BookView.tsx`, `app/src/bases/book/saveBookRows.ts`, `app/src/bases/BookPageEditor.tsx`, `app/src/bases/bookFaces.ts`
