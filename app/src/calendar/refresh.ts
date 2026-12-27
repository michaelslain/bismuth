import { EventStore } from './EventStore'
import { events, categories, settings, type CalendarNav } from './state'
import { addDays, monthGrid, weekRange } from './dates'
import { todayISO } from '../../../core/src/dates'

/** The first and last day the calendar shows, as ISO dates. */
export function shownRange(nav: Pick<CalendarNav, 'view' | 'date'>): [string, string] {
    const d = nav.date.value
    const v = nav.view.value
    const mondayFirst = settings.value.weekStartsOnMonday
    if (v === 'month') {
        // the whole weeks MonthView draws, neighbouring months' days included
        const cells = monthGrid(d.getFullYear(), d.getMonth(), mondayFirst)
        return [todayISO(cells[0].date), todayISO(cells[cells.length - 1].date)]
    }
    if (v === 'week') return weekRange(d, mondayFirst)
    return [todayISO(d), todayISO(v === '3day' ? addDays(d, 2) : d)]
}

export async function refreshEvents(
    store: EventStore,
    nav: Pick<CalendarNav, 'view' | 'date'>,
): Promise<void> {
    const [start, end] = shownRange(nav)
    events.value = store.getEventsForRange(start, end)
    categories.value = store.getCategories()
}
