# Calendar events, recurrence and categories

A calendar is a base drawn with the calendar layout. An events calendar is a collection: a `type: base` file with `view: calendar` stores its events as rows and its categories in its config. A tasks calendar (`mode: tasks`) draws tasks instead, and the [tasks register](../bases/views/calendar.md#tasks-register) covers it. An event is a row with a date, optional times, an optional repeat rule and optional categories. The grid, column bindings and tasks register are configured in [the calendar layout](../bases/views/calendar.md); two-way sync with Google is in [Google Calendar sync](../gcal/overview.md).

A calendar is a `<name>.base.jsonl` file. Line 1 is the config object; every later line is one event. `Calendar.base.jsonl`:

```json
{"type":"base","view":"calendar","categories":[{"name":"Work","color":"green"},{"name":"Personal","color":"#e06c75"}]}
{"id":"a1","title":"Standup","date":"2026-05-04","startTime":"09:00","endTime":"09:30","category":"Work","recurrence":"{\"type\":\"weekly\",\"daysOfWeek\":[1,2,3,4,5],\"startDate\":\"2026-05-04\",\"seriesId\":\"s1\"}"}
{"id":"b2","title":"Dentist","date":"2026-05-04","startTime":"14:00","category":"Personal"}
```

This file holds one event that repeats every weekday from 2026-05-04, drawn in the `Work` colour, and a single dentist event on the same day. You can write events by hand like this, edit them in the app, or drive them from the shell with [`bismuth calendar`](#how-do-i-edit-a-calendar-from-the-shell).

A markdown calendar (`type: base` frontmatter with the events as a YAML list) works the same way and keeps its format on every save; the [bases overview](../bases/overview.md#where-are-a-collections-rows-stored) owns both formats.

## What fields does an event have?

An event is one row. Only `id`, `title` and `date` are needed; every other field is optional, and an empty field is left out of the file.

| Field | Type | Meaning |
|---|---|---|
| `id` | string | unique id, a UUID when the app or CLI creates it |
| `title` | string | the event's name |
| `date` | `YYYY-MM-DD` | the day of a single event, and the anchor day of a repeating one |
| `startTime` | `HH:MM` | start time; an event without one is all-day |
| `endTime` | `HH:MM` | end time; without it the event has no explicit end |
| `location` | string | free text |
| `link` | string | a URL |
| `description` | markdown | notes about the event |
| `category` | string | the name of one category |
| `categories` | JSON list of names | several categories; takes precedence over `category` |
| `recurrence` | JSON string | the repeat rule, described below |
| `localUpdated` | ISO timestamp | stamped on every create or edit; Google sync uses it to decide which side changed last |

Dates and times are plain strings with no time zone. The app and the CLI write `recurrence` and `categories` as JSON strings in a single field, so in a `.base.jsonl` row they are strings holding escaped JSON, as in the example above. A `recurrence` that is not valid JSON is read as "does not repeat".

The calendar layout can bind other column names to the date, time, recurrence and category fields; see [the calendar layout](../bases/views/calendar.md). Write rows with the standard names above so the grid, the export and the CLI all agree.

## How do I make an event repeat?

Put a `recurrence` JSON string on the event.

| Key | Type | Meaning |
|---|---|---|
| `type` | `daily`, `weekly`, `biweekly` or `monthly` | how the series repeats |
| `daysOfWeek` | list of 0 to 6, Sunday is 0 | which weekdays; used by `weekly` and `biweekly`, defaults to the weekday of `startDate` |
| `startDate` | `YYYY-MM-DD` | the first possible occurrence |
| `endDate` | `YYYY-MM-DD` | the last day, inclusive; without it the series runs to 2100-01-01 |
| `seriesId` | string | ties the pieces of one series together |

```json
{"type":"weekly","daysOfWeek":[1,3],"startDate":"2026-05-04","seriesId":"s1"}
```

This is every Monday and Wednesday from 2026-05-04.

| Type | An occurrence falls on |
|---|---|
| `daily` | every day |
| `weekly` | every listed weekday |
| `biweekly` | a listed weekday in every second week, counted from `startDate` |
| `monthly` | the day of the month of `startDate`; in a shorter month, the last day |

A monthly series that starts on 2026-01-31 fires on 2026-02-28 and 2026-04-30 instead of skipping those months. A biweekly series counts its weeks from its own `startDate`, so two biweekly series that start in different weeks fire in alternating weeks even with the same `daysOfWeek`. There is no yearly type and no interval other than two weeks.

Repeating events are stored once and expanded at read time into one occurrence per matching day in the visible range. The stored `date` of a series is its anchor; the `startDate` and `endDate` in `recurrence` decide which days appear.

## How do I change or delete one occurrence of a repeating event?

Editing or deleting a repeating event in the app asks for a scope.

| Choice | Effect |
|---|---|
| this event | only that day changes or disappears |
| this and following events | that day and every later one change or end |
| all events | every occurrence of the series changes or goes |

Under the hood a series is one or more segments that share a `seriesId`. Deleting one day cuts the series in two:

```text
before   daily  2026-05-01 to open-ended
delete   2026-05-03
after    daily  2026-05-01 to 2026-05-02
         daily  2026-05-04 to open-ended        (same seriesId)
```

The second segment starts on the first later date that keeps the series on its days. A biweekly series resumes a whole number of fortnights after its start, a monthly one on its start's day of the month, and a weekly one with no weekdays set on its start's weekday. Any occurrence between the cut day and that date stays as a one-day segment of the same series, so editing or deleting the whole series still reaches it:

```text
before   biweekly Tue+Thu  2026-09-15 to open-ended
delete   2026-09-15
after    one-day segment   2026-09-17                  (same seriesId)
         biweekly Tue+Thu  2026-09-29 to open-ended   (same seriesId)
```

Editing one day does the same cut and adds a standalone single event for that day carrying your changes. If the day is the first of the series, the head segment is dropped instead of left empty. Editing "this and following" ends the old segment the day before and starts a new segment that gets a fresh `seriesId`, so you can change the rule of the tail: a daily series can become weekly-on-Mondays from a chosen date. Moving an occurrence to another day, by dragging its chip sideways or changing its date in the event form, moves it in the scope you pick:

| Choice | Effect of moving Wednesday's occurrence to Tuesday |
|---|---|
| this event | a single event on Tuesday; Wednesday of that week is empty, and the rest of the series stays on Wednesdays |
| this and following events | from that week on, the series falls on Tuesdays; earlier weeks keep Wednesday |
| all events | the whole series falls on Tuesdays and stays one repeating event |

A move shifts the new segment's `startDate`, `endDate` and weekdays by the same number of days. When "this and following" moves a series earlier, the old segment still ends the day before the moved occurrence, so its earlier days stay; an old day the moved series also falls on is taken out, so no day shows both. Starting "this and following" on a day a monthly series clamps (February 28 of a series on the 31st) keeps that day as a one-day segment and starts the new segment on the next month that has the 31st, so the series stays on the 31st. Dragging that day to another day of the month puts every later month of the series on the day it was dragged to.

Changing the end date in the event form ends or extends the series there, for all events or for this and following; days deleted earlier stay deleted.
Choosing repeat none leaves a single event on the opened day, and with this and following the earlier days stay.
An end date before the series (or before the edited event) is refused.

Changing the type or weekdays of a cut series for "all events" lays the new rule over the series' whole span, from its first remaining day (for a biweekly series, from the start of that day's fortnight) to its end. The one-day segments kept apart on the replaced weekdays go, and a day the replaced rule fell on that the series does not hold, a deleted day or one edited apart, stays out.

Deleting "this and following" just sets `endDate` to the day before.

## How do categories work?

A category is a name and a colour, declared in the `categories` list of the base's config (line 1 of a `.base.jsonl` file, the frontmatter of a markdown calendar). An event refers to a category by name in `category`, or by several names in `categories`.

```json
{"type":"base","view":"calendar","categories":[{"name":"Work","color":"green"},{"name":"Personal","color":"#e06c75"}]}
```

A `color` is either a palette token or any CSS colour. The tokens are `accent`, `blue`, `violet`, `green`, `gold` and `rose`; a stored `teal` paints green. Store the token rather than a hex value and the category recolours itself when the theme changes.

- **Chips.** An event chip draws a frame and a faint wash in its category colour. An event with several categories keeps one wash and splits its frame into one band per category, up to three, then shows `+n` for the rest. An event whose category is not declared in `categories` draws as an outline with no fill.
- **Rename.** Renaming a category renames it on every event that uses it, in both `category` and `categories`.
- **Recolor.** Pick a palette swatch or a custom colour in the category panel. New categories start from the `calendar.defaultCategoryColor` setting.
- **Delete.** Deleting a category clears it from every event that carried it. If a category named `Uncategorized` or `Default` exists, the events move to it instead. The app offers undo after a delete.

A duplicate or blank category name is refused.

## How do I edit a calendar from the shell?

The `bismuth calendar` commands read the base file, change events or categories, and write it back, so an agent or script never edits the file by hand. They need no running server, and the app picks up each write live. Every command takes the calendar's path inside the vault as `<basePath>`; the vault comes from `--vault` or `BISMUTH_VAULT`. A `<basePath>` with no extension resolves to `<basePath>.base.jsonl` when that file exists, otherwise to `<basePath>.md`.

Every command keeps the calendar in the format it is in: a `.base.jsonl` calendar stays JSON Lines and a markdown calendar stays markdown.

| Command | Does |
|---|---|
| `calendar bases` | lists every calendar base in the vault, JSON Lines and markdown, with its event count and category names; a tasks calendar also carries `mode`, `taskFile` when set, and a `hint` on where its tasks live |
| `calendar create <basePath> [--title '...']` | creates an empty `.base.jsonl` calendar, adding `.base.jsonl` unless the path already ends in it; a path ending in `.md` creates a markdown calendar; fails if the path exists |
| `calendar list <basePath> [--from D --to D]` | lists stored events, with repeating events unexpanded and their real ids |
| `calendar range <basePath> <from> <to>` | lists concrete occurrences in the range, with repeats expanded |
| `calendar day <basePath> <date>` | lists one day's occurrences |
| `calendar get <basePath> <id>` | prints one event as stored |
| `calendar search <basePath> <text> [--from D --to D]` | searches title, description, location and category |
| `calendar overlaps <basePath> <date>` | lists pairs of timed events that overlap that day |
| `calendar plan [<basePath>] [--set '[…]']` | [plans tasks into the free time](#plan-tasks-into-the-free-time-of-a-calendar) |
| `calendar add <basePath> --date D --title '...'` | adds an event; refused on a tasks calendar, with a hint on how to add a task there |
| `calendar move <basePath> <id> [--date D --start T --end T]` | changes an event's date or times |
| `calendar delete <basePath> <id>` | deletes an event |
| `calendar override <basePath> <id> <date> [fields]` | changes one occurrence of a repeating event |
| `calendar delete-occurrence <basePath> <id> <date>` | removes one occurrence |
| `calendar categories <basePath>` | lists the categories |
| `calendar category add <basePath> <name> [--color C]` | adds a category; the colour defaults to `accent` |
| `calendar category update <basePath> <name> [--rename N] [--color C]` | renames or recolours, cascading a rename into events |
| `calendar category remove <basePath> <name> [--reassign OTHER]` | removes a category, clearing or reassigning it on events |

`calendar add` takes its fields as `--title`, `--date`, `--start`, `--end`, `--location`, `--link`, `--description`, `--category`, `--recurrence '<json>'`, or all at once as `--json '{...}'`; flags override `--json`. In `--json`, `categories` is a JSON array of names (`{"categories":["Work","Health"]}`) and every other field is a string; `calendar add`, `move` and `override` refuse any other shape with `EINVAL` and write nothing, because a single string would be stored as one category whose name keeps its quotes and matches none. `--rrule 'FREQ=WEEKLY;BYDAY=MO'` takes an iCalendar rule instead of `--recurrence` and moves the event's date to the first matching day. The rule subset is `FREQ=DAILY|WEEKLY|MONTHLY`, `INTERVAL=2` with weekly (biweekly), `BYDAY` (daily or weekly only, no ordinals like `2TU`), `UNTIL`, `WKST`, and a monthly `BYMONTHDAY` naming the start day; anything else, including `COUNT`, `YEARLY` and a biweekly weekday that falls before the start within its week, is refused with `CALENDAR_RRULE_FORMAT_ERROR`.

Use `calendar list` to find an id, because `calendar range` and `calendar day` return occurrences of repeating events rather than the stored master. Changing a repeating master's `--start` or `--end` with `calendar move` changes every occurrence, and a new `--date` moves the whole series so its first occurrence lands on that date. The CLI has no "this and following" command; use `calendar override` and `calendar delete-occurrence` for single days. Every command is listed with its flags in the [CLI reference](../cli/reference.md).

## Plan tasks into the free time of a calendar

`bismuth calendar plan` prints what a plan needs, and writes one when given `--set`. The [`plan-my-tasks` cron](../daemon/crons-and-processes.md#plan-your-tasks-into-your-calendar) works through it, and a script can too.

```bash
bismuth calendar plan --pretty
bismuth calendar plan --set '[{"task":"1kx09ab3fz","date":"2026-11-03","start":"10:00","end":"11:30"}]'
```

Without `--set` it changes nothing. It prints:

| Key | Holds |
|---|---|
| `free` | The free slots of each day, inside the hours and days asked for, less the `--gap` minutes around each event |
| `tasks` | Open tasks due in the window, each with the key that `--set` takes, the file it stands in (`note`) and a `link` to it. They are the checkbox tasks of your notes and the rows of each [base that keeps tasks](../bases/overview.md#three-choices-layout-mode-and-kind) |
| `blocks` | What is planned already. `movable` is false for a block that started, that you changed, that is after the window or that is in another calendar. A movable block that cannot stay has a `problem` that says why, such as a new event over it |
| `overdue`, `dueLater` | How many open tasks are past their due date, and how many are due after the window |
| `takenOff` | Tasks whose block you deleted |
| `allDay` | Events with no time. They take no free time |
| `notRead` | Calendars whose events it cannot see, and bases with task rows that do not parse, with the reason |

An event with no end time takes an hour, and one that ends before it starts runs past midnight. Free time counts the events of every calendar in the vault.

`--set` takes the whole list of movable blocks: one that is left out is removed. The list is checked first, and one bad entry means nothing is written. An entry is refused when it:

- covers an event, a block you changed, or another entry;
- is closer to an event or a block you changed than `--gap` minutes (a block that stands as it was planned needs no gap);
- is in the past, after the task's due date, or before its `[start]` date;
- is outside the hours, days or window, or shorter than 15 minutes;
- names a task you took off the calendar.

A calendar that does not read in full refuses every plan, and so does a `.base.jsonl` file whose first line does not parse or a markdown calendar with a damaged `---` line, since a block could cover one of its events. A base with task rows that do not read does not, but a block whose task may be in one of them stays where it is, and so does one whose file is missing and whose task is found nowhere else, until every such base reads. A calendar with column names of its own takes no blocks.

A block is an ordinary event with the category `planned`, a description that links the task's note or base, and a `plannedFor` column with the task's key. A task in a note or base that is hidden from an ai that may read the calendar gets the title `private task` and no link. While something in the vault is hidden from an ai, it leaves the block of a task whose note it cannot find where it is. Change its title, times, place, link, description or repetition and it is yours: no plan moves or removes it. A change of its category alone does not make it yours.

## How do I find one day's events without opening the app?

`grep` over a `.base.jsonl` calendar returns whole events, one per line. Every stored event has its `date` key written as `"date":"YYYY-MM-DD"`.

```bash
grep '"date":"2026-05-04"' Calendar.base.jsonl
```

On the example calendar this prints the dentist line and the standup line. A repeating event is stored once, so it matches only on its anchor `date`; to list the occurrences that fall on a day, run `bismuth calendar day <basePath> <date>`.

## What happens when a calendar does not read in full?

A calendar that does not read in full (a bad JSON line, or frontmatter or a row list that does not parse) refuses to be rewritten, so a hand-edit typo never loses an event. The CLI fails the `calendar` commands on that file with `PARSE_ERROR`, and the app opens it empty and refuses to save, showing a toast. Fix or remove the bad text, then run the command again. An open calendar reloads when the file changes on disk, so a repaired file saves normally. A reload that overlaps one of your edits waits for that edit to save, so the edit is neither lost nor reverted.

## What does the app keep when it saves a calendar?

The app saves only what you changed. An event or category list you did not touch follows the file, so an event added by the CLI or a Google sync in the meantime survives your save.

- **Extra fields are kept.** A key on an event row that the app does not model, such as `color` or `x-custom`, is carried through every in-app edit of that event.
- **A JSON Lines edit rewrites one line.** Editing one event of a `.base.jsonl` calendar rewrites that event's line; every other line stays byte for byte as it was.

## How does a calendar edit interact with Google sync?

Edits from the CLI are safe on a Google-synced calendar. Each command keeps event ids and stamps `localUpdated` the way the app does, and the sync bookkeeping lives outside the vault, so rewriting the base file cannot corrupt it. A locally deleted event is deleted from Google on the next sync. See [Google Calendar sync](../gcal/overview.md).

## How it works

### Storage

The app edits events through `EventStore` (`app/src/calendar/EventStore.ts`), which holds the events and categories in memory and hands every change to a storage backend. `BaseBackend` (`app/src/bases/calendarBase.ts`) reads the base file, keeps its whole config, and writes the file back in the format it was read in, with only `categories` and the event rows changed. `MemoryBackend` is the in-memory fallback for a calendar with no file, and for tests.

Each save is a three-way merge. `BaseBackend` remembers the events and categories as of its last read or write, re-reads the file just before writing, and applies only what the app changed since: an event the app did not touch follows the file, so an event a CLI command or a Google sync added meanwhile survives, and an event the app deleted stays deleted. A category list the app did not change follows the file. Saves run in order through one promise chain; the write itself is not awaited by the caller. `reloadIfChanged` waits for queued saves and re-reads if another save was queued during the read, so it never adopts a read that predates an app edit.

`BaseBackend` refuses to write in two cases and shows a toast instead. The file does not read in full, because writing would drop what did not read. The file was moved or deleted after it loaded, because writing would recreate it at the old path.

A `.base.jsonl` calendar is read and written through `parseBaseJsonl` and `serializeBaseJsonl` (`core/src/bases/baseFile.ts`); a markdown calendar's rows go through `parseRows` and `serializeRows` (`core/src/bases/rows.ts`). The app parses and writes calendars with `parseCalendarFile` and `serializeCalendarFile` from `core/src/calendar.ts`, the functions the CLI uses; `app/src/bases/calendarSerialize.ts` re-exports them and holds the merge (`mergeEvents`). `serializeCalendarFile` takes the file as it is on disk (`prior`): it copies the keys the app does not model from the event's prior row by event id, and `reassembleBaseJsonl` keeps the line of every unchanged event as written. `recurrence` and `categories` are `JSON.stringify`d into their cells.

### The headless module

`core/src/calendar.ts` is the same model with no UI and no I/O, so the CLI, the daemon and agents can use it. Every function is a pure transform; the CLI in `cli/src/commands/calendar.ts` does the read, parse, mutate, serialize and write.

| Group | Functions |
|---|---|
| Parse and write | `parseCalendarFile`, `serializeCalendarFile`, `categoriesOf`, `isCalendarBase`, `emptyCalendarFile` |
| Read | `eventsForRange`, `eventsForDay`, `eventsInWindow`, `searchEvents`, `detectOverlaps`, `findEvent` |
| Change events | `addEvent`, `moveEvent`, `deleteEvent`, `overrideOccurrence`, `deleteOccurrence`, `recurrenceFromRRule` |
| Change categories | `addCategory`, `updateCategory`, `removeCategory` |

`parseCalendarFile` sniffs the format from the text (a first non-whitespace character of `{` is JSON Lines) and returns the config object, the events and the `format`; it throws `PARSE_ERROR` for a file that does not read in full. `serializeCalendarFile(config, events, format, prior)` writes that format back, defaulting to markdown and keeping the columns the calendar does not model, and `emptyCalendarFile` returns a JSON Lines calendar. Serialization keeps every config key. `eventsForRange` expands repeats and sorts by date then start time; `eventsInWindow` returns stored events without expanding, matching a series by whether its `startDate` to `endDate` window overlaps the range. `detectOverlaps` compares only events that have both a start and an end, using half-open intervals, so back-to-back events do not overlap.

`overrideOccurrence` and `deleteOccurrence` implement the same series cut as the app; `tailAfter` in `core/src/bases/recurrence.ts` picks where the second segment starts and which days stay as single events. Category renames cascade into events and re-stamp `localUpdated` on each event they change, because category is part of the Google sync signature. Failures use `createError` with `CALENDAR_EVENT_NOT_FOUND`, `CALENDAR_NOT_RECURRING`, `CALENDAR_CATEGORY_EXISTS`, `CALENDAR_CATEGORY_NOT_FOUND`, `CALENDAR_CATEGORY_FORMAT_ERROR` or `CALENDAR_RRULE_FORMAT_ERROR`.

### Planned blocks

`core/src/calendarPlan.ts` holds the rules of `calendar plan` as pure functions: `planView` for what it prints, `planProblems` for why a list is refused, `applyPlan` for the new events. `cli/src/commands/calendarPlan.ts` reads and writes around them, under the calendar's write lock.

`.daemon/calendar-plan.json` remembers each block by event id with `blockPrint`, a hash of what a person can change on it. A link in the block counts by the name of its file, without the folder, so the block stays movable when its note moves. A move by the app or by `bismuth move`, and putting a daemon's run back, update the file: `plansFollow` (`core/src/planMove.ts`) gives each block the key its task has after the move, also where the move changed a link in the task's words. After a move by another program the task is found by its words, with each address in them read from the vault's top (`placedWords`); of lines with the same words in one note, each block goes to the one with its due date, and of several to the one in its place. The file's key counts, not the one in the block's `plannedFor`, which a new task can have after a move; `plannedFor` is asked only when the task's note is missing. A block whose print differs, or that the file does not name, is not movable. A block that the file names and the calendar lacks is one the person deleted.

The file is written before the calendar, with the blocks marked `pending`, and again after it. A write cut short in between leaves blocks that count as the person's. `refreshState` keeps the entries with a calendar that was renamed, and with a task whose note or due date changed. A file that does not read counts as empty.

### Recurrence engine

`core/src/bases/recurrence.ts` is the one recurrence implementation; the app, the CLI and the HTML export all import it. `expandRecurrence(recurrence, rangeStart, rangeEnd)` walks day by day from the later of `startDate` and `rangeStart` to the earlier of `endDate` (or 2100-01-01) and `rangeEnd`, asking `matchesRecurrence` of each day, so its cost follows the range, not the age of the series. The biweekly test is `floor(daysSinceStart / 7)` being even, and any day before `startDate` never matches. Date arithmetic uses local midnight, never UTC.

The app's scope dialog (`RecurrenceDialog`) calls `EventStore`'s `editOccurrence`, `editFollowing`, `editSeries`, `deleteOccurrence`, `deleteFollowing` or `deleteSeries`. A move to another day is `updates.date` differing from the occurrence's day: `editOccurrence` puts the single event on that day, and `editFollowing` and `editSeries` (given the occurrence's day) move the rule with `shiftRecurrence` and `daysBetween` from `core/src/bases/recurrence.ts`. The dialog opens when a chip or the event form edits or deletes a repeating event.

### Category colours

`app/src/calendar/categoryColor.ts` resolves a stored colour: a palette token becomes `var(--<token>)`, anything else passes through, and a missing colour is `var(--accent)`. `eventCategoryNames` prefers the `categories` list over `category`, and `categoryBands` builds the hard-edged frame bands with `MAX_BANDS` (3) and `categoryOverflow` for the `+n`. Category writes go through `app/src/calendar/categoryActions.ts`.

Source: `core/src/calendar.ts`, `core/src/calendarPlan.ts`, `core/src/planMove.ts`, `core/src/bases/baseFile.ts`, `core/src/bases/recurrence.ts`, `core/src/bases/rows.ts`, `cli/src/baseResolve.ts`, `cli/src/commands/calendar.ts`, `cli/src/commands/calendarPlan.ts`, `app/src/calendar/EventStore.ts`, `app/src/calendar/categoryColor.ts`, `app/src/calendar/categoryActions.ts`, `app/src/calendar/components/RecurrenceDialog.tsx`, `app/src/calendar/types.ts`, `app/src/bases/calendarBase.ts`, `app/src/bases/calendarSerialize.ts`
