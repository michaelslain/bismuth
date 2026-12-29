# Export

Export turns a note, base, sheet or drawing into a file you can share: Markdown, HTML, PNG, PDF, or CSV for a base. It works from the app's export page and from the `bismuth export` command, and both produce the same result except for how a note's tables and a calendar's grid are ruled ([tables](#export-a-notes-tables), [calendars](#export-a-calendar)). This page is for anyone who exports, and for engineers who add a format or change how pages are cut.

```bash
bismuth export Essay.md --format pdf --out essay.pdf
bismuth export Tasks.md --mode visual --format html
bismuth export Sketch.draw                          # Sketch.draw.png, no vault needed
```

## Export a file from the app

Open the file you want, then run **Export current file…** (Mod+Shift+P, or File > Export…). An export page opens in a tab beside your work. Its toolbar names the file and holds the format toggle and `export`. Below the bar, a live preview of the page sits on the left and the options on the right. Change an option and the preview updates; nothing is written until you export.

The options run in the order you decide them: how the file looks, what goes in, then where it goes. The last line names exactly what the export writes, such as `writes roadmap.pdf → Downloads`, next to a second `export`.

| Option | When it appears | What it does |
|---|---|---|
| Format | Always, in the bar | The formats valid for this file and mode |
| font size | PDF | 9, 10, 11, 12, 14, 16 or 18 pt; 12 by default. A larger size repaginates the document |
| theme | Always | `dark` or `light` |
| content | Bases | `visual` draws the base with its layout; `data` exports its flat table |
| span, starts | A calendar base in visual mode | `month`, `week`, `3-day` or `day`, anchored on the start day (blank is today) |
| include `frontmatter` | Plain notes | Keep or strip the leading YAML block. On by default |
| include `markdown syntax` | Plain notes | Print `##` markers before `h2` to `h6` headings. Off by default |
| from | Always | The file to export. Defaults to the file you opened; type another vault path, or browse in the desktop app |
| to | Always | Destination folder. Empty means your Downloads folder; choosing a folder works in the desktop app and is remembered |

The preview shows the page as it prints. An HTML or PNG preview draws one page in the chosen theme's colours. A PDF preview is the same viewer a PDF tab uses: the toolbar carries `N/M` (click it to jump) and `‹ 100% › fit`, and pinch or Ctrl/Cmd+scroll zooms at the pointer. Changing an option keeps the last preview on screen, with `rendering…` in the toolbar, until the new one is ready, and a new PDF opens on the page you were reading. A preview that fails reads `Preview failed:` and what failed, and the failure is recorded in the app error log that `bismuth errors` reads ([troubleshooting](../overview/troubleshooting.md#read-the-errors-the-app-hit)).

Your choices stay put when you switch to another tab and back. Format, font size, theme and the two plain-note toggles carry over to every export you open next; the `from` path, content mode and start day belong to that export tab.

The tab is not available for `.settings`, which is configuration rather than a document.

## Which formats each file supports

| File | Formats |
|---|---|
| Note (`.md`) | `pdf`, `html`, `png`, `md` |
| Base (`.base.jsonl`, or `.md` with `type: base`), `data` content | `pdf`, `html`, `png`, `md`, `csv` |
| Base, `visual` content | `pdf`, `html`, `png` |
| Sheet (`.sheet`) | `pdf`, `html`, `png` |
| Drawing (`.draw`) | `pdf`, `png` |

A base is detected by its content: a `.base.jsonl` file, or a note whose frontmatter says `type: base`. The export page starts on `pdf` until you pick a format, and returns to `pdf` whenever a change makes the current format unavailable.

A sheet exports its first worksheet only, as a plain table of raw cell values. Formatting, formulas and later worksheets are not included.

## Export a base as it looks or as data

`data` exports the base's flat table: a Markdown table, CSV (RFC 4180 quoting, CRLF line ends) or an HTML table. `visual` draws the base with its own layout, using the live theme's palette. A `light` export swaps in light paper, and a hue too faint to read there gives way to the `paper` theme's. A visual export of a cards, kanban, list or bullets base that resolves no rows reads `no matches` in place of the layout; a calendar still draws its grid. A `md` or `csv` preview shows the file's lines exactly as written, one per line, and scrolls sideways when a line is wider than the page.

| Layout | Visual export |
|---|---|
| `calendar` | A month grid, or a time grid for `week`, `3day` and `day` |
| `cards` | Cards |
| `kanban` | A board |
| `list`, `bullets` | A list |
| `table`, `tree`, `map`, `bar`, `line`, `stat`, `heatmap`, `flashcards` | The flat data table |

A board's column heading and cards take the colour pinned to the column. A column with none pinned takes its status colour (`to read`, `doing`, `done` and the like), and the accent otherwise; on the board in the app, such a column takes one of the theme's five hues instead.

The export page starts in `visual` for calendar, cards, kanban, list and bullets bases, and in `data` for the rest. Once you choose a content mode, opening another file resets it to that file's default.

## Export a calendar

A visual calendar export looks like the calendar in the app, in every span and for events and tasks alike: the `+ - |` typed grid with a doubled `=` under the day names, the app's interface and prose fonts, today's number on its accent disc, and each event in a frame of its category's colour. An hour is shorter than on screen, so the 24 hours of a week or a day fit two printed pages. The `bismuth export` command rules the grid with dashed lines instead of typed characters.

A calendar span of `month` shows the month containing the start day with leading and trailing days from adjacent months. `week` shows seven days from the start of the week, `3day` the start day and the two after it, and `day` just that day. Events come from the same mapping the live calendar uses, with recurrence expanded. A [tasks calendar](../bases/views/calendar.md#tasks-register) draws its tasks on the days the app places them: an overdue task sits on today with how late it is, a cancelled one is left out, and `week`, `3day` and `day` give each day a column with no hours. In the app, `calendar.weekStartsOnMonday` and `calendar.militaryTime` apply; the command uses a Monday start and 12-hour times.

## Keep blank lines between paragraphs

A note's blank lines keep their space in `html`, `pdf` and `png`: after a paragraph, each blank line is one line of space, as in the editor. After a heading or a list, the first blank line adds no space and each further one adds a line. Blank lines at the very start or end of a note, and blank lines inside a code fence or a `$$` math block, add no space. The `md` export writes the source unchanged.

## Strip frontmatter and show markdown syntax

With **Include frontmatter** off, the leading `---` block is removed from `md`, `html`, `pdf` and `png` output. Leave it on and the HTML-family formats print the frontmatter as a styled block at the top. A base ignores the option, because a base's frontmatter is its configuration.

**Show markdown syntax** prints the literal `##` to `######` in front of `h2` to `h6` headings in `html`, `pdf` and `png`, in a muted colour. `h1` never gets one, and `md` already contains its markers.

## Break a note into pages

A line containing only `<!-- pagebreak -->` marks a page boundary. Insert one from the editor's slash menu. It is invisible on screen, and each format treats it differently.

| Format | Result |
|---|---|
| `pdf` | One PDF with a forced page break at each marker |
| `html` | A print-only break: invisible on screen, honoured when the file is printed |
| `png` | One file per section: `note-1.png`, `note-2.png`, and so on |
| `md` | The comment passes through as text |

A marker inside a code fence or inline code stays literal. A section left blank by a marker at the very start or end, or two markers in a row, is dropped. For a page-broken PNG export the export page's toolbar reads `N pages // N files` and its last line names the first and last file (`writes note-1.png … note-3.png`), and its HTML preview draws one `page N of M` page for each section. The PDF preview is the real PDF.

## Leave comments out of an export

A note's `%%…%%` [comments](../editor/comments.md) are left out of `html`, `pdf` and `png` output. The `md` export writes the source unchanged, so its comments stay in the file.

## Export a note's tables

A note's markdown tables, a table inside a callout among them, export from the app as the same typed table the app shows: a `+ - | =` grid (a doubled `=` under the header), columns sized to their content, and a `:--` or `--:` column aligned left or right. A centered column (`:-:`) prints left-aligned, as it shows in the editor. The grid prints in `html`, `pdf` and `png`, in the grid ink of the chosen theme. An exported table does not squeeze to the page width: a table too wide in whole words runs past the right margin.

A callout exports from the app as the same typed box the app shows, with its type set into the top edge, in `html`, `pdf` and `png`. A collapsed callout prints its title alone, and still opens in a saved `html` file. The `bismuth export` command draws the box with a dashed line.

The `bismuth export` command prints the same tables with plain 1px borders, because the typed grid is drawn by the app's own table component. When the app cannot type a note's tables, its preview and export print them the same way, with plain borders, rather than failing; a grid glyph that cannot be drawn leaves only that edge blank.

## Export a note's lists and tasks

A note's lists and tasks export as the editor draws them, in `html`, `pdf` and `png` and from `bismuth export`: `•` bullets, `◦` on every other level, numbers right-aligned in the same column, and a task's `[ ]`, `[x]`, `[/]` or `[-]` box in the mono face where the bullet would be. `[ ]` prints in the muted ink, `[x]` and `[/]` in the accent, `[-]` faint, and a done or cancelled task's line is struck through. A blank line between list items, or after a list, prints as one blank line.

## Export a note with its ink

A note's ` ```draw ` fences export as pictures in `html`, `pdf` and `png`. An attached fence is laid over the block it annotates, and a standalone fence (` ```draw block `) sits in the flow with its own height. Without this step the ink would export as a block of base64 text. Attached ink scales with the page's column width sideways but not vertically, so a pen nib can look slightly oval in a column narrower than the editor's; its position on the words is exact. See [note ink](../editor/ink.md#export-a-note-with-its-ink).

## Where the exported file goes

With an output folder chosen in the desktop app, the file is written there and the toast shows its full path. With no folder, the desktop app writes to your Downloads folder, and if that write fails it opens a Save dialog instead. A browser downloads the file through its normal download flow.

The app confirms every desktop write by checking that the file exists, and it only reports success for a file that is there. If a write fails, the toast names the path it tried.

## Export from the command line

```bash
bismuth export <file> [--format md|html|png|pdf|csv] [--out FILE]
  [--mode data|visual] [--cal-start YYYY-MM-DD] [--cal-span month|week|3day|day]
  [--no-frontmatter] [--markdown-syntax] [--theme dark|light] [--vault <dir>]
```

| Flag | Default | Effect |
|---|---|---|
| `--format` | `md`; `png` for a `.draw` | Output format |
| `--out` | `<name>.<format>` in the current directory; `<file>.png` or `<file>.pdf` for a `.draw` | Output path |
| `--mode` | `data` | `data` or `visual`, for a base. The command does not pick `visual` for you |
| `--cal-start`, `--cal-span` | Today, `month` | Calendar anchor and span, for a visual calendar. The week starts on Monday and times are 12-hour |
| `--no-frontmatter` | Frontmatter included | Strip the leading YAML block |
| `--markdown-syntax` | Off | Print heading markers |
| `--theme` | `dark` | Anything but `dark` or `light` fails |

`--mode`, `--cal-start` and `--cal-span` fail the run when the value is not one they take, when the date does not exist or when the value is missing, before anything is read or written.

A `.draw` file needs no vault; with `--vault`, a relative path is read inside that vault. It exports to `png` or `pdf` only; any other format fails with `a .draw file exports to png or pdf`. A `.draw` file with a line that is not valid JSON fails with the parse error. An empty `.draw` file exports as one blank page, from the app and from the command. A note, base or sheet needs a vault, from `--vault` or `BISMUTH_VAULT`. The command has no flag for PDF font size: a PDF always uses 12 pt. A page-broken PNG note writes one file per page and ignores `--out`.

PNG and PDF of a note, base or sheet run a real headless Chrome that Bismuth launches for each call. That Chrome must be at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on macOS, or `Google\Chrome\Application\chrome.exe` under `%ProgramFiles%` on Windows. On Linux it is the first of `google-chrome`, `google-chrome-stable`, `chromium` and `chromium-browser` on the `PATH`. The `BISMUTH_CHROME` environment variable names another copy, on any system. Without it the export fails at launch with `chrome debugger port never opened`. The other formats, and PNG and PDF of a `.draw`, need no Chrome.

An exported note's typography follows the vault's `.settings`: prose leading from `editor.lineHeight` and `appearance.editorFontSize`, and the faces from `appearance.uiFont` and `appearance.proseFont`, or the selected theme's own where they say `theme`. Colours come from a fixed default palette, because there is no running theme to read. Every flag is also listed in the [CLI reference](../cli/reference.md).

## How it works

The pane (`ExportView.tsx`) and the command (`cli/src/commands/export.ts`) call the same two functions in `app/src/export/exporters.ts`, with different injected `ExportDeps`. That keeps the module unit-testable and compilable into the Bun binary.

- `renderPreview(path, format, deps, theme, opts)` computes only what the pane shows. It never produces export bytes, so flipping options is instant.
- `renderExport(path, format, deps, theme, opts)` returns `{ bytes, mime, filename }`, plus `files` when a note splits into several PNGs.

`ExportDeps` carries `read`, `resolveRows`, `htmlToPdf`, `htmlToPng`, `drawingToPng`, `katexCss`, `docFontCss`, `typeTables` and, from the app only, `drawDiagrams` (`export/exportDiagrams.ts`), which draws each ` ```mermaid ` and ` ```vega-lite ` block to SVG in the export palette before the tables are typed. The pane resolves the format list with `formatsFor()` and `formatsForOptions()` in `formats.ts`, and defaults the format with `defaultFormat()` in `formats.ts` and the mode with `defaultModeForView()` in `options.ts`. The pane's `writes …` line and `renderExport` both name output files through `exportFilenames()` in `formats.ts`, so the line never promises a name the export does not write.

### Add a format or a file kind

A new file kind needs a row in the extension matrix in `formats.ts` (`formatsFor()` returns it, and `isExportable()` gates the command). Then add a branch to `bodyHtml` in `exporters.ts` that returns the kind's HTML body, and a case in `renderExport` for any format that bypasses HTML. A new format adds an `ExportFormat` value and a `renderExport` case. `md` and `csv` skip HTML (`markdownText`, `csvText`; CSV throws for anything but a base). The pane persists its options in `localStorage`: the output folder and calendar span under `bismuth.export.destFolder` and `bismuth.export.calSpan`, the shared formatting options under `bismuth.export.prefs`, and each tab's `from` path, hand-picked mode and start day under `bismuth.export.tab:<path>`. `export/exportPrefs.ts` validates what it reads back, so a bad stored value falls back to its default.

### Building the document

`bodyHtml` picks the body by file kind. A sheet goes through `snapshotToHtmlTable` (`sheetHtml.ts`). A base goes through `baseViewHtml` for `visual` or `tableToHtml(baseToTable(...))` for `data`; `viewHtml.ts` and `calendarHtml.ts` are pure string builders that return `{ body, css }`. Any other `md` goes through `renderMarkdown` after `inkifyMarkdown` (`inkHtml.ts`) rewrites its draw fences into pictures, then through `deps.typeTables` when the caller supplies it.

`renderedBody` re-renders after `whenMathReady()` when the first pass leaves an unrendered KaTeX placeholder. `wrapBody` produces a standalone document: it inlines the document fonts unconditionally, KaTeX CSS (fonts as `data:` URIs) only when the body contains rendered math, and any view-specific CSS. The `.html` download and the rasteriser iframe cannot reach the app's stylesheets, so everything is inlined.

Stripping frontmatter uses `stripFrontmatter` (`bases/cardBodySplit.ts`). It slices between a leading `---` fence and the next one without parsing YAML, and never touches a `---` that is not on the first line. Left in place, `marked` would read the closing fence as a setext heading underline.

### Typed tables

The pane's `typeTables` dep is `typeExportTables` (`app/src/ui/table/exportTables.ts`). It types every table in the body with `typeTable`, the call a note's table widget and a chat message make, in a detached element, then serializes the body. The CSS it returns is the app's own `.bismuth-table` rules and `AsciiCellEdges` rules, read back from `document.styleSheets`, plus the custom properties they name, resolved to literals on `:root`. Inside an `@supports` block it reads only a block whose condition the engine meets, so `AsciiCellEdges`' tile layers for engines without `-webkit-mask-box-image` stay out of a WebKit document, where their unmasked boxes would cover every cell. A `light` export passes `palette.border` as the grid ink; a `dark` one keeps the app's `--border-soft`.

The app paints a cell's glyphs as a `-webkit-mask-box-image` over its ink. WebKit's PDF output paints that mask as a solid block with the glyphs cut out, which hides the cell's text, so the document overrides it: each overlay paints its glyph sprite, pre-tinted in the ink on a canvas, as a nine-slice `border-image` with the same slices, widths and `round` repeat. `html2canvas` paints no `border-image` either, so `htmlToCanvas` calls `bakeTableEdges` before the snapshot: it draws each overlay's nine-slice into an image of the overlay's box, sets it as the overlay's background, and moves the overlay out of its `display: contents` mount, whose children `html2canvas` skips. `htmlTemplate.ts` keeps its bordered table rules for every table without `bismuth-table`: a sheet, a base's data table, a CLI export. `spriteCss` and `bakeTableEdges` read each sprite's address from the `--ascii-edges-*` custom property through `cssUrl` (`cssUrl.ts`), which undoes CSS escapes: WebKit, the desktop app's engine, serializes the property's value as `url(data\:image\/png\;base64\,…)`, and that escaped text is no address an `<img>` can load. A sprite that fails to load (`loadImage` in `loadImage.ts` rejects with an `Error` naming the edge or the start of its URL) gets no `border-image-source` rule in `spriteCss` and is left unbaked in `bakeTableEdges`; a `typeTables` that rejects is logged with `console.warn`, and `typedTables` in `exporters.ts` returns the untyped body with no CSS, the CLI's bordered fallback.

The pane's preview is a `createResource` over `renderPreview`. Solid catches its rejection, so it never reaches the window's error listeners; `ExportView` records each new `result.error` with `recordError` (`recordError.ts`) under `export preview`, and shows the message `reportFromCaught` (`errorReport.ts`) gives it on the `Preview failed:` line. That message describes the `cause` of Solid's `Unknown error` wrapper, which Solid puts around a rejection that is not an `Error`.

### Calendar pages

`calendarHtml.ts` builds an exported calendar with the live calendar's own helpers (`layoutDay` for lanes, `categoryBands` for frame colours). `calendarCss.ts` styles it from `ThemePalette`: the font stacks, and the interface sizes in `palette.chrome`, which `resolvePalette.ts` reads off the running app and `chromeScale` (`exportTheme.ts`) works out from `.settings` for the CLI. Each cell carries a mount from `cellEdgesHtml` (`ui/ascii/cellEdgesMount.ts`) that names the edges it draws. `typeExportTables` renders the app's `AsciiCellEdges` into every mount (`ui/ascii/typeCellEdges.ts`), so the app's calendar and its export share one grid. `calendarCss` rules a mount left empty, as in the CLI, with dashed borders.

### Page breaks and PNG sections

`renderMarkdown` turns a pagebreak marker into a zero-height `<div class="bismuth-page-break">`, masked like wikilinks so a marker in code stays literal. `htmlTemplate.ts` gives it `break-after: page`. For PNG, `pageSections(text, includeFrontmatter)` in `pageBreaks.ts` splits the text before rendering: it slices frontmatter off first (so a marker right after it never makes page 1 just the frontmatter), splits on marker lines, and drops blank sections. With the frontmatter toggle on, the block is re-prepended to the first surviving section. The section count does not depend on the toggle. Each section is wrapped in its own document and rasterised separately, and `ExportResult.files` is set only when there are two or more real pages. The pane's preview uses the same `pageSections` model, so preview and export agree.

### PDF engines

Three paths produce PDF and PNG bytes, all starting from the same standalone HTML.

| Surface | Engine |
|---|---|
| Desktop app, PDF | Native WebKit print through the `print_pdf` Tauri command |
| Browser dev mode and mobile PDF, and every PNG in the app | `html2canvas`, then `jsPDF` for PDF (`htmlToPdf.ts`) |
| CLI | Headless Chrome over CDP (`core/src/render/htmlRaster.ts`) |

`pdfPrint.ts` chooses the engine: `pickPdfEngine({ tauri })` returns `webkit` inside a Tauri webview and `canvas` elsewhere. A failing WebKit print falls back to the canvas engine and warns once, except for the expected answer `unsupported` on non-macOS targets.

`app/src-tauri/src/print_pdf.rs` loads the HTML into a never-shown `WKWebView`, runs a print operation with panels off into a temporary file, then redraws each page onto a Letter sheet filled with the document's background (this paints the 1 in margins) and sets the PDF title. It runs on a `spawn_blocking` thread under a process-wide `PRINT_LOCK`, because the pane fires several prints at once; a still-pending session moves to an `ORPHANS` list rather than being dropped while AppKit holds a pointer to it.

The CLI's `htmlToPdfHeadless` and `htmlToPngHeadless` set the document with `Page.setDocumentContent` (a `data:` URL would exceed Chrome's URL limit with the embedded fonts), then use `Page.printToPDF` or `Page.captureScreenshot` at `deviceScaleFactor` 2. Chrome's own pagination honours the `@page { size: 8.5in 11in; margin: 1in }` rule and the `.bismuth-page-break` rule in the document. `launchChrome` is in `core/src/render/chromeSession.ts`, whose `chromeExecutable()` returns the fixed macOS or Windows path.

`printCss.ts` holds the CSS shared by both PDF engines so page geometry does not depend on the engine: `PDF_BODY_OVERRIDE` drops the reading-column padding so the only margin is the page's own, and `WEBKIT_PRINT_HEAD` adds the print-ready title marker the native printer polls for, plus `break-inside: avoid` on `tr`, `table`, `img`, `svg` and `.katex-display`. WebKit ignores `break-after: avoid` on headings, so its injected script (`keepHeadingsWithNext`) wraps each heading in a `div.bismuth-keep` with an empty spacer as tall as the first 48px of the block after it, which a matching negative margin overlaps; `break-inside: avoid` on that wrapper moves a heading to the next page rather than leaving it alone at a page foot. The block after the heading stays outside the wrapper, so a long list or paragraph still breaks across pages instead of pulling its whole section onto a new page. The script's `trimTrailingMargin` zeroes the bottom margin of the document's last element chain, which would otherwise overflow a full last page onto an extra blank one.

### Pagination on the canvas fallback

WebKit and Chrome never cut a text line or a table row, because a line box is not a legal cut point in a real print engine. The `html2canvas` and `jsPDF` fallback slices a raster with arithmetic, so it chooses cut points by measurement:

1. `measureCutStops()` in `htmlToPdf.ts` collects every atom on the laid-out iframe: one rect per line box (from `Range.getClientRects()` over text nodes) and every indivisible element (`tr`, `img`, `svg`, `canvas`, `hr`, `video`). An atom's bottom edge is a legal cut unless another atom encloses it; siblings that merely overlap by a pixel or two do not disqualify it.
2. `pageSlices()` in `pageGeometry.ts` pulls each natural page bottom back to the last legal stop that fits. If no stop fits, the raw bottom stands, so the pager always advances.
3. A pixel gate checks the raster itself, because `html2canvas` can paint a block tens of pixels away from its DOM position. `classifyRows()` marks each canvas row `uniform` (within `INK_THRESHOLD` = 60 of the row's first sample) or `full` (at least `FULL_FRACTION` = 0.9 of samples differ). `cutSafe()` allows a cut only outside the padded bands (`DRIFT_PAD_CSS` = 60) around formula atoms, and only between two blank rows, right after a full-width rule, or inside a uniform fill. The search never goes back past `MIN_PAGE_FRACTION` = 0.5 of a page.

`pageGeometry.ts` also holds the Letter constants (`PAGE_W_PT` 612, `MARGIN_PT` 72, `CONTENT_W_PT` 468, `CONTENT_H_PT` 648; `PAGE_W_PX` 816 for PNG, `CONTENT_W_PX` 624 for PDF) and `pdfSliceMetrics`. At an `editor.lineHeight` low enough that the type's ink is taller than its line box (a leading ratio near 1.2 and below), consecutive lines overlap and no horizontal cut is clean. The pager cuts on the line-box boundary and clips a descender by about 2 px.

### Blank lines

marked folds a run of blank lines into one block boundary. The template's one rule of paragraph bottom margin covers the first blank line; `keepBlankLines` in `blankLines.ts` turns every further blank line in a run into a one-rule `<div class="bismuth-blank-line">` before `renderMarkdown` runs, on the single-document path and on each PNG section. It masks code and `$$` blocks first, skips runs at the start or end, gives a spacer the indent of the next line so a gap inside a list item stays in the item, and leaves a run before an indented code block alone. A heading right after a spacer drops its top margin, so the gap is not counted twice.

### Note typography

A note export takes its look from the running app. `resolvePalette.ts` probes the live CSS custom properties into a `ThemePalette`, with these sources:

| Palette field | Source |
|---|---|
| `proseFont` | `--prose-font` |
| `proseLeading` | The app's `calc(var(--row-h) * var(--prose-line-height))` read back as a ratio of the font size |
| `codeScale` | `--code-scale` (measured per prose face) times `--mono-scale`, read back as a ratio |
| `font`, `monoFont` | `--ui-font-stack` (`appearance.uiFont`) |
| `chrome` | `--fs-ui`, `--fs-micro`, `--fs-nano`, `--fs-ui-prose`, `--row-h` and `--lh-snug` |
| Colours | `--bg`, `--fg`, `--accent`, `--on-accent` and the category tokens |

Leading travels as a ratio, not as `editor.lineHeight`, because that setting multiplies the app's 18 px row unit rather than the type. The palette has no prose scale: the chosen point size is used literally. Code is the one thing scaled against the prose size, in `pre`, block `code`, frontmatter and `#tag` runs, with inline code in `em`. Only note prose switches to the prose face; a base's visual export, a sheet and a raw dump keep the UI face.

Headless exports have no DOM to probe. `buildPaletteOverride(vault, theme)` reads the vault's `.settings` and overrides `proseLeading` (the row height at `appearance.textSize`, 18 px at 100, times `editor.lineHeight`, divided by the prose size times the prose face's scale), `codeScale` (`CODE_SCALE` times `appearance.monoScale`), `monoFont`, `font`, `proseFont` and `chrome`. Colours stay at `DEFAULT_PALETTE`.

### Font embedding

An exported document is standalone, so the faces must travel inside it. Otherwise a missing family name falls silently through the font stack to Georgia. `fontFaceCss.ts` holds the shared `DocFace` type and `faceCss()`, and `facesFor()` keeps the default mono, Chivo Mono, and every other family the document's font stacks name. IBM Plex Serif and Lora come as one file per script, so of those it keeps the latin files and the files of the scripts the document has letters in; Cyrillic, Polish or Vietnamese text is drawn in the note's own face. A PNG is drawn with the app window's fonts, so `windowFonts.ts` loads the same files there first. The browser embedder `docFontCss.ts` pulls the faces in as base64 through Vite's `?inline`. The CLI twin `cli/src/docFontCss.ts` imports the same font files with Bun's `with { type: 'file' }` so they are inlined into the compiled binary at build time, and reads them with `Bun.file().arrayBuffer()`, which makes its `docFontInlineCss()` async. That difference is why `exporters.ts` takes `docFontCss` as an injected dependency. The CLI inlines KaTeX the same way (`cli/src/katexCss.ts`).

### Colour safety for the rasteriser

`html2canvas` throws on CSS Color 4 values (`color()`, `color-mix()`, `oklab()`, `lab()` and relatives), and Chrome serialises a computed alpha `color-mix` as `color(srgb ...)`. Two layers in `cssColor.ts` keep them out of the document. `normalizeCssColor()` runs every probed palette value: safe values pass through, `color(srgb ...)` converts through `colorSrgbToRgb`, anything else the browser can evaluate resolves through a 1 by 1 canvas pixel read, and a hopeless value falls back to the `DEFAULT_PALETTE` entry. Then `sanitizeDocColorsForRaster(doc)` walks the laid-out iframe and inlines `rgb()` over any colour property still carrying a modern function, dropping an unsafe `box-shadow`.

### List markers

`noteMarkup` in `exporters.ts` passes every rendered note body through `typeListMarkers` (`listMarkers.ts`), a pure pass over marked's HTML, so the cli runs it too. It gives each `<ul>`/`<ol>` the `bismuth-list` class and writes each item's marker as text: a `bismuth-li-mk` span holding `bulletGlyph(depth)` or the item's number (counted from the list's `start` and any `value`), inside a loose item's `<p>`. A task item, a GFM checkbox or a leading `[/]` or `[-]`, gets a `bismuth-task-box` span with its bracket instead, its first line wrapped in `bismuth-task-text`, and its status on `data-status` (`todo`, `done`, `doing`, `cancelled`). `exportListCss`, emitted by `htmlTemplate.ts`, draws them in the editor's geometry (`LIST_GUTTER_EM`, `LIST_STEP_EM`, `LIST_GAP_EM`, from `editor/livePreview/listMetrics.ts`) and inks, with the palette's `textMuted` and `faint` read from `--text-muted` and `--faint`. No native marker or checkbox is left in the document, because `html2canvas` paints a native list marker as its own glyph in its own place and a checkbox as an OS box.

### Drawings

A drawing rasterises through `deps.drawingToPng`. The app uses `drawingRaster.ts` (a DOM canvas) for the preview and the downloaded PNG, so what you see is what is written. The CLI short-circuits a `.draw` before `renderExport` and uses the core renderer (`renderDocToPng`, `renderDocToPdf`). Both share `render2d.ts`. In the app, a drawing's PDF wraps the stacked PNG in an `<img>` document and cuts it onto Letter pages through `htmlToPdf`; the CLI emits one PDF page per drawing page. Details are on the [drawing page](../drawing/overview.md#export-a-drawing).

### Note ink

`inkifyMarkdown()` in `inkHtml.ts` scans a note for draw fences and rasterises each one to a transparent PNG through `deps.drawingToPng` with a `box` argument, whose width is `INK_LOGICAL_W` (680). It then rewrites the markdown before rendering. An attached fence wraps the annotated block in a `position: relative` container with the picture absolutely positioned at `width: 100%; height: <its own px>`, which maps x onto the column and keeps y unscaled. A standalone fence is a block image at `width: 100%; height: auto`. A fence with nothing above it to decorate becomes a zero-height overlay. A note with no ink is unchanged.

Source: `app/src/ExportView.tsx`, `app/src/export/exporters.ts`, `app/src/ui/table/exportTables.ts`, `app/src/ui/table/loadImage.ts`, `app/src/ui/table/cssUrl.ts`, `app/src/errorReport.ts`, `app/src/recordError.ts`, `app/src/export/types.ts`, `app/src/export/formats.ts`, `app/src/export/options.ts`, `app/src/export/pageBreaks.ts`, `app/src/export/blankLines.ts`, `app/src/export/pageGeometry.ts`, `app/src/export/cssColor.ts`, `app/src/export/resolvePalette.ts`, `app/src/export/exportTheme.ts`, `app/src/export/paperHues.ts`, `app/src/export/baseView.ts`, `app/src/export/baseTable.ts`, `app/src/export/rowsHtml.ts`, `app/src/export/mdTable.ts`, `app/src/export/sheetHtml.ts`, `app/src/export/viewHtml.ts`, `app/src/export/calendarHtml.ts`, `app/src/export/calendarCss.ts`, `app/src/ui/ascii/cellEdgesMount.ts`, `app/src/ui/ascii/typeCellEdges.ts`, `app/src/export/csvTable.ts`, `app/src/export/htmlToPdf.ts`, `app/src/export/listMarkers.ts`, `app/src/export/pdfPrint.ts`, `app/src/export/printCss.ts`, `app/src/export/htmlTemplate.ts`, `app/src/export/inkHtml.ts`, `app/src/export/drawingRaster.ts`, `app/src/export/download.ts`, `app/src/export/docFontCss.ts`, `app/src/export/fontFaceCss.ts`, `app/src/export/windowFonts.ts`, `app/src-tauri/src/print_pdf.rs`, `app/src/bases/cardBodySplit.ts`, `app/src/tabIds.ts`, `cli/src/commands/export.ts`, `cli/src/docFontCss.ts`, `cli/src/katexCss.ts`, `core/src/render/htmlRaster.ts`, `core/src/render/chromeSession.ts`
