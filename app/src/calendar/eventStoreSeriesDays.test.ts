import { test, expect } from 'bun:test'
import { EventStore, MemoryBackend } from './EventStore'
import type { CalendarEvent, Recurrence } from './types'

const rows = (s: EventStore): CalendarEvent[] => (s as any).data.events

async function series(rec: Omit<Recurrence, 'seriesId'>, title = 'S') {
    const s = new EventStore(new MemoryBackend())
    await s.load()
    const m = await s.addEvent({ title, date: rec.startDate, recurrence: { ...rec, seriesId: 's' } })
    return { s, id: m.id }
}

const days = (s: EventStore, from: string, to: string) =>
    s
        .getEventsForRange(from, to)
        .map(e => `${e.date}${e.recurrence ? '' : ' one'} ${e.title}`)
        .sort()

/** The recurring row whose own days include `date`. */
const rowOn = (s: EventStore, date: string): CalendarEvent => {
    const occ = s.getEventsForRange(date, date).find(e => e.recurrence)!
    return rows(s).find(e => e.id === occ.id)!
}

// ── changing the rule of a cut series ("all events") ──────────────────────────────────────────

const TUE_THU: Omit<Recurrence, 'seriesId'> = {
    type: 'biweekly',
    startDate: '2026-09-15',
    daysOfWeek: [2, 4],
}

/** The same series uncut, given the same rule: what the cut one must match, minus its cut days. */
async function uncut(rec: Omit<Recurrence, 'seriesId'>, rule: Partial<Recurrence>, from: string, to: string) {
    const { s } = await series(rec)
    await s.editSeries('s', { recurrence: rule as Recurrence })
    return days(s, from, to)
}

test('new weekdays on a cut biweekly series redo its kept-apart days from the new rule', async () => {
    const { s, id } = await series(TUE_THU)
    // Deleting Tue 09-29 keeps Thu 10-01 apart as a one-day segment and resumes on 10-13.
    await s.deleteOccurrence(id, '2026-09-29')
    const rule = { type: 'biweekly' as const, daysOfWeek: [1, 3] }
    await s.editSeries('s', { recurrence: rule as Recurrence })
    const want = await uncut(TUE_THU, rule, '2026-09-14', '2026-11-30')
    expect(days(s, '2026-09-14', '2026-11-30')).toEqual(want)
    // No leftover day on the old weekdays.
    expect(days(s, '2026-09-14', '2026-11-30').some(d => d.startsWith('2026-10-01'))).toBe(false)
})

test('a deleted day stays deleted when the new rule still falls on it', async () => {
    const { s, id } = await series({ type: 'weekly', startDate: '2026-09-01', daysOfWeek: [2] })
    await s.deleteOccurrence(id, '2026-09-15')
    await s.editSeries('s', { recurrence: { type: 'weekly', daysOfWeek: [2, 4] } as Recurrence })
    expect(days(s, '2026-09-01', '2026-09-26')).toEqual([
        '2026-09-01 S',
        '2026-09-03 S',
        '2026-09-08 S',
        '2026-09-10 S',
        '2026-09-17 S',
        '2026-09-22 S',
        '2026-09-24 S',
    ])
})

test('a day edited apart stays apart, once, after the rule changes', async () => {
    const { s, id } = await series(TUE_THU)
    await s.editOccurrence(id, '2026-09-29', { title: 'ONE' })
    await s.editSeries('s', { recurrence: { type: 'biweekly', daysOfWeek: [2] } as Recurrence })
    const got = days(s, '2026-09-14', '2026-10-31')
    expect(got.filter(d => d.startsWith('2026-09-29'))).toEqual(['2026-09-29 one ONE'])
    expect(got).toEqual(['2026-09-15 S', '2026-09-29 one ONE', '2026-10-13 S', '2026-10-27 S'])
})

test('changing a cut series to another type leaves no gap and keeps every segment in the series', async () => {
    const { s, id } = await series(TUE_THU)
    await s.deleteOccurrence(id, '2026-09-29')
    await s.editSeries('s', { recurrence: { type: 'weekly', daysOfWeek: [5] } as Recurrence })
    expect(days(s, '2026-09-14', '2026-10-31')).toEqual([
        '2026-09-18 S',
        '2026-09-25 S',
        '2026-10-02 S',
        '2026-10-09 S',
        '2026-10-16 S',
        '2026-10-23 S',
        '2026-10-30 S',
    ])
    await s.deleteSeries('s')
    expect(rows(s)).toEqual([])
})

test('a cut series ending on a date keeps that end after the rule changes', async () => {
    const { s, id } = await series({ type: 'weekly', startDate: '2026-09-01', endDate: '2026-09-29', daysOfWeek: [2] })
    await s.deleteOccurrence(id, '2026-09-08')
    await s.editSeries('s', { recurrence: { type: 'weekly', daysOfWeek: [3] } as Recurrence })
    expect(days(s, '2026-08-01', '2026-12-31')).toEqual([
        '2026-09-02 S',
        '2026-09-09 S',
        '2026-09-16 S',
        '2026-09-23 S',
    ])
})

// ── "this and following" on a monthly series from a clamped day ───────────────────────────────

test('editing this and following from Feb 28 of a 31st series keeps the 31st', async () => {
    const { s, id } = await series({ type: 'monthly', startDate: '2027-01-31' })
    await s.editFollowing(id, '2027-02-28', { title: 'X' })
    expect(days(s, '2027-01-01', '2027-07-31')).toEqual([
        '2027-01-31 S',
        '2027-02-28 X',
        '2027-03-31 X',
        '2027-04-30 X',
        '2027-05-31 X',
        '2027-06-30 X',
        '2027-07-31 X',
    ])
    // The clamped day belongs to the new series, so editing it as a series reaches the rest.
    const feb = rowOn(s, '2027-02-28')
    await s.editSeries(feb.recurrence!.seriesId, { title: 'Y' })
    expect(days(s, '2027-02-01', '2027-07-31').every(d => d.endsWith(' Y'))).toBe(true)
})

// ── dragging an occurrence and the following ones earlier ─────────────────────────────────────

test('dragging an occurrence and the following ones earlier keeps the old days before it', async () => {
    const { s, id } = await series(TUE_THU)
    // Thu 10-01 dragged to Mon 09-28: Tue 09-29 comes before the dragged day and stays.
    await s.editFollowing(id, '2026-10-01', { date: '2026-09-28' })
    expect(days(s, '2026-09-14', '2026-10-26').map(d => d.slice(0, 10))).toEqual([
        '2026-09-15',
        '2026-09-17',
        '2026-09-28',
        '2026-09-29',
        '2026-10-10',
        '2026-10-12',
        '2026-10-24',
        '2026-10-26',
    ])
})

test('dragging a weekly series earlier past an old day keeps that day once', async () => {
    const { s, id } = await series({ type: 'weekly', startDate: '2026-11-02', daysOfWeek: [1, 4] })
    // Mon 11-09 dragged back to Sat 11-07 (days -2): Thu 11-05 is before it and stays; Mon and Thu
    // after it become Sat and Tue.
    await s.editFollowing(id, '2026-11-09', { date: '2026-11-07' })
    expect(days(s, '2026-11-01', '2026-11-21').map(d => d.slice(0, 10))).toEqual([
        '2026-11-02',
        '2026-11-05',
        '2026-11-07',
        '2026-11-10',
        '2026-11-14',
        '2026-11-17',
        '2026-11-21',
    ])
})

// ── review follow-ups ─────────────────────────────────────────────────────────────────────────

test('dragging a clamped monthly day earlier moves it, once, and the series to that day', async () => {
    const { s, id } = await series({ type: 'monthly', startDate: '2027-01-31' })
    await s.editFollowing(id, '2027-02-28', { date: '2027-02-27' })
    expect(days(s, '2027-01-01', '2027-04-30').map(d => d.slice(0, 10))).toEqual([
        '2027-01-31',
        '2027-02-27',
        '2027-03-27',
        '2027-04-27',
    ])
})

test('new weekdays on a biweekly series cut at its start keep its fortnights', async () => {
    const { s, id } = await series(TUE_THU)
    await s.deleteOccurrence(id, '2026-09-15')
    await s.deleteOccurrence(rowOn(s, '2026-09-29').id, '2026-09-29')
    const rule = { type: 'biweekly' as const, daysOfWeek: [1, 3] }
    await s.editSeries('s', { recurrence: rule as Recurrence })
    // Neither deleted day is a Monday or Wednesday, so the result is the uncut series'.
    expect(days(s, '2026-09-14', '2026-11-30')).toEqual(
        await uncut(TUE_THU, rule, '2026-09-14', '2026-11-30'),
    )
})

test('a save with the same weekday spelled out keeps the rows of a cut series', async () => {
    const { s, id } = await series({ type: 'weekly', startDate: '2026-11-03' })
    await s.deleteOccurrence(id, '2026-11-10')
    const ids = rows(s).map(e => e.id).sort()
    await s.editSeries('s', { title: 'T', recurrence: { type: 'weekly', daysOfWeek: [2] } as Recurrence })
    expect(rows(s).map(e => e.id).sort()).toEqual(ids)
    expect(days(s, '2026-11-01', '2026-11-30')).toEqual(['2026-11-03 T', '2026-11-17 T', '2026-11-24 T'])
})

test('dragging a cut series earlier past its own head shows each day once', async () => {
    const { s, id } = await series({ type: 'weekly', startDate: '2026-11-02', daysOfWeek: [1] })
    await s.deleteOccurrence(id, '2026-11-09')
    await s.editFollowing(rowOn(s, '2026-11-16').id, '2026-11-16', { date: '2026-11-02' })
    const got = days(s, '2026-11-01', '2026-11-30').map(d => d.slice(0, 10))
    expect(got).toEqual([...new Set(got)])
    expect(got).toEqual(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'])
})

test('dragging a clamped day of a cut monthly series earlier keeps every later month on that day and the cut month out', async () => {
    const { s, id } = await series({ type: 'monthly', startDate: '2027-01-31' })
    await s.deleteOccurrence(id, '2027-03-31')
    await s.editFollowing(id, '2027-02-28', { date: '2027-02-27' })
    expect(days(s, '2027-01-01', '2027-08-31').map(d => d.slice(0, 10))).toEqual([
        '2027-01-31',
        '2027-02-27',
        '2027-04-27',
        '2027-05-27',
        '2027-06-27',
        '2027-07-27',
        '2027-08-27',
    ])
})
