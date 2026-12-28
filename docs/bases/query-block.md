# The query block

A query block is a base written inside a note: a fenced block with the language `query` that renders a base or the vault's tasks in place. It is the only embedded block: there is no `base`, `view` or `tasks` fence. Use it to show a table of open tasks in a project note, or a base as cards, without opening the base itself.

````markdown
```query
tasks:
where: !note.resolved && note.priority == "high"
sort: note.due
```
````

A block has one of two forms, and the form is picked by the keys it contains:

- A flat spec points at a base (`of:`) or at tasks (`tasks:`) and adds a filter, sort, group and limit.
- A full inline base config is a complete base written inside the block, with its own `source`, `filters`, `formulas` and layout.

## Which form does my block use?

The block is a full inline base config when any line starts with `filters:`, `formulas:`, `properties:`, `schema:`, `source:` or `views:`. Otherwise it is a flat spec. The forms are exclusive: a block with `source:` and `of:` is read as a config and the flat keys (`of`, `tasks`, `group`) are ignored. `from` and `where` are read in a config too, but only beside a `source:` of notes, files, tasks or links written on one line. A block with only `view:` and layout keys is a flat spec, so add `source:` when you want the config form.

## How do I write a flat spec?

A flat spec is one `key: value` per line. A line splits at its first colon, so `where: a:b` keeps `a:b` as the value; blank lines are skipped and a repeated key keeps its last value.

| Key | Meaning |
|---|---|
| `of: [[Base]]` | Render that base with its own layout and axes (`x`, `y`, `aggregate`, columns). It follows the base's own source, so a base over notes shows those notes. |
| `tasks:` | Query checkbox tasks. Bare `tasks:` means all tasks; narrow with `where:`. |
| `from: [[Base]]` | With `tasks:`, scope tasks to the notes that base selects. Alone it does nothing. |
| `view: <layout>` | The layout; see [bases overview](./overview.md#what-layouts-are-there). `as:` is an alias; `view:` wins when both appear. With `of:`, it replaces the base's layout and keeps its axes. |
| `where: <expr>` | A [Bases expression](./query-syntax.md) filtering the rows. |
| `sort: <property>[ desc][, ...]` | Sort keys applied in order. `desc` or `reverse` after a key reverses that key: `sort: note.due desc, note.name`. A property name with spaces or commas is quoted: `sort: "date read" desc`. |
| `group: <property>` | Group rows by a property, ascending. |
| `limit: <n>` | Maximum rows. |
| `x: <property>` | Charts and gauges: the property rows are bucketed or labelled by. |
| `y: <property>` | Charts and gauges: the property the value comes from. |
| `aggregate: <how>` | Charts and gauges: `sum`, `avg`, `count`, `min` or `max`. |
| `bin: <size>` | Charts over dates: `day`, `week` or `month`. |
| `title`, `toolbar`, `frame` | How the block is shown; see [Give a block a title or a frame](#how-do-i-give-a-block-a-title-or-a-frame). |
| `max`, `warn`, `stop`, `gauge` | With `view: bar`, one [gauge](./views/charts.md#gauges) per row. |
| `parent`, `tree`, `dot` | With `view: tree`, how the [tree](./views/list-bullets.md#tree-layout) is joined and drawn. |
| `days: <n>` | With `of:` a calendar, draw only the next days, from today; `only:` and `look:` go with it. See [show a few days of a calendar](#show-a-few-days-of-a-calendar). |

Any other key is ignored without an error.

`x:`, `y:`, `aggregate:` and `bin:` each win over the base's own, one at a time; a key the block leaves out, or writes with a value outside its list, stays as the base has it.
Only [charts and gauges](./views/charts.md) read them.

Examples:

````markdown
```query
of: [[Books]]
view: cards
limit: 20
```
````

````markdown
```query
tasks:
from: [[Keep]]
where: !note.resolved
view: kanban
group: status
```
````

`of:` and `tasks:` are exclusive: with both, `of:` wins and `tasks:` and `from:` are ignored.

An `of:` block draws the referenced base with that base's own layout and axes. A block that writes only `of: [[sleep]]` over a heatmap base is that heatmap. The block's `view:`, `sort:`, `group:`, `limit:`, `x:`, `y:`, `aggregate:` and `bin:` override the base's when written; every other key of the base's view stays. The base's `filters`, formulas and property declarations stay too, and the block's `where:` narrows the base's filters. A heatmap drawn this way is clickable like the base itself: over a base that owns its rows, a click writes a row into that base; over a base that reads notes, it sets the base's `y` property on that day's note.

A flat block never iterates the vault. A block with neither `of:` nor `tasks:`, or with `from:` alone, has no source and shows `no matches`, the faint italic line every layout shows for an empty result. To list notes, use the inline config form below, or point `of:` at a base whose `source` is `notes`.

If `view:` is missing or not a valid layout, the block renders as a `list` for a tasks query and a `table` for everything else, without an error.

A date property compares with `today()` and `now()` by time, so `where: note.due < today()` keeps what is overdue and `where: note.due == today()` what is due today; see [how dates compare](./functions.md#how-do-dates-compare).

Write conditions with `&&` and `||`. The expression language has no `and` keyword, so `!note.resolved and note.priority == "high"` parses as `!note.resolved`, drops the rest silently, and matches every unresolved task.

`sort: note.priority` ranks by urgency (`highest`, `high`, `medium`, `none`, `low`, `lowest`) when both values are those words; every other property sorts by the plain value order. A row missing the sort property sorts last.

A `tasks:` value can hold Tasks-style filter text such as `tasks: not done`, which is translated into an expression when the block is read. `bismuth base migrate-queries [--dry-run]` rewrites such blocks into the plain `tasks:` + `where:` + `sort:` form; see [the tasks query language](../tasks/query-dsl.md).

## How do I give a block a title or a frame?

A query block takes `title`, `toolbar` and `frame`, in either form. They belong to the block: a base file's own `title`, `toolbar` or `frame` does not reach the blocks drawn from it.

````markdown
```query
of: [[Programme]]
title: programme
toolbar: false
frame: true
```
````

| Key | Allowed values | Default | Effect |
|---|---|---|---|
| `title` | text | the base's name | With a toolbar, shown there in place of the base's name. Without one, a line above the block. |
| `toolbar` | `true`, `false` | `true` | `false` removes the block's toolbar. Point at the block to get an **Edit source** button in its corner. |
| `frame` | `true`, `false` | `false` | A dashed frame around the block. |

A value that cannot be read, such as `frame: yes please`, is ignored.

## Show a few days of a calendar

A block over a calendar with a `days:` key is a calendar slice: the next few days, as tall as what they hold, so it sits beside other parts of a page. It draws events, tasks, or both together:

````markdown
```query
of: [[Calendar]], [[Task Calendar]]
days: 3
only: school
```
````

To start one, type `/` in a note and choose **Calendar days**, then pick one or more calendars and click **show**. The block's toolbar sets the rest: a day, 3 days or a week, and behind the sliders icon the look, the areas and the calendars. Each change rewrites that key in the block.

| Key | Values | Default | Effect |
|---|---|---|---|
| `days:` | whole number, 1 to 31 | none | How many days, starting today. Any other value is ignored, and the block draws the full calendar. |
| `of:` | `[[Calendar]]`, or several separated by commas | none | The calendars to draw together. Without `days:`, `of:` takes one base. |
| `only:` | names separated by commas | everything | The areas to show: an event's category, or a task's note, any folder it is in, or its category column. Case does not matter. A name with a comma goes in quotes. |
| `look:` | `list`, `columns`, `hours` | `list` | `list` puts a list under each day and leaves out empty days except today. `columns` gives each day a column. `hours` draws the grid a full calendar has, cut to the hours in use, with all-day events and tasks above them. |

In a slice, a click on a day or an event opens the calendar on that day, a click on a task's box ticks it, a right-click on it picks a status (with `undo` for `cancelled`), and a click on its words opens the task editor. An open task from an earlier day sits on today with how late it is, as on the [task calendar](./views/calendar.md#overdue-tasks-roll-onto-today), and a cancelled task is not drawn. In `columns` and `hours`, a block too narrow for every day wraps them onto more rows.

Other keys keep their meaning: `where:`, `sort:` and `limit:` apply to each calendar. An `only:` name that matches nothing leaves the slice empty without an error. `hours` over task calendars alone draws the list, since tasks have no time. If the first base in `of:` is not a calendar, `days:` does nothing and the block draws that base; a later one that is not a calendar is named in the slice and skipped.

## How do I write a full inline base config?

The block body is the same YAML as a base file's frontmatter, without the `type` line:

````markdown
```query
source: notes where file.hasTag("book")
view: cards
sort:
  - property: rating
    direction: DESC
cardContent: properties
```
````

All the base keys work: `source`, `filters`, `formulas`, `properties`, `schema`, `view` and the layout's own keys; see [bases overview](./overview.md#what-keys-does-a-base-file-have). The block has one layout, written flat. In a block, `view` and `limit` mean what they mean in a base; `of`, `tasks`, `as` and `group` do not exist in this form. Use `groupBy` and a `source` of `base` with a `ref` instead.

A config block with no `source:` reads every note in the vault, which is the one way an inline block can iterate notes:

````markdown
```query
filters: file.folder == "reading"
view: list
```
````

A config that composes another base:

````markdown
```query
source:
  kind: base
  ref: "[[Master Library]]"
view: table
```
````

A config block with `source: base` and a `ref:` draws the referenced base the way an `of:` block does. The base's layout, axes (`x`, `y`, `aggregate`) and other view keys, its `filters`, formulas and property declarations all carry into the block. Every key the block writes overrides the base's, and its `filters:` narrow the base's. The block's layout replaces the base's only when the block writes `view:`. A block of just `source: base`, `ref: "[[sleep]]"` and `view: heatmap` over a heatmap base draws that base's heatmap, and a click on a day writes like the base itself.

Malformed YAML in a config block gives an empty table. A `views:` list is read through its first entry only. A query block has no write-back that rewrites the block, so write it flat by hand.

## Can I build a query without writing it?

Yes. The visual query builder is a form with a live preview that generates the block body. Open it two ways:

- Type `/` in a note and choose **Query builder**. The block is inserted only when you confirm; cancelling leaves nothing behind.
- Click the pencil (**Edit query**) in a rendered block's toolbar. The builder opens with that block's settings, and confirming rewrites just that block in one undoable edit.

The builder's source choice decides the form it writes:

| Source | Form written |
|---|---|
| Notes | A full inline config: `source: notes where <expression>` plus `view`, `sort`, `groupBy` and `limit`. |
| Files | The same config with `source: files where <expression>`: every file the sidebar lists, images and PDFs included, filtered with the same conditions as notes (see [base sources](./sources.md#how-do-i-list-images-pdfs-and-other-attachments)). |
| Tasks | A flat spec with `tasks:` text, and optional `from`, `view`, `group` and `limit`. |
| Base | A flat spec with `of:`, and optional `where`, `view`, `group` and `limit`. |

A Base block with no `view:` draws the referenced base's own layout, and the builder's **show as** shows that layout. Saving without changing it writes no `view:`, so the block keeps following the base. Picking a layout writes it, `table` included.

Note filters offer operators that follow the property's type (text, number, date, checkbox, tag, list, link) and compile to ordinary expressions such as `file.hasTag("book")` and `due < today()`. The "match all / any" switch joins conditions with `&&` or `||`. An expression the builder cannot model is kept as written in an advanced field, so reopening a hand-edited query never drops it.

The pencil appears only when the builder can reproduce the block exactly. A flat spec qualifies unless it is a calendar slice (`days:`), which is set from its own toolbar, or it writes a title, frame, chart, gauge or tree key whose value cannot be read. A config block qualifies only if its keys are limited to `source`, `view`, `sort`, `groupBy`, `limit` and those same keys with values that can be read, its source is `notes`, `files`, or either followed by `where <expression>`, and the whole expression maps back to condition rows. A block with `filters:`, `formulas:`, `properties:` or `schema:` has no pencil and is edited as source.

## How do I edit a block's source?

The rendered block hides its fence. Click **Source** in its toolbar to reveal the raw fence inline, with the caret in the body, and edit it like any markdown. It saves with the note, with no separate dialog. The block collapses back to the rendered block when the caret leaves it or when you click outside it. A base opened as a file uses a text panel with **save** and **cancel** buttons instead.

## What does autocomplete offer inside a block?

Completion works inside a `query` fence. It is written for the flat spec; of the config form's own keys, only the value of `source:` completes.

| Position | Offered |
|---|---|
| A fresh or partial key | `of`, `tasks`, `from`, `where`, `sort`, `view`, `group`, `limit`, `days`, `only`, `look`, and the keys for [titles and frames](#how-do-i-give-a-block-a-title-or-a-frame), gauges, trees and charts (`x`, `y`, `aggregate`, `bin`). |
| After `look:` | `list`, `columns`, `hours`. |
| After `view:` or `as:` | Every layout. |
| After `aggregate:` | `sum`, `avg`, `count`, `min`, `max`. |
| After `bin:` | `day`, `week`, `month`. |
| After `source:` | `notes`, `files`, `tasks`, `links`. |
| After `group:` | `status`, `priority`, `due`, `scheduled`, `file.folder`, `file.name`. |
| After `where:` | Starter expressions such as `!note.resolved`, `note.due == today()`, `note.priority == "high"` and `file.hasTag("book")`. |
| An empty `of:` or `from:` | A `[[ ]]` skeleton. |
| After `of: [[` or `from: [[` | The vault's bases and notes. |
| After `tasks:` or `sort:` | Nothing. |

## What can go wrong?

- A flat block with no `of:` and no `tasks:` is an empty state, not the whole vault.
- One config key anywhere flips the whole block to config mode and ignores the flat keys.
- `and`, `or` and a single `=` are not operators: the filter keeps what comes before them and drops the rest. Write `&&`, `||` and `==`.
- An unknown `view:` layout falls back silently to `list` (tasks) or `table`.
- A bare `#tag` is not a filter: in a config block, `source: notes where #book` is a YAML comment and shows the whole vault. Write `file.hasTag("book")`; see [sources](./sources.md#what-can-go-wrong-with-a-tag-filter).
- An unquoted `from: [[Base]]` in a config block is read as a nested list and rebuilt as a string; the flat parser keeps the literal text. Quote it in config blocks.
- `bismuth note check <note>` names the mistakes above that a block makes, with their lines; see [authoring pages](../editor/page-authoring.md).
- A `query` fence that shows as a plain code block means the editor extension is not mounted in that surface.

## How it works

`queryRanges()` in `app/src/editor/queryRanges.ts` finds each closed `query` fence starting a line, by CommonMark's fence rule (`app/src/editor/fences.ts`), so a fence quoted inside a longer or `~~~` fence stays text. `app/src/editor/queryBlock.ts` draws each as a `QueryBlockWidget` through `app/src/editor/fencedWidgetBlock.ts`. The live-preview extension skips `query` fences so they are not also drawn as code. The extension is wired into the note editor as `queryBlock(() => path)`, and the completer as `querySource()` in `app/src/editor/autocomplete.ts`.

The widget decides the form with `looksLikeBaseConfig(body)`, the regex `^(views|filters|formulas|properties|schema|source)\s*:` over the lines. A config body is parsed by `parseBase` (`core/src/bases/parse.ts`, the parser a base file's frontmatter uses) and passed to `BaseView` as `source`. A flat body is parsed by `parseQueryBlock` (`core/src/bases/queryBlock.ts`) into a `QueryBlock` and passed as `view`; `hostPath` is also passed so the block can read the host note as `this`.

```ts
interface QueryBlock {
  source?: SourceSpec   // undefined: empty state
  as: ViewType
  where?: string
  sort?: SortSpec[]
  group?: string
  limit?: number
  part?: PartOptions    // title, toolbar, frame, gauge and tree keys
  days?: number         // makes the block a calendar slice
  only?: string[]
  look?: SliceLook      // 'list' | 'columns' | 'hours'
  with?: string[]       // a slice's calendars after the first in `of:`
}
```

`parseQueryBlock` also gathers a YAML block scalar (`tasks: |-`) into a multi-line value. A sort key is a single word or a double-quoted name, with an optional trailing `desc` or `reverse`; a malformed key is dropped rather than kept as a sort on a field that cannot exist. For a flat block `BaseView` builds a `BaseConfig` with the block's `where` as `filters`, and `sort`, `group` and `limit` on the layout. A config block with no `source` defaults to `{ kind: 'notes' }`. Rows come from `POST /rows`, with the stale-while-revalidate cache described in [bases overview](./overview.md#how-it-works). `flashcards`, and `calendar` outside tasks mode, render full-pane directly from the rows.

A calendar slice is a flat block with `days`. `BaseView` loads the bases in `with` beside the first one, runs each through the block's keys, and hands the rows to `CalendarSlice` (`app/src/calendar/components/slice/`). `sliceDays` in `app/src/calendar/slice.ts` puts the calendars together from resolved rows, so a slice shares no state with a full calendar on screen. `calendarSliceSlots.tsx` gives the toolbar its controls; they write keys with `setQueryKey`. A changed key reaches the drawn block through `QueryBlockWidget.updateDOM`, which updates a slice in place, so an open panel stays open; every other block is drawn anew. A block with `days` and no `of:` draws `CalendarPick`.

Source revealing lives in `fencedWidgetBlock.ts`: a CodeMirror `StateField` of revealed block indices, flipped by its `toggle` effect; a click outside closes a revealed block, and the block is found by DOM position (`posAtDOM`) so edits above it do not break the index. Completion is two pure helpers in `app/src/editor/queryComplete.ts`: `lineInQueryBlock` (a fence state machine that works on an unclosed block) and `classifyQueryLine`.

The builder is `app/src/bases/QueryBuilder.tsx` over the pure `app/src/bases/queryGen.ts`: `buildQueryBlockBody` and `parseQueryBlockBody` convert between a `BuilderState` and the block text (equivalent, not byte-identical), `compileNotesRow` compiles a condition to an expression leaf, and `isBuilderRepresentable` is the round-trip check that gates the pencil. The Tasks source writes Tasks-style filter text with the sort on its own `sort by` line inside a `tasks: |-` block scalar, which `translateTaskDsl` reads back. `app/src/editor/openQueryBuilder.tsx` mounts the modal outside any component tree, `replaceQueryBody` in `queryBuilderEdit.ts` rewrites one block's body as a single transaction, and the slash item lives in `app/src/editor/slashMenu.ts` (id `query-builder`).

Source: `app/src/editor/queryBlock.ts`, `app/src/editor/queryRanges.ts`, `app/src/editor/fences.ts`, `app/src/editor/fencedWidgetBlock.ts`, `app/src/editor/queryBuilderEdit.ts`, `app/src/editor/openQueryBuilder.tsx`, `app/src/editor/slashMenu.ts`, `app/src/editor/queryComplete.ts`, `core/src/bases/queryBlock.ts`, `core/src/bases/parse.ts`, `core/src/bases/taskDsl.ts`, `core/src/bases/queryView.ts`, `app/src/bases/BaseView.tsx`, `app/src/bases/calendarSliceSlots.tsx`, `app/src/bases/findCalendars.ts`, `app/src/calendar/slice.ts`, `app/src/calendar/components/slice/CalendarSlice.tsx`, `app/src/bases/QueryBuilder.tsx`, `app/src/bases/queryGen.ts`, `cli/src/commands/base.ts`, `core/test/bases/queryBlock.test.ts`
