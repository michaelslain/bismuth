// Where the keyboard goes when a task leaves the calendar. Pure.
//
// The neighbour is picked before the write and found again after it, because the write changes what
// names it: a cancelled line sinks in its note, so every task under it moves up a line, and its chip
// is drawn anew.
import type { Row } from '../../../core/src/bases/types'
import type { PlacedTask } from './taskPlacement'

type Placed = Map<string, PlacedTask[]>
/** The first and last day on screen, as ISO dates. */
export type DayRange = [first: string, last: string]

export type LeavingTask = {
    row: Row
    /** How many tasks on the calendar read as this one, itself included. */
    copies: number
    /** The tasks that may take the focus, best first. */
    after: Row[]
}

/** One task across a refetch: a note's line by its words, a stored row by its place. */
function sameTask(a: Row, b: Row): boolean {
    if (a.file.path !== b.file.path) return false
    return typeof a.note.line === 'number' ? a.note.raw === b.note.raw : a.index === b.index
}

function shownRows(placed: Placed, [first, last]: DayRange): Row[][] {
    return [...placed.keys()]
        .filter(day => day >= first && day <= last)
        .sort()
        .map(day => placed.get(day)!.map(t => t.row))
}

/** The task about to leave, with its neighbours: the next one that day, the one before it, then the
 *  nearest later day's first, then the nearest earlier day's last. */
export function leavingTask(placed: Placed, range: DayRange, row: Row): LeavingTask {
    const days = shownRows(placed, range)
    const d = days.findIndex(rows => rows.includes(row))
    const day = days[d] ?? []
    const i = day.indexOf(row)
    const after = [day[i + 1], day[i - 1], days[d + 1]?.[0], days[d - 1]?.at(-1)]
    return {
        row,
        copies: days.flat().filter(r => sameTask(r, row)).length,
        after: after.filter(r => r !== undefined),
    }
}

/** The row to focus once the task has left: `undefined` while it is still there, `null` when nothing
 *  on screen is left to take it. */
export function focusAfterLeaving(placed: Placed, range: DayRange, leaving: LeavingTask): Row | null | undefined {
    const rows = shownRows(placed, range).flat()
    if (rows.filter(r => sameTask(r, leaving.row)).length >= leaving.copies) return undefined
    for (const want of leaving.after) {
        const found = rows.find(r => sameTask(r, want))
        if (found) return found
    }
    return rows[0] ?? null
}
