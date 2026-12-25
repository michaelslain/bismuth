// <GaugeView>: a bar chart with a `max:`, one meter per row, in its three looks and two widths.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import type { ViewConfig } from '../../../core/src/bases/types'
import { storedView } from './_partFixtures'
import GaugeView from './GaugeView'

const USAGE = [
    { name: 'this week', used: 68, total: 100 },
    { name: 'cpu', used: 96, total: 100 },
    { name: 'memory', used: 21, total: 36 },
    { name: 'disk', used: 412, total: 994 },
    { name: 'battery', total: 100 },
]

const meta = { title: 'Bases/GaugeView', component: GaugeView, parameters: { layout: 'padded' } } satisfies Meta<typeof GaugeView>
export default meta
type Story = StoryObj

const show = (gauge: ViewConfig['gauge'], width: number, extra: Partial<ViewConfig> = {}): Story => ({
    render: () => (
        <div style={{ width: `${width}px` }}>
            <GaugeView {...storedView(USAGE, { type: 'bar', max: 'total', warn: 60, stop: 90, gauge, ...extra })} />
        </div>
    ),
})

export const Line = show('line', 620)
export const Stacked = show('stacked', 620)
export const Number = show('number', 620)
export const StackedNarrow = show('stacked', 220)
export const NumberNarrow = show('number', 220)

/** A line with no room for its meter is drawn stacked. */
export const LineNarrow: Story = {
    ...show('line', 220),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-gauge]').length).toBe(USAGE.length))
        const first = canvasElement.querySelector<HTMLElement>('[data-gauge]')!
        await waitFor(() => expect(first.scrollWidth).toBeLessThanOrEqual(first.clientWidth))
    },
}

/** Measured against a number: the values read as percentages. */
export const Percent: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <GaugeView {...storedView(USAGE.slice(0, 2).map(({ name, used }) => ({ name, used })), { type: 'bar', max: 100 })} />
        </div>
    ),
}

export const Empty: Story = {
    render: () => <GaugeView {...storedView([], { type: 'bar', max: 100 })} />,
}
