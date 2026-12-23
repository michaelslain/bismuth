// Recurrence model + expansion, shared by the calendar view and migration.
// Ported from the former app/src/calendar/dates.ts (UI-only formatters stay in the app).

import { addDaysISO, todayISO } from '../dates'

export type RecurrenceType = 'daily' | 'weekly' | 'biweekly' | 'monthly'

export interface Recurrence {
    type: RecurrenceType
    daysOfWeek?: number[] // 0–6, Sunday=0
    startDate: string // "YYYY-MM-DD"
    endDate?: string // "YYYY-MM-DD"
    seriesId: string
}

/** The recurrence a row's cell holds: the JSON string the calendar writes, or the object itself.
 *  Undefined when the cell is empty or its string is not JSON. */
export function readRecurrence(value: unknown): Recurrence | undefined {
    if (!value) return undefined
    if (typeof value !== 'string') return value as Recurrence
    try {
        return JSON.parse(value) as Recurrence
    } catch {
        return undefined
    }
}

export function addDays(d: Date, n: number): Date {
    const result = new Date(d)
    result.setDate(result.getDate() + n)
    return result
}

/** Number of days in the calendar month containing `d` (local). */
function daysInMonth(d: Date): number {
    return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
}

export function matchesRecurrence(r: Recurrence, dateStr: string): boolean {
    const d = new Date(dateStr + 'T00:00:00')
    const start = new Date(r.startDate + 'T00:00:00')
    const dow = d.getDay()
    if (r.type === 'daily') return true
    if (r.type === 'weekly')
        return r.daysOfWeek?.includes(dow) ?? dow === start.getDay()
    if (r.type === 'biweekly') {
        const diffDays = Math.round((d.getTime() - start.getTime()) / 86400000)
        // Dates before the series start never match (a negative diff would otherwise
        // pass the parity check, e.g. -0 % 2 === 0).
        if (diffDays < 0) return false
        const matchesDow = r.daysOfWeek?.includes(dow) ?? dow === start.getDay()
        return matchesDow && Math.floor(diffDays / 7) % 2 === 0
    }
    if (r.type === 'monthly') {
        // Clamp the start day-of-month to the last day of the target month, so a
        // series on the 29th/30th/31st falls back to the month's last day instead
        // of silently skipping shorter months (e.g. 31st → Feb 28/29).
        const targetDay = Math.min(start.getDate(), daysInMonth(d))
        return d.getDate() === targetDay
    }
    return false
}

/** Expand a recurrence rule into the matching date strings within [rangeStart, rangeEnd]. */
export function expandRecurrence(
    recurrence: Recurrence,
    rangeStart: string,
    rangeEnd: string,
): string[] {
    const dates: string[] = []
    const start = new Date(recurrence.startDate + 'T00:00:00')
    const end = recurrence.endDate
        ? new Date(recurrence.endDate + 'T00:00:00')
        : new Date('2100-01-01')
    const rStart = new Date(rangeStart + 'T00:00:00')
    const rEnd = new Date(rangeEnd + 'T00:00:00')
    // Start at the visible window, not the series start: cost tracks the range, not the series
    // age. Biweekly parity is measured from `start` inside matchesRecurrence, so it is unaffected.
    let cursor = new Date(Math.max(start.getTime(), rStart.getTime()))
    while (cursor <= end && cursor <= rEnd) {
        const dateStr = todayISO(cursor)
        if (matchesRecurrence(recurrence, dateStr)) dates.push(dateStr)
        cursor = addDays(cursor, 1)
    }
    return dates
}

/**
 * Split a recurrence at `splitDate`: the original truncated to the day before,
 * plus a fresh series starting at the split date (or null when split is past endDate).
 */
export function splitRecurrence(
    rec: Recurrence,
    splitDate: string,
): [Recurrence, Recurrence | null] {
    const before: Recurrence = { ...rec, endDate: addDaysISO(splitDate, -1) }
    const after: Recurrence | null =
        rec.endDate && rec.endDate < splitDate
            ? null
            : {
                  ...rec,
                  startDate: splitDate,
                  seriesId: `${rec.seriesId}:${splitDate}`,
              }
    return [before, after]
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
    return Math.round(
        (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
            86_400_000,
    )
}

/**
 * Move a whole recurrence by `days`: its start and end dates, and for a weekly rule its weekday
 * set, so every occurrence lands `days` later (earlier when negative). A monthly rule follows its
 * start date's day of the month, and a daily one has nothing else to move.
 */
export function shiftRecurrence(rec: Recurrence, days: number): Recurrence {
    if (!days) return rec
    return {
        ...rec,
        startDate: addDaysISO(rec.startDate, days),
        ...(rec.endDate ? { endDate: addDaysISO(rec.endDate, days) } : {}),
        ...(rec.daysOfWeek
            ? {
                  daysOfWeek: rec.daysOfWeek
                      .map(d => (((d + days) % 7) + 7) % 7)
                      .sort((a, b) => a - b),
              }
            : {}),
    }
}

/** 0 = Sunday, like `daysOfWeek`. */
export const weekdayOf = (iso: string): number => new Date(`${iso}T00:00:00Z`).getUTCDay()

/** The first date after `date` on which a copy of `rec` can start and still fall on the same days. */
function resumeDate(rec: Recurrence, date: string): string | null {
    const next = addDaysISO(date, 1)
    if (rec.type === 'daily') return next
    if (rec.type === 'weekly') {
        if (rec.daysOfWeek?.length) return next
        return addDaysISO(date, (weekdayOf(rec.startDate) - weekdayOf(date) + 7) % 7 || 7)
    }
    if (rec.type === 'biweekly') {
        // Parity counts whole weeks from the start date, so a copy keeps it only on a date a
        // whole number of fortnights later.
        const diff = daysBetween(rec.startDate, date)
        return addDaysISO(rec.startDate, diff < 0 ? 0 : (Math.floor(diff / 14) + 1) * 14)
    }
    if (rec.type === 'monthly') {
        // The day of the month comes from the start date, so a copy starts on that same day.
        const day = Number(rec.startDate.slice(8, 10))
        let y = Number(date.slice(0, 4))
        let m = Number(date.slice(5, 7))
        for (let i = 0; i < 60; i++) {
            const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
            const iso = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
            if (day <= last && iso > date) return iso
            if (++m > 12) {
                m = 1
                y++
            }
        }
        return null
    }
    return next
}

/**
 * What a series continues as after one of its occurrences on `date` is cut out: `start` is the
 * date a copy of the rule resumes on (null when none of the series is left), and `singles` are
 * the occurrences between `date` and `start` that the copy would miss, each kept as a one-off
 * event. Resuming the day after would move a biweekly series to the other fortnight, a monthly one
 * to another day of the month and a weekly one with no weekdays to another weekday.
 */
export function tailAfter(
    rec: Recurrence,
    date: string,
): { start: string | null; singles: string[] } {
    const next = addDaysISO(date, 1)
    if (rec.endDate && rec.endDate < next) return { start: null, singles: [] }
    let start = resumeDate(rec, date)
    if (start && rec.endDate && start > rec.endDate) start = null
    const until = start ? addDaysISO(start, -1) : (rec.endDate ?? next)
    const singles = until < next ? [] : expandRecurrence(rec, next, until)
    return { start, singles }
}
