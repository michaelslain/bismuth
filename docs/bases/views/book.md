# Book view

A book view turns the pages of a scanned notebook, a photo album or a stack of PDFs: each row of the base names one page file, and the view shows them as pages (`pages`), as transcriptions (`text`), or with each page's picture beside its transcription (`side`), either in one long column (`scroll`) or a page at a time (`flip`). The same reader opens any single image or PDF, see [read one image or PDF as a book](#read-one-image-or-pdf-as-a-book), and any `.epub`, see [read an epub](#read-an-epub).

```json
{"type":"base","view":"book"}
{"page":"[[scans/notebook-01.jpg]]"}
{"page":"[[scans/notebook-02.jpg]]"}
{"page":"![[scans/appendix.pdf]]"}
```

The first line is the config, and each later line stores one page. The book owns its rows, so the config has no `source:`. An image row is one page; a PDF row is one page per PDF page, and an epub row one page per chapter. Row order is page order: reorder, add or remove pages in the [page sorter](#edit-the-pages), or by editing these lines in the base's source view. Removing a page removes its row, never the file.

## Book config keys

Every key below is a top-level key beside `view: book`.

| Key | Type | Allowed values | Default | Effect |
|---|---|---|---|---|
| `view` | string | `book` | `table` | Selects this view |
| `page` | string | a property id such as `scan` or `note.scan` | `page` | The column holding each row's page file |
| `bookLayout` | string | `spread`, `single` | `spread` | Two pages side by side when the pane fits them, or always one page |
| `bookMode` | string | `pages`, `text`, `side`, `scroll` | `pages` | The pages, their transcriptions as text, or each page beside its text; `scroll` is `pages` with `bookFlow: scroll` |
| `bookFlow` | string | `scroll`, `flip` | `flip` for `pages` and `text`, `scroll` for `side` and `scroll` | One long column, or a page at a time (`pages` turn as a book, `text` is a paged sheet) |
| `bookDark` | boolean | `true`, `false` | `appearance.pdfDarkMode` | Draws the pages dark, as the PDF viewer's dark mode does |

An invalid `bookLayout` reads as `spread`, an invalid `bookMode` reads as `pages`, an invalid `bookFlow` reads as its default, and a `bookDark` that is not `true` or `false` is ignored.

## What a row stores

A row's page column holds a vault path, a wikilink or an embed. All of these name the same kind of page:

| Stored value | Page |
|---|---|
| `scans/c.png` | the image at that path |
| `[[scans/a.jpg]]` | the image at `scans/a.jpg` |
| `![[b.pdf]]` | every page of the PDF `b.pdf` |

A wikilink is read as a vault path, not looked up by name, so write the folder too. A row whose own note is the companion of an image, PDF or epub (`x.jpg.md`) uses that file when its page column is empty. A row whose value is a note, or is empty, is skipped and shows no page.

## How a PDF row expands

A PDF row contributes one page per PDF page, in order, so a three-page PDF between two images makes a five-page book. A PDF whose page count is not known yet shows as one page until it loads. An epub row expands the same way, one page per chapter.

## Spreads and page size

In `spread` layout the first page sits alone on the right, like a front cover. The pages after it pair up, 2 with 3, 4 with 5 and so on. When the book has an even number of pages the last page sits alone on the left. In `single` layout each turn shows one page.

Pages sit straight on the pane's background, the way a reading app shows them: no page edges, no spine line and no shadows, so the margins inside each page are the only gutter. In `pages` mode the pages on screen set the size: the wider of the two pages shown, kept between 1:2 and 1.6:1, so each page fills its half of the pane and neither is cut; a spread of portrait pages fills the height even when the book opens with a wide photo. The narrower page of a mixed spread sits against the spine with the background around it (centred in `single` layout). The spread scales to fit the pane's height or width, whichever runs out first.

The page number sits centred under the book in `pages` mode: `2–3 of 8` on a two-page spread, `1 of 8` for a page on its own.

Two pages need at least 280 px each, so a narrower pane shows one page whatever `bookLayout` says.

The sliders button at the end of the view bar opens the display panel. Its `layout` row picks `auto`, two pages when the pane fits them, or `single`, one page at a time. `single` is saved as `bookLayout: single`; `auto` removes the key. Its `text size` row sets the type size of `text` and `side`.

## Turn the page

To jump to a page, click the page number in the view bar, or the one under a flipped page, type a number and press Enter; Escape leaves the page alone. A number past the end lands on the last page. The book reopens on the page you left it on, in every reading mode.

In `pages` mode, turn a page by key, click or drag:

- Press the `book-next-page` or `book-prev-page` keybinding, `ArrowRight` and `ArrowLeft` by default. Both are rebindable in `.settings`. They do nothing while the cursor is in a text field.
- Click in the outer third of a page.
- Drag a page from its outer half toward the spine. Letting go past the spine completes the turn; letting go before it lets the page fall back.

The page curls as it turns, in a fraction of a second. A press while a page is turning the same way waits behind it rather than cutting it short. Waiting turns run back to back, quicker the more are waiting, so flipping fast moves through the book in one smooth run; a few turns can wait, and a press past that is dropped. A press the other way ends the running turn at once and turns back. With the system's reduce-motion setting on, pages swap without the curl. A turn stops at the first and last spread.

### Turn a paged text page

In `text` with `flip`, pages turn only from the outer fifth of each page, so the rest of the page stays a text surface:

- The left page's left fifth turns back (its cursor is `w-resize`) and the right page's right fifth turns forward (`e-resize`). A single page has both fifths. The rest of the page has the `text` cursor and selects like any text; a selection dragged from it reaches into the fifths' words.
- A click in a fifth turns with the page curl.
- A click while text is selected, a double-click, or a press that moves more than 4px never turns.
- A press that starts in a fifth and moves more than 4px is a drag: the page curls under the pointer, and past half way it completes on release, else it falls back.
- At the first or last spread, a click in that fifth nudges the sheet 4px toward the clicked edge and back; the turn keys nudge the same way.
- The `book-next-page` and `book-prev-page` keys turn a whole spread with the curl. In a split, only the focused book answers its keys. A held key turns without the curl, and with the system's reduce-motion setting on, spreads swap without it.

### The resting bar

While you read a flipped book, `text` with `flip` or `pages` with `flip`, the view bar rests faint: its title and readouts draw at `--faint`. Hovering the bar or focusing inside it wakes it in both modes; in `text` with `flip`, tapping the middle of a page wakes it too, and in `pages` with `flip` a tap on a page does not. A woken bar's title reads `--fg` and its readouts `--text-muted`. The bar's opacity stays at 1 throughout.

## Add pages

Drop images or PDFs onto the book, or pick them with the `+` (add pages) in the view bar or `[ + pages ]` on the empty book. Each file is copied into the vault's attachment folder (the `attachments:` settings choose where) and gets a row at the end, in the order dropped. Other file types are skipped with the toast `only images and PDFs can be pages`.

A book with a `source:` takes its pages from that source, so dropping files onto it adds nothing and shows a toast saying so.

## Edit the pages

The page sorter adds, moves and removes pages. Open it with the grid icon (`edit pages`) in the view bar; it shows every page as a thumbnail with its number under it.

- Drag a page to move it. The page dims, a tag naming it rides under the pointer, and an accent line marks where it lands; dropping on the `[+]` tile puts it last. Holding it near the top or bottom edge scrolls the pages, and Escape puts it back.
- Hover a page and press its `[x]` to remove it. The `undo` on the toast that follows puts it back.
- The `[+]` tile after the last page picks images and PDFs to add at the end; dropping files between two pages adds them there.
- `+ blank page` adds an empty page, on a PDF read on its own.
- `merge a new version`, on a PDF read on its own, picks a newer copy of the PDF: every page takes the newer picture and keeps your marks, pages written on since are tagged `updated` and new ones `new`. The `merge by` row of the display panel picks whether the algorithm or ai matches the pages. [Merge a newer version of a PDF](../../vault/pdf-merge.md) describes the merge.

Nothing is written until `save`; `cancel` leaves the book as it was. In a book base, `save` edits the base's rows: a removed page's row is deleted, an added file is copied into the attachment folder and gets a row, and the rows are put in the sorter's order. One tile stands for one row, so a PDF row moves and goes as a whole and its tile reads `lecture.pdf // 12 pages`. A book with a `source:` has no sorter.

On a PDF read on its own, `save` rewrites the PDF itself: one tile is one PDF page, and each page's highlights, ink, bookmarks and transcript move with it. If another program changes the PDF's pages while the sorter is open, `save` writes nothing and the sorter starts over from the pages on disk. Only JPEG, PNG and PDF files can be added to a PDF. [Rewrite a PDF's pages](../../vault/pdf-pages.md) describes the rewrite and its `bismuth pdf pages` command. An image read on its own has no sorter.

## Transcription

A page's text is its transcription. With `transcription.auto` on, the default, opening a book reads every page that has no text, and so does adding pages; a failure there is silent and the page keeps its `[ transcribe ]` cell. With `transcription.auto` off, nothing runs until a button below is clicked.

A transcript lives in the page file's companion note (`<file>.<ext>.md`), between markers, so keyword search and semantic search find it. The companion note is described in [companion notes](../../vault/frontmatter.md#companion-notes-frontmatter-for-binary-files-imagespdfs); engines, options and the `bismuth transcribe` command are in [Transcribe pages and handwritten scans](../../vault/transcription.md).

While some pages have no text and nothing is running, the first tool in the view bar is a `transcribe 3 pages` button (`transcribe 1 page` for one page). Clicking it starts the run and the button goes; it returns when pages are left without text. Both the automatic run and the button use the engine in `transcription.engine`.

### Transcribe the whole document

The `transcribe all` icon in the view bar reads every page again with the reader you pick, including pages that already have text. It sits in the book's bar and, on a single PDF or image, in the bar of the scrolled viewer too. Its menu has three rows, such as `transcribe all 59 pages with ai`: `with ai`, `with the math reader` and `on-device`. A single image's rows read `transcribe with ai` and so on.

When any page already has text, the menu asks first (`replace the text of 59 pages?`), since the run replaces typed corrections as well. `keep the text` starts nothing. The text of a page is replaced as that page finishes, so a cancelled run leaves the unread pages as they were. The icon is disabled while a run goes.

### Progress and cancel

While a run goes, the readout beside the title reads `3/12 // transcribing 4 of 12 // about 2 min left`, with `[ cancel ]` after it. The scrolled viewer of a single PDF or image shows the same progress and `[ cancel ]` after its page number. Both counts are pages of the same book. Before the first page finishes the estimate is absent, and under a minute reads `under a minute left`. `[ cancel ]` stops the run at once and shows the toast `stopped transcribing <file name>`; pages already read keep their text, the rest return to `not transcribed`.

Each page's divider shows its own status at the right end:

| Status | Shows |
|---|---|
| read | the reader that produced the text: `on-device`, `math reader` or `ai` |
| waiting | `queued` |
| being read | `reading // math reader` (the reader at work) |
| failed | `failed // <reason>` in red, then `[ retry ]` |
| no text, no run | `not transcribed`, then `[ transcribe ]` |

A page whose text goes away after a run read it (its companion note deleted, or its text removed from outside the book) shows `not transcribed` again, not the reader that read it.

A page that is waiting or being read shows `no text yet` where its text will appear, and the text arrives in place without moving the scroll.

### Math

A run that finds pages that look like math, with `transcription.math` at `ask` (the default), keeps their fast on-device text and asks as soon as the first one is found, while the other pages keep reading. The dialog is titled `page transcriber`, opens with `this page has math` (or `3 pages have math`, the count growing as the run finds more) and asks how you want them transcribed, then lists the three readers as a table, best first, each row giving where it runs, how long the pages take and how good the result is: `read it properly` (your ai, about 15 s a page, best) re-reads those pages with the ai backend; `math reader` (this Mac, about 15 s a page, good) re-reads them with the math reader, or an ai backend where it is missing; `go fast` (on-device, instant, rough), `[x]` or Escape keeps the text there. The choice covers the whole run, including math pages found later. Opening a book also looks at pages the on-device reader transcribed earlier: once a session, those whose stored text looks like math join the same prompt (with `transcription.math` at `careful` or `ai` they are re-read without asking, and at `fast` they are left). With `make this the default` ticked, the choice is saved as `transcription.math` and the prompt stops appearing: `ai` for read it properly, `careful` for math reader, `fast` for go fast. When the math reader is not installed yet, a line under the table says `first time only: the math reader downloads 1.2 GB`, and only `math reader` installs it first while the readout ends with `// setting up the math reader`; see [Install Marker](../../vault/transcription.md#install-marker).

### The page menu

Right-click a page in `pages` mode, a section in `text` or `side` mode, or a picture in `side` mode, for the page's menu: `read again on-device`, `read again with the math reader` and `read again with ai` read only that page again with that reader, replacing its text and showing its status in the divider. The pane's own rows (split, close) follow below them in the same menu. A failed run shows a toast with the server's message.

## Fix a page's text

In `text` with `scroll` and in `side` mode every section is an editable field; `text` with `flip` is read-only apart from [highlights](#highlight-words), so switch `move by` to `scroll` to type. Click to put the caret there and type, and undo and redo with Mod+Z and Mod+Shift+Z; the text is written into the page file's companion note in place of that page's transcript a moment after typing stops, and only that page is written. Clearing every word removes the page's text, so the page shows as not transcribed. Typing that is not saved yet when another window rearranges a PDF's pages is refused, with a button that copies it. `bismuth transcript set` writes a page's text from a shell; see [Transcribe pages and handwritten scans](../../vault/transcription.md).

## Text mode

The sliders button in the view bar opens the display panel. Its `show` row picks what shows: a page (`pages`), a page of text (`text`) or two columns (`side by side`). For a PDF read on its own, its `merge by` row picks what matches the pages when you [merge a newer version](../../vault/pdf-merge.md). The panel is away while the page sorter is open. How it moves is the panel's `move by` row: `flip` (a page at a time, the default for `text`) or `scroll` (one long column). The choices are saved as `bookMode` and `bookFlow`.

The type is the prose font (`appearance.proseFont`, the font notes are set in), sized by the `text size` row of the display panel, which is `‹ 100% ›` (the same steps as a PDF's zoom) and is saved as `reader.textScale` for every book. `text` and `side by side` are disabled, with the tooltip `no page is transcribed yet`, while no page has text and nothing is transcribing; a single image or PDF opened on its own can always pick them. A book opens on the page it was left on, and how far into that page's text, across restarts.

### Flip: a paged sheet

`text` with `flip` lays the text out as a book. A square-cornered sheet on `--surface-2`, with no shadow, sits centred on the pane's `--editor` ground. A spread has two pages with a 1px `--border` rule down the binding; the pane shows a spread when it holds two text columns of at least 45 average characters each beside the sheet's margins, and otherwise one page on the same sheet. `layout` in the display panel can force `single`.

- **Body text** is 16px at `reader.textScale` 1 on a 24px line grid, in a column at most 430px wide, both scaled by `reader.textScale`. It is justified and hyphenated, and every line sits on the grid.
- **Paragraphs** follow each other with no blank line and open with a 1.5em indent, except a section's first paragraph and any paragraph that follows an opener, a heading, a figure, math or a rule; quotes and list items take no indent.
- **Headings and math** stay in the flow; a figure shows inline and centred, at most as tall as the page's text, snapped down to a whole number of lines, and never splits across pages.
- **An opener** starts an epub chapter's first page: its title centred in a slot three body lines tall, in the heading size and the prose font. While an opener is on screen, neither page of that spread shows a running head.
- **Running heads** sit one line above the text. On a spread, the book title is at the left page's outer top corner and the chapter title at the right page's outer top corner; on a single page, the chapter title is centred. A PDF read as text shows the file name without its extension on the left and the section's label (`page 3`) on the right.
- **Page numbers** are book page numbers, one line below the text: at each page's outer foot corner on a spread, centred on a single page.
- **The end page.** The last spread starts on a real spread start. On a spread of a book with an odd number of pages, the last spread shows one page and the empty right page reads `end // <book title>`, centred.

The bar's readout names the chapter and the pages on screen: an epub reads `Economy // 7–8/412`, a PDF read as text `7–8/412`, and a single page `7/412`. The last spread of a book with an odd number of pages shows one page and reads `N/N`. While any section's page count is an estimate the total reads `~412`. The page part is a `PageReadout`: click it, type a page, and press Enter to go there. [Turn a paged text page](#turn-a-paged-text-page) lists how pages turn.

Page counts of sections not yet laid out are estimates from their length; they become exact as the sections are measured. Resizing the pane to one page and back, or changing the text size, keeps the first word that was on the left page on screen. The book reopens on the page it was left on, at the same first word.

### Scroll: the editable column

`text` with `scroll` shows the transcriptions as one scrolling column on the pane's own background, at the width of a note and centred. Each page is a section that starts with a divider row: `page 3` at the left in muted text (`<file name> // page 3` in a book spanning several files), the page's status at the right, and a rule under the row. A lone image has no divider. The text below renders like a note: headings, lists, tables, `$math$` and `$$math$$` typeset, and `==marks==` tinted. This is where text is fixed: every section is an editable field, and a checked transcription is reviewed here ([fix a page's text](#fix-a-pages-text)). The page-turn keys scroll the column to the page before or after, and a resize keeps the first words on screen where they were.

When a page's text changes from outside while the book is open, by an agent or another window, the page shows the change. A page with typing not yet saved keeps the typing. A line typed as `### Page 3` stays ordinary text on its page; the companion note stores it with a backslash in front.

Switching what shows, or between `scroll` and `flip`, keeps the page you were reading: `text` and `side by side` open on the page the book was on, and `pages` opens on the page at the top of the text. Switching between `flip` and `scroll` keeps the chapter and about the place in it. The flow stays as it was when you pick what shows, so a book that flips its pages flips its text too.

`side by side` with `flip` keeps its own page controls, described under [side by side](#side-by-side).

## Side by side

`side by side` shows each page's picture on the left, about half the pane, and that page's section on the right with the tops aligned, in one scroller: scrolling anywhere scrolls both. Below 720 px of pane width the picture keeps its place beside the text, at about two fifths of the row. The readout follows the row at the top (`4/12`), and the page-turn keys scroll to the page before or after. With `flip` it shows one page and its text at a time, the picture and the text set as an open book: the picture against the spine, and one leaf turning over it, the next page's picture on its back once it is past the spine, so a forward turn never covers the text, turned by the arrows under it or the page-turn keys: the picture fits the pane and stays in view, and the text scrolls on its own beside it.

Selecting text in a section draws boxes over the matching lines on that page's picture, and clears them when the selection empties. Clicking a line on the picture puts the caret at the start of that line's text and tints it for about a second. In `text` mode, right-click with a selection and choose `show on page` (the first row of the menu) to open side by side at that page with the boxes drawn. Line boxes come from on-device recognition; where it is unavailable no boxes are drawn.

## Highlight words

In `text` with `flip`, select words on a page and press the bar's `highlight` button, or Mod+Shift+H (the `highlight-text` keybinding), to wrap them in `==…==` in the page's transcript in its companion note. The page stays on screen and the words are tinted as text mode tints a mark. A selection inside a mark unwraps it, a selection across several paragraphs marks each paragraph's part, and with nothing selected the button does nothing.

In `text` with `scroll` and in `side by side`, select words in a section and press the `highlight` button to wrap them in `==…==`; with the selection inside a mark, the button unwraps it. A mark is tinted, and its `==` delimiters show only while the caret touches it. A selection lies inside one section, so it marks one page. The mark is saved in that page's transcript in its companion note, so search sees it.

## Dark pages

The moon icon (`dark pages`) in the view bar draws every page dark: white paper turns near-black and dark ink near-white, while colours keep their hue, as the PDF viewer's dark mode draws a PDF. On a PDF page, photos keep their own colours, the same photos the PDF viewer keeps. It applies to scans and PDF pages in `scroll` and `pages` mode and to the pictures in `side by side`; the text keeps the theme's colours. In a book base the choice is saved as `bookDark`; with no `bookDark` key the book follows `appearance.pdfDarkMode`. On a single image or PDF it is the same per-file flag as the PDF viewer's moon, so the viewer and the book agree. In `text` with `flip`, which draws no page, the moon stays in its place, disabled.

## Scroll

`pages` with `scroll` shows every page in one column at the pane's width, up to 760 px, top to bottom, each page at its own shape. Pages draw as they come near the view, so a long book costs only what is on screen. The readout names the page at the top of the view (`3/10`), the page-turn keys do nothing, and switching to `flip` opens the spread holding that page. The choice is saved as `bookFlow: scroll`.

## Zoom a page

A PDF or image zooms to 800% wherever it is read in preview: the scrolled PDF view, the image tab, the in-note PDF embed, and the reader's flipped `pages` and `side by side`. The view bar carries `‹ 100% › fit`, where 100% is fit width and `fit` returns to it. `+` disables at 800%, and `−` at the surface's smallest zoom: 25% for a scrolled PDF and an embed, fit width for an image, flipped pages and `side by side`.

Pinch and Ctrl/Cmd+wheel zoom around the pointer, so the point under it stays put. In flipped `pages` and `side by side`, zoom enlarges the page picture and the pane pans on both axes. In a narrow pane the steps move into the bar's `[≡]` menu as `page zoom`; `fit` stays on the bar.

`text` mode has no page zoom (its `text size` row sets the type), and neither does a book base's `pages` with `scroll`: the zoom controls stay in their place, disabled, with the reason as their tooltip. Switching between modes of one file keeps its zoom. A PDF or image opened on its own returns to the zoom it was left at when it reopens, and an in-note embed's zoom is not saved.

A zoomed page stays sharp. A PDF page paints at most one fixed pixel budget, and a page larger than that shows a coarse picture of the whole page with sharp tiles over the part in view. The reader paints the part of a page that is in view at full density, from the PDF or the image's own pixels, over the soft picture underneath. Dark pages keep photos in their own colours at every zoom.

## Read one image or PDF as a book

An image or PDF opened in its own tab has the same sliders button, and its panel has the same `show` and `move by` rows:

- `pages` with `scroll` is the file's viewer, with [zoom](#zoom-a-page), find, the draw and highlight tools and scratch paper.
- `pages` with `flip`, `text` and `side by side` open the book reader over that one file, with this page's bar: page turns, text mode and its display panel, highlights and bookmarks. A PDF is one page per PDF page; an image is one page. There is no `+` to add pages.

The tools keep one order in every mode: the mode's own (draw and scratch paper in the viewer; edit pages and find in the reader), then highlight, bookmarks, dark pages, zoom, transcribe, the desktop app's open and reveal, and the display button last. A tool two modes share stays in the same spot when you switch, and the page number stays beside the file name.

Switching between the viewer and the book lands where you were reading: the book opens on the page the viewer shows (`text` and `side by side` at about the same point in that page), and the viewer returns to the page the book was on, scrolled about as far into it. `text` is available for a file on its own before it has any text: its pages show as not transcribed yet while transcription runs (with `transcription.auto` on). Both picks, the zoom and a `single` layout are remembered per file on this device, from the moment you pick them: the file opens that way from the file tree, a link, search or a restored tab, in every window, and after a restart. The view follows a file you rename or move, and a newer copy put at the same path keeps it. A file opens as `pages` with `scroll` until you pick otherwise.

## Read an epub

An `.epub` file in the vault shows in the file tree with a book icon and opens in its own tab as the book reader in `text` mode, paged: a sheet of book pages, a spread when the pane is wide enough. A saved `move by: scroll` gives one scrolling column with one chapter per section instead. It is the same reader as a PDF's `text` mode, so the display panel, the text size and the highlight button work as described in [text mode](#text-mode).

```bash
bismuth highlights b.epub
```

```text
b.epub: 1 highlight

chapter 1 // First: "beta gamma"
```

- **Chapters are runs of pages.** Each spine chapter starts on a fresh page that opens with its title. A chapter the book leaves untitled takes its first heading as its title, and opens on its text when it has none. The cover is the jacket alone, with no title, running head or page number. Page numbers count the book's pages. The bar's readout is `Economy // 7–8/412`: the chapter on screen, the pages shown and the book's total, with `~412` while any chapter's count is an estimate. With `move by` set to `scroll`, the readout is `ch. 3/12` and the page-turn keys step by chapter.
- **[Contents](#contents) and [find](#find-in-a-book)** are icons in the bar.
- **No page pictures.** `pages` and `side by side` are disabled in the `show` row, with the tooltip `an epub has no page pictures`. There is no `dark pages`, page zoom, `transcribe all`, `add pages` or page sorter, and no `read again` for a chapter.
- **The book reopens on the page you left it on**, across restarts, at the same first word.
- **Figures show inline.** A chapter's images draw in the text, centred and fitted to the page. An image with an external address or an embedded `data:` address shows its alt text instead.
- **Chat knows the chapter.** The chat's editor context names the chapter in view, such as `chapter 3 of 12 (The Spice) of a/book.epub`.

### Contents

The `contents` icon in the bar shows for an epub with more than one chapter. It opens a menu at the button with one row per chapter: the chapter's title (`chapter 3` when untitled) and, in `move by: flip`, its book page number in the detail column, `~7` while the number is an estimate; in `scroll` the rows carry no page number. The chapter on screen carries a check mark. Picking a row goes to that chapter's first page.

### Find in a book

In any book read in `text`, an epub or not, the `find` icon in the bar, or Mod+F (the `find` keybinding), opens a find row at the top of the reader with the field `find in book`. The row shows the match count as `3/12`, or `No results` when nothing matches, and carries `previous match`, `next match` and `close find`. Enter (the `ui-confirm` keybinding) goes to the next match and Escape (`ui-dismiss`) closes the row. Each match shows its page with the matched words flashed.

Matching ignores case and runs over the words as drawn, so `christian state` finds `*Christian* state`.

### Where an epub's text lives

The first time an epub opens, Bismuth extracts each chapter's text once, with no OCR and no AI, into the book's companion note `<file>.epub.md` as its transcript, marked `transcribed: epub`. The epub file itself is never written. Search, semantic search, `bismuth ask` and AI chat read the companion's text, and a semantic hit names the book.

Opening the book again extracts only chapters that have no text, so hand edits and highlights in the other chapters stay. `bismuth transcribe b.epub` replaces every chapter it covers, marks included, unless it carries `--missing`; see [an epub's text is extracted](../../vault/transcription.md#an-epubs-text-is-extracted-not-transcribed).

### Highlights, bookmarks and tags in an epub

- **Highlights** are `==marks==` in the companion's transcript, made with the bar's `highlight` button on selected words, or Mod+Shift+H (the `highlight-text` keybinding), as in [highlight words](#highlight-words). `bismuth highlights b.epub` lists them as `chapter N // <title>: "<quote>"`, or `chapter N: "<quote>"` for an untitled chapter; `--json` prints `{ path, sidecar, count, highlights }`, each highlight carrying `chapter`, `title`, `id`, `text` and `store`.
- **Bookmarks** live in the book's `<file>.epub.draw` sidecar, and the [bookmarks panel](#bookmarks) labels a new bookmark with its chapter's title (`chapter 3` when untitled) and shows `ch. 3` where a PDF row shows `p.3`. Bookmarks go by chapter (`Bookmark this chapter`), and jumping to one opens that chapter's first page.
- **Tags** go in the companion's frontmatter: `bismuth prop set b.epub tags '["fiction"]'`. The tag strip shows above the reader only when the book has tags.

## Bookmarks

The bookmark icon in the view bar opens the bookmarks panel on the right. Its header has a `+` that bookmarks the page on screen (in `pages` mode, the left page of a spread), labelled `Page 12` after its place in the book. Every bookmark in the book is listed in page order. Click a row to jump to its page, double-click or use the pencil to rename it, and use the hover `[x]` to delete it. A jump in `text` or `side by side` mode scrolls to that page's section.

Bookmarks are stored where the PDF preview keeps them, in the page file's `<file>.draw` sidecar (page 0 for an image, the PDF page for a PDF). A bookmark added on a PDF page shows in that PDF's preview panel, and one made in the preview shows in the book.

## Highlight a region

In `pages` mode, the `highlight` button in the view bar arms the highlighter. While it is armed, dragging over a page draws a translucent box in the current colour and releasing saves it, and clicking a box removes it. The button disarms after each box. Without arming, the pointer turns into an X over a box and the box deepens with a short fade: click to remove it, and press `undo` on the toast to put it back. A drag that starts on a box still turns the page. Right-click it for the colour menu, the same colours and the same current colour as the PDF preview; the button's icon is drawn in that colour.

A box is stored where the PDF preview stores highlights for that file: inside a PDF as a standard highlight annotation, in the sidecar for an image or for a PDF that cannot be rewritten. Boxes made in the preview show in the book, and so do boxes another program or window adds to or removes from the PDF while the book is open. On a Mac the transcript lines under a new box also gain `==marks==` in the page's companion note; elsewhere only the box saves.

Mod+Z and Mod+Shift+Z (the `ink-undo` and `ink-redo` keybindings) undo and redo bookmark and box edits for the pages on screen, last edit first. Inside a transcript section they undo and redo the typing instead.

## Failure modes

- If the `page` column names a note, a missing property or an empty cell, the row is skipped without an error and the book is shorter than the row count.
- If `bookLayout` is misspelled, the view uses `spread`.
- If a page file is missing, its page shows `missing: <file name>` on blank paper and the book still turns.
- If a page's wikilink names a file without its folder (`[[a.jpg]]` for `scans/a.jpg`), the page shows as missing.
- If an epub is not a readable zip with a package document, the reader's chapter list fails with `EPUB_INVALID` and status 400, and the book shows no chapters.
- If a chapter has no text to extract, its section is empty; the book still turns.

## How it works

`bookPageRefs` in `core/src/bases/bookPages.ts` reads each row's page column with `resolveProperty` and keeps the rows whose value is an image, PDF or epub path (`isImagePath`, `isPdfPath`, `isEpubPath`), falling back to `binaryForCompanion` on the row's own path. `expandLeaves` turns those refs into one leaf per image and per PDF page, given each PDF's page count. `spreadFor` maps a leaf to the pair shown with it, and `stepSpread` returns the first leaf of the next or previous spread. All four are pure, so the app and the server share them.

When a PDF in the book is rewritten (`onPdfReplaced`), `recheckPages` in `BookView` compares the fingerprint of its pages with the one last read and reads the pictures, page count and text again when they differ; it reads the highlights again either way, since a PDF with the same pages may hold other highlights. Edits made while it asks are held, then applied to the same pages or dropped with a message.

`normalizeView` in `core/src/bases/parse.ts` reads `page`, `bookLayout`, `bookMode` and `bookFlow`; `BASE_VIEW_KINDS` in `app/src/baseViews.ts` lists the kind in the New Base menu, and `baseTemplate('book')` writes no `source:`.

In the app, `BookView` (`app/src/bases/BookView.tsx`) reads either a base's rows or, given `files`, page files on their own; `ReadModeSwitch` is the `show` row, `FlowToggle` the `move by` row, `FlipNav` the arrows under a flipped page, and `BookScroll` draws the column from the same faces as the turns. `PreviewView` (`app/src/PreviewView.tsx`) mounts `BookView` over the open file for everything but `pages` with `scroll`, swaps its `PreviewBar` for the book's bar slots, and keeps the viewer mounted out of sight; both draw in one `PreviewFrame`. `ReadingTools` (`app/src/preview/ReadingTools.tsx`) owns the order of the tools for the viewer and the reader, and each hands it its own as `ToolGroup`s; `ReadingPlace` is the chapter, page and progress beside the title. `previewViewMemory.ts` remembers both picks per file. `BookView` keeps its leaf with `createLeaf` and `createLeafNav` (`app/src/bases/book/createLeafNav.ts`) and its text size with `createTextScale` (`app/src/bases/book/createTextScale.ts`), lays out the spread with the pure helpers in `app/src/bases/bookNav.ts`, rasterises pages through `app/src/bases/bookFaces.ts` (images by asset URL, PDF pages through pdf.js, with at most twelve faces kept: the spread on screen, one either side and a burst of waiting turns ahead), and draws a turn with `PageTurnLayer`, a WebGL page mesh bent by `app/src/bases/pageCurl.ts`; turns that wait behind the running one start on the same layer through its `turnKey`, so a burst keeps one WebGL context. `text` with `scroll` mounts `TranscriptDoc` (one `TranscriptSection` per page, only the sections near the view mounted) and `side` mounts `SideBySide`, whose rows pair a `BookPageImage` (with a `LocateLayer` for boxes and clicks, lines from `transcriptLocate.ts`) with the same `TranscriptSection`; `PageStatus` draws each divider's status; a `==mark==` is toggled by `transcriptMarks.ts`; `transcription.ts` polls the server's per-file job (`/transcribe/job`) for progress, cancel and the mid-run math question, and `MathPrompt` asks it; `bookIntake.ts` copies dropped files and writes rows, `BookPageEditor` is the page sorter (it drags with pointer events, which the app's WKWebView delivers where HTML5 drag-and-drop does not, its slot and edge-scroll geometry in `pageSortDrag.ts`, its tag the shell's `DragGhost`; in the desktop app it takes Finder files from the forwarded native drop, `bismuth-native-drag`, at the slot under the pointer; its base row writes planned by `bookRowPlan.ts` and applied one at a time by `saveBookRows` in `app/src/bases/book/saveBookRows.ts`; a lone PDF saves through `api.pdfPages`, after which every cached face, document and annotation store of the file is dropped and read again through `retireAnnotationStore`), each section saves through `api.setTranscriptPage`, `darkPage.ts` turns faces and text colours dark with the same transform as the PDF viewer's CSS filter, the page's right-click rows reach the pane menu through `app/src/paneMenuExtras.ts`. `bookFaces.ts` marks a PDF face's photos through `app/src/preview/pdfDarkImages.ts` so a dark face draws them back as printed. `BaseView` mounts the view with the base's sorted rows.

In the app, the paged reader is five pieces over the pure modules. `app/src/bases/bookProse.ts` parses one section's markdown into blocks of runs that keep their source offsets, and holds the highlight toggle and find over that source. `app/src/bases/bookPages.ts` is the page arithmetic: `pageGeometry` fixes the text box and column from the pane and `reader.textScale`, `pagedSpread` and `stepPaged` pick the pair of pages shown, `runningHeads`, `pagedReadout` and `contentsRows` build the heads, the bar's readout and the contents menu, and `fracOf` and `offsetOf` carry a position through a re-measure. `PageFlow` (`app/src/bases/PageFlow.tsx`) lays one section's blocks into CSS columns, a page a column, and answers which source offset starts each page. `PagedSheet` (`app/src/bases/PagedSheet.tsx`) is the paper sheet: it places the heads, the folios and the binding rule, and owns the turn zones, the drag and the edge nudge. `PagedBook` (`app/src/bases/PagedBook.tsx`) is the reader: it measures each section, keeps the position as a source offset so a resize or a text-size change lands on the same word, maps a selection to a highlight, and drives turning. `PagedNeighbour` (`app/src/bases/PagedNeighbour.tsx`) keeps the spreads before and after the one shown laid out unseen, and `composeFace` (`app/src/bases/composeFace.ts`) draws their pictures, so a drag's page curl has the arriving page from its first move. `BookFind` is the find row. The bar's resting look is the `quiet` prop of `ViewBar` (`app/src/ui/ViewBar.tsx`), which `BookView` sets while a flipped book is read.

Page zoom is one `createPreviewZoom` controller (`app/src/preview/createPreviewZoom.ts`) per surface, with `max: 8`; `PdfZoom` (`app/src/preview/PdfZoom.tsx`) is the `‹ 100% › fit` group, and `zoomGesture.ts` turns a pinch or Ctrl/Cmd+wheel into a zoom factor. `PreviewView` owns the zoom of a file opened on its own and hands it to `BookView`, so the reader and the viewer share it, and `previewViewMemory.ts` restores it per file. The scrolled PDF view and `PdfEmbed` (`app/src/editor/PdfEmbed.tsx`) take a minimum of 0.25, and the reader takes fit as its floor. `anchorPageZoom` (`app/src/bases/book/anchorPageZoom.ts`) moves the reader's scroller by however far the point under the pointer went, so it stays under the pointer after the pages re-lay out.

`rasterPlan` in `app/src/preview/pageRaster.ts` keeps each PDF page's base canvas under `PAGE_PIXEL_BUDGET` device pixels by lowering its scale, and splits a page over the budget into tiles of a quarter of the budget each. `PdfPageCanvas` paints the tiles that touch the visible region (`visibleTiles`, nearest the centre first) once scrolling and resizing settle, over the base, so a page is never blank while tiles load. In the reader, `createPageWindow` (`app/src/bases/createPageWindow.ts`) tracks the part of a page picture in view inside its scroller, `windowFor` in `app/src/bases/pageWindow.ts` grows it by a margin and snaps it to a grid so a small scroll repaints nothing, and `PageSharp` (`app/src/bases/PageSharp.tsx`) paints that window at `windowScale`, which lowers the density so no side passes `WINDOW_MAX_PX`.

Annotations go through the same store the PDF preview uses: `acquireAnnotationStore` in `app/src/preview/sharedAnnotationStore.ts` keeps one store per image or PDF however many views hold it, so a book and a preview of the same file edit one document. `createPageStores` in `app/src/bases/bookPageStores.ts` leases a store for each page file on screen and releases it when its page is turned away from (the last release flushes), a bookmark edit on a page off screen leases that file's store just for the edit, and `readSidecars` reads every page file's sidecar once, in parallel, for the bookmark list. `bookBookmarks` in `core/src/bases/bookBookmarks.ts` maps those sidecars to leaves. `BookHighlightLayer` draws and edits the boxes in the 816x1056 logical page space of `core/src/drawing/pageInk.ts`, and while unarmed follows the pointer on the window to show the X cursor over a box and remove the box a click lands on, using the click rule in `app/src/preview/highlightClick.ts`; `BookBookmarksPanel` and the PDF preview's panel both show `BookmarkList` (`app/src/preview/BookmarkList.tsx`), and the transcript marks come from `api.bookLines` and `linesInRegion`.

An epub is a `kind: 'epub'` page ref. `kindOf` and `bookPageRefs` in `core/src/bases/bookPages.ts` take any path `isEpubPath` accepts (`core/src/fileKinds.ts`, which also lists `.epub` in `isTreeListedName` and makes it `isCompanionable`), and `expandLeaves` makes one leaf per chapter, with `pdfPage` holding the chapter number. `readEpub` in `core/src/epub.ts` unzips the book with fflate, reads `META-INF/container.xml`, the package's manifest and spine, and chapter titles from the EPUB 3 nav document or the EPUB 2 `toc.ncx`; `GET /epub/info` in `core/src/routes/vault.ts` answers `{title, chapters: [{index, title}]}` from it, and `BookView` asks once per file through `api.epubInfo`. `epubChapterTexts` turns each chapter's xhtml into markdown (`xhtmlToMarkdown`), writing an image as `![alt](epub:<entry>)` and dropping a remote or `data:` image to its alt text. `transcribeEpub` in `core/src/transcribe.ts` writes those chapters through `writeTranscript` with engine `epub`; `BookView` calls `transcription.auto` for an epub with an empty chapter whatever the `transcription.auto` setting says, and that request carries `onlyMissing`, so chapters with text are kept. `GET /epub/resource` serves one image entry through `epubEntry` with `Content-Security-Policy: sandbox`, and answers 404 for any entry that is not an image, so a chapter's xhtml or svg never loads from it; `epubResourceUrl` in `app/src/api.ts` builds the `src`, and on mobile `app/src/mobile/inProcessTransport.ts` holds the bytes of the last two books and hands back blob URLs.

`PreviewView` reads `previewKind` `epub`, always starts in `text`, mounts `BookView` over the file with no viewer underneath, and shows the tag strip only when `frontmatterHasTags` is true of the companion. `BookView` treats a reader whose every leaf is an epub chapter as `allEpub`: in `move by: scroll` it labels each divider with `chapterLabel` and writes the readout and `FlipNav` label with `chapterReadout` (both in `app/src/bases/bookNav.ts`), disables `pages` and `side by side` with `NO_PAGE_PICTURES`, and hides the controls that need page pictures. In `move by: scroll`, `TranscriptPage` draws a chapter's figures with `epubFigures` (`app/src/bases/epubFigures.ts`, an `embedBlock` over `api.epubResourceUrl`) and `epubTheme`, only for an epub section; the paged reader draws figures through `PageFlow`'s `resolveImage`. `epubPaneState` in `app/src/preview/previewPanes.ts` gives the chat's editor context its chapter line (`app/src/chat/chatEditorContext.ts`).

`epubHighlights` in `cli/src/commands/draw.ts` lists an epub's marks: it reads the companion's transcript with `readTranscript`, finds each page's marks with `markQuotesOnPage` (`core/src/bookMarks.ts`) and names each chapter from `readEpub`. Semantic search (`core/src/vaultEmbed.ts`) indexes the companion as its own note and names the book on a hit.

Source: `core/src/epub.ts`, `core/src/fileKinds.ts`, `core/src/routes/vault.ts`, `core/src/transcribe.ts`, `cli/src/commands/draw.ts`, `app/src/bases/epubFigures.ts`, `app/src/bases/TranscribeAll.tsx`, `app/src/bases/TranscribeProgress.tsx`, `app/src/preview/PageReadout.tsx`, `app/src/bases/BookPageEditor.tsx`, `app/src/bases/pageSortDrag.ts`, `app/src/bases/bookRowPlan.ts`, `app/src/bases/darkPage.ts`, `app/src/paneMenuExtras.ts`, `core/src/bases/bookPages.ts`, `core/src/bases/parse.ts`, `core/src/bases/types.ts`, `app/src/baseViews.ts`, `app/src/bases/BookView.tsx`, `app/src/bases/book/saveBookRows.ts`, `app/src/bases/book/createLeafNav.ts`, `app/src/bases/book/createTextScale.ts`, `app/src/bases/BookScroll.tsx`, `app/src/bases/ReadModeSwitch.tsx`, `app/src/PreviewView.tsx`, `app/src/preview/previewViewMemory.ts`, `app/src/preview/PreviewFrame.tsx`, `app/src/preview/ReadingTools.tsx`, `app/src/preview/ReadingPlace.tsx`, `app/src/preview/ToolGroup.tsx`, `app/src/bases/MathPrompt.tsx`, `app/src/bases/TranscriptDoc.tsx`, `app/src/bases/TranscriptSection.tsx`, `app/src/bases/TranscriptPage.tsx`, `app/src/bases/SideBySide.tsx`, `app/src/bases/BookPageImage.tsx`, `app/src/bases/LocateLayer.tsx`, `app/src/bases/PageStatus.tsx`, `app/src/bases/transcription.ts`, `app/src/bases/transcriptLocate.ts`, `app/src/bases/transcriptMarks.ts`, `app/src/bases/bookNav.ts`, `app/src/bases/bookPages.ts`, `app/src/bases/bookProse.ts`, `app/src/bases/PageFlow.tsx`, `app/src/bases/PagedSheet.tsx`, `app/src/bases/PagedBook.tsx`, `app/src/bases/PagedNeighbour.tsx`, `app/src/bases/composeFace.ts`, `app/src/bases/BookFind.tsx`, `app/src/ui/ViewBar.tsx`, `app/src/bases/bookFaces.ts`, `app/src/bases/PageTurnLayer.tsx`, `app/src/bases/pageCurl.ts`, `app/src/bases/bookIntake.ts`, `app/src/bases/bookPageStores.ts`, `app/src/bases/BookHighlightLayer.tsx`, `app/src/bases/BookBookmarksPanel.tsx`, `core/src/bases/bookBookmarks.ts`, `app/src/preview/sharedAnnotationStore.ts`, `app/src/bases/bookRegion.ts`, `app/src/preview/highlightClick.ts`, `app/src/preview/pdfDarkImages.ts`, `app/src/preview/PdfZoom.tsx`, `app/src/preview/createPreviewZoom.ts`, `app/src/preview/zoomGesture.ts`, `app/src/preview/pageRaster.ts`, `app/src/preview/PdfPageCanvas.tsx`, `app/src/editor/PdfEmbed.tsx`, `app/src/bases/PageSharp.tsx`, `app/src/bases/createPageWindow.ts`, `app/src/bases/pageWindow.ts`, `app/src/bases/book/anchorPageZoom.ts`
