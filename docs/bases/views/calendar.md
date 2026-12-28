# The calendar layout

The calendar layout draws a base's rows on a month, week, 3-day or day grid. It has two registers: the events register draws events stored in a [collection](../overview.md), and the tasks register (`mode: tasks`) draws tasks, either from a view whose source is `tasks` or stored in a collection. Use this page to configure a calendar base. Event fields, recurrence rules and categories live in [calendar overview](../../calendar/overview.md); Google sync lives in [Google Calendar sync](../../gcal/overview.md).

A calendar is an ordinary `type: base` file with `view: calendar`. This `Calendar.base.jsonl` is a collection of events: line 1 is the config, every later line is one event.

```json
{"type":"base","view":"calendar","categories":[{"name":"Work","color":"#b00020"},{"name":"Personal","color":"teal"}]}
{"id":"a1","title":"Standup","date":"2026-05-30","startTime":"09:00","category":"Work"}
{"id":"b2","title":"Weekly sync","date":"2026-05-25","startTime":"14:00","endTime":"15:00","category":"Work","recurrence":"{\"type\":\"weekly\",\"daysOfWeek\":[1],\"startDate\":\"2026-05-25\",\"seriesId\":\"s1\"}"}
```

This base shows every open task in the vault instead; it is a single config line:

```json
{"type":"base","source":"tasks","view":"calendar","mode":"tasks"}
```

A markdown calendar keeps working: the same keys sit in frontmatter and the events are a YAML list in the body. The [bases overview](../overview.md#where-are-a-collections-rows-stored) owns both formats, and the calendar keeps whichever one it is in on every save.

## Config keys

A calendar reads these top-level config keys: line 1 of a `.base.jsonl` file, or the frontmatter of a markdown calendar. The settings gear in the calendar's toolbar writes the register-specific ones for you.

| Key | Type | Default | Effect |
|---|---|---|---|
| `view` | `calendar` | `table` | Picks the calendar layout |
| `mode` | `normal` or `tasks` | `normal` | `normal` draws events; `tasks` draws task rows |
| `categories` | list of `{name, color}` | none | Declared category names and colours; a colour is a hex string or a palette token (`accent`, `teal`, `blue`, `violet`, `green`, `gold`, `rose`) |
| `dateField` | string | `date` (events), unset (tasks) | Events: the date column. Tasks: pins placement to one field and turns off the `scheduled`-then-`due` fallback |
| `startTimeField` | string | `startTime` | Events: start-time column |
| `endTimeField` | string | `endTime` | Events: end-time column |
| `recurrenceField` | string | `recurrence` | Events: column holding the JSON repeat rule |
| `categoryField` | string | `category` (events), unset (tasks) | Column that names a row's category |
| `googleCalendarSync` | boolean | `false` | Turns on two-way sync for this calendar |
| `googleCalendarId` | string | `primary` | Google calendar this base syncs with |
| `taskFile` | wikilink or path | none | Tasks: the note a new task is appended to in a `source:` base |
| `defaultCategory` | string | none | Tasks: the category preselected for a new task in a collection |

To put a few days of a calendar on a note instead of the whole grid, use a [query block with `days:`](../query-block.md#show-a-few-days-of-a-calendar).

Global display preferences (default view, week start, 24-hour time) live in `.settings`; see [Display settings](#display-settings).

## Which register does a calendar draw?

A calendar draws events when `mode` is absent or `normal`, and tasks when `mode: tasks`. Changing `mode` in the file while the pane is open swaps registers immediately. Both registers share the same four grids and the same date navigation.

| | Events register | Tasks register |
|---|---|---|
| Rows | Event rows stored in the collection | Task rows from a view with `source: tasks`, or stored in a collection |
| Time | Timed or all-day | All-day only |
| Create | Click a cell or drag on the time grid | Click a cell and type |
| Toolbar | Categories button and a new-event button | Date navigation and grid toggle only |

## Move around the calendar

The toolbar's grid toggle switches between month, week, 3 day and day. Each calendar base keeps its own grid and date: picking 3 day on one calendar leaves every other calendar on its own grid, and reopening a calendar or switching back to its tab brings back what it showed, until the app reloads. A calendar you have not switched shows the `defaultView` setting. The arrows step by one grid unit: a month, 7 days, 3 days or 1 day. The date between the arrows names the visible range and, when clicked, jumps to today; a **today** button beside the arrows does the same. In a narrow pane the **today** word gives way to a bare calendar icon with the same action, in a narrower pane the toolbar's title hides so the four grid buttons stay whole, and when even that is not enough the grid buttons move into the toolbar's `[≡]` menu.

A week, 3-day or day grid opens scrolled so its earliest timed event sits at the top, just under the header, as soon as that range's events load. Stepping to another range with the arrows or **today** keeps the hours where they are: the grid does not jump to each week's earliest event, and a week with more all-day events grows its all-day row without moving the hours below it. Switching the grid (week to day, say) or reopening the calendar scrolls to the earliest event again.

The first grid shown is the `defaultView` setting. Its default, `auto`, opens a calendar on the grid that fits its pane's width at the moment it opens: day in a narrow pane, 3 day in a wider one, week in a wide one. Month is never picked by `auto`.

- A wider span of days is picked only while its chips stay readable: a chip whose whole title shows counts for a grid, and a chip whose title is cut off or broken into slivers counts against it. The widths are measured from real titles in the app's own fonts, not set by hand.
- A task calendar needs a wider pane than an events calendar for the same grid, because task titles run longer and share their chip with a checkbox.
- Resizing an open calendar keeps its grid. The calendar fits its width again the next time it opens or its tab is shown.
- A grid name (`month`, `week`, `3day` or `day`) in `defaultView` always opens on that grid, whatever the width.
- A grid picked by hand on the toolbar wins over `defaultView`, `auto` included, until the app reloads.

## Events register

The events register reads and writes the event rows stored in the collection, one per event. It writes them in the file's own format: one JSON object per line in a `.base.jsonl` calendar, a YAML list in a markdown one.

### Event columns

The interactive grid reads events from the standard column names `id`, `title`, `date`, `startTime`, `endTime`, `location`, `link`, `description`, `category`, `categories` and `recurrence`. Only `id`, `title` and `date` are needed; an event with no `startTime` is all-day. The `dateField`, `startTimeField`, `endTimeField`, `recurrenceField` and `categoryField` keys rebind those columns where a calendar is rendered from its view config, which is the HTML export. Author event rows with the standard names so the grid and the export agree.

`recurrence` is a JSON string in one field, not a nested object. An event's `category` matches a `name` in `categories`; an undeclared name draws as an outline-only chip. The full field table is in [calendar overview](../../calendar/overview.md).

### Create, edit and move events

| Gesture | Result |
|---|---|
| Click an empty month cell | Opens the new-event dialog on that date |
| Click an empty spot on a week, 3-day or day column | Opens the dialog with a start time |
| Drag down an empty spot on a time column | Opens the dialog with a start and end time, snapped to 30 minutes |
| Drag an event chip up or down on a time column | Retimes the event; the drop snaps to 30 minutes |
| Drag an event chip sideways on a time column | Moves the event to another day; a repeating event asks which occurrences move |
| Click an event chip | Opens the dialog in edit mode |
| Right-click an event chip | Menu with Edit and Delete |

A press that moves less than 4 pixels is a click, not a drag. A drag that ends shorter than 30 minutes is stretched to 30. Editing or deleting one occurrence of a recurring event asks whether the change applies to this one, this and following, or all.

Every change rewrites the base file: the `categories` config key and the event rows change, and every other config key is kept. Before each save the calendar re-reads the file and merges its own changes into what is on disk, so an event that a CLI command or a Google sync added while the calendar was open is kept. A calendar whose file was moved or deleted after it loaded does not save; a toast says so, because writing would recreate the file at its old path. If writing the file fails, a toast says the calendar was not saved, and the next change saves both.

A `.base.jsonl` calendar with a line that is not valid JSON refuses to save as well: the calendar opens empty, and an edit shows a toast instead of dropping the line. Fix the line in a text editor and the open calendar reloads.

### Bind columns and sync from calendar settings

The settings gear opens the calendar settings dialog. It sets the five column-binding keys in one batch and carries the Google Calendar panel that sets `googleCalendarSync` and `googleCalendarId`. A vault can hold several calendar bases, each synced with a different Google calendar. Connection settings such as conflict policy and cadence are global; see [Google Calendar sync](../../gcal/overview.md).

## Tasks register

The tasks register draws task rows as all-day chips on the grid. A chip is a checkbox, a description and, when the task is overdue, an `Nd late` label. Week, 3-day and day grids show one tall all-day strip per day instead of an hourly grid.

### Where a task's rows come from

A tasks calendar works over either kind of base: a view or a collection.

| The base | Rows come from |
|---|---|
| a view with `source: tasks` | Checkbox lines in the vault's notes; see [task syntax](../../tasks/syntax.md) |
| a collection (no `source:`) | The rows stored in the base file |

A stored row needs `description` and a `scheduled` or `due` date under those exact names. `status` defaults to `todo`. A row that uses `title` and `date` as an events base would draws nothing in this register, because nothing maps those names.

### Where a task sits on the grid

A task sits on its `scheduled` date, or on its `due` date when it has no `scheduled` date. A task with neither does not appear, and neither does a cancelled task, whatever its dates. Cancelling one occurrence of a repeating task writes the next one, as completing it does, so the series stays on the calendar; to end it, delete the task or [take its repeat rule off](../../tasks/syntax.md#end-a-repeating-task). Setting `dateField` pins placement to that one field with no fallback.

### Overdue tasks roll onto today

An unfinished task placed before today draws in today's cell, with a red-washed box and an `Nd late` label. The file keeps the original date: only the drawing moves. Dragging the chip to another day is the one gesture that rewrites the date. A done task stays on its own day.

Within a day, open tasks come first and done tasks after them. Inside each of those two parts the most overdue task leads, then the tasks group by source (the same source that sets a chip's colour) in name order, then by note and by line within each note, so adding a task never reorders the day's other chips.

### Category colours

A chip's checkbox takes the colour of its category. The category name comes from the first of these that exists:

1. The column named by `categoryField`, when the row has a non-empty value there.
2. For a task read from a note, the name of the note it lives in.
3. The row's `category` column.

A name declared in `categories` uses its declared colour. Every other name gets a palette colour chosen from its text, shifted to the next unused colour when two names collide, so the first six categories are six distinct colours with no configuration. The shifting means adding a category can change a later category's colour; declare a colour to pin it.

### Work with a task chip

| Gesture | Result |
|---|---|
| Click the checkbox | Toggles done |
| Right-click the checkbox | Opens the status menu; `cancelled` takes the task off the calendar, and a toast offers `undo` |
| Click the chip | Opens the task editor (description, priority, dates, category, destination, delete, open note) |
| Drag the chip to another day | Reschedules the task; the day under the cursor is outlined, and `Esc` cancels |
| Press `Enter` on a focused chip | Opens the task editor |
| Press `Space` | Toggles done |
| Press `Shift+F10` or the context-menu key | Opens the status menu |
| Press `Alt+←` or `Alt+→` | Reschedules by one day |
| Press `Alt+↑` or `Alt+↓` | Reschedules by one week |

A drag or an `Alt` shortcut rewrites the field that placed the task (`scheduled` or `due`, or `dateField`). For a checkbox line it always writes bracket form; see [task syntax](../../tasks/syntax.md#rescheduling-a-date-field). Keyboard focus follows the task to its new cell after a write. A reschedule scrolls the grid to the task's new cell; marking a task done or setting its status keeps the grid where it is, even when the task moves, such as an overdue task going back from today to its own day. Undoing a cancel puts the task back as it was, takes away the next occurrence the cancel wrote, and keeps anything else written since; if the task itself changed since, undo changes nothing and a toast says so. After a cancel from the keyboard, focus goes to the next task that day, then the one before it, then the nearest day's.

A tick, a status pick, a drag and the task editor find a checkbox line by the words the chip holds, and check the note has not changed under the write. When the task is not there any more, nothing is written and a message says so; see [edit a task](../../tasks/syntax.md#edit-delete-and-move-a-task).

Only a task with a place to write is editable from the grid: a checkbox line in a note, or a row stored in a collection. Any other chip draws a dimmed checkbox and ignores toggling, dragging and the shortcuts, though `Enter` still opens it.

### Create a task

Hover a day cell and click the `+` in its corner, or click empty space in the cell. An inline composer opens after the cell's chips with a checkbox and a text input. In week, 3-day and day grids, when the strip is scrolled past a day's chips, that day's composer pins just under the day headers, so opening it and creating tasks keep the strip where you scrolled it.

| Key or event | Result |
|---|---|
| `Enter` with text | Creates the task and keeps the composer open for another |
| `Enter` with no text, or `Escape` | Closes the composer and discards the text |
| Click away with text | Creates the task |
| Click away with no text | Closes the composer |

Under the input, a `→` line names where the task will be written. With two or more choices it is a picker, and the choice is remembered for the session.

| The base | The picker offers | A new task is |
|---|---|---|
| a view with `source: tasks` | Each note already on the grid, plus `taskFile` | A line `<text> [scheduled <date>]` appended to the chosen note |
| a collection | Each category in play, plus "no category" | A stored row `{description, status: todo, scheduled, <categoryField>}` |

`taskFile` accepts a wikilink (`[[Inbox]]`), a bare name or a path. A name resolves against the vault like a wikilink does, so a note in a subfolder is found rather than a stray copy created at the vault root. A `source: tasks` base with no `taskFile` and no task on the grid has nowhere to write: committing opens the task calendar settings and shows a toast asking you to set a destination note.

```json
{"type":"base","source":"tasks","view":"calendar","mode":"tasks","taskFile":"[[Inbox]]"}
```

A task written outside the base's own filters is still written. A toast names the file it went to and says it will not appear in this base.

A task composed on a day before today is written with that day as its `scheduled` date, and, being unfinished, it draws on today as overdue instead of in the cell you clicked. A toast names the file and the date and says the task shows on today.

### Task calendar settings

In the tasks register the settings gear opens a task calendar settings dialog. Choosing "not set" removes the key from the file.

| Section | Field | Writes |
|---|---|---|
| placement | date column | `dateField` |
| new tasks | destination note (views with `source: tasks`) | `taskFile`, as a wikilink |
| new tasks | default category (collections) | `defaultCategory` |
| categories | category column (collections) | `categoryField` |
| categories | a colour swatch per category in play | the whole `categories` list, with the picked entry updated or appended |

## Display settings

These `.settings` keys under `calendar:` change how every calendar looks. They are edited in `.settings` like any other setting; the full list with ranges is in [settings reference](../../settings/reference.md).

| Key | Type | Default | Effect |
|---|---|---|---|
| `defaultView` | `auto`, `month`, `week`, `3day`, `day` | `auto` | Grid a calendar opens on until you pick another on it; `auto` fits day, 3 day or week to the pane's width when it opens |
| `weekStartsOnMonday` | boolean | `true` | Week starts Monday instead of Sunday |
| `militaryTime` | boolean | `false` | 24-hour times on chips and the hour gutter |
| `monthCellMinHeight` | number, 50 to 160 | `80` | Minimum day-cell height in month view, in pixels |
| `timeGutterWidth` | number, 40 to 80 | `50` | Hour-label column width in week and day views, in pixels |
| `defaultCategoryColor` | hex string | blue swatch | Colour pre-filled for a new category |

## Failure modes

- A calendar base with only a config line has no events, even when the config looks complete. Add one event object per line below line 1 (in a markdown calendar, below the closing `---`).
- `bismuth base create --view calendar` writes `source: notes` into the config, which makes the base read vault notes instead of stored rows. For a collection calendar, remove the `source` key before adding event rows, or scaffold with `bismuth calendar create` instead.
- A `.base.jsonl` calendar with a line that is not a JSON object cannot be rewritten: `bismuth calendar` commands fail with `PARSE_ERROR` and the app refuses to save. Fix the line; nothing is dropped meanwhile.
- Two events calendars visible together share the loaded events, categories and open dialogs. Each base keeps its own date and grid.
- A tasks calendar stored in a collection whose rows lack `description` or the `scheduled` and `due` names draws nothing.
- `taskFile` naming a note outside the base's `from:` scope writes tasks that never appear in the calendar. `bismuth base validate` reports it.
- A palette-token category colour (`teal`) follows the app theme. A tool outside Bismuth that reads the file sees the word, not a colour.

## How it works

`CalendarView` (`app/src/bases/CalendarView.tsx`) only chooses a register from `viewMode(view)`. `EventsCalendar` mounts an `EventStore` over a `BaseBackend`, which reads the base file with `parseCalendarFile`, applies edits, and writes the whole file back with `serializeCalendarFile` in the format the file is in. The write is serialised through a promise chain. Each write re-reads the file and merges the app's changes into it with `mergeEvents` (a three-way merge against what the app last read), and the backend also re-reads the file when the server reports a change to it, so a background Google sync or a CLI write is not overwritten. `TasksCalendar` has no store: it places the resolved rows of the view result on every render.

The opening scroll of the week, 3-day and day grids is `firstEventTop` (`app/src/calendar/components/views/timeGridLayout.ts`), applied by `TimeGrid` only for the range it mounted with, through the `openingScroll` step function. `TimeGrid` also watches its sticky top (day headers and all-day row) with a `ResizeObserver` and scrolls by any change in its height, so the hours hold still; the scroller sets `overflow-anchor: none` so browser scroll anchoring, which WebKit lacks, never adds the same shift twice.

The calendar contributes controls to the base's single toolbar through `calendarSlots()`, which `BaseView` reads; the layout renders no bar of its own. Each calendar's grid and date are a `CalendarNav` (`app/src/calendar/state.ts`): `BaseView` takes one per base path from `calendarNavFor`, hands it to `calendarSlots()` for the bar and to `CalendarView`, which provides it to the grid through `CalendarNavContext`. The navs live in a module-level map, so they survive a remount but not a reload. A nav's view reads `defaultView` until a pick is written to it. For `auto` it reads the grid its `opened(columnsWidth, needs)` last fitted: `CalendarView` calls it once per mount, from a `ResizeObserver`'s first non-zero width of the calendar frame, then stops observing. The columns' width is the frame's less what the register spends beside them: `--time-gutter-width` and `--sp-4` for events, `--sp-4` on each side for tasks.

The fit is `fitGrid` (`app/src/calendar/gridFit.ts`). Its tables `EVENT_NEEDS` and `TASK_NEEDS` hold how many real chips need each day-column width to read whole: the whole title on one line, or on lines of at least the 22 characters `TaskChip.module.css` gives a title, with no word broken and nothing cut off by the block's height. A grid of k days scores k times the share of chips that read whole in a column of a k-th of the width less the share that do not, and the highest score wins. `bench/calendarChipWidths.ts --base <storybook url> --calendar <calendar base.md> --tasks <task list.json> --out <file.json>` measures those widths in Storybook at the app's fonts and tokens, and prints where each grid takes over; rebuild the tables from its output when a chip's fonts or padding change. Each pane's loaded events, categories, open dialogs and drag are a `CalendarState` (`app/src/calendar/state.ts`), so two calendars side by side each show their own events and a dialog opens only in the pane that asked for it. `createToday` (`app/src/calendar/today.ts`) moves "today" on past midnight.

A task chip has two forms: a wrapped card, and one line in a column too narrow for it, switched by a container query on the chip's own width (`TaskChip.module.css`). The task strip and the month grid scroll with `scrollbar-gutter: stable`, so a scrollbar never changes the column width. Without it, wrapped chips overflow, the scrollbar narrows the columns, the chips collapse and stop overflowing, the scrollbar goes, and the two forms alternate on every layout.

Task placement, the overdue carry and category colours are pure functions in `app/src/calendar/taskPlacement.ts` and `taskCategory.ts`. The chip's writability, the drag payload and the reschedule target all come from `isWritableTask` and `taskRowRef`, so the marker, the drag and the shortcuts cannot disagree. A cancel is `cancelTaskUndoable` (`app/src/bases/taskCancel.ts`): it reads the note or base file, writes the whole edited text back only if the file still holds what it read (`PUT /file` with `baseText`), and returns the undo, which writes the same way. The undo follows each line by its place among the others (`app/src/bases/lineMatch.ts`), so of two tasks that read the same it takes back the one that was cancelled, or refuses when it cannot tell. `app/src/calendar/taskNeighbour.ts` picks the task that takes the focus before the write and finds it again in the redrawn grid. A chip drags with pointer events, which the desktop app's WKWebView delivers where HTML5 drag-and-drop does not: `app/src/calendar/taskPointerDrag.ts` arms on a press, starts past 4 pixels, shows the shell's `DragGhost`, finds the day under the cursor by its `data-task-drop` attribute (set by `MonthCell` and `AllDayRow` in the tasks register) and dispatches the drop on that cell. A tick, a status pick, a drag and the task editor change a checkbox line through `rewriteNoteTask` (`taskCancel.ts`), which finds it by its `raw` text and saves the note through `PUT /file` with `baseText`. "Move to another note" is `POST /tasks/move` and a new task is `POST /tasks/create`. A collection's rows go through `POST /row/update` and `POST /rows/update`; see [HTTP API reference](../../api/http-reference.md). `POST /tasks/create` resolves `taskFile` server-side in `resolveTaskFilePath`. A collection runs each row through `normalizeStoredTaskRow` before the tasks register sees it.

Source: `app/src/bases/CalendarView.tsx`, `app/src/bases/EventsCalendar.tsx`, `app/src/bases/TasksCalendar.tsx`, `app/src/bases/calendarBase.ts`, `app/src/bases/calendarSerialize.ts`, `app/src/bases/tasksCalendarWrites.ts`, `app/src/bases/baseTaskWrites.ts`, `app/src/bases/taskCancel.ts`, `app/src/bases/taskEditSave.ts`, `app/src/bases/lineMatch.ts`, `app/src/calendar/state.ts`, `app/src/calendar/today.ts`, `app/src/calendar/gridFit.ts`, `bench/calendarChipWidths.ts`, `app/src/calendar/taskPlacement.ts`, `app/src/calendar/taskCategory.ts`, `app/src/calendar/taskNeighbour.ts`, `app/src/calendar/taskCompose.ts`, `app/src/calendar/taskPointerDrag.ts`, `app/src/calendar/components/Toolbar.tsx`, `app/src/calendar/components/TaskChip.tsx`, `app/src/calendar/components/TaskChip.module.css`, `app/src/calendar/components/TaskCellComposer.tsx`, `app/src/calendar/components/TaskCalendarSettings.tsx`, `app/src/calendar/components/views/TaskAllDayStrip.tsx`, `app/src/calendar/components/views/timeGridDrag.ts`, `app/src/calendar/components/views/timeGridLayout.ts`, `app/src/calendar/components/views/TimeGrid.tsx`, `app/src/ui/chipKeys.ts`, `core/src/bases/taskRow.ts`, `core/src/taskCreate.ts`, `core/src/schema/settingsSchema.ts`
