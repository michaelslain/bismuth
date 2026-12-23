// What a calendar slice puts on its block's bar: the days, and the panel behind the sliders icon.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import type { SliceLook } from '../../../core/src/bases/types'
import { setTransport } from '../api'
import { sliceFiles, sliceTransport } from '../calendar/components/slice/_sliceVault'
import ViewBar from '../ui/ViewBar'
import calendarSliceSlots from './calendarSliceSlots'

const meta: Meta = { title: 'Bases/calendarSliceSlots', parameters: { layout: 'padded' } }
export default meta
type Story = StoryObj

export const Bar: Story = {
    render: () => {
        setTransport(sliceTransport(sliceFiles()))
        const [keys, setKeys] = createSignal<Record<string, string | undefined>>({ days: '3', of: '[[Calendar]]' })
        const list = (key: string) => (keys()[key] ?? '').split(', ').filter(Boolean)
        const slots = calendarSliceSlots({
            days: () => Number(keys().days),
            only: () => list('only'),
            areas: () => ['school', 'studio', 'life'],
            look: () => (keys().look ?? 'list') as SliceLook,
            calendars: () => list('of'),
            onSetKey: (key, value) => setKeys(k => ({ ...k, [key]: value })),
        })
        return <ViewBar flush identity="Calendar" locus={slots.locus} config={slots.config} />
    },
}
