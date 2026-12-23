import { EventStore } from './EventStore'
import { events, categories, settings, type CalendarNav } from './state'
import { addDays, monthGrid, weekRange } from './dates'
import { todayISO } from '../../../core/src/dates'

export async function refreshEvents(
    store: EventStore,
    nav: Pick<CalendarNav, 'view' | 'date'>,
): Promise<void> {
    const d = nav.date.value
    const v = nav.view.value
    const mondayFirst = settings.value.weekStartsOnMonday
    let start: string, end: string
    if (v === 'month') {
        // the whole weeks MonthView draws, neighbouring months' days included
        const cells = monthGrid(d.getFullYear(), d.getMonth(), mondayFirst)
        start = todayISO(cells[0].date)
        end = todayISO(cells[cells.length - 1].date)
    } else if (v === 'week') {
        ;[start, end] = weekRange(d, mondayFirst)
    } else if (v === '3day') {
        start = todayISO(d)
        end = todayISO(addDays(d, 2))
    } else {
        start = todayISO(d)
        end = todayISO(d)
    }
    events.value = store.getEventsForRange(start, end)
    categories.value = store.getCategories()
}
