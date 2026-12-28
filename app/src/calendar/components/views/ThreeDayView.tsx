import { Show } from 'solid-js'
import { useCalendarNav, useCalendarState } from '../../state'
import { EventStore } from '../../EventStore'
import { TimeGrid } from './TimeGrid'
import { TaskAllDayStrip } from './TaskAllDayStrip'
import type { TaskViewProps } from './MonthView'
import { addDays } from '../../dates'

export function ThreeDayView(props: { store: EventStore } & TaskViewProps) {
    const nav = useCalendarNav()
    const state = useCalendarState()
    const dates = () => {
        const d = nav.date.value
        return Array.from({ length: 3 }, (_, i) => addDays(d, i))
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
