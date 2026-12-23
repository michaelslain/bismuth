import { test, expect } from 'bun:test'
import { EventStore, MemoryBackend } from './EventStore'
import { buildEventData, initialEventForm, type EventFormState } from './eventForm'
import type { CalendarEvent } from './types'

const MONDAYS = ['2026-03-02', '2026-03-09', '2026-03-16', '2026-03-23', '2026-03-30']

async function mondays(recEnd: string | undefined = '2026-03-30') {
    const s = new EventStore(new MemoryBackend())
    await s.load()
    const master = await s.addEvent({
        title: 'standup',
        date: '2026-03-02',
        room: 'B2',
        recurrence: {
            type: 'weekly',
            daysOfWeek: [1],
            startDate: '2026-03-02',
            endDate: recEnd,
            seriesId: 's',
        },
    } as Omit<CalendarEvent, 'id'>)
    return { s, master }
}

/** What the modal sends for the occurrence on `date` with `change` typed into it. */
function fromForm(s: EventStore, date: string, change: Partial<EventFormState>) {
    const occurrence = s.getEventsForRange(date, date)[0]
    const f = initialEventForm(occurrence, {}, date)
    return buildEventData({ ...f, ...change }, occurrence.recurrence!.seriesId)
}

const days = (s: EventStore) => s.getEventsForRange('2026-03-01', '2026-04-30').map(e => e.date).sort()
const rooms = (s: EventStore) =>
    new Set(s.rows().map(e => (e as CalendarEvent & { room?: string }).room))

test('all events: an earlier end date ends the series there', async () => {
    const { s } = await mondays()
    await s.editSeries('s', fromForm(s, '2026-03-02', { recEnd: '2026-03-09' }), '2026-03-02')
    expect(days(s)).toEqual(MONDAYS.slice(0, 2))
    expect(rooms(s)).toEqual(new Set(['B2']))
})

test('all events: the end reaches segments after a cut, and a later end extends the last one', async () => {
    const { s, master } = await mondays()
    await s.deleteOccurrence(master.id, '2026-03-09')
    await s.editSeries('s', fromForm(s, '2026-03-02', { recEnd: '2026-03-16' }), '2026-03-02')
    expect(days(s)).toEqual(['2026-03-02', '2026-03-16'])
    await s.editSeries('s', fromForm(s, '2026-03-02', { recEnd: '2026-03-30' }), '2026-03-02')
    expect(days(s)).toEqual(['2026-03-02', '2026-03-16', '2026-03-23', '2026-03-30'])
})

test('all events: clearing the end opens the series', async () => {
    const { s } = await mondays()
    await s.editSeries('s', fromForm(s, '2026-03-02', { recEnd: '' }), '2026-03-02')
    expect(days(s).at(-1)).toBe('2026-04-27')
})

test('all events: an end before the series starts is refused and nothing is lost', async () => {
    const { s } = await mondays()
    const data = fromForm(s, '2026-03-02', { recEnd: '2026-02-01' })
    await expect(s.editSeries('s', data, '2026-03-02')).rejects.toThrow('end date')
    expect(days(s)).toEqual(MONDAYS)
})

test('this and following: an earlier end date ends the series there', async () => {
    const { s, master } = await mondays()
    await s.editFollowing(master.id, '2026-03-16', fromForm(s, '2026-03-16', { recEnd: '2026-03-23' }))
    expect(days(s)).toEqual(MONDAYS.slice(0, 4))
    expect(rooms(s)).toEqual(new Set(['B2']))
})

test('this and following: repeat none keeps the earlier days and one event', async () => {
    const { s, master } = await mondays()
    await s.editFollowing(master.id, '2026-03-16', fromForm(s, '2026-03-16', { recType: '' }))
    expect(days(s)).toEqual(MONDAYS.slice(0, 3))
    expect(s.rows().filter(e => !e.recurrence).map(e => e.date)).toEqual(['2026-03-16'])
    expect(rooms(s)).toEqual(new Set(['B2']))
})

test('all events: repeat none leaves one event on the opened day', async () => {
    const { s, master } = await mondays()
    await s.deleteOccurrence(master.id, '2026-03-09')
    await s.editSeries('s', fromForm(s, '2026-03-16', { recType: '' }), '2026-03-16')
    expect(days(s)).toEqual(['2026-03-16'])
    expect(s.rows()).toHaveLength(1)
    expect(s.rows()[0].recurrence).toBeUndefined()
    expect(rooms(s)).toEqual(new Set(['B2']))
})
