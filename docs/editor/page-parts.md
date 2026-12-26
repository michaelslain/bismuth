# Page parts

A page is an ordinary note built from parts: blocks that draw a base's rows or the vault's graph, set side by side in columns. You choose which parts it has and in what order; nothing about a page is a fixed layout. A base is a file of rows or a query over notes ([bases overview](../bases/overview.md)). An agent writes a page from [authoring pages](page-authoring.md).

A page for a choir and its reading log draws from three bases. Save these as `Reading Log.base.jsonl`, `Choir Parts.base.jsonl` and `Programme.base.jsonl`:

```json
{"type":"base","view":"table","order":["date","pages"],"x":"date","y":"pages","aggregate":"sum"}
{"date":"2026-03-02","pages":24}
{"date":"2026-03-03","pages":31}
{"date":"2026-03-04","pages":18}
```

```json
{"type":"base","view":"table","order":["part","learned","songs"],"x":"part","y":"learned"}
{"part":"soprano","learned":9,"songs":12}
{"part":"alto","learned":7,"songs":12}
{"part":"tenor","learned":4,"songs":12}
```

```json
{"type":"base","view":"tree","order":["title","by","parent"]}
{"title":"Spring concert"}
{"title":"First half","parent":"Spring concert"}
{"title":"Sicut cervus","by":"Palestrina","parent":"First half"}
{"title":"Second half","parent":"Spring concert"}
{"title":"Locus iste","by":"Bruckner","parent":"Second half"}
```

The note is the page:

````markdown
---
page-width: wide
---

<!-- columns 1:2 -->

```query
of: [[Reading Log]]
view: stat
title: pages read
toolbar: false
```

<!-- column -->

```query
of: [[Reading Log]]
view: line
title: pages a day
```

<!-- /columns -->

```query
of: [[Reading Log]]
title: log a day here
```

<!-- columns -->

```query
of: [[Choir Parts]]
view: bar
max: songs
title: songs learned
frame: true
toolbar: false
```

<!-- column -->

```query
of: [[Programme]]
title: programme
toolbar: false
```

<!-- /columns -->

```live-graph
around: this
title: linked from here
frame: true
```

```vega-lite
{
  "data": { "base": "[[Reading Log]]" },
  "title": "pages per day, $p_d$",
  "mark": "bar",
  "encoding": {
    "x": { "field": "date", "type": "ordinal" },
    "y": { "field": "pages", "type": "quantitative", "title": "$p_d$" }
  }
}
```
````

Charts and gauges take `x:`, `y:`, `aggregate:` and `bin:` from the base unless the ` ```query ` block writes its own. The [columns](markdown.md#side-by-side-columns) are comment lines around ordinary markdown.

## The parts

Each part is one block, and every option in it has a default.

| Part | Block | Keys and behaviour |
|---|---|---|
| Large number | ` ```query ` with `view: stat` | [Stat layout](../bases/views/charts.md#stat-layout) |
| Line chart | ` ```query ` with `view: line` | [Line layout](../bases/views/charts.md#line-layout) |
| Table filled in on the page | ` ```query ` over a table base | [Table layout](../bases/views/table.md) |
| Gauges | ` ```query ` with `view: bar` and `max:` | [Gauges](../bases/views/charts.md#gauges) |
| Tree | ` ```query ` with `view: tree` | [Tree layout](../bases/views/list-bullets.md#tree-layout) |
| Calendar days | ` ```query ` with `days:` | [Show a few days of a calendar](../bases/query-block.md#show-a-few-days-of-a-calendar) |
| Live graph | ` ```live-graph ` | [Draw the vault's graph](#draw-the-vaults-graph) |
| Plot | ` ```vega-lite ` | [Plots](markdown.md#plot-data-or-a-function-with-vega-lite) |
| Button | ` ```button ` | [Buttons](buttons.md) |
| Embed | `![[Name]]`, `![[Name#Heading]]` | [Attachments and embeds](../vault/attachments.md) |

## Add a part

Type `/` at the start of a line and pick **Calendar days**, **Live graph**, **Base**, **Gauges**, **Large number**, **Line chart**, **Tree**, **Plot** or **Button**. Or right-click in a note, choose **Add a part** and pick one: the block goes under the block or paragraph you clicked, or under the whole note when you clicked in a note shown inside the page. Both work inside a column.
Neither is offered in a text field, such as a comment, an event, the chat box or a table cell.

A part that draws a base opens on its source with a list of the vault's bases; pick one and move the caret out to see it drawn. **Base** draws the base as it is kept, such as a table to fill in on the page.

## Give a block a title or a frame

`title:` names a block, `frame: true` draws a dashed frame around it, and `toolbar: false` takes a query block's toolbar away. [The query block](../bases/query-block.md#how-do-i-give-a-block-a-title-or-a-frame) owns these keys. A ` ```live-graph ` block takes `title:` and `frame:`.

## Set the page width

The `page-width` property sets how wide a note's text column is: `wide`, `full` (the whole pane) or a number of pixels. See [Set how wide a note is](../vault/frontmatter.md#set-how-wide-a-note-is).

## Draw the vault's graph

A ` ```live-graph ` block draws the vault's own graph inside a note and follows the vault as it changes. An empty block draws the graph of your notes. It is not the [graph block](graph-block.md), which draws a diagram you write by hand.

````markdown
```live-graph
show: notes
around: [[Spring concert]]
height: 280
title: around the concert
frame: true
```
````

Write one `key: value` per line. Every key is optional.

| Key | Allowed values | Default | Effect |
|---|---|---|---|
| `show` | `notes`, `memory`, `both` | `notes` | Which graph is drawn: your notes, the daemon's memory, or the two together. |
| `around` | `this`, a note's name or path, or `[[Name]]` | the whole graph | Draws that note and what it connects to. `this` is the note holding the block. |
| `height` | a number of pixels | `320` | How tall the graph is, at least 120. |
| `title` | text | none | A line above the graph. |
| `frame` | `true`, `false` | `false` | A dashed frame around the graph. |

Click a note's node to open the note. Scrolling passes over the graph and moves the page; pinch, or scroll with `Cmd` or `Ctrl` held, to zoom it. To edit the block, point at it and press **Edit source** in its corner.

An unknown key, a bad `show` or a `height` that is not a number shows a line saying so in place of the graph, as does an `around:` note that does not exist. An empty vault shows `no notes yet`. `show: memory` and `show: both` need the daemon switched on for the vault. The graph draws in the note editor; elsewhere the block is a code block.

## Check a page

`bismuth note check <note>` names the parts of a page that do not draw, with their lines, and the colours, fonts and sizes that do not follow the theme. It does not read mermaid diagrams. [Authoring pages](page-authoring.md#verify) says how to read its answer.

## Follow the theme

A page takes the current theme with nothing to set on it. Gauges, trees, frames and titles use the theme's text, warning and danger colours, the graph uses the app's graph colours, and a plot takes the theme's colours and the interface's mono face. A colour written in a plot's spec wins over the theme's. To change how every page looks, change the theme ([custom themes](../guides/custom-themes.md)).

## How it works

A query block's part keys are read by `readPartOptions` (`core/src/bases/partOptions.ts`) and laid over the base's view by `mergeQueryView` (`core/src/bases/queryView.ts`). `BaseView` wraps an embedded block in `ui/BlockFrame.tsx`. `bismuth base validate` names a written option that cannot be read.

`ViewRenderer.tsx` draws `bar` with `max` through `GaugeView.tsx` and `gaugeRows.ts`, and `tree` through `TreeView.tsx` and `treeRows.ts`. `liveGraphSpec.ts` reads a live-graph body, `liveGraphBlock.ts` mounts `graph/LiveGraph.tsx`, and `graph/vaultGraph.ts` hands it the graph the app holds; a graph off screen stops drawing. `pageWidth.ts` sets `--note-column` on the editor. `plotData.ts` fills a plot's data from a base and `plotMath.ts` lays KaTeX over the SVG's text. The `/` items with `part: true` in `slashMenu.ts` are the rows of `partsMenu.ts`.

Source: `core/src/bases/partOptions.ts`, `core/src/bases/queryView.ts`, `app/src/bases/GaugeView.tsx`, `app/src/bases/gaugeRows.ts`, `app/src/bases/TreeView.tsx`, `app/src/bases/treeRows.ts`, `app/src/editor/liveGraphSpec.ts`, `app/src/editor/liveGraphBlock.ts`, `app/src/graph/LiveGraph.tsx`, `app/src/editor/pageWidth.ts`, `app/src/editor/plotData.ts`, `app/src/editor/plotMath.ts`, `app/src/editor/slashMenu.ts`, `app/src/editor/partsMenu.ts`
