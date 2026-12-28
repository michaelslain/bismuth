import { Show } from 'solid-js'
import { useCalendarNav, useCalendarState, settings } from '../../state'
import { EventStore } from '../../EventStore'
import { TimeGrid } from './TimeGrid'
import { TaskAllDayStrip } from './TaskAllDayStrip'
import type { TaskViewProps } from './MonthView'
import { addDays, startOfWeek } from '../../dates'

export function WeekView(props: { store: EventStore } & TaskViewProps) {
    const nav = useCalendarNav()
    const state = useCalendarState()
    const dates = () => {
        const d = nav.date.value
        const weekStart = startOfWeek(d, settings.value.weekStartsOnMonday)
        return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
    }
    return (
        <Show
            when={props.placed}
            fallback={
                <TimeGrid
                    dates={dates()}
                    events={state.events.value}
                    categories={state.categories.value}
                    store={props.store}
                />
            }
        >
            {placed => (
                <TaskAllDayStrip
                    dates={dates()}
                    {...props}
                    placed={placed()}
                />
            )}
        </Show>
    )
}
