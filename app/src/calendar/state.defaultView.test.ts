// app/src/calendar/state.defaultView.test.ts
//
// Each calendar owns its period and date (`CalendarNav`). A calendar that has not picked a period
// follows the saved `defaultView`, including when settings hydrate after the nav exists; once it
// picks one it keeps it, and no other calendar sees the pick.
import { afterEach, describe, expect, it } from 'bun:test'
import { calendarNavFor, createCalendarNav } from './state'
import { setSettings, DEFAULTS } from '../settings'
import { EVENT_NEEDS, fitGrid } from './gridFit'
import type { ViewType } from './types'

/** A day-columns width `fitGrid` maps to `view`. */
function fitWidth(view: ViewType): number {
    for (let w = 1; w < 4000; w++) if (fitGrid(w, EVENT_NEEDS) === view) return w
    throw new Error(`no width fits ${view}`)
}

afterEach(() => setSettings('calendar', 'defaultView', DEFAULTS.calendar.defaultView))

describe('calendar nav', () => {
    it('follows the saved defaultView until the calendar picks a period', () => {
        setSettings('calendar', 'defaultView', 'day')
        const nav = createCalendarNav()
        expect(nav.view.value).toBe('day')
        // Settings hydration lands after the nav was created.
        setSettings('calendar', 'defaultView', 'month')
        expect(nav.view.value).toBe('month')
    })

    it('keeps its own pick when the saved default changes', () => {
        const nav = createCalendarNav()
        nav.view.value = 'day'
        setSettings('calendar', 'defaultView', 'month')
        expect(nav.view.value).toBe('day')
    })

    it('a pick on one calendar does not reach another', () => {
        const a = calendarNavFor('cal/a.base.jsonl')
        const b = calendarNavFor('cal/b.base.jsonl')
        b.view.value = 'month'
        a.view.value = '3day'
        expect(b.view.value).toBe('month')
        a.date.value = new Date(2026, 0, 5)
        expect(b.date.value.getMonth()).not.toBe(0)
    })

    it('auto opens on the grid that fits the width it opened at', () => {
        setSettings('calendar', 'defaultView', 'auto')
        const nav = createCalendarNav()
        nav.opened(fitWidth('day'), EVENT_NEEDS)
        expect(nav.view.value).toBe('day')
        nav.opened(fitWidth('3day'), EVENT_NEEDS)
        expect(nav.view.value).toBe('3day')
        nav.opened(fitWidth('week'), EVENT_NEEDS)
        expect(nav.view.value).toBe('week')
    })

    it('a saved grid wins over the width', () => {
        setSettings('calendar', 'defaultView', 'month')
        const nav = createCalendarNav()
        nav.opened(fitWidth('day'), EVENT_NEEDS)
        expect(nav.view.value).toBe('month')
    })

    it('a grid picked by hand wins over auto, even when the calendar opens again', () => {
        setSettings('calendar', 'defaultView', 'auto')
        const nav = createCalendarNav()
        nav.opened(fitWidth('week'), EVENT_NEEDS)
        nav.view.value = 'day'
        nav.opened(fitWidth('week'), EVENT_NEEDS)
        expect(nav.view.value).toBe('day')
    })

    it('returns the same nav for the same base, so a remount restores its pick', () => {
        const first = calendarNavFor('cal/c.base.jsonl')
        first.view.value = 'week'
        expect(calendarNavFor('cal/c.base.jsonl')).toBe(first)
        expect(calendarNavFor('cal/c.base.jsonl').view.value).toBe('week')
    })
})
