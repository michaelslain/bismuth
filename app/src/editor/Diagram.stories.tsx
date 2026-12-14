// Visual spec for <Diagram> — a ```mermaid or ```vega-lite fence's body drawn in the live theme's inks: a
// flowchart, a sequence diagram, a pie (the one kind that uses the category ramp), a diagram wider
// than its column (it shrinks to 75%, then scrolls), and a source mermaid cannot read (the code stays, under one
// `mermaid // <why>` line). Then the plots: functions, an area between curves, bars, points in more
// groups than the ramp has hues, a heatmap, a pie, and a spec that cannot be drawn.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import type { DiagramLang } from './diagramInks'
import Diagram from './Diagram'
import {
    BARS,
    COLUMNS,
    MANY_COLUMNS,
    FLOWCHART,
    FUNCTIONS,
    HEATMAP,
    INVALID,
    LORENZ,
    PIE,
    PLOT_FROM_URL,
    PLOT_PIE,
    SCATTER,
    SEQUENCE,
    WIDE,
} from './_diagramSamples'

const meta = {
    title: 'Editor/Diagram',
    component: Diagram,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof Diagram>

export default meta
type Story = StoryObj<typeof meta>

const frame = (source: string, width = '640px', lang: DiagramLang = 'mermaid') => (
    <div style={{ width, background: 'var(--editor)', padding: '12px' }}>
        <Diagram {...{ lang, source }} />
    </div>
)

const svgOf = (el: HTMLElement) => el.querySelector<SVGSVGElement>('[data-diagram] svg')

const drawn = async (el: HTMLElement) => {
    await waitFor(() => expect(svgOf(el)).not.toBeNull(), { timeout: 8000 })
    const box = svgOf(el)!.getBoundingClientRect()
    await expect(box.width).toBeGreaterThan(40)
    await expect(box.height).toBeGreaterThan(40)
}

export const Flowchart: Story = {
    args: { lang: 'mermaid', source: FLOWCHART },
    render: () => frame(FLOWCHART),
    play: async ({ canvasElement }) => {
        await drawn(canvasElement)
        await expect(svgOf(canvasElement)!.querySelectorAll('g.node').length).toBe(6)
    },
}

export const Sequence: Story = {
    args: { lang: 'mermaid', source: SEQUENCE },
    render: () => frame(SEQUENCE),
    play: async ({ canvasElement }) => drawn(canvasElement),
}

export const Pie: Story = {
    args: { lang: 'mermaid', source: PIE },
    render: () => frame(PIE),
    play: async ({ canvasElement }) => drawn(canvasElement),
}

/** Twice as wide as its 360px column: it shrinks only to 75% of its natural width, so its labels
 *  stay readable, and its block scrolls sideways for the rest. */
export const WiderThanItsColumn: Story = {
    args: { lang: 'mermaid', source: WIDE },
    render: () => frame(WIDE, '360px'),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(svgOf(canvasElement)?.style.minWidth).toBeTruthy(), {
            timeout: 8000,
        })
        const svg = svgOf(canvasElement)!
        const natural = parseFloat(svg.style.maxWidth)
        await expect(svg.getBoundingClientRect().width).toBeGreaterThanOrEqual(natural * 0.75 - 1)
        const scroller = svg.parentElement!
        await expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth)
    },
}

export const InvalidSource: Story = {
    args: { lang: 'mermaid', source: INVALID },
    render: () => frame(INVALID),
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(canvasElement.querySelector('[role="alert"]')).not.toBeNull(),
            { timeout: 8000 },
        )
        await expect(canvasElement.querySelector('[role="alert"]')!.textContent).toMatch(
            /^mermaid \/\/ /,
        )
        await expect(canvasElement.textContent).toContain('a -->')
    },
}

const plot = (source: string, width?: string): Story => ({
    args: { lang: 'vega-lite', source },
    render: () => frame(source, width, 'vega-lite'),
    play: async ({ canvasElement }) => drawn(canvasElement),
})

/** Two functions of x, from a spec written as YAML. */
export const PlotFunctions: Story = plot(FUNCTIONS)

/** A Lorenz curve: a layered plot with the area between two lines. */
export const PlotLorenz: Story = plot(LORENZ)

export const PlotBars: Story = plot(BARS)

export const PlotColumns: Story = plot(COLUMNS)

export const PlotManyColumns: Story = plot(MANY_COLUMNS)

/** Eight groups on a six-hue ramp: the last two are the first two mixed toward the ink. */
export const PlotPoints: Story = {
    ...plot(SCATTER),
    play: async ({ canvasElement }) => {
        await drawn(canvasElement)
        const fills = [
            ...svgOf(canvasElement)!.querySelectorAll('.mark-symbol.role-mark path'),
        ].map(p => p.getAttribute('fill'))
        await expect(new Set(fills).size).toBe(8)
    },
}

export const PlotHeatmap: Story = plot(HEATMAP)

export const PlotPie: Story = plot(PLOT_PIE)

/** In a narrow pane a plot shrinks to 75%, then its block scrolls. */
export const PlotNarrow: Story = plot(FUNCTIONS, '320px')

/** Nothing is fetched for a plot: rows behind an address are an error that says what to do. */
export const PlotFromUrl: Story = {
    args: { lang: 'vega-lite', source: PLOT_FROM_URL },
    render: () => frame(PLOT_FROM_URL, undefined, 'vega-lite'),
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(canvasElement.querySelector('[role="alert"]')).not.toBeNull(),
            { timeout: 8000 },
        )
        await expect(canvasElement.querySelector('[role="alert"]')!.textContent).toBe(
            'vega-lite // data from a url is not loaded, put the rows in data.values',
        )
    },
}
