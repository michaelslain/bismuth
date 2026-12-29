// Visual spec for <ChartPlot>: a base's chart drawn by the plot library, in the box it is given.
// The charts themselves are LineView's stories.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'
import { buildChartData } from '../../../core/src/bases/chart'
import TextButton from '../ui/TextButton'
import { storedView } from './_partFixtures'
import ChartPlot from './ChartPlot'
import { lineSpec } from './chartSpec'

const meta = {
    title: 'Bases/ChartPlot',
    component: ChartPlot,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChartPlot>

export default meta
type Story = StoryObj

const pages = (values: number[]) => {
    const view = { type: 'line' as const, x: 'date', y: 'pages' }
    const rows = values.map((n, i) => ({ date: `2026-09-${String(i + 1).padStart(2, '0')}`, pages: n }))
    const { result } = storedView(rows, view)
    return buildChartData(result.groups.flatMap(g => g.rows), view)
}

const drawn = (canvasElement: HTMLElement) =>
    waitFor(
        () => {
            const svg = canvasElement.querySelector<SVGElement>('[data-chart-plot="drawn"] svg')
            if (!svg) throw new Error('chart not drawn yet')
            return svg.getBoundingClientRect()
        },
        { timeout: 10_000 },
    )

/** The drawing takes the box it is given, and is drawn again when the box changes. */
export const FillsItsPane: Story = {
    render: () => {
        const [tall, setTall] = createSignal(false)
        return (
            <div>
                <TextButton onClick={() => setTall(t => !t)}>resize</TextButton>
                <div style={{ width: tall() ? '900px' : '560px', height: tall() ? '480px' : '300px' }}>
                    <ChartPlot
                        spec={box => lineSpec(pages([4, 9, 6, 12, 8, 15]), null, box)}
                    />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const before = await drawn(canvasElement)
        expect(before.width).toBeCloseTo(560, 0)
        expect(before.height).toBeCloseTo(300, 0)
        await userEvent.click(canvasElement.querySelector('button')!)
        await waitFor(async () => {
            const after = await drawn(canvasElement)
            expect(after.width).toBeCloseTo(900, 0)
            expect(after.height).toBeCloseTo(480, 0)
        })
    },
}
