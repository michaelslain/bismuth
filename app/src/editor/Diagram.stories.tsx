// Visual spec for <Diagram> — a ```mermaid or ```vega-lite fence's body drawn in the live theme's inks: a
// flowchart, a sequence diagram, a pie (the one kind that uses the category ramp), a diagram wider
// than its column (it shrinks to 75%, then scrolls), and a source mermaid cannot read (the code stays, under one
// `mermaid // <why>` line). Then the plots: functions, an area between curves, bars, points in more
// groups than the ramp has hues, a heatmap, a pie, and a spec that cannot be drawn. Then a plot fed
// by a base (and by one that is not there), and math in a plot's titles and marks.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import type { Row, SourceSpec } from '../../../core/src/bases/types'
import { api, setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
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

const game = (day: number, rating: number): Row => ({
    file: {
        name: `game ${day}`,
        basename: `game ${day}`,
        path: `games/game ${day}.md`,
        folder: 'games',
        ext: 'md',
        size: 0,
        ctime: 0,
        mtime: 0,
        tags: [],
        links: [],
    },
    note: { day, 'elo rating': rating },
    formula: {},
})

/** A transport holding one base, `Score History`, over five game notes. */
const seedScores = () => {
    const games = [1012, 1030, 1021, 1064, 1090].map((rating, n) => game(n + 1, rating))
    setTransport(
        fakeTransport({
            versioned: true,
            files: {
                'Score History.base.jsonl':
                    '{"type":"base","view":"table","source":"notes","formulas":{"gained":"note[\\"elo rating\\"] - 1000"}}\n',
            },
            rows: (_spec: SourceSpec) => games,
        }),
    )
}

const FROM_BASE = [
    'title: rating $R$ by day',
    'data: {base: "[[Score History]]"}',
    'mark: {type: line, point: true}',
    'encoding:',
    '  x: {field: day, type: quantitative, axis: {tickMinStep: 1}}',
    '  y: {field: elo rating, type: quantitative, scale: {zero: false}}',
    '  tooltip: [{field: name}, {field: gained}]',
].join('\n')

const fromBase = (source: string) => () => {
    seedScores()
    return frame(source, undefined, 'vega-lite')
}

const points = (el: HTMLElement) =>
    [...el.querySelectorAll('.mark-symbol.role-mark path')].map(p => p.getAttribute('aria-label'))

/** Rows come from a base, with its formulas; a write in the vault redraws the plot. */
export const PlotFromBase: Story = {
    args: { lang: 'vega-lite', source: FROM_BASE },
    render: fromBase(FROM_BASE),
    play: async ({ canvasElement }) => {
        await drawn(canvasElement)
        await expect(points(canvasElement)).toHaveLength(5)
        await expect(points(canvasElement)[4]).toContain('gained: 90')
        const math = () => canvasElement.querySelectorAll('[data-plot-math] .katex')
        await waitFor(() => expect(math()).toHaveLength(1), { timeout: 8000 })
        await api.setProperty('games/game 5.md', 'elo rating', 1150)
        await waitFor(() => expect(points(canvasElement)[4]).toContain('gained: 150'), {
            timeout: 8000,
        })
        // The math is set again over the new drawing, once.
        await waitFor(() => expect(math()).toHaveLength(1))
        await expect(canvasElement.querySelectorAll('[data-plot-math]')).toHaveLength(1)
    },
}

const MISSING_BASE = FROM_BASE.replace('Score History', 'Match Log')

export const PlotMissingBase: Story = {
    args: { lang: 'vega-lite', source: MISSING_BASE },
    render: fromBase(MISSING_BASE),
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(canvasElement.querySelector('[role="alert"]')).not.toBeNull(),
            { timeout: 8000 },
        )
        await expect(canvasElement.querySelector('[role="alert"]')!.textContent).toBe(
            'vega-lite // no base called Match Log',
        )
    },
}

const MATH = [
    "title: '$N$ tickets after $d$ days, at cost $5'",
    'data:',
    '  values:',
    '    - {d: 1, n: 4, team: a}',
    '    - {d: 2, n: 9, team: a}',
    '    - {d: 3, n: 17, team: a}',
    '    - {d: 1, n: 3, team: b}',
    '    - {d: 2, n: 5, team: b}',
    '    - {d: 3, n: 8, team: b}',
    'layer:',
    '  - mark: {type: line, point: true}',
    '    encoding:',
    '      color: {field: team, type: nominal, title: "team $t_i$"}',
    '  - mark: {type: text, align: right, dx: -8, dy: -8}',
    '    transform: [{filter: "datum.d == 3 && datum.team == \'a\'"}]',
    '    encoding:',
    "      text: {value: '$\\mu = 17$'}",
    'encoding:',
    "  x: {field: d, type: quantitative, title: 'day $d$', axis: {tickMinStep: 1}}",
    "  y: {field: n, type: quantitative, title: '$N(d)=\\sum_{i\\le d} n_i$'}",
].join('\n')

const mathPlot = (width?: string): Story => ({
    args: { lang: 'vega-lite', source: MATH },
    render: () => frame(MATH, width, 'vega-lite'),
    play: async ({ canvasElement }) => {
        await drawn(canvasElement)
        await waitFor(
            () => expect(canvasElement.querySelectorAll('[data-plot-math] .katex')).toHaveLength(6),
            { timeout: 8000 },
        )
        const svg = svgOf(canvasElement)!.getBoundingClientRect()
        for (const set of canvasElement.querySelectorAll('[data-plot-math] > div > div')) {
            const box = set.getBoundingClientRect()
            await expect(box.left).toBeGreaterThanOrEqual(svg.left - 1)
            await expect(box.top).toBeGreaterThanOrEqual(svg.top - 1)
            await expect(box.bottom).toBeLessThanOrEqual(svg.bottom + 1)
        }
    },
})

/** `$…$` in a title, a legend or a text mark is set as math; a lone dollar stays a dollar. */
export const PlotMath: Story = mathPlot()

/** The same in a narrow column: the math follows the scaled SVG. */
export const PlotMathNarrow: Story = mathPlot('300px')

const BAD_MATH = [
    "title: 'half a fraction $\\frac{1$'",
    'data: {values: [{a: 1, b: 2}]}',
    'mark: point',
    'encoding:',
    '  x: {field: a, type: quantitative}',
    "  y: {field: b, type: quantitative, title: 'root $\\sqrt{b}$'}",
].join('\n')

/** TeX that does not parse stays as the words typed, and the rest is still set. */
export const PlotMathInvalid: Story = {
    args: { lang: 'vega-lite', source: BAD_MATH },
    render: () => frame(BAD_MATH, undefined, 'vega-lite'),
    play: async ({ canvasElement }) => {
        await drawn(canvasElement)
        await waitFor(
            () => expect(canvasElement.querySelectorAll('[data-plot-math] .katex')).toHaveLength(1),
            { timeout: 8000 },
        )
        const title = [...svgOf(canvasElement)!.querySelectorAll('text')].find(t =>
            t.textContent!.startsWith('half'),
        )!
        await expect(getComputedStyle(title).visibility).toBe('visible')
    },
}
