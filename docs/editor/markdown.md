# Live preview

The note editor renders markdown as you write it: headings grow, `**bold**` turns bold, `[[links]]` become links, tasks get checkboxes, and the syntax characters disappear until you move onto them. The file on disk stays plain markdown; live preview only changes how it is drawn.

Read this page to learn what each markdown construct looks like in the editor and how to get back to its source. The same rendering runs in table cells and in the editor fields on cards.

## What each construct looks like

| You write | You see | To edit it |
|---|---|---|
| `# Heading` to `###### Heading` | A sized heading with the `#`s hidden; levels 5 and 6 are small, muted labels | Put the cursor on the line to show the `#`s |
| `**bold**` or `__bold__` | Bold text | Move the caret into or next to the word to show its `**` |
| `*italic*` | Italic text (`_italic_` is not rendered) | Same |
| `~~strike~~` | Struck-through text | Same |
| `` `code` `` | Code in a small box | Same; ``` ``a`b`` ``` holds a backtick |
| `[text](url)` | The link text; click opens the URL in your browser | Move the caret onto the link to show `[` and `](url)` |
| `https://example.com` | A link, always shown in full; click opens it | Edit it as text |
| `[[Note]]` or `[[folder/Note#Heading\|alias]]` | Only the alias, or the note's file name; click opens the note. A [link to nothing](../vault/wikilinks-tags.md#how-does-a-link-find-its-note) is muted with a dashed underline | Move the caret onto the link to show the whole token |
| `~slug` | A violet link to a memory note; click opens it | Edit it as text; nothing is hidden |
| `#tag` | The tag in the accent color; nothing is hidden | Edit it as text |
| `- item`, `* item`, `+ item` | A bullet: a filled dot at even nesting levels, a hollow dot at odd levels | Click onto the bullet itself to show `- ` |
| `1. item` or `1) item` | The number, in the same column as a bullet | Click onto the number to show it raw |
| `- [ ] task` | A checkbox | Click onto the checkbox marker to show `- [ ]` |
| `> quote` | A quote with a left rule, `>` hidden and a copy button | Put the cursor on the line |
| `> [!tip] Title` | A typed `+ - |` box with its type, `tip`, set into the top edge in that type's color; its body renders as markdown, and a table in it is the same typed table a note shows (read-only there) | Double-click it, select across it, or type inside it |
| `---`, `***` or `___` on a line | A horizontal rule | Put the cursor on the line |
| `---` block at the top of the file | A shaded properties panel with dimmed keys | Edit it in place |
| ` ```lang ` fence | A code block with a language label, a copy button and line numbers | Double-click it, or type inside |
| `\| a \| b \|` table | An editable table; see [tables](tables.md) | Right-click a cell, then Edit source; or drag a selection into it |
| `[^1]` in the text, `[^1]: note` on its own line | A small raised `1`; hovering it shows the note. The definition line reads as a muted note with its label raised | Move the caret onto the reference or the definition line to show its brackets |
| `$x^2$` | Typeset math, inline | Click a symbol in it, or step onto it with an arrow key, to edit its LaTeX in a box under it |
| `$$` on its own line, then LaTeX, then `$$` | A typeset display equation | Click it, or move the caret onto it, to show the LaTeX with the result below |
| `<div>...</div>` | The HTML, rendered | Click it, or move the caret into it |
| `<!-- columns -->` … `<!-- /columns -->` | Parts [side by side](#side-by-side-columns) | Type in the column |
| `![[image.png]]` | The image, PDF, audio, video, note, part of a note or base, inline; see [attachments](../vault/attachments.md) | Move the caret into the embed |
| ` ```query `, ` ```graph `, ` ```live-graph `, ` ```draw ` | A live view, graph or drawing; see [query blocks](../bases/query-block.md), [graph block](graph-block.md), [page parts](page-parts.md#draw-the-vaults-graph) and [ink](ink.md) | The block's own source button |
| ` ```button ` | A row of buttons; see [buttons](buttons.md) | Double-click it |
| `%%comment%%`, `==words==%%comment%%` or `%%[%%words%%]comment%%` | A numbered `[n]` marker, or the words on a soft accent fill and the marker; see [comments](comments.md) | Move the caret into it to show the raw `%%…%%` |

Outside code, math and links, the word "bismuth" is drawn with the app's iridescent gradient.

## The title above a note

The editor shows the note's title, its file name without the extension, above the text. When the note's first line after its properties is a `# heading` that says the same thing, ignoring case and spacing, the name shows once. In a note with properties the title stays above them and the heading is left out of the view; move the caret into it with the arrow keys, or select across it, to see and edit it. It also shows while it is folded, while you draw, when ink is drawn on it, and in plain source (`editor.livePreview: false`). In a note with none, the heading stands alone at the top as the title. The heading stays in the file either way, and one that says something else shows under the title.

## When do I see raw markdown?

Raw source appears under three rules, from smallest to largest:

- **A token**: bold, italic, strike, code, a link, a wikilink or a math span shows its markers when your caret or selection touches it, including the position right before or after its markers. In `**bold** *italic*`, putting the caret in the bold word reveals only `**bold**`.
- **A line prefix**: a bullet, number or checkbox shows its raw marker only when the caret is on the marker itself. Pressing `Home` puts the caret just past the marker and keeps it rendered, so click the marker to edit it.
- **A line or block**: headings, quotes and rules show their raw syntax on any line the caret or selection touches. Code blocks, callouts, tables, HTML blocks and multi-line math show theirs when you enter them, as the table above says. A selection that takes in any part of a table shows the whole table as its markdown, and a mouse drag that reaches a drawn table selects all of its source; the grid comes back when the selection clears.

An editor without focus shows everything rendered. Card editors rely on this, so a card never shows its first line as raw source.

To turn live preview off and edit plain source everywhere, set `editor.livePreview: false` in `.settings`. The related keys are:

| Key | Default | Effect |
|---|---|---|
| `editor.livePreview` | `true` | Render markdown inline as you type |
| `editor.lineWrapping` | `true` | Wrap long lines |
| `editor.lineNumbers` | `false` | Show line numbers in the margin |
| `editor.wrapSelection` | `true` | Typing a wrap character with text selected surrounds it |
| `editor.wrapSelectionChars` | `* _ ~` and a backtick | The characters that wrap a selection |
| `editor.mathMacros` | empty | A LaTeX preamble applied to all math |

See the [settings reference](../settings/reference.md) for every editor key.

## Format text with the keyboard

`Mod+B` and `Mod+I` toggle bold and italic on the selection. Pressing the chord again removes the markers, and with nothing selected the caret lands between a fresh pair of markers. Both are rebindable as `toggle-bold` and `toggle-italic`; a rebind applies to open notes and fields at once.

With text selected, typing a character from `editor.wrapSelectionChars` wraps the selection instead of replacing it: select a word and press `*` for `*word*`, then `*` again for `**word**`. Brackets and quotes already wrap through auto-close.

## Continue a list with Enter

`Enter` at the end of a bullet, numbered or task item opens the next item on the very next line, with the same marker and indent. A task continues as an unchecked `- [ ] `, and a numbered list renumbers the items after it.

```markdown
- groceries
- |
```

- `Enter` on an empty item ends the list. In a nested list it steps the item out one level instead.
- `Enter` never adds a blank line between items, even in a list whose items you separated with blank lines yourself; those blank lines stay where you wrote them.
- Spaces you typed before the caret stay on the item you leave.
- In the code of a list item, `Enter` starts the next line under the item's text, so it stays in the code. Lines you paste there go in under it too, and lines pasted into code inside a quote each get the quote's `>`.
- Under a sentence, a number alone on its line, as in one that ends in `1999. `, is not an empty item: `Enter` keeps it and starts a new line.
- The same `Enter` works in table cells and in the body of a base card, and `Shift+Enter` does it in the chat text box, where `Enter` sends.

## Nest a list item and keep its numbers right

`Tab` moves the item the caret is on, or every selected item, in one level, and `Shift+Tab` moves it back out. A numbered item takes the number its new place gives it, and the items after it follow.

```markdown
1. plan          1. plan
2. pack    Tab       1. pack
3. leave         2. leave
```

- Both keys work in notes, card text, a transcript's text and the chat text box, on bullets, tasks and numbers alike. In a table cell they move between cells. They are [rebindable](../settings/keybindings.md) as `indent` and `outdent`.
- A numbered list keeps counting from its first number when you delete, cut, paste, move, nest or un-nest items, nested lists included, and a quote or code indented under an item does not stop the count. One undo takes back the edit and the numbers together.
- Numbers you typed yourself stay: typing in an item, or pressing `Enter`, never changes a list you numbered another way. Deleting, pasting, moving or nesting an item counts the rest of that list again from there.
- When a number takes another digit, as `9.` does when it becomes `10.`, the lines nested under it, a paragraph after a blank line included, move in with it, so they stay nested.
- A list numbered `01.`, `02.` keeps its zeros: an item that joins it by `Enter`, paste or a move gets one too.
- A number with nothing after it, `2.`, is an empty item where it counts on in the list. Anywhere else, as in a sentence that ends in `1999.`, it is text and stays as you wrote it.
- To start a list at another number, type that number on an item; the items after it count on from it.
- A list after a blank line that does not count on from the one above keeps its own numbers, and so does a whole list you paste.

## Check boxes and tasks

- Click a checkbox to flip done and not done. Right-click it to choose To do, In progress, Done or Cancelled. A task that becomes done gets its done date, and a repeating one its next copy: see [completing a task](../tasks/syntax.md#how-do-i-complete-reopen-or-change-a-task).
- The box characters are space (to do), `x` (done), `/` or `\` (in progress) and `-` (cancelled). Done and cancelled text is struck through and dimmed.
- Completing a task moves it to the bottom of its list, under a "N completed" toggle that hides the finished items.
- A bracket field such as `[due 2026-09-14]`, `[high]` or `[every week]` is drawn as a chip when the parser accepts it. `[due 2026-02-30]` and `[chapter 3]` stay plain text. The due chip of an unfinished task whose date has passed is drawn in the danger colour. The field syntax is in [task syntax](../tasks/syntax.md), and typing `[`, `due` or `high` on a task line completes them; see [autocomplete](autocomplete.md).

## Fold headings and list items

Each foldable heading and list item has a small triangle in the left margin. Left-click it to fold or unfold for now, until the note is reloaded; right-click it to lock the fold so it survives closing the note. Locked folds are saved in the browser, per note. A line inside a fenced code block is code, not structure: a `# comment` or a `- ` line there has no triangle, and a heading's fold takes a code block under it whole. A chat message folds the same way, with the same triangle ([chat](../chat/overview.md#how-do-i-fold-a-message-a-heading-or-a-list)).

## Write a footnote

A footnote is a reference in the text, `[^1]`, and a definition on its own line, `[^1]: The note.`, usually at the end of the note. The reference draws as a small raised label, and hovering it shows the note as plain text. A label can be any word without spaces (`[^luhmann]`). A reference with no definition stays as written, and a `[^1]` inside code is text.

```md
Card files go back a long way[^1].

[^1]: Konrad Gessner sorted cut-up slips in 1548.
```

## Code blocks

A fenced code block shows its language and a copy button above the code (the same header a code block in a chat message wears), with line numbers in the margin and colors that follow the active theme. The language comes from the info string: names and aliases of the standard CodeMirror language list, plus `matlab`, `py`, `jl` and `hs`.

Double-click inside the block, or start typing in it, to show the raw fences. Moving the cursor out hides them again. Frontmatter and ` ```yaml ` blocks color their keys the same way.

What a code block holds is text to every reader: a `- [ ]` line in it is no task, and a `#word`, `[[link]]` or `%%comment%%` in it is no tag, link or comment, in the app, the CLI and the graph alike.

A fence with no closing ` ``` ` yet is code down to the end of the note, or of the list item it is in, as markdown reads it: a block still being typed, or streaming into a chat reply, shows its `# comment` lines as code, never as headings, and the block takes its closing row once the fence closes.

A fence can open in a list item, on the item's own line after its bullet or number, or on a line under its text. The code then belongs to that item: a line further left than the item's text ends it, closing fence or not, and the copy button leaves out the item's indent. A fence four columns or more right of the text around it (a task's text starts after its checkbox) opens nothing and is ordinary text, as in markdown. Tasks, tags and links are read the same way, so what is drawn as code is code everywhere.

```markdown
1. ~~~bash
   cd vault
   ~~~
2. Open the folder.
```

## Quotes

A quote (lines starting with `>`) carries the same copy button as a code block, at the right end of its first line, in a note and in a chat message. It copies the quote's text with one level of `>` removed: a nested `> >` keeps its inner `>`, and a bare `>` line stays a blank line. A callout (`> [!note]`) carries the button at the right end of its top edge instead, and copies its body without the title line.

## Math

Inline math renders in LaTeX's inline style, as the reader shows it: limits sit beside `\lim` and `\sum`, and fractions are small, so a tall expression keeps its line at the same height as the lines around it. Math in a heading takes the heading's size and weight. A click on a `$$` block opens its LaTeX with the caret on the first line. An equation too wide for the column keeps its full width and scrolls sideways inside its own box, in a note and in a chat message; inline math wraps with its sentence after a `=` or `+`. A `$...$` span can run across several lines; an unclosed `$` ends at a blank line or code fence, so a price like `$5` does not swallow the note.

## Write LaTeX in a note

An inline formula stays typeset in its sentence while you edit it: its LaTeX opens in a small box under it. A `$$` block opens the same box when you click its result, and shows its LaTeX in place, with the typeset result under it, when the caret walks onto it. Either way the result follows every key. When the LaTeX cannot be read, the last good result stays dimmed, and after a short pause a line says why, such as `no command \foo`.

- **Start inline math** with `$`, which adds its closing `$`, and then a letter or a `\`, which opens the box. A digit, a space, `.` or `,` right after a fresh `$` starts a price instead: the added `$` goes, so typing `$5 for lunch` stays text. Math that starts with a number, such as `$2x$`, is closed with a `$` typed by hand.
- **Open a formula** by clicking it, by pressing `Left` or `Right` onto it, or with `Backspace` right after it or `Delete` right before it. A `$$` block opens in the box from a click.
- **Finish** with `Enter`, `Escape` (the rebindable confirm and dismiss keys) or `$`, by walking the caret out of either end of the box, or by clicking elsewhere. The caret goes back to the sentence beside the formula. An emptied formula is removed.
- **Start a block** with `$$` on its own line and `Enter`, which adds the closing `$$`.
- **Add a line to a `$$` formula** with `Shift+Enter` in its box (the confirm key with `Shift`), and paste LaTeX into it with its lines kept. A formula with more than one line is saved as a `$$` block, its `$$` on lines of their own, and stays one after it is closed.
- **Insert a command** by typing `\` and the start of its name; see [complete LaTeX commands](autocomplete.md#complete-latex-commands).
- **Move between the parts** with `Tab` and `Shift+Tab`: from one `{…}` or matrix cell to the next, then out of the formula. In a `$$` block `Tab` stays on the caret's line and indents from either end of it. In the chat composer `Shift+Tab` un-nests a list item, and elsewhere switches agents. Both keys are [rebindable](../settings/keybindings.md).
- **Fix one symbol** by clicking it in an inline formula, before or after its box is open: the caret lands on that symbol in the LaTeX.
- **See a formula's LaTeX in the sentence** by selecting across any part of it, with the mouse or `Shift` and the arrow keys: the selected formula shows its source in place, and sets again once the selection clears. A caret beside a formula keeps it typeset.

`(`, `[` and `{` close themselves inside math. Table cells, the chat composer and a transcript's text work the same way.

## Draw a diagram with mermaid

A ` ```mermaid ` code block draws as its diagram, in a note, a chat message, a comment, a card, a callout, an embedded note and an `html`, `pdf` or `png` export:

```mermaid
graph TD
    capture[capture a thought] --> inbox{in the inbox?}
    inbox -->|yes| triage[triage it]
    inbox -->|no| note[write a note]
```

Flowcharts, sequence, class, state, entity-relationship, gantt, pie, mindmap, timeline, journey, git, quadrant and xy charts all draw; [Mermaid's docs](https://mermaid.js.org/intro/) give the syntax of each. A diagram takes the theme's colours and the interface's mono face, and redraws when the theme changes.

- **Edit a diagram**: double-click it, or move the cursor into it, to show its source with line numbers; it draws again once the cursor leaves. A chat message or a comment is read-only, so a double-click there does nothing.
- **A source mermaid cannot read** shows as code, with one line under it saying why, such as `mermaid // the diagram ends too early`.
- **While a diagram loads**, three dots hold its place in a space the size of the diagram, so the text below does not jump when it appears. A diagram never drawn before gets a space of default height.
- **A diagram wider than the column** shrinks to fit down to three quarters of its size, then scrolls sideways inside its own box.
- **The fence must start at the left margin.** An indented ` ```mermaid ` fence (inside a list item, say) stays an ordinary code block in the note editor.
- **A chat reply still streaming its fence** shows the source as code until the closing ` ``` ` arrives.
- **`bismuth export`** from the CLI keeps each diagram as a code block; the app's export draws it.

## Plot data or a function with vega-lite

A ` ```vega-lite ` code block draws as a plot everywhere a mermaid block draws. It holds a [Vega-Lite](https://vega.github.io/vega-lite/docs/) spec: the data, a mark (`bar`, `line`, `point`, `area`, `arc`, `rect` and the rest) and which field goes on which axis. Write it as JSON, as Vega-Lite's docs do, or as the same keys in YAML:

```vega-lite
data:
  values:
    - {day: monday, minutes: 42}
    - {day: tuesday, minutes: 30}
mark: bar
encoding:
  x: {field: day, type: nominal}
  y: {field: minutes, type: quantitative}
```

To plot a function, generate the x values with `sequence` and compute y from them:

```vega-lite
data:
  sequence: {start: -6.28, stop: 6.28, step: 0.05, as: x}
transform:
  - {calculate: sin(datum.x), as: y}
mark: line
encoding:
  x: {field: x, type: quantitative}
  y: {field: y, type: quantitative}
```

A plot takes the theme's colours and the interface's mono face; a colour, size or `config` in the spec wins. Editing, loading, narrow columns, the left-margin rule, streaming chat replies and the CLI export work as they do for [a mermaid diagram](#draw-a-diagram-with-mermaid).

- **Data** is written in the block, under `data.values` or `data.sequence`, or [read from a base](#plot-a-bases-rows). A spec with a data `url` is not drawn, and an image mark is not either: a plot never loads anything from the network.
- **A spec that cannot be drawn** shows as code, with one line under it saying why, such as `vega-lite // unknown mark: blob`.
- **A misspelled key** is ignored without an error, so a plot missing a colour or a title usually has a typo in that key.
- **Size**: a plot is 480 by 280 px unless the spec sets `width` and `height`; `"container"` means the same default.
- **Names along the bottom axis** read level when they fit and turn upright when they do not.
- **A plot is a still picture**: tooltips, selections and links in a spec do nothing.

### Plot a base's rows

Give `data` the name of a base to plot its rows, wherever a spec takes `data`:

```vega-lite
{
  "data": { "base": "[[Reading Log]]" },
  "mark": "line",
  "encoding": {
    "x": { "field": "date", "type": "temporal" },
    "y": { "field": "pages", "type": "quantitative", "title": "$p_d$" }
  }
}
```

A field is a property or formula name, and `name` and `path` name each row's file where no property does. The base's formulas, filters, sort and limit apply, and the plot redraws when the rows change. A missing base shows `vega-lite // no base called Reading Log`. A base that filters on `this.file` has no note to mean inside a plot.

### Write math in a plot

In the app and in its `html`, `pdf` and `png` exports, `$…$` in a plot's text, such as a title or an axis name, is typeset as math, by the rule [a dollar sign](#write-a-literal-dollar-sign) follows in a note.

## Write a literal dollar sign

A dollar sign is plain text unless it opens a valid `$...$` span. A span needs a non-space character just inside each `$`, and the closing `$` cannot be followed by a digit, so prices stay text without any escaping:

```markdown
lunch was $5 and dinner $10      plain text
a range of $5-$10                plain text
area is $x^2$                    math
```

To force a literal dollar anywhere, write `\$`. The editor hides the backslash unless the cursor is on it, and the reader, exports and table cells show a plain `$`. The same backslash writes a literal hash: `\#idea` is not a tag (tag rules: [Wikilinks and tags](../vault/wikilinks-tags.md)).

Set `editor.mathMacros` to a preamble of `\newcommand`, `\renewcommand`, `\providecommand` and `\def` definitions to use your own commands in every note:

```yaml
editor:
  mathMacros: "\\newcommand{\\R}{\\mathbb{R}} \\newcommand{\\norm}[1]{\\left\\lVert #1 \\right\\rVert}"
```

Your definitions override built-in commands without an error. A definition that cannot be parsed is skipped and the rest still apply. Chemistry notation `\ce{...}` and `\pu{...}` renders too. Math loads on first use, so the first equation in a session can appear a moment late.

## Side by side columns

A note can hold parts side by side, with a dashed line between them. There are three ways to start:

- Type `/columns` and pick `2 columns`, `3 columns` or `4 columns`.
- Right-click selected text and pick **Column left** or **Column right**. The text goes to that side whole, and an empty column opens on the other. With nothing selected, the part under the pointer goes: a heading with everything under it, or a paragraph, list, table or code block.
- Move the pointer over a part of the note. A faint dashed line shows at its right with a `+` on top; press the `+` for an empty column beside that part. A note narrower than 480px shows none.

Over a block of columns, a `+` tops every dashed line and the right edge, and adds a column there. Pull a line sideways to set the widths, and press `Escape` before letting go to leave them as they were. Right-click in a column for the rest: **Move left** and **Move right** take a part, or the selection, to the column beside it, **Delete column** removes that column with its text, and **Merge columns** puts all the text back in one.

You type straight into a column. It holds anything a note holds: headings, tasks, tables, query blocks, drawings, and columns of its own. The arrow keys go from the text into a column, on to the next one and out below. `Backspace` in an empty column removes it, and when one is left its text goes back into the note. Undo, find, spell check, comments and [ink](ink.md#draw-on-side-by-side-columns) cover the note and its columns together, and a link to a heading inside a column scrolls to that heading. A `---` on a column's first line is a rule, since properties sit only at the top of the note.

Where there is less than 480px for them, as in a narrow pane, the columns sit one above the other. An html, pdf or png export and a card draw them the same way.

In the file, columns are three kinds of comment line around ordinary markdown, each on a line of its own:

```markdown
<!-- columns 2:1 -->

## Plan

- Mon land at 14:10

<!-- column -->

## To pack

- [ ] rain jacket

<!-- /columns -->
```

The numbers after `columns` are each column's share of the width; `<!-- columns -->` alone makes them equal. Any other markdown app hides the comment lines and shows the parts one after the other. With `editor.livePreview` off, or while the `<!-- /columns -->` line is missing, the lines show as they are written.

## HTML

Raw HTML in a note is drawn, not shown as text. A block starting with a block-level tag such as `div`, `details`, `table` or `figure`, or with `<!--`, renders as a unit until the next blank line; click it to edit its source, or click an image in it to [see it large](../vault/attachments.md#see-an-image-large). Inline tags such as `<mark>`, `<sub>` and `<br>` render in place. Every piece of HTML is sanitized first: scripts, event handlers and `javascript:` links are removed, while formatting, images, links, tables and `style` and `class` attributes are kept.

## Find in a note

`Mod+F` (the rebindable `find` keybinding) opens a find bar at the top of the note. Matches highlight as you type, the bar shows `current/total`, `Enter` and `Shift+Enter` step through matches, `Aa` toggles case sensitivity, and `Escape` closes it. Matches inside tables highlight in place without opening the table's source.

## Ask a question from the find bar

With `editor.findAsksAi` on (the first-run privacy slide's `ask from find`; off when the key is absent), a find query with no literal match in the note reads `no results ↵ ask`. `Enter` then asks it as a question about the note (the hint and the key follow [`ui-confirm`](../settings/keybindings.md#shared-panel-ids-ui-dismiss-and-ui-confirm)), through the ai your `chat.provider` setting picks. The answer opens under the find bar, as part of it and at its width: `asking…`, then a few sentences drawn from the note's own text.

The passages of the note the answer rests on come with it: they are marked like matches, the first is selected and scrolled into view, and the find bar reads `ai 1/3`. `Enter`, `Shift+Enter` and the arrows step through them. A note hidden from ai answers `this note is hidden from ai` in red and marks nothing.

Typing in the find bar closes the answer and drops the passages, and `Enter` asks again. A passage inside a rendered table scrolls into view without a mark. `bismuth find --ask` asks the same question from a shell; see the [CLI reference](../cli/reference.md#search-and-replace).

A code or text file's preview asks the same way. Its find bar (`Mod+F` over the file) reads `no results ↵ ask` on a query with no match while `editor.findAsksAi` is on, and `Enter` asks the question about the file's text: the answer opens under the bar, the passages it rests on are marked like matches with the best one scrolled into view, and the bar reads `ai 1/2`. A file hidden from ai is refused in red the same way, as `this file is hidden from ai`, and with the setting off the bar reads `No results` and sends nothing.

## Dates in properties

Click the value of a `date` or `datetime` property in the frontmatter and a date picker opens with a calendar input and quick choices such as today and tomorrow. See [autocomplete](autocomplete.md).

## What happens to typing when the window reloads or you switch notes

A note saves a moment after you stop typing (`editor.autoSaveDelay`). Typing still waiting for that moment is written when you switch to another note, when the window hides, and when the window reloads or closes. A reload keeps a copy of the unsaved text on this machine, and the next time the note opens, anything that did not reach the file is merged in.

Lines that landed in the file since your last save, from an agent, dictation or another window, are kept whichever way the save happens. If your typing and a change made meanwhile touch the same words, your typing is kept and a toast says the note changed elsewhere. A save that fails, such as on a full disk, shows a toast and keeps the typing waiting, and the next save writes it.

A save never brings back a note deleted in the app: typing still waiting is not written as a new file, and the trash keeps the note as it was last saved.

## How it works

Live preview is not a markdown-to-HTML pipeline. A CodeMirror `ViewPlugin` (`decorationPlugin` in `app/src/editor/livePreview/decorationPlugin.ts`, with one builder per construct in `app/src/editor/livePreview/`; `livePreview.ts` assembles them with their themes) adds `Decoration` objects to the source on each cursor move, viewport change, document change and focus change. The source stays the ground truth, and the plugin visits only `view.visibleRanges`. Block decorations (tables, HTML blocks, callouts, multi-line math, embeds) come from `StateField`s, because CodeMirror forbids them from view plugins.

A columns block is a block widget that holds one more editor per column (`columnsBlock.ts`). `core/src/noteColumns.ts` finds the blocks and `columnsDoc.ts` turns them into positions. An edit in a column is sent to the note as a change to the note's own text, and a change to the note reaches the column it falls in, so the note's one buffer owns saving, undo and merging. The other block scans read `outsideColumns(doc)`, the same text with every columns block blanked, since each column's own editor draws what is inside it. `columnHost.ts` is how the rest of the editor reaches a column: `placeInNote` turns a position in the note into the editor that draws it, and the `columnPlace` field tells a column where its text starts, which comment numbers and fold locks count from. What the menu, the `+` and a pulled line write is in `columnsEdit.ts`, with no editor imports; `columnsMenu.ts`, `columnStart.ts` and `ColumnLine.tsx` call it. `renderMarkdown` in `app/src/bases/markdown.ts` draws columns for cards and exports.

Every block widget sets `estimatedHeight` from `blockHeights.ts`, a cache of measured heights keyed by the block's kind and source, so a block re-created off screen keeps its height in CodeMirror's height map. [Data flow](../overview/data-flow.md#how-it-works-open-editor-reconcile) owns how an external write uses it.

`computeBlockRegions(doc)` in `blockRegions.ts` is a pure, CodeMirror-free scan, recomputed only when the document changes. It finds fenced code, frontmatter, tables, HTML blocks, callouts and draw fences. Lines in those regions are handled first and skipped, so the markdown pass never reads code, YAML, table pipes or raw HTML as headings, lists or inline tokens. A closed three-backtick `query`, `graph`, `button` or `draw` fence is left to `queryBlock.ts`, `graphBlock.ts`, `buttonBlock.ts` or `drawBlock.ts`, and a `mermaid` or `vega-lite` one to `diagramBlock.ts`, those two only when the opener starts the line. `fences.ts` reads the fences for every caller, list markers in front of one (`Fence.marks`) and the text column of the item it is in (`Fence.column`, from `itemColumns` in `core/src/codeFences.ts`, which core's own readers share) included; a fence behind a marker is always drawn as code, whatever its language. A fence with no closer runs to the end of the document, or of the list item it opened in, and its `CodeBlock.close` is the line past the last one, so no real line is drawn as a closing fence; `findCodeBlock` in `livePreview/codeBlocks.ts` reads it the same way. The fold scan in `foldBlocks.ts` skips the same fences through `fencedLines(doc)`, so a fold region never starts or ends inside one.

Reveal is decided by three predicates built from the selection ranges, and all of them are empty while the editor is unfocused:

- `revealsRange(from, to)` is true when a selection range touches the token's span, boundaries included.
- `revealsPrefix(from, to)` is true when a range lies within a line-prefix marker, half-open so a caret just past the marker does not count.
- `isRevealed(lineNumber)` is true when a selection covers the line.

Hidden delimiters carry `cm-hidden-syntax` (`display: none`); revealed ones carry `cm-syntax-mark` (dim mono). An empty list or task item with the caret on it keeps its raw marker so the caret has somewhere to sit. Nesting depth for lists comes from the parse tree, falling back to the raw indent at four spaces per level (`listDepth`), and the hanging indent uses `LIST_STEP` from `listLayout.ts`.

Each inline token has its own pass: `pushEmphasis` in `inlineEmphasis.ts`, then math widgets, an inline-code loop that matches equal-length backtick runs, `pushMarkdownLinks`, `pushBareUrls`, `pushWikilinks`, `pushMemoryRefs`, `pushTags` and `pushBismuth`. The math pass reads spans with `findInlineMath` from `inlineMath.ts`, the rule table cells share; the reader's marked tokenizer in `app/src/bases/markdown.ts` and `scanMultilineInlineMath` in `mathBlock.ts` apply the same rule. After `pushTags`, `pushSymbolEscapes` hides the backslash of each `\$` and `\#` (from `findSymbolEscapes`) outside math, code, links and HTML. `cellEditorExtensions.ts` retags markdown's `Escape` node as plain content, so `codeHighlightStyle`'s escape colour never tints the escaped character. Inline math widgets and inline HTML widgets are both replace decorations, and overlapping replaces throw, so the math pass skips ranges that `pushInlineHtml` already claimed. Frontmatter rows get only the link passes.

A click on a rendered link is handled by `noteLinkClicks` in `linkClicks.ts`, which the note editor and every read-only note view (`ui/NoteProse.tsx`, a chat message) add; it scans the raw line text rather than the DOM, so the same code opens links in frontmatter. The click handler only runs when the target has `.cm-link` or `.cm-wikilink`, which are absent on a link the caret is revealing. `openOnRelease` (`linkPress.ts`) opens it when the button is released, not on the press: macOS puts the app's window back in front when a button pressed in it comes up, which would cover the browser a press had opened. A pointer that moves more than `CLICK_SLOP` (`app/src/pointerDrift.ts`) before the release opens nothing, and in a read-only view it selects text from the link like from any other word. Checkbox clicks and right-clicks are handled in `livePreview/domHandlers.ts`; completion reordering uses `reorderAroundLine` from `taskFold.ts`.

Code blocks and frontmatter share the classes `cm-block-top`, `cm-block-mid` and `cm-block-bottom`. Their fill is painted by an `::after` pseudo-element with a negative `z-index`, not a `background`, because CodeMirror paints the text selection in a layer below in-flow backgrounds; an opaque line background would hide the selection on those rows. `numberedLine` in `codeLineNumbers.ts` draws the in-block line numbers from `data-codeline` through `::before`. `BlockSelection.stories.tsx` is the regression story. Fence languages are resolved by `codeLanguages` in `codeLanguages.ts` through `LanguageDescription.matchLanguageName`, never by file extension, and `codeHighlightStyle` colors tokens with theme CSS variables.

The shared markdown stack, `markdownEditingExtensions` in `cellEditorExtensions.ts`, bundles live preview, math, the markdown language, list continuation on `Enter`, vault completion and the bold and italic toggles. List continuation is `enterLine`, which `enterKeymap` binds to `Enter` and the chat box to `Shift+Enter` (`enterKeymap.ts`): `continueItemCode` for the code of a list item, `keepSentenceNumber` for a number that ends a sentence, then CodeMirror's `insertNewlineContinueMarkup` with `nonTightLists: false`, with the blank line it adds in a loose list cut out of the insert and the whitespace before the caret, which the command replaces, kept, then a numbered-list fallback and a plain newline. The same extension carries `listNumbers` (`listNumbers.ts`), a transaction filter that adds the number changes to the edit that caused them, so both are one undo step. It acts only on edits a person makes (never undo, redo or text that arrives from disk) and only when the edit touches a numbered line. `itemCodePaste` (`itemCodePaste.ts`) is a second one, for lines pasted into code in an item or a quote. `listItems.ts` reads the list items out of the text line by line, skipping fences, `$$` blocks and frontmatter. `indentLines` and `outdentLines` (`listIndent.ts`) are what `Tab` and `Shift+Tab` run: an item goes in at least to the text column of the item above it, and out to its parent's column. `enterKeymap` also binds `Backspace` to `deleteMarkupBackward`. Every editor that mounts it builds `markdown({ addKeymap: false })`: markdown()'s own keymap binds the stock `Enter` at the same precedence one slot earlier, so with it left on the stock command wins silently and lists skip lines again. `CardEditor.tsx` mounts `enterKeymap` beside its own markdown stack. The note editor, table cells and card editors all spread it, so they render alike. `Editor.tsx` adds the date picker, find panel (`findPanel.ts`) and fold triangles (`foldBlocks.ts`) on top, and the prose face, size and row from `noteProseTheme.ts`. A fold triangle is the shared `ui/FoldArrow.tsx`, which `foldBlocks.ts` mounts into its widget. `ui/NoteProse.tsx` is the same reading stack, read-only, fed a string: a chat message renders through it. Extensions build their themes once at module level: a theme made per call is a new style module for every view, and CodeMirror compares every mounted module on each mount, which is quadratic across many views.

Math is rendered by KaTeX, loaded lazily through `katexLoader.ts`; widgets render empty until `onMathReady` fires. `mathMacros.ts` parses the preamble into KaTeX's `macros` option, caching on the trimmed string. `latexHighlight.ts` colors revealed LaTeX source: commands, brackets, scripts, numbers and `%` comments. The formula the caret is in comes from `mathAt` and `mathInside` (`mathAt.ts`); An inline formula being edited is the value of `openMathField` (`openMath.ts`), which replaces it with its result and writes the box's LaTeX back into the document on every change; a `$$` formula's LaTeX that takes a second line is written as a block, which `mathBlock.ts` leaves to the box while it is open. `mathEntry.ts` holds the keys, typed characters and clicks that open one. `mathBoxHost.tsx` mounts `MathBox.tsx`, the shared `AnchoredPopover` and `Popover` around the LaTeX editor from `latexInput.ts`; the box takes the focus, so a table cell treats focus inside `data-math-box` as its own. `mathBlock.ts` sets a block's result under its source. Both results are `MathResult` (`mathResult.ts`), which keeps the last render that parsed. `findInlineMath` and `scanMultilineInlineMath` take the caret's position, which is what lets a space or a fresh backslash beside the closing `$` pass. `mathFields.ts` owns the `Tab` stops, `mathClick.ts` maps a clicked glyph to its source offset, `mathBlockTyping.ts` closes a typed `$$`, and `autoCloseBrackets.ts` holds bracket pairing for every markdown editor. Multi-line `$$` blocks and multi-line `$...$` spans belong to `mathBlock.ts`, a `StateField`. Both display forms, the one-line `.cm-math-display` and the block `.cm-math-block`, scroll on `overflow-x: auto` inside a full-width box; the one-line form is `inline-block`, because CodeMirror's cursor buffers either side of an inline widget would each take an empty text row beside a `block` child. Inline `.cm-math` is `inline`, so KaTeX's break points wrap it with the line.

`renderCalloutHtml` (`callout.ts`) writes a callout's markup for every surface, and `typeCallouts` (`ui/typeCallouts.ts`) mounts its box and fold triangle once the HTML lands: from the `CalloutWidget` in a note or chat message, from `typeTables` on a card, a property or an embedded note, and from `typeExportTables` in an export. The look is the "Callouts" section of `global.css`; an export carries its own copy in `export/htmlTemplate.ts`. The body is rendered by `renderNoteBody` (`bases/markdown.ts`) into the `CalloutWidget`, which then hands each `<table>` in it to `typeTable` (`ui/table/typeTable.ts`, loaded lazily through `loadTypeTable` in `tableWidget.ts`) and `watchFitTable`, so its grid, cell rules and squeeze-to-fit are the note table's and chat's. A `:--`/`--:` column's `align` attribute becomes an inline `text-align`, left and right only, as the table widget does.

A ` ```mermaid ` or ` ```vega-lite ` fence in the editor is a block widget from `diagramBlock.ts`, built on `fencedWidgetBlock.ts` as the button, graph and query blocks are: a `StateField` of revealed fences, opened by a double-click or the caret entering the fence (never in a read-only view) and closed when the caret leaves. The widget mounts `Diagram.tsx`, which calls `renderDiagram` (`diagramRender.ts`). That module imports the language's drawing module lazily on its first diagram (`mermaidDraw.ts`, `vegaDraw.ts`), runs one render at a time (mermaid keeps one global config), caches results by language, source and inks (and by the rows of a plot drawn from a base), and gives every SVG it hands out fresh element ids, since mermaid scopes its stylesheet and arrow markers by id and vega its clip paths. `diagramInks.ts` reads the theme as concrete colours, off `:root` (`inksFromStyle`) or an export palette (`inksFromPalette`), because both libraries need real colours and cannot read `var(--…)`; `DIAGRAM_LANGS` there lists the languages. `mermaidTheme.ts` turns those inks into mermaid's config. It draws labels as SVG text (`htmlLabels: false`), since the sanitizer strips `<foreignObject>`, and turns off filters, since a filter the sanitizer stripped makes its element paint nothing. A diagram redraws when `themeEpoch` (`themeEpoch.ts`) changes, which `setCssVars` bumps. Until a diagram draws, an empty placeholder holds its space: the size it drew at last time, which `diagramSizes.ts` keeps in local storage keyed by the source, or 160px tall for a diagram never drawn before. After 300ms three loading dots (`ui/LoadingDots.tsx`) show in its middle; the source never shows while it loads.

`vegaSpec.ts` reads a plot's source as JSON, then as YAML, and refuses what cannot or must not be drawn: a data `url`, an image mark, an unknown mark, a `sequence` of more than `MAX_SEQUENCE` points. `vegaDraw.ts` compiles the spec under `vegaTheme.ts`'s config and prints SVG without a canvas. A spec can come from an AI reply, so its expressions are walked by `vega-interpreter` instead of compiled with `new Function`, which the desktop app's content security policy blocks, and its loader refuses every address. A plot is drawn with level axis names first, and again with upright ones when two names on an axis would touch.

Rendered HTML (cards, properties, callout bodies, embedded notes, exports) carries both kinds of fence through `renderMarkdown`, which marks each `<pre>` with `data-bismuth-diagram`. `drawDiagrams` (`editor/drawDiagrams.ts`) replaces each marked block with a `Diagram` after the HTML lands, and `createDrawnDiagrams` does the same for a Solid `ref`. An export's `drawDiagrams` dependency (`export/exportDiagrams.ts`) draws them to SVG in the export palette; the CLI supplies none, so its output keeps the code.

All rendered HTML goes through `sanitizeHtml` in `app/src/sanitizeHtml.ts`, DOMPurify configured with the HTML, MathML and SVG profiles and `target` allowed on links. With no DOM available (Bun tests), it returns its input unchanged. A live HTML artifact embed (`![[viz.html]]`) runs in a sandboxed iframe from `embedBlock.ts` instead, since `<script>` is always stripped here.

A find-bar question goes through `findPanel.ts`'s `onAsk`, which `Editor.tsx` turns into `POST /find-ai` with `ask` and the editor's text. `core/src/findAi.ts` runs one headless turn on the chat provider's backend in an empty temp dir and asks for a JSON reply holding the answer and the passages it rests on; it locates each passage in the text with `locateQuote` (exact, then case-folded, then whitespace-normalized), so a passage that is not in the note is dropped and every range is a span of the text sent. `findPanel.ts` shows the answer in a row of the find bar (`.bismuth-find-answer` in `global.css`) and holds the passages in a `StateField` that maps them through edits and empties when the find bar closes; `showAiPassages` and `stepAiPassage` drive it.

A code or text preview's find bar is `preview/CodeFindBar.tsx`, driven by `PreviewView.tsx`: Enter on a query with no match posts the same `POST /find-ai` with `ask` and the file's text, `aiPassageMatches` (`preview/findMatches.ts`) turns the returned ranges into matches in text order with the best one current, and those matches replace the literal ones until the query changes. Both find bars word their count through `findCountLabel` (`editor/findCountLabel.ts`).

Saves go through `editor/bufferSaver.ts`. A save reads the file, three-way-merges the buffer into it against the text the buffer was last known to hold on disk (`threeWayMerge` in `editor/saveReconcile.ts`), writes with `baseText` so core refuses the write if the file moved again, and retries against what it finds. The merge anchor is captured when the save is asked for, and a save that outlives its note finishes against its own anchor, so a note switch never hands the next note a stale one. Saves of one buffer run in order. A save that finds nothing at the path of a note deleted in the app writes nothing (`SaveHooks.deleted`). `Editor.tsx` flushes on a note switch (an ordinary save, started before the editor shows the next note), on `beforeunload` and `pagehide`, and on `visibilitychange` to hidden, where the note stays open and the save is the autosave's own, so the note stays pending until the write lands. The unload flush (`editor/unloadFlush.ts`) writes the buffer and its anchor to `localStorage` first (`editor/pendingEdit.ts`, one slot per note per vault, keyed by the vault's root path so it is found again after a restart; a slot older than seven days is dropped, and a sweep at startup removes the expired ones), then sends a keep-alive `PUT /file` with `baseText`, which `editor/keepaliveSave.ts` builds with the owner token; a body past the keep-alive size cap goes without the keep-alive flag. A successful save clears the slot unless the buffer was stashed again after the save was asked for. While a save of the note is writing, the file change it causes does not reload the editor, a rename of the note included; the hold ends once the last write lands. A note can move while its save runs (a rename in the app, or `bismuth move` from a shell). The move waits for a write already under way, and a save that then finds its file gone writes to where the note went: `editor/moveTrail.ts` records every `bismuth-moved` event, and the saver asks it where the note is now (`SaveHooks.where`), counting only moves made since the buffer opened, so typing lands in the renamed note and the old path is never brought back. The tab goes to the new path before the file does, for the note itself and for every note under a folder that moves: the editor there opens on the text that was on screen (`beforeMove` in `app/src/noteCache.ts`), and reads and saves at the new path wait until a move made in the app is over (`moveOpen` in `app/src/pendingMoves.ts`), as do those of the tags note and ink of a file that moves. A move or a delete waits for every save of the note under way (`flushSaveAsync`), and is refused when the typing cannot be saved. A tab whose move is refused goes back to where its file is, which is the new place of its folder when that has moved meanwhile. A rename made outside Bismuth altogether (Finder, `mv`) sends no such event: core refuses the write and names the new path (`movedTo`, from `core/src/noteIdentity.ts`), the app treats it as a move, and the save follows the note. The anchor carries which file it was read from (`app/src/fileOrigin.ts`) and each save sends it as `from`, so typing never lands in another file that has taken the name, and typing left in a slot by a closed window is merged into its note under the new name (`landStash`). A view that opens on a name with nothing there reads it with `fresh=<window id>`, so what is typed into it is never sent to a note that had the name before. Opening a note with a slot calls `planRecovery`: a file that already holds the typing drops the slot, otherwise the slot is merged into the file as it is and the result enters the buffer as an ordinary edit.

## How it works: quitting

On macOS a quit ends the process without firing `beforeunload` or `pagehide`, so the desktop shell waits for the pages (`app/src-tauri/src/quit.rs`). Each app window registers with `answers_quits`. When the app quits (`applicationShouldTerminate:` on macOS, the `quit_app` command elsewhere) or a window closes, the shell sends `save-before-quit` to the pages concerned. Each page takes the focus out of the text being typed, so a table cell, a book page or an input marked `data-value-field` hands its text on (any other input keeps it, since a name renames its file then, and so does a value field that is empty, whose stored value stays), runs every flush registered in `app/src/editorRegistry.ts` (notes, sheets, drawings, ink on a PDF or image, tags of a file), waits for every write already sent (`app/src/writesUnderWay.ts`), and repeats while that sent new writes. Then it answers with `saved_before_quit` (`app/src/quitSave.ts`). When a save fails, or has not landed after 2.5 seconds, the answer is to stay: the shell cancels the quit or keeps the window open and brings it to the front, and the page shows `Couldn't save <file>. Quit again to leave without it.` A second quit while that message is up goes through, unless something else could not be saved. The shell goes on after every page has answered, or after four seconds when one does not answer. A writer that debounces a save either saves when its element loses focus or registers its flush with `setEditorFlush`, `registerSidecarFlush` or `registerLastSave`; otherwise a quit cuts it off. The flush rejects when the file could not be saved, and a write no flush covers calls `writeLost()`; a failure reported by neither does not hold the quit.

Source: `app/src/quitSave.ts`, `app/src/writesUnderWay.ts`, `app/src-tauri/src/quit.rs`, `app/src/editor/bufferSaver.ts`, `app/src/fileOrigin.ts`, `app/src/editor/moveTrail.ts`, `core/src/noteIdentity.ts`, `app/src/editor/_editorHarness.ts`, `app/src/editor/pendingEdit.ts`, `app/src/editor/unloadFlush.ts`, `app/src/editor/keepaliveSave.ts`, `app/src/editor/livePreview.ts`, `app/src/editor/livePreview/` (`decorationPlugin.ts`, `buildDecorations.ts`, `codeBlocks.ts`, `domHandlers.ts`), `app/src/editor/inlineMath.ts`, `app/src/editor/blockRegions.ts`, `app/src/editor/fences.ts`, `app/src/editor/inlineEmphasis.ts`, `app/src/editor/listLayout.ts`, `app/src/editor/callout.ts`, `app/src/ui/typeCallouts.ts`, `app/src/editor/htmlPreview.ts`, `app/src/editor/mathBlock.ts`, `app/src/editor/mathAt.ts`, `app/src/editor/openMath.ts`, `app/src/editor/mathEntry.ts`, `app/src/editor/mathBoxHost.tsx`, `app/src/editor/MathBox.tsx`, `app/src/editor/latexInput.ts`, `app/src/editor/mathResult.ts`, `app/src/editor/mathFields.ts`, `app/src/editor/mathClick.ts`, `app/src/editor/mathBlockTyping.ts`, `app/src/editor/autoCloseBrackets.ts`, `app/src/editor/latexHighlight.ts`, `app/src/editor/mathMacros.ts`, `app/src/editor/katexLoader.ts`, `app/src/ui/CodeHeader.tsx`, `app/src/ui/BlockCopyButton.tsx`, `app/src/editor/codeHighlight.ts`, `app/src/editor/codeLanguages.ts`, `app/src/editor/codeLineNumbers.ts`, `app/src/editor/foldBlocks.ts`, `app/src/ui/FoldArrow.tsx`, `app/src/editor/taskFold.ts`, `app/src/editor/linkClicks.ts`, `app/src/editor/linkPress.ts`, `app/src/pointerDrift.ts`, `app/src/editor/noteTitleWidget.tsx`, `app/src/editor/noteTitleField.ts`, `app/src/editor/titleHeading.ts`, `app/src/editor/noteProseTheme.ts`, `app/src/ui/NoteProse.tsx`, `app/src/editor/findPanel.ts`, `app/src/editor/findCountLabel.ts`, `app/src/preview/CodeFindBar.tsx`, `app/src/preview/findMatches.ts`, `core/src/findAi.ts`, `app/src/editor/markdownFormat.ts`, `app/src/editor/wrapSelection.ts`, `app/src/editor/cellEditorExtensions.ts`, `app/src/editor/enterKeymap.ts`, `app/src/editor/listNumbers.ts`, `app/src/editor/listItems.ts`, `app/src/editor/itemCodePaste.ts`, `app/src/editor/listIndent.ts`, `app/src/editor/datePickerExtension.tsx`, `app/src/sanitizeHtml.ts`, `app/src/Editor.tsx`, `app/src/editor/blockHeights.ts`, `app/src/editor/blockHeightRecorder.ts`, `app/src/editor/tableWidget.ts`, `app/src/ui/table/typeTable.ts`, `app/src/editor/diagramBlock.ts`, `app/src/editor/fencedWidgetBlock.ts`, `app/src/editor/Diagram.tsx`, `app/src/editor/diagramRender.ts`, `app/src/editor/diagramInks.ts`, `app/src/editor/mermaidDraw.ts`, `app/src/editor/mermaidTheme.ts`, `app/src/editor/vegaSpec.ts`, `app/src/editor/vegaDraw.ts`, `app/src/editor/vegaTheme.ts`, `app/src/editor/diagramSizes.ts`, `app/src/editor/drawDiagrams.ts`, `app/src/themeEpoch.ts`
