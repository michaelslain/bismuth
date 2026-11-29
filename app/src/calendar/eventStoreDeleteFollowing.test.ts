import { test, expect } from 'bun:test'
import { EventStore, MemoryBackend } from './EventStore'

async function seriesStore() {
    const backend = new MemoryBackend()
    const s = new EventStore(backend)
    await s.load()
    const master = await s.addEvent({
        title: 'D',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'x' },
    })
    return { s, backend, master }
}

test('deleteFollowing on the first occurrence leaves no master behind', async () => {
    const { s, backend, master } = await seriesStore()
    await s.deleteFollowing(master.id, '2026-05-01')
    expect(backend.load()!.events).toEqual([])
    expect(s.getEventsForRange('2026-05-01', '2026-05-31')).toEqual([])
})

test('deleteFollowing on a later occurrence keeps the head of the series', async () => {
    const { s, backend, master } = await seriesStore()
    await s.deleteFollowing(master.id, '2026-05-04')
    const events = backend.load()!.events
    expect(events.length).toBe(1)
    expect(events[0].recurrence!.endDate).toBe('2026-05-03')
    expect(s.getEventsForRange('2026-05-01', '2026-05-31').length).toBe(3)
})
