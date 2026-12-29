# Bases overview

A base is a file that declares `type: base`: a JSON Lines file named `<name>.base.jsonl`, or a markdown note. It names where rows come from (a `source`), which rows to keep (`filters`), any computed columns (`formulas`) and exactly one layout that draws them: a table, board, calendar, chart and so on. The app opens such a file as a live base instead of text. New bases are `.base.jsonl` files; markdown bases keep working. A base with a `source` is a view; a base that stores its rows in its own file is a collection (see [where a collection's rows are stored](#where-are-a-collections-rows-stored)).

This page is the map of a base file. The examples below write the config as markdown frontmatter; in a `.base.jsonl` file the same keys are the fields of the line-1 object. To build one from scratch, follow [make your first base](./first-base.md). Agents writing a base start at [authoring bases](./authoring.md).

The smallest base is a note with only the type. It renders every note in the vault as a table:

```markdown
---
type: base
---
```

A fuller one lists the books that are not archived, adds a computed column and averages the page count:

```markdown
---
type: base
source: notes where file.hasTag("book")
filters:
  not:
    - file.hasTag("archived")
formulas:
  length: 'if(pages > 500, "long", "short")'
view: table
order: [file.name, note.author, formula.length, note.pages]
sort:
  - { property: file.name, direction: ASC }
summaries:
  note.pages: Average
---
```

## What keys does a base file have?

Every key sits at the top level of the frontmatter (markdown) or of the line-1 object (`.base.jsonl`). The base-level keys below shape the rows; every other top-level key is read as a key of the one layout.

| Key | Value | Effect |
|---|---|---|
| `type` | `base` | Makes the note a base. Required. |
| `view` | a layout | The layout that draws the rows. Defaults to `table`; an unknown value also draws as `table`. |
| `source` | string or object | Where rows come from: `notes`, `files`, `tasks`, `links` or `base`. See [sources](./sources.md). |
| `from`, `where`, `ref` | string | Modifiers of a string-form `source`. |
| `filters` | expression or `and`/`or`/`not` tree | Keeps the rows where it is true. See [filters](./filters.md). |
| `formulas` | map of name to expression | Computed columns, read as `formula.<name>`. See [expression syntax](./query-syntax.md). |
| `properties` | map or list | Labels, hiding and declared fields. See [properties](./properties.md). |
| `schema` | map of column to type | Column types used by the row editors (`text`, `date`, `time`, `number`, `checkbox`, `list`, `link`). |
| `categories` | list of `{name, color}` | Declared calendar categories. See [calendar](../calendar/overview.md). |

`name` and `views` are reserved too and are never read as layout keys.

## What layouts are there?

A base's `view` key picks one layout. In a row layout every row stays a visible item. Each links to the page that owns its config keys.

| Row layout | Shows | Config |
|---|---|---|
| `table` | A spreadsheet grid with resizable columns and footer summaries. The default. | [table](./views/table.md) |
| `cards` | A grid of cards with optional cover images or note bodies. | [cards](./views/cards.md) |
| `list` | A compact list of rows, with checkboxes for tasks. | [list and bullets](./views/list-bullets.md) |
| `bullets` | A plain markdown bullet list. | [list and bullets](./views/list-bullets.md) |
| `tree` | Each row under the row its parent property names. | [list and bullets](./views/list-bullets.md#tree-layout) |
| `kanban` | A board grouped by a property, with drag and drop between columns. | [kanban](./views/kanban.md) |
| `map` | Rows plotted by latitude and longitude. | [map](./views/map.md) |
| `calendar` | Events or tasks on a month, week or day grid. | [calendar](./views/calendar.md) |
| `flashcards` | Spaced-repetition review of front and back fields. | [flashcards](./views/flashcards.md) |
| `book` | Scanned pages and PDFs read three ways: one long column, turned like a book, or their transcriptions set as text. | [book](./views/book.md) |

Charts summarize rows into numbers or shapes instead of showing each row:

| Chart | Shows | Config |
|---|---|---|
| `bar` | A bar chart of a value per category or time bin, or a [gauge per row](./views/charts.md#gauges). | [charts](./views/charts.md) |
| `line` | A line chart of a value over time. | [charts](./views/charts.md) |
| `stat` | One or more aggregate numbers as tiles. | [charts](./views/charts.md) |
| `heatmap` | A calendar-style grid of daily values. | [charts](./views/charts.md) |

Agents writing a base read the `bases/authoring/<layout>.md` page for its layout first; [authoring bases](./authoring.md) explains the routing.

## How do I show the same rows in a second layout?

A base has exactly one layout, written flat: `view: <layout>` plus the layout's keys at the top level, beside `filters`, `source` and `formulas`. There is no layout name and no per-layout `filters` or `source`.

To draw the same rows with another layout, create a second base with `source: base` and `ref: "[[That Base]]"`. A `ref` finds `That Base.base.jsonl` as well as `That Base.md`. `Board.md`:

```markdown
---
type: base
source: notes where file.hasTag("task")
filters: 'note.status != "archived"'
view: kanban
groupBy: status
columns: [todo, doing, done]
---
```

`Task table.md`:

```markdown
---
type: base
source: base
ref: "[[Board]]"
filters: 'note.status != "archived"'
view: table
order: [file.name, note.status, note.due]
sort:
  - { property: note.due, direction: ASC }
---
```

The referencing base receives the referenced base's rows only. Its `filters`, `formulas`, `properties`, `sort`, `groupBy`, `limit`, `columns` and other layout keys are not applied, so `Task table` restates the `archived` filter and chooses its own sort. The one exception is a flashcards view, which takes the [card columns](./views/flashcards.md#review-the-cards-of-another-base) it does not name from the base that stores the cards. If the referenced base has no `source`, its rows are its stored collection rows, or every note in the vault when it has none. A cycle (A refs B refs A) resolves to zero rows.

A markdown base with a `views:` list is read through its first entry only: that entry's `type` is the layout, its `filters` combine with the base's, and its `source` replaces the base's. The first write from the app rewrites the file flat. A list with more than one entry cannot be rewritten, so writes fail with `BASE_VIEWS_FORMAT_ERROR` and `bismuth base validate` reports it. Give each extra layout its own base as above.

## Three choices: layout, mode and kind

A base is the product of three independent choices. Mixing them up is the commonest way to misread a base.

| Choice | Question | Values | Key |
|---|---|---|---|
| Layout | How are the rows drawn? | any layout from the tables above | `view` |
| Mode | What are the rows? | `normal` (anything) or `tasks` (every row is a task) | `mode` |
| Kind | Where do the rows live? | a view (rows from a `source`: `notes`, `files`, `tasks`, `links` or `base`) or a collection (rows stored in the file) | `source`, or no `source` plus stored rows |

`mode: tasks` makes every row render as a task, with a checkbox, status menu, field chips and overdue styling, in any layout. It is independent of `cardContent: tasks`, a cards setting that shows a note's body filtered to its checklist lines. The kind decides where a tick is written back: to the source checkbox line for a view over scanned tasks, or to the stored row for a collection.

A kanban board of tasks scanned out of the vault:

```yaml
---
type: base
source: tasks where not resolved
view: kanban
mode: tasks
groupBy: status
---
```

The same board as a collection, with the tasks stored in the base:

```markdown
---
type: base
view: kanban
mode: tasks
groupBy: status
---

- description: ship the parser
  status: todo
  due: 2026-09-20
  priority: high
- description: fix the flake
  status: done
  done: 2026-09-09
```

The two boards look and behave the same. See [list and bullets](./views/list-bullets.md), [cards](./views/cards.md) and [the calendar layout](./views/calendar.md) for what tasks mode adds in each layout, and [tasks](../tasks/syntax.md) for the task line syntax.

## Which layout keys do all layouts share?

These keys work in every layout that groups or lists rows. Per-layout keys live on the layout's own page.

| Key | Value | Effect |
|---|---|---|
| `limit` | number | Maximum rows shown. |
| `order` | list of property ids | Columns or fields to show, in order. An explicit `order` shows a property that `properties` marked `hidden`. |
| `sort` | list of `{property, direction}` | Sort keys applied in order; `direction` is `ASC` (default) or `DESC`. A bare string or `{column}` also works. A row missing the property sorts last in either direction. |
| `groupBy` | property id or `{property, direction}` | Groups rows by a property. |
| `columns` | list of group values | Group order. Listed groups come first; a kanban also shows every listed group as a column when it is empty. |
| `summaries` | map of property id to summary name | Footer aggregates. See [functions](./functions.md#which-summaries-can-a-layout-show). |
| `mode` | `normal` or `tasks` | The mode choice above. Any other value is ignored. |

A [query block](./query-block.md#how-do-i-give-a-block-a-title-or-a-frame) over any layout also reads `title`, `toolbar` and `frame`.

A property id is `file.<field>`, `note.<key>` or `formula.<name>`; a bare name such as `status` means `note.status`.

## Where are a collection's rows stored?

A collection stores its rows in the same file as its config, and uses them when it has no `source`. A base is in one of two formats, told apart by content: a file whose first non-whitespace character is `{` is JSON Lines, anything else is markdown. A base is read and written in its own format; saving never converts it.

### A `.base.jsonl` file

Line 1 is the config object, with the same flat keys as markdown frontmatter (`type`, `view`, `source`, `filters`, `categories`, and the rest). Every later line is one row, a JSON object. `Trips.base.jsonl`:

```json
{"type":"base","view":"calendar","schema":{"title":"text","date":"date"}}
{"title":"Dentist","date":"2026-06-03"}
{"title":"Flight","date":"2026-06-10"}
```

One row per line means `grep` returns whole rows, and editing a row changes one line of the file. A row edit leaves the config line and every other row line byte-for-byte as written, and in the edited row a field you did not change keeps its value as written, so a number too large for JavaScript keeps its digits. A config edit rewrites only line 1.

| Situation | Result |
|---|---|
| A blank line | Ignored. |
| A row line that is not a JSON object | Skipped when the base is read. A rewrite keeps the line verbatim, after the rows. |
| A line 1 that is not a JSON object | The config reads as an empty table base. Config edits fail with a `PARSE_ERROR` until you fix the line. |
| An empty file | The first row added writes a config line (`{"type":"base","view":"table"}`) above it. |
| A line 1 that does not start with `{` | Row writes are refused with `PARSE_ERROR`. |

`bismuth base validate` names the lines of a base that cannot be read.

A base's name drops `.base.jsonl`, so `Trips.base.jsonl` is the base `Trips`, and `[[Trips]]` finds it. When `Trips.md` and `Trips.base.jsonl` both exist, a `ref: "[[Trips]]"` picks the `.base.jsonl` file.

### A markdown base

A markdown base is a note with `type: base` in its frontmatter. A non-empty body holds its rows as a YAML list of row objects, one per row:

```markdown
---
type: base
view: calendar
schema: { title: text, date: date }
---

- title: Dentist
  date: 2026-06-03
```

A GFM pipe table body (a header row followed by a `| --- | --- |` line) is read too, with numeric cells read as numbers. A table inside a value of the YAML list is that value's text.

Editing a row changes only the fields you change. Every other row, every comment and the spelling of every other value (`007`, `1.50`, `0x1F`) stay as you wrote them. What a row write does to the text around the rows:

| Write | Result |
|---|---|
| Delete a row | The comments inside and indented under it go with it. A comment on its own line above it stays. |
| Move a row | The comments between it and the row above move with it. Text above the first row stays on top. |
| Remove a field | The comments inside it go with it. |
| Give a field a longer or shorter value | A comment after a one-line value stays there. One inside a longer value moves above the field. |
| Edit a row written in braces (`- {id: 1, title: One}`) | That row is written one field per line, and its comments move above it. |
| Edit any row of a pipe table | The table becomes the YAML list, with each number as its cell had it. |

A write that cannot be made without changing another row is refused with `PARSE_ERROR` and changes nothing, for example when the edited value holds a YAML anchor another row uses.

A row's `file.name` is empty in both formats because stored rows are not separate notes. Row commands such as `bismuth row update` address a row by its zero-based position (with `--was`, by what it reads), and `bismuth row set --match <field>=<value>` addresses it by a field's value; see [the CLI reference](../cli/reference.md).

## How do I convert a markdown base to `.base.jsonl`?

Run `bismuth base migrate <basePath>` for one base, or `bismuth base migrate --all` for every markdown base in the vault. Add `--dry-run` to print the plan and write nothing. The command refuses a target that already exists and a base whose body does not read in full. Flags and output are in [the CLI reference](../cli/reference.md).

```bash
bismuth base migrate Trips.md --dry-run --vault <vault>
bismuth base migrate --all --vault <vault>
```

## What happens when something is wrong?

Several mistakes fall back silently instead of raising an error.

| Mistake | Result |
|---|---|
| Unknown `view` value | Renders as `table`. `bismuth base validate` reports it. |
| Invalid value for `cardContent`, `mode`, `imageFit`, `aggregate` or `bin` | The key is ignored and the default applies. |
| Unrecognised `source` | Falls back to the collection's rows, or to every note when it has none. |
| No `source` and no body rows | Every note in the vault. Set `source` to narrow it. |
| Body rows and no `source` | The base is a collection and renders its stored rows, not vault notes. |
| Unquoted `from: [[X]]` | Read as a nested list, then rebuilt to `"[[X]]"`. Quote it anyway. |
| Frontmatter that is not valid YAML, or a `.base.jsonl` line 1 that is not a JSON object | The config reads as an empty table base. |
| A `filters` tree where a list is missing, such as `and: "a == 1"` | The base shows which part is not a filter in place of its rows. `bismuth base render` exits `1` with the same words. |
| A markdown body that does not read in full (a YAML error, a list entry that is not a row, text outside a table) | The base shows what reads. `bismuth base validate` names the line. Row writes are refused with `PARSE_ERROR`; config edits work. |
| Mistyped layout key | Read as a layout key and ignored. Validate does not flag it. |
| `properties.<x>.hidden` with an explicit `order` | The column shows; `order` wins. |
| `sort`, `groupBy` or `summaries` on flashcards, or on a calendar outside tasks mode | Ignored: these are full-pane layouts with their own field bindings. |

## How it works

`baseFormatOf` in `core/src/bases/baseFile.ts` decides a base's format from its text. `parseBaseJsonl` reads a JSON Lines base into a config object and rows. `reassembleBaseJsonl` rewrites it, reusing the original bytes of every unchanged row and field, and `mutateBaseConfig` edits line 1 only. A markdown base goes through the frontmatter and body parsers in `parse.ts` and `rows.ts`. `rowOps.ts` dispatches each row write on the format. For markdown, `rewriteRowList` in `rowListEdit.ts` splices the edited fields into the text at the positions the YAML parser reports, reads the result back, and throws when it does not hold exactly the rows asked for. `pickRefPath` in `sourceSpec.ts` resolves a `[[ref]]` to `<name>.base.jsonl` first, then an exact path, then a basename match across both formats.

`FileView` (`app/src/FileView.tsx`) reads a file through the note-body cache and routes a `.base.jsonl` path, or a note whose frontmatter `type` is `base`, to `BaseView` (`app/src/bases/BaseView.tsx`). It passes the already-read body only when `bodyForPath` proves the text belongs to that path; otherwise `BaseView` reads the file itself.

`BaseView` renders from one of three inputs: a flat query block (`props.view`), a base file (`props.path`, parsed by `parseBaseFile`), or inline query-block config (`props.source`, parsed by `parseBase`). Which rows feed the layout is then decided by `activeSpec()`: the base's `source`, else its stored rows when it has body rows, else every note. A flat query block with neither `of:` nor `tasks:` gets no rows.

The document (the file read and parsed) and the rows are cached separately, so a source change never re-reads the file. Everything except a collection's rows resolves server-side through `POST /rows`. Both caches are stale-while-revalidate `RowCache` instances (`app/src/bases/rowCache.ts`) invalidated by the SSE server version, and each fetch claims a token so a slow early fetch cannot overwrite a newer result. A layout that writes its own base file and refetches on the response (the flashcards layout) first marks that base's two entries stale with `markStale`, since the SSE bump can arrive after the response. A cached entry for a collection's rows counts as fresh only when it was built from the document currently loaded, so two overlapping revalidations never leave rows from the pre-write document on screen. The view reads its config, base path and a collection's rows from the document currently loaded, not from the copy a rows fetch started with (`rowsOnDoc`), so a base mounted from a stale cached document (a tab switched back to after its file changed on disk) draws the fresh config as soon as the file is read, without another rows fetch.

`changeAffectsView` (`app/src/bases/changeRelevance.ts`) skips re-resolving when a change cannot affect the base: memory-only changes, and content-only edits to notes the base does not depend on when its filters are purely `file.*`. A scoped source (`from`, `ref`), a non-structural `where` or a property-value filter always re-resolves.

`reconcileViewResult` (`app/src/bases/reconcileRows.ts`) reuses the previous row and group objects when their values are unchanged, so Solid keeps their DOM. A task row is keyed by path plus description, not by line, because completing a task re-sorts the lines below it. Row comparison ignores `mtime`, `ctime` and `size`.

`runView(config, rows, hostThis)` in `core/src/bases/query.ts` computes the grouped, sorted result for every layout except the full-pane ones. `flashcards`, and `calendar` unless its mode is `tasks`, bypass `runView` and render straight from the rows.

### The `Row` model

Every row source projects to one `Row` shape before a layout sees it: `taskToRow` for a scanned task line, `normalizeStoredTaskRow` for a stored one.

```ts
interface Row {
  file: FileMeta                     // name, path, folder, ext, size, ctime, mtime, tags, links
  note: Record<string, unknown>      // frontmatter, or the stored row object
  formula: Record<string, unknown>   // filled in by the query engine
  index?: number                     // write-back handle: position in its base file
  derived?: readonly string[]        // write-back handle: note keys a normalizer filled in
}
```

`index` and `derived` are write-back handles, not data, so they sit beside `note`. `POST /row/update` and `POST /row/delete` address a stored row by `index` together with the note it read, so a list older than the file never changes another row ([the routes](../api/http-reference.md#bases-and-rows)); a row without an index gets no write affordance. A write strips exactly the keys `derived` names, so a computed value such as `resolved` is never saved as a stale column, and a user column with the same name always wins.

`FileMeta.name` is the basename without extension, `path` is vault-relative, `folder` is empty at the root, `tags` have no leading `#`, and `links` are wikilink targets without `.md`, heading or alias. `embeds` holds `![[...]]` targets the same way, and `backlinks` the names of the vault notes linking to or embedding the file, set over the whole vault by `fillBacklinks`.

Source: `core/src/bases/types.ts`, `core/src/bases/baseFile.ts`, `core/src/bases/rowOps.ts`, `core/src/bases/parse.ts`, `core/src/bases/flattenViews.ts`, `core/src/bases/sourceSpec.ts`, `core/src/bases/rows.ts`, `core/src/bases/taskRow.ts`, `core/src/bases/query.ts`, `app/src/FileView.tsx`, `app/src/bases/BaseView.tsx`, `app/src/bases/rowCache.ts`, `app/src/bases/rowsOnDoc.ts`, `app/src/bases/changeRelevance.ts`, `app/src/bases/reconcileRows.ts`, `app/src/bases/prefetchedBody.ts`
