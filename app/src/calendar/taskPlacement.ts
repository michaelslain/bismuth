// Pure: which day a task row sits on, and how late it is. No framework imports, so the
// chip component stays presentational and this stays unit-testable headlessly.
//
// The behavioural rules of the tasks calendar live HERE and ONLY here:
//   1. Placement: `scheduled`, falling back to `due` when there is no scheduled date.
//      An explicit `dateField` pins the view to one field and turns the fallback off.
//   2. Overdue: an unfinished task whose placed day is before today renders on TODAY,
//      carrying how many days late it is. A done task always stays on its own day.
//   3. Cancelled: a cancelled task is not on the calendar at all.
import type { Row } from '../../../core/src/bases/types'
import { canWriteStoredRow, isProblemRow } from '../bases/taskWrite'
import type { TaskRowRef } from './taskDrag'
import { taskCategoryName } from './taskCategory'

export interface PlacedTask {
    row: Row
    placed: string
    late: number
    // The note.* property NAME that placed this row — 'scheduled'/'due' by default, or the
    // explicit dateField when the view pins one. Write-back only (drag reschedule): rewriting
    // this exact field is the only way a carried task's stored date ever changes, since
    // rolling it onto today never touches the file. Undefined only in the adversarial case
    // `placementField` documents (a synthetic note.placed that names no real field).
    field?: string
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** True only when `v` is a string shaped like an ISO date (`YYYY-MM-DD`). This checks
 *  SHAPE only, not that the date is a real calendar day — the parser already rejects
 *  impossible dates upstream, and that is not this module's job. `note.*` arrives over
 *  HTTP as JSON from user-authored frontmatter, so `undefined`, `null`, `''` and a
 *  wrong type are ordinary wire values, not edge cases — every one of them fails this
 *  check and is therefore treated as absent. */
function isIsoDate(v: unknown): v is string {
    return typeof v === 'string' && ISO_DATE.test(v)
}

/** The ISO date a row sits on, or undefined when it has nothing VALID to place it on —
 *  this is the only shape it ever returns; there is no "present but unusable" case that
 *  leaks through. With an explicit `dateField` that field wins outright — no fallback
 *  applies, so a row whose named field is missing, `null`, the wrong type, or a
 *  malformed string is unplaced. Otherwise this READS `note.placed` (already computed
 *  by taskRow.ts as `scheduled ?? due`) rather than recomputing the fallback, so the
 *  filter language and the grid can never disagree about where a task sits. The
 *  fallback — `scheduled` then `due`, each validated the same way — is used only when
 *  `note.placed` itself is not a valid ISO string, e.g. a row that did not come from
 *  the tasks source. */
export function placedDate(row: Row, dateField?: string): string | undefined {
    if (dateField) {
        const v = row.note[dateField]
        return isIsoDate(v) ? v : undefined
    }
    const placed = row.note.placed
    if (isIsoDate(placed)) return placed
    const scheduled = row.note.scheduled
    if (isIsoDate(scheduled)) return scheduled
    const due = row.note.due
    return isIsoDate(due) ? due : undefined
}

/** Which field NAME actually placed a row — needed only for WRITE-BACK (drag reschedule);
 *  reading a row's bucket never needs this, `placedDate` alone does. Deliberately independent
 *  of `placedDate`'s `note.placed` fast-path: `note.placed` carries a VALUE, never a field
 *  name, so the only way to recover which column produced it is to check scheduled/due (or
 *  the explicit dateField) directly, the same precedence `placedDate` documents. For every
 *  real row `taskToRow` produces, `note.placed` is exactly `scheduled ?? due`, so this always
 *  agrees with `placedDate`; a synthetic row that deliberately makes `note.placed` disagree
 *  with both (see taskPlacement.test.ts) is the one case this returns undefined despite
 *  `placedDate` returning a value — there is no real field to rewrite in that case. */
export function placementField(row: Row, dateField?: string): string | undefined {
    if (dateField) return isIsoDate(row.note[dateField]) ? dateField : undefined
    if (isIsoDate(row.note.scheduled)) return 'scheduled'
    if (isIsoDate(row.note.due)) return 'due'
    return undefined
}

/** True when a row points at a real markdown checkbox line — the only shape a WRITE (toggle,
 *  status change, or drag-reschedule) has anywhere to land. A self-owned base's row (no
 *  `source:`) is a YAML row, not a markdown line, so it has neither a `note.line` nor a
 *  resolvable placement `field`.
 *
 *  ONE definition, used by the chip's marker (click-to-toggle + right-click status menu) AND
 *  its drag gesture, is the whole point: three separate checks are three chances for the
 *  marker and the drag to quietly disagree about which rows are writable. Before this was
 *  extracted, exactly that happened — `draggable()` in TaskChip.tsx gated correctly while the
 *  marker's click/context-menu handlers gated on nothing at all, so ticking a self-owned row's
 *  checkbox threw a 500 (`toggleTaskLine(undefined, …)` — "not a task line") instead of failing
 *  gracefully. A calendar whose base owns its rows can CREATE a task (see Toolbar.tsx's
 *  `[ + task ]`) but cannot complete one from the grid — completion rewrites a markdown line,
 *  and such a row has none. See docs/bases/views/calendar.md's tasks-register section. */
export function isTaskLine(task: PlacedTask): boolean {
    return typeof task.row.note.line === 'number' && task.field !== undefined
}

/** Identifies which row+field a reschedule (drag or Alt+arrow) would rewrite, or null when
 *  there is nowhere for a write to land. Covers BOTH writable shapes a placed task can be:
 *  a markdown checkbox line (`isTaskLine`, addressed by path+line) and a row a base owns
 *  (`canWriteStoredRow`, addressed by path+index). ONE definition, used by the chip's drag
 *  source and its Alt+arrow reschedule alike, so the two can never disagree about which rows
 *  are draggable — the same reasoning `isTaskLine`'s own doc comment gives for itself. */
export function taskRowRef(task: PlacedTask): TaskRowRef | null {
    if (task.field === undefined) return null
    const { row, field } = task
    if (isProblemRow(row)) return null
    if (typeof row.note.line === 'number') {
        const raw = typeof row.note.raw === 'string' ? row.note.raw : undefined
        return { path: row.file.path, field, line: row.note.line, raw, twin: row.twin }
    }
    if (canWriteStoredRow(row)) return { path: row.file.path, field, index: row.index! }
    return null
}

/** True when a placed task has ANY write handle — a markdown line OR a stored row this base
 *  owns. The chip's marker (toggle/status-menu) and its drag/reschedule gate on this together,
 *  so a self-owned base's rows are no longer read-only from the grid (see docs/bases/views/
 *  calendar.md's tasks-register section — that limitation is gone). */
export function isWritableTask(task: PlacedTask): boolean {
    if (isProblemRow(task.row)) return false
    return isTaskLine(task) || canWriteStoredRow(task.row)
}

/** Whole days `today` is past `placed`. ISO y/m/d are diffed via Date.UTC, never a
 *  local `Date`, so a daylight-saving boundary can't shift the count by a day. */
export function daysLate(placed: string, today: string): number {
    return utcDayNumber(today) - utcDayNumber(placed)
}

function utcDayNumber(iso: string): number {
    const [y, m, d] = iso.split('-').map(Number)
    return Date.UTC(y, m - 1, d) / 86400000
}

const rowPosition = (row: Row) =>
    typeof row.note.line === 'number' ? row.note.line : (row.index ?? 0)

/** A day's order: open before resolved, most late first, then source name (unnamed last),
 *  then note path, then line (or stored-row index). */
function compareInDay(a: PlacedTask, b: PlacedTask, categoryField?: string): number {
    const done = (task: PlacedTask) => (task.row.note.resolved ? 1 : 0)
    if (done(a) !== done(b)) return done(a) - done(b)
    if (a.late !== b.late) return b.late - a.late
    const sa = taskCategoryName(a.row, categoryField)
    const sb = taskCategoryName(b.row, categoryField)
    if (sa !== sb) {
        if (sa === undefined) return 1
        if (sb === undefined) return -1
        return sa < sb ? -1 : 1
    }
    const pa = a.row.file.path
    const pb = b.row.file.path
    if (pa !== pb) return pa < pb ? -1 : 1
    return rowPosition(a.row) - rowPosition(b.row)
}

/** Buckets rows by the day they render on. An unresolved row whose placed day is
 *  strictly before `today` is re-keyed onto `today` carrying its `late` count; a
 *  done row, or one placed on or after today, stays on its own `placed` day with
 *  `late: 0`. A row with no placed date (per `placedDate`) and a cancelled one are dropped
 *  entirely. Each bucket lists open tasks before done ones; within each, the
 *  most-late first, then grouped by source (`taskCategoryName` with `categoryField`, groups in
 *  name order), then by note path and line, whatever order the feed lists the rows in.
 *
 *  With `prev` (the last call's result), a row whose `Row` object is IDENTICAL to one
 *  in `prev` and whose recomputed `placed`/`late`/`field` are all unchanged reuses that
 *  previous `PlacedTask` object rather than allocating a new one. This is what lets
 *  `<For>` (MonthView, TaskAllDayStrip, …) keep the untouched chips' DOM nodes across a
 *  refetch instead of remounting every chip because one row changed — `reconcileViewResult`
 *  already keeps unchanged `Row` identities, so this only has to trust `===` on `row`. Object
 *  identity is the ONLY signal trusted: nothing here re-derives "did this row change" from
 *  its fields, so a caller that hands back a genuinely different Row object (even with equal
 *  field values) correctly gets a new entry. */
export function placeRows(
    rows: Row[],
    today: string,
    dateField?: string,
    prev?: Map<string, PlacedTask[]>,
    categoryField?: string,
): Map<string, PlacedTask[]> {
    const prevByRow = new Map<Row, PlacedTask>()
    if (prev) for (const bucket of prev.values()) for (const task of bucket) prevByRow.set(task.row, task)

    const buckets = new Map<string, PlacedTask[]>()
    for (const row of rows) {
        if (row.note.status === 'cancelled') continue
        const placed = placedDate(row, dateField)
        if (placed === undefined) continue
        const overdue = !row.note.resolved && placed < today
        const day = overdue ? today : placed
        const late = overdue ? daysLate(placed, today) : 0
        const field = placementField(row, dateField)
        const prevEntry = prevByRow.get(row)
        const reusable =
            prevEntry !== undefined &&
            prevEntry.placed === placed &&
            prevEntry.late === late &&
            prevEntry.field === field
        const entry: PlacedTask = reusable ? prevEntry! : { row, placed, late, field }
        const bucket = buckets.get(day)
        if (bucket) bucket.push(entry)
        else buckets.set(day, [entry])
    }
    // Open before resolved: with several source notes the rows arrive note by note, so file
    // order alone put one note's done tasks above the next note's open ones. Then most overdue
    // first (a carried pile read in file order buried a 23-day-late task ninth in today's cell),
    // then one block per source, so a day reads source by source. Sources go in name order and
    // tasks by note and line, never by feed order: the feed's note order changes between two
    // resolves of the same rows (a write's patch, a rebuild), and a day following it reshuffled
    // its chips on every added task.
    for (const bucket of buckets.values())
        bucket.sort((a, b) => compareInDay(a, b, categoryField))
    return buckets
}
