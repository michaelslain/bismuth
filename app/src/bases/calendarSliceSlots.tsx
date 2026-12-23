// What a calendar slice puts on its block's bar: how many days, and behind the sliders icon how
// they look, which areas and which calendars.
import { Show } from 'solid-js'
import SegmentedToggle from '../ui/SegmentedToggle'
import BarSettings from '../ui/BarSettings'
import BarLabel from '../ui/BarLabel'
import type { ViewBarSlots } from '../ui/ViewBar'
import { SLICE_LOOKS, type SliceLook } from '../../../core/src/bases/types'
import { namesValue } from '../../../core/src/bases/queryBlock'
import AreaPicker from '../calendar/components/slice/AreaPicker'
import CalendarChips from '../calendar/components/slice/CalendarChips'

export type CalendarSliceBar = {
    days: () => number
    only: () => string[]
    /** Every area the calendar offers. */
    areas: () => string[]
    look: () => SliceLook
    /** The calendars the block names, as `[[name]]`. */
    calendars: () => string[]
    /** Writes a key of the block. Absent: the bar only shows. */
    onSetKey?: (key: string, value: string | undefined) => void
}

const SPANS = [
    { id: 1, label: 'day', short: 'd' },
    { id: 3, label: '3 days', short: '3d' },
    { id: 7, label: 'week', short: 'w' },
]

const calendarSliceSlots = (bar: CalendarSliceBar): ViewBarSlots => ({
    locus: (
        <Show when={bar.onSetKey}>
            <div data-bar-drop="2" data-bar-menu-label="days">
                <SegmentedToggle
                    size="sm"
                    value={bar.days()}
                    onChange={days => bar.onSetKey?.('days', String(days))}
                    options={SPANS.map(s => ({
                        id: s.id,
                        title: s.label,
                        label: <BarLabel long={s.label} short={s.short} />,
                    }))}
                />
            </div>
        </Show>
    ),
    config: (
        <Show when={bar.onSetKey}>
            <BarSettings
                label="what it shows"
                // Getters: a control is built when the panel opens, so a closed one looks up nothing.
                rows={[
                    {
                        label: 'look',
                        get control() {
                            return (
                                <SegmentedToggle
                                    size="sm"
                                    value={bar.look()}
                                    onChange={look => bar.onSetKey?.('look', look === 'list' ? undefined : look)}
                                    options={SLICE_LOOKS.map(id => ({ id, label: id }))}
                                />
                            )
                        },
                    },
                    {
                        label: 'show',
                        get control() {
                            return (
                                <AreaPicker
                                    areas={bar.areas()}
                                    only={bar.only()}
                                    onChange={only =>
                                        bar.onSetKey?.('only', only.length ? namesValue(only) : undefined)
                                    }
                                />
                            )
                        },
                    },
                    {
                        label: 'from',
                        get control() {
                            return (
                                <CalendarChips
                                    picked={bar.calendars()}
                                    // A slice of nothing would lose its bar, so the last one stays.
                                    onChange={refs => {
                                        if (refs.length) bar.onSetKey?.('of', refs.join(', '))
                                    }}
                                />
                            )
                        },
                    },
                ]}
            />
        </Show>
    ),
})

export default calendarSliceSlots
