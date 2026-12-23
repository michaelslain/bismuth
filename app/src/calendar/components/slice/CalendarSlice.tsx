// The next few days of one or more calendars as a part of a note, as tall as what they hold.
import { createMemo, For, Match, Switch, type Component } from 'solid-js'
import type { SliceLook } from '../../../../../core/src/bases/types'
import Text from '../../../ui/Text'
import { createBoxSize } from '../../../ui/popover/createBoxSize'
import { sliceDates, sliceDays, type SliceActions, type SliceCalendar } from '../../slice'
import { createToday } from '../../today'
import SliceColumns from './SliceColumns'
import SliceHours from './SliceHours'
import SliceList from './SliceList'
import styles from './CalendarSlice.module.css'

export type CalendarSliceProps = {
    calendars: SliceCalendar[]
    /** Calendars the block names that are not there, or are not calendars. */
    missing?: string[]
    days: number
    only?: string[]
    look?: SliceLook
    actions: SliceActions
    class?: string
}

const CalendarSlice: Component<CalendarSliceProps> = props => {
    const today = createToday()
    const days = createMemo(() => sliceDays(props.calendars, sliceDates(today(), props.days), props.only))
    const [box, boxRef] = createBoxSize()
    // The least a day takes, measured so it follows the font size.
    const [least, leastRef] = createBoxSize()
    const width = () => ({ width: box().w, least: least().w })
    return (
        <div class={`${styles.slice} ${props.class ?? ''}`} ref={boxRef}>
            <div class={styles.least} ref={leastRef} aria-hidden="true" />
            <For each={props.missing}>
                {name => (
                    <Text as="div" size="ui" tone="faint">
                        {name.replace(/^\[\[|\]\]$/g, '')} is not a calendar
                    </Text>
                )}
            </For>
            <Switch fallback={<SliceList days={days()} actions={props.actions} />}>
                <Match when={props.look === 'columns'}>
                    <SliceColumns days={days()} actions={props.actions} {...width()} />
                </Match>
                {/* Tasks have no hours, so a slice of tasks alone stays a list. */}
                <Match when={props.look === 'hours' && props.calendars.some(c => !c.tasks)}>
                    <SliceHours days={days()} actions={props.actions} {...width()} />
                </Match>
            </Switch>
        </div>
    )
}

export default CalendarSlice
