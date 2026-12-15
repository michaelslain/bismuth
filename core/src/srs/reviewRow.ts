import { schedule, memoryFits, DEFAULT_SRS, BASE_EASE, type SrsConfig } from './scheduler'
import type { ReviewResponse, SchedulingInfo } from './types'
import { toNumber } from '../bases/values'
import { addDaysISO, isRealISODate } from '../dates'
import { memoryColumns } from './memoryColumns'
import { formatReviewLog, parseReviewLog, replayReviews } from './reviewLog'

/** Which note columns carry this review's scheduling state. Defaults to the
 *  forward triple; a bidirectional reverse review passes the `*Back` companions. */
export interface ScheduleFields {
    due: string
    ease: string
    interval: string
}

const FORWARD_FIELDS: ScheduleFields = {
    due: 'due',
    ease: 'ease',
    interval: 'interval',
}

/** The scheduling columns a review request names (`dueField` + `easeField` + `intervalField`),
 *  or undefined for the forward triple. Shared by every backend that takes that request. */
export function scheduleFieldsFrom(req: {
    dueField?: string | null
    easeField?: string | null
    intervalField?: string | null
}): ScheduleFields | undefined {
    return req.dueField && req.easeField && req.intervalField
        ? { due: req.dueField, ease: req.easeField, interval: req.intervalField }
        : undefined
}

function readDue(v: unknown): string | null {
    const s =
        v instanceof Date && !Number.isNaN(v.getTime())
            ? v.toISOString().slice(0, 10)
            : typeof v === 'string'
              ? v.trim()
              : ''
    const m = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(s)
    return m && isRealISODate(m[1]) ? m[1] : null
}

/**
 * Apply a flashcard review to a base row's scheduling columns. A row whose due column is
 * empty, missing or unreadable is treated as a new card. Returns a new note object with the
 * due / interval / ease columns advanced (plus the stability and difficulty columns); all other
 * fields are preserved. `fields` selects which columns to read/write: pass the `*Back` triple to
 * schedule the reverse direction of a bidirectional card independently.
 */
export function applyReviewToRow(
    note: Record<string, unknown>,
    response: ReviewResponse,
    today: string,
    cfg: SrsConfig = DEFAULT_SRS,
    fields: ScheduleFields = FORWARD_FIELDS,
): Record<string, unknown> {
    const cols = memoryColumns(fields.due)
    const readable = readDue(note[fields.due])
    // A due column that is not a real date but sits beside a real interval is still a reviewed
    // card (SM-2 never read the date, so such rows exist): it counts as due today, and its interval
    // and ease seed its memory, rather than starting over as a new card.
    const intervalSeen = toNumber(note[fields.interval])
    const rawDue = note[fields.due]
    const due =
        readable ??
        (rawDue != null && rawDue !== '' && Number.isFinite(intervalSeen) && intervalSeen > 0
            ? today
            : null)
    const known = due !== null
    const log = parseReviewLog(note[cols.reviews])
    let prev: SchedulingInfo | null = null
    if (known) {
        const intervalN = toNumber(note[fields.interval])
        const easeN = toNumber(note[fields.ease])
        prev = {
            due,
            interval: Number.isFinite(intervalN) ? intervalN : 0,
            ease: Number.isFinite(easeN) ? easeN : BASE_EASE,
        }
        // The log is current when its last review is the one the interval counts from.
        const logCurrent =
            log.length > 0 &&
            log[log.length - 1].day === addDaysISO(due, -prev.interval)
        const s = toNumber(note[cols.stability])
        const d = toNumber(note[cols.difficulty])
        if (
            Number.isFinite(s) &&
            s > 0 &&
            Number.isFinite(d) &&
            d >= 1 &&
            d <= 10 &&
            (logCurrent || memoryFits(prev.interval, s))
        ) {
            prev.stability = s
            prev.difficulty = d
        } else if (logCurrent) {
            const seeded = replayReviews(log)
            if (seeded) {
                prev.stability = seeded.stability
                prev.difficulty = seeded.difficulty
            }
        }
    }
    const next = schedule(prev, response, today, cfg)
    const out: Record<string, unknown> = {
        ...note,
        [fields.due]: next.due,
        [fields.interval]: next.interval,
        [fields.ease]: next.ease,
    }
    if (next.stability !== undefined && next.difficulty !== undefined) {
        out[cols.stability] = next.stability
        out[cols.difficulty] = next.difficulty
    } else {
        delete out[cols.stability]
        delete out[cols.difficulty]
    }
    if (log.length > 0)
        out[cols.reviews] = formatReviewLog([...log, { day: today, grade: response }])
    return out
}
