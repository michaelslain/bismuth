// core/test/gcal/recurrence.test.ts
// Pure RRULE ⇄ Bismuth recurrence translation (Phase 3).
import { test, expect } from 'bun:test'
import {
    buildRRule,
    parseRRule,
    recurrenceSignature,
    firstOccurrence,
} from '../../src/gcal/recurrence'
import { expandRecurrence } from '../../src/bases/recurrence'
import { addDaysISO } from '../../src/dates'
import type { Recurrence } from '../../src/bases/recurrence'

const SID = 'series-1'

test('buildRRule emits the expected RRULE per frequency', () => {
    expect(
        buildRRule(
            { type: 'daily', startDate: '2026-06-24', seriesId: SID },
            true,
        ),
    ).toEqual(['RRULE:FREQ=DAILY'])
    expect(
        buildRRule(
            {
                type: 'weekly',
                daysOfWeek: [1, 3],
                startDate: '2026-06-24',
                seriesId: SID,
            },
            true,
        ),
    ).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'])
    expect(
        buildRRule(
            {
                type: 'biweekly',
                daysOfWeek: [5],
                startDate: '2026-06-24',
                seriesId: SID,
            },
            true,
        ),
    ).toEqual(['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=FR;WKST=WE'])
    expect(
        buildRRule(
            { type: 'monthly', startDate: '2026-06-24', seriesId: SID },
            true,
        ),
    ).toEqual(['RRULE:FREQ=MONTHLY'])
})

test('buildRRule encodes UNTIL as a DATE for all-day and a UTC DATE-TIME for timed', () => {
    expect(
        buildRRule(
            {
                type: 'daily',
                startDate: '2026-06-24',
                endDate: '2026-07-04',
                seriesId: SID,
            },
            true,
        ),
    ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20260704'])
    expect(
        buildRRule(
            {
                type: 'daily',
                startDate: '2026-06-24',
                endDate: '2026-07-04',
                seriesId: SID,
            },
            false,
        ),
    ).toEqual(['RRULE:FREQ=DAILY;UNTIL=20260704T235959Z'])
})

test('buildRRule UNTIL for a timed series is the local end-of-day in UTC (not a naive Z)', () => {
    const rec: Recurrence = {
        type: 'weekly',
        daysOfWeek: [3],
        startDate: '2026-06-24',
        endDate: '2026-07-04',
        seriesId: SID,
    }
    // 23:59:59 on 2026-07-04 in PDT (UTC-7) = 06:59:59 UTC the NEXT day — keeps the final local
    // occurrence that a naive `20260704T235959Z` would drop for a timezone west of UTC.
    expect(buildRRule(rec, false, 'America/Los_Angeles')).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20260705T065959Z',
    ])
    // No / UTC timezone → the historical naive form.
    expect(buildRRule(rec, false, 'UTC')).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20260704T235959Z',
    ])
    // All-day UNTIL stays date-only and tz-independent.
    expect(buildRRule(rec, true, 'America/Los_Angeles')).toEqual([
        'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20260704',
    ])
})

test('parseRRule round-trips every supported recurrence (sans seriesId)', () => {
    const cases: Recurrence[] = [
        { type: 'daily', startDate: '2026-06-24', seriesId: SID },
        {
            type: 'weekly',
            daysOfWeek: [1, 3, 5],
            startDate: '2026-06-24',
            seriesId: SID,
        },
        {
            type: 'biweekly',
            daysOfWeek: [2],
            startDate: '2026-06-24',
            seriesId: SID,
        },
        {
            type: 'monthly',
            startDate: '2026-06-24',
            endDate: '2026-12-31',
            seriesId: SID,
        },
    ]
    for (const rec of cases) {
        const round = parseRRule(
            buildRRule(rec, true),
            rec.startDate,
            rec.seriesId,
        )
        expect(round).toEqual(rec)
    }
})

test('parseRRule reads UNTIL from a UTC DATE-TIME back into a date', () => {
    const rec = parseRRule(
        ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20260704T235959Z'],
        '2026-06-24',
        SID,
    )
    expect(rec).toEqual({
        type: 'weekly',
        daysOfWeek: [1],
        startDate: '2026-06-24',
        endDate: '2026-07-04',
        seriesId: SID,
    })
})

test('parseRRule returns null for unsupported rules', () => {
    expect(parseRRule(['RRULE:FREQ=YEARLY'], '2026-06-24', SID)).toBeNull()
    expect(
        parseRRule(['RRULE:FREQ=DAILY;COUNT=10'], '2026-06-24', SID),
    ).toBeNull()
    expect(
        parseRRule(['RRULE:FREQ=WEEKLY;INTERVAL=3'], '2026-06-24', SID),
    ).toBeNull()
    expect(
        parseRRule(
            ['RRULE:FREQ=DAILY', 'RRULE:FREQ=WEEKLY'],
            '2026-06-24',
            SID,
        ),
    ).toBeNull()
    expect(
        parseRRule(['RRULE:FREQ=DAILY', 'EXDATE:20260625'], '2026-06-24', SID),
    ).toBeNull()
    expect(parseRRule(undefined, '2026-06-24', SID)).toBeNull()
})

test('firstOccurrence snaps an off-day startDate forward to a valid weekday', () => {
    // Mon/Wed series whose startDate fell on a Tuesday → first real occurrence is the Wed.
    expect(
        firstOccurrence({
            type: 'weekly',
            daysOfWeek: [1, 3],
            startDate: '2026-06-23',
            seriesId: 's',
        }),
    ).toBe('2026-06-24')
    // Already valid (Monday) → unchanged.
    expect(
        firstOccurrence({
            type: 'weekly',
            daysOfWeek: [1, 3],
            startDate: '2026-06-22',
            seriesId: 's',
        }),
    ).toBe('2026-06-22')
    // No weekday set (daily) → startDate as-is.
    expect(
        firstOccurrence({
            type: 'daily',
            startDate: '2026-06-23',
            seriesId: 's',
        }),
    ).toBe('2026-06-23')
})

test('toGoogle anchors a malformed (off-day start) recurring event on the first valid weekday', async () => {
    const { toGoogle } = await import('../../src/gcal/map')
    const body = toGoogle(
        {
            title: 'Study',
            date: '2026-06-22',
            startTime: '09:30',
            recurrence: {
                type: 'weekly',
                daysOfWeek: [1, 3],
                startDate: '2026-06-23',
                seriesId: 's',
            },
        },
        'America/Los_Angeles',
    )
    expect((body.start as { dateTime: string }).dateTime).toBe(
        '2026-06-24T09:30:00',
    ) // the Wed, not the Tue
    expect(body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'])
})

test('recurrenceSignature ignores seriesId and BYDAY order, but reflects content', () => {
    const a = recurrenceSignature({
        type: 'weekly',
        daysOfWeek: [3, 1],
        startDate: '2026-06-24',
        seriesId: 'x',
    })
    const b = recurrenceSignature({
        type: 'weekly',
        daysOfWeek: [1, 3],
        startDate: '2026-06-24',
        seriesId: 'y',
    })
    expect(a).toBe(b) // seriesId + day order don't matter
    const c = recurrenceSignature({
        type: 'weekly',
        daysOfWeek: [1, 4],
        startDate: '2026-06-24',
        seriesId: 'x',
    })
    expect(c).not.toBe(a)
    expect(recurrenceSignature(undefined)).toBe('')
})

test('a timed series cut short round-trips its end date west of UTC (no extra day back)', () => {
    const rec: Recurrence = {
        type: 'daily',
        startDate: '2026-11-01',
        endDate: '2026-11-05',
        seriesId: SID,
    }
    const rule = buildRRule(rec, false, 'America/Los_Angeles')
    expect(rule).toEqual(['RRULE:FREQ=DAILY;UNTIL=20261106T075959Z'])
    expect(parseRRule(rule, rec.startDate, SID, 'America/Los_Angeles')?.endDate).toBe('2026-11-05')
    // No timeZone on the event: the start dateTime's offset places it instead.
    expect(
        parseRRule(rule, rec.startDate, SID, undefined, '2026-11-01T20:00:00-08:00')?.endDate,
    ).toBe('2026-11-05')
    // East of UTC the instant falls on the same day.
    const east = buildRRule(rec, false, 'Asia/Tokyo')
    expect(parseRRule(east, rec.startDate, SID, 'Asia/Tokyo')?.endDate).toBe('2026-11-05')
})

test('parseRRule refuses a rule the model cannot express, never flattening it', () => {
    for (const rule of [
        'FREQ=MONTHLY;BYDAY=2TU', // the second Tuesday
        'FREQ=MONTHLY;BYDAY=TU',
        'FREQ=MONTHLY;BYMONTHDAY=15', // not the start's day
        'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2',
        'FREQ=MONTHLY;BYMONTH=6',
        'FREQ=WEEKLY;BYDAY=2TU',
        'FREQ=DAILY;BYMONTHDAY=24',
        'FREQ=DAILY;UNTIL=soon',
    ])
        expect([rule, parseRRule([`RRULE:${rule}`], '2026-06-24', SID)]).toEqual([rule, null])
})

test('parseRRule keeps what says the same thing another way', () => {
    expect(parseRRule(['RRULE:FREQ=DAILY;BYDAY=MO,TU'], '2026-06-22', SID)).toMatchObject({
        type: 'weekly',
        daysOfWeek: [1, 2],
    })
    expect(parseRRule(['RRULE:FREQ=MONTHLY;BYMONTHDAY=24;WKST=SU'], '2026-06-24', SID)).toEqual({
        type: 'monthly',
        startDate: '2026-06-24',
        seriesId: SID,
    })
})

// ── biweekly: the model counts 7-day blocks from the start date, RRULE weeks that begin on WKST ──

const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay()
const STARTS = Array.from({ length: 7 }, (_, i) => addDaysISO('2026-06-21', i)) // every weekday
const DAY_SETS = Array.from({ length: 127 }, (_, i) => [0, 1, 2, 3, 4, 5, 6].filter(d => ((i + 1) >> d) & 1))

/** A year of `FREQ=WEEKLY;INTERVAL=2;BYDAY=…;WKST=…` from `dtstart`, as RFC 5545 counts it. */
function rruleYear(dtstart: string, days: number[], wkst: number): string {
    const back = (dow(dtstart) - wkst + 7) % 7
    const out: string[] = []
    for (let i = 0; i <= 365; i++)
        if (Math.floor((i + back) / 7) % 2 === 0 && days.includes((dow(dtstart) + i) % 7))
            out.push(addDaysISO(dtstart, i))
    return out.join()
}
const modelYear = (startDate: string, days: number[], from = startDate) =>
    expandRecurrence({ type: 'biweekly', daysOfWeek: days, startDate, seriesId: SID }, from, addDaysISO(from, 365)).join()

test('a pushed biweekly rule gives the model\'s dates for a year, and reads back', () => {
    const wrong: string[] = []
    for (const startDate of STARTS)
        for (const days of DAY_SETS) {
            const rec: Recurrence = { type: 'biweekly', daysOfWeek: days, startDate, seriesId: SID }
            const [rule] = buildRRule(rec, true)
            const wkst = CODES.indexOf(/WKST=(\w\w)/.exec(rule)?.[1] ?? 'MO')
            const first = firstOccurrence(rec)
            if (rruleYear(first, days, wkst) !== modelYear(startDate, days, first)) wrong.push(`${startDate} ${rule}`)
            if (!parseRRule([rule], first, SID)) wrong.push(`unread ${first} ${rule}`)
        }
    expect(wrong.slice(0, 5)).toEqual([])
}, 120_000)

test('a biweekly rule is read only when the model gives its dates', () => {
    const wrong: string[] = []
    for (const dtstart of STARTS)
        for (const days of DAY_SETS) {
            const model = modelYear(dtstart, days)
            for (const wkst of [undefined, 0, 1, 2, 3, 4, 5, 6]) {
                const rule = `RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=${days.map(d => CODES[d]).join(',')}${wkst === undefined ? '' : `;WKST=${CODES[wkst]}`}`
                const same = rruleYear(dtstart, days, wkst ?? 1) === model
                if (!!parseRRule([rule], dtstart, SID) !== same) wrong.push(`${dtstart} ${rule} same=${same}`)
            }
        }
    expect(wrong.slice(0, 5)).toEqual([])
}, 120_000)
