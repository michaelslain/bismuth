import { test, expect } from 'bun:test'
import { expandRecurrence, tailAfter, type Recurrence } from '../src/bases/recurrence'

const rule = (over: Partial<Recurrence>): Recurrence => ({
    type: 'biweekly',
    startDate: '2026-09-15',
    seriesId: 's',
    ...over,
})

// The occurrences a series cut at `date` keeps: the head, the one-offs and the resumed copy.
function afterCut(rec: Recurrence, date: string, from: string, to: string): string[] {
    const head = expandRecurrence({ ...rec, endDate: date < rec.startDate ? rec.startDate : addDay(date, -1) }, from, to)
        .filter(d => d < date)
    const { start, singles } = tailAfter(rec, date)
    const tail = start ? expandRecurrence({ ...rec, startDate: start }, from, to) : []
    return [...head, ...singles, ...tail].filter(d => d >= from && d <= to).sort()
}
const addDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

// Every rule, cut at each of its occurrences: the result is the original minus that one day.
const rules: Recurrence[] = [
    rule({ type: 'daily' }),
    rule({ type: 'weekly' }),
    rule({ type: 'weekly', daysOfWeek: [1, 3, 5] }),
    rule({ type: 'biweekly' }),
    rule({ type: 'biweekly', daysOfWeek: [2, 4] }),
    rule({ type: 'monthly' }),
    rule({ type: 'monthly', startDate: '2026-01-31' }),
    rule({ type: 'biweekly', endDate: '2026-11-10' }),
]

for (const r of rules)
    test(`cutting one ${r.type}${r.daysOfWeek ? ' ' + r.daysOfWeek.join('/') : ''} from ${r.startDate} keeps every other day`, () => {
        const from = r.startDate
        const to = '2027-06-30'
        const all = expandRecurrence(r, from, to)
        for (const cut of all.slice(0, 20))
            expect(afterCut(r, cut, from, to)).toEqual(all.filter(d => d !== cut))
    })

test('a biweekly series resumes a fortnight on, not the next day', () => {
    // Tuesday Dec 8, every other week: deleting Dec 8 leaves Dec 22, never Dec 15.
    expect(tailAfter(rule({ startDate: '2026-12-08' }), '2026-12-08')).toEqual({
        start: '2026-12-22',
        singles: [],
    })
})

test('a biweekly series on two weekdays keeps the rest of the cut fortnight as one-offs', () => {
    expect(tailAfter(rule({ daysOfWeek: [2, 4] }), '2026-09-15')).toEqual({
        start: '2026-09-29',
        singles: ['2026-09-17'],
    })
})

test('a monthly series on the 31st resumes on the next 31st, keeping a short month as a one-off', () => {
    expect(tailAfter(rule({ type: 'monthly', startDate: '2026-01-31' }), '2026-01-31')).toEqual({
        start: '2026-03-31',
        singles: ['2026-02-28'],
    })
})

test('nothing resumes past the end date', () => {
    expect(tailAfter(rule({ endDate: '2026-09-20' }), '2026-09-15')).toEqual({ start: null, singles: [] })
    expect(tailAfter(rule({ type: 'daily', endDate: '2026-09-15' }), '2026-09-15')).toEqual({ start: null, singles: [] })
})
