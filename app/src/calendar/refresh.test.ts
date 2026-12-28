import { test, expect } from 'bun:test'
import { createSignal } from 'solid-js'
import { EventStore, MemoryBackend } from './EventStore'
import { refreshEvents } from './refresh'
import { createCalendarState } from './state'
import type { ViewType } from './types'

test('month view loads the neighbouring days its grid draws', async () => {
    const store = new EventStore(new MemoryBackend())
    const state = createCalendarState()
    await store.load()
    for (const date of ['2026-02-23', '2026-03-15', '2026-04-05'])
        await store.addEvent({ title: date, date })
    const [view] = createSignal<ViewType>('month')
    const [date] = createSignal(new Date(2026, 2, 15))
    await refreshEvents(store, {
        view: { get value() { return view() } },
        date: { get value() { return date() } },
    } as Parameters<typeof refreshEvents>[1], state)
    expect(state.events.value.map(e => e.date)).toEqual(['2026-02-23', '2026-03-15', '2026-04-05'])
})
