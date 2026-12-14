// A card's review history as one cell: `2025-01-03:good 2025-01-10:again`. An imported card
// carries one so its memory state can be rebuilt; `reset` marks progress that was wiped.
import { isRealISODate } from '../dates'
import { daysBetween, nextMemory, type MemoryState } from './fsrs'
import { isReviewResponse, type ReviewResponse } from './types'

export type LoggedReview = { day: string; grade: ReviewResponse | 'reset' }

const ENTRY_RE = /^(\d{4}-\d{2}-\d{2}):([a-z]+)$/

export function formatReviewLog(log: LoggedReview[]): string {
    return log.map(e => `${e.day}:${e.grade}`).join(' ')
}

function readEntry(x: unknown): LoggedReview | null {
    if (typeof x === 'string') {
        const m = ENTRY_RE.exec(x.trim())
        if (!m) return null
        return readEntry({ day: m[1], grade: m[2] })
    }
    if (!x || typeof x !== 'object') return null
    const { day, grade } = x as Record<string, unknown>
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
    if (!isRealISODate(day)) return null
    if (grade !== 'reset' && !isReviewResponse(grade)) return null
    return { day, grade }
}

/** Read a log cell (a string, or an array of entries); entries it cannot read are dropped. */
export function parseReviewLog(value: unknown): LoggedReview[] {
    const parts: unknown[] = Array.isArray(value)
        ? value
        : typeof value === 'string'
          ? value.split(/\s+/).filter(Boolean)
          : []
    const out: LoggedReview[] = []
    for (const p of parts) {
        const e = readEntry(p)
        if (e) out.push(e)
    }
    return out
}

/** The memory state after every graded review since the last reset; null when there is none. */
export function replayReviews(log: LoggedReview[]): MemoryState | null {
    const ordered = log
        .map((e, i) => ({ e, i }))
        .sort((a, b) => a.e.day.localeCompare(b.e.day) || a.i - b.i)
        .map(x => x.e)
    let state: MemoryState | null = null
    let last: string | null = null
    for (const { day, grade } of ordered) {
        if (grade === 'reset') {
            state = null
            last = null
            continue
        }
        state = nextMemory(state, grade, last === null ? 0 : daysBetween(last, day))
        last = day
    }
    return state
}
