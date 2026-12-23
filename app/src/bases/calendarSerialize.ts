// The app's side of a calendar base file. Parse + serialize are core's (core/src/calendar.ts),
// the same ones `bismuth calendar` writes through; the merge of an open calendar with the file on
// disk is the app's own.
import type { CalendarEvent } from '../calendar/types'

export {
    rowToEvent,
    parseCalendarFile,
    serializeCalendarFile,
    categoriesOf,
} from '../../../core/src/calendar'
export type {
    EventFieldMap,
    ParsedCalendar,
} from '../../../core/src/calendar'

const same = (a: unknown, b: unknown): boolean =>
    JSON.stringify(a) === JSON.stringify(b)

/**
 * Three-way merge of the events by id: `base` is what the app last knew of the file, `mine` is
 * the app's state, `theirs` is the file as it is now. An app edit or delete wins over the file;
 * an event the app did not touch follows the file (external edit, add or delete). Order follows
 * the file, then events only the app has.
 */
export function mergeEvents(
    base: CalendarEvent[],
    mine: CalendarEvent[],
    theirs: CalendarEvent[],
): CalendarEvent[] {
    const b = new Map(base.map(e => [e.id, e]))
    const m = new Map(mine.map(e => [e.id, e]))
    const out: CalendarEvent[] = []
    const seen = new Set<string>()
    for (const t of theirs) {
        seen.add(t.id)
        const bb = b.get(t.id)
        const mm = m.get(t.id)
        if (!mm) {
            if (!bb) out.push(t) // external add
            continue // app deleted it
        }
        out.push(bb && same(mm, bb) ? t : mm)
    }
    for (const mm of mine) {
        if (seen.has(mm.id)) continue
        // only the app has it: new in the app, or deleted externally. An unchanged one stays gone.
        const bb = b.get(mm.id)
        if (!bb || !same(mm, bb)) out.push(mm)
    }
    return out
}
