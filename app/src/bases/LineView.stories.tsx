// Visual spec for <LineView>: `buildChartData`'s points drawn by the chart library (chartSpec.ts's
// `lineSpec`). Same auto-detected `due`/`priority` axes as BarView's default: the curated dataset's
// `due` column is >=50% ISO dates, so it wins the x-axis without an explicit `x:`.
// `whenMathReady()` is the deterministic seam `play()` awaits before asserting on any KaTeX output
// (see ui/Tex.stories.tsx): the first story to mount races the lazy ~280KB KaTeX chunk.
import { createSignal, onCleanup } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import type { Row } from '../../../core/src/bases/types'
import { whenMathReady } from '../editor/katexLoader'
import { LineView } from './LineView'
import { sampleBaseConfig, sampleViewResult } from '../ui/_baseFixtures'

const meta = {
    title: 'Bases/LineView',
    component: LineView,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof LineView>

export default meta
type Story = StoryObj<typeof meta>

/** The drawing, once it has landed. */
const drawnPlot = (canvasElement: HTMLElement) =>
    waitFor(
        () => {
            const el = canvasElement.querySelector<HTMLElement>('[data-chart-plot="drawn"]')
            if (!el?.querySelector('svg')) throw new Error('chart not drawn yet')
            return el
        },
        { timeout: 10_000 },
    )

/** The plot as the keyboard and the pointer reach it. */
const surface = (canvasElement: HTMLElement) =>
    canvasElement.querySelector<HTMLElement>('[data-tab-home]')!

/** The words drawn in the chart that can be seen, each with its box. */
const words = (plot: HTMLElement) =>
    [...plot.querySelectorAll<SVGTextElement>('svg text')]
        .filter(t => t.textContent && getComputedStyle(t).opacity !== '0')
        .map(t => ({ text: t.textContent!, box: t.getBoundingClientRect() }))

/** No two names on the date axis touch, and none is cut by the chart's edge. */
async function expectCleanAxisLabels(canvasElement: HTMLElement) {
    const plot = await drawnPlot(canvasElement)
    const edge = plot.getBoundingClientRect()
    const dates = words(plot).filter(w => /^[A-Z][a-z]{2} \d/.test(w.text))
    expect(dates.length).toBeGreaterThan(1)
    dates.forEach((d, i) => {
        expect(d.box.left, d.text).toBeGreaterThanOrEqual(edge.left - 0.5)
        expect(d.box.right, d.text).toBeLessThanOrEqual(edge.right + 0.5)
        if (i) expect(d.box.left, d.text).toBeGreaterThan(dates[i - 1]!.box.right)
    })
}

const pointer = (el: Element, type: string, x: number, y: number) => {
    const Kind = type === 'click' ? MouseEvent : PointerEvent
    el.dispatchEvent(new Kind(type, { clientX: x, clientY: y, bubbles: true }))
}

/** Auto-detected date x-axis (`due`) + numeric y-axis (`priority`, summed). */
export const Default: Story = {
    render: () => {
        const view = { type: 'line' as const }
        return (
            <LineView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => expectCleanAxisLabels(canvasElement),
}

/** `bin: "week"` collapses the 6 distinct due-dates into fewer week buckets, and `aggregate:
 *  "avg"` averages `priority` per bucket instead of summing it. Fewer than 3 buckets survive the
 *  weekly bin here, so no trend line/math — see `TwoPoints` for that case made explicit. */
export const WeeklyAverage: Story = {
    render: () => {
        const view = {
                type: 'line' as const,
                bin: 'week' as const,
                aggregate: 'avg' as const,
            }
        return (
            <LineView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
}

// A `formula.*` y needs rows carrying the formula's own inputs (`price`/`units`) — the sample
// fixture's curated rows don't have those, so this story supplies its own via `sampleViewResult`'s
// `rows` override. `sampleViewResult` runs the REAL query engine (`runView`), which computes
// `row.formula.ppu` from `config.formulas` itself — no manual formula computation needed here.
const FORMULA_ROWS: Partial<Row>[] = [
    { note: { due: '2026-08-01', price: 10, units: 2 } },
    { note: { due: '2026-08-08', price: 30, units: 5 } },
    { note: { due: '2026-08-15', price: 20, units: 4 } },
    { note: { due: '2026-08-22', price: 48, units: 8 } },
]

/** `y: formula.ppu` over a declared `formulas: { ppu: 'price / units' }` — the KaTeX definition
 *  gains a `\text{ppu} = \frac{\text{price}}{\text{units}}` line after the base definition. */
export const FormulaY: Story = {
    render: () => {
        const view = {
                type: 'line' as const,
                x: 'due',
                y: 'formula.ppu',
            }
        const config = { view, formulas: { ppu: 'price / units' } }
        return (
            <LineView
                result={sampleViewResult(FORMULA_ROWS, config)}
                config={sampleBaseConfig(config)}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await whenMathReady()
        const katexBlocks = canvasElement.querySelectorAll('.katex')
        expect(katexBlocks.length).toBeGreaterThan(0)
        const text = canvasElement.textContent ?? ''
        expect(text).toContain('ppu')
        expect(canvasElement.querySelector('.katex .mfrac')).not.toBeNull()
    },
}

/** Hovering the plot moves the readout to the hovered bucket's date/value/count; clicking opens
 *  the drill list (with `[ clear ]`), clicking the same point again closes it. */
export const HoverAndDrill: Story = {
    render: () => {
        const view = { type: 'line' as const }
        return (
            <LineView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const plot = await drawnPlot(canvasElement)
        const at = () => {
            const box = plot.getBoundingClientRect()
            return [box.left + box.width * 0.6, box.top + box.height * 0.5] as const
        }
        const over = () => document.elementFromPoint(...at())!

        pointer(over(), 'pointermove', ...at())
        await waitFor(() => expect(canvasElement.textContent).toMatch(/Jul 20 \/\/ sum 3/))
        pointer(over(), 'click', ...at())
        await waitFor(() => expect(canvas.getByText('clear')).toBeInTheDocument())
        pointer(over(), 'click', ...at())
        await waitFor(() => expect(canvas.queryByText('clear')).toBeNull())
    },
}

/** The picked point's dot sits on the point the library drew, so what is read out is what is
 *  pointed at. */
export const PickedPointSitsOnTheLine: Story = {
    render: () => {
        const view = { type: 'line' as const }
        return (
            <LineView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const plot = await drawnPlot(canvasElement)
        const middle = (el: Element) => {
            const b = el.getBoundingClientRect()
            return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
        }
        const points = [...plot.querySelectorAll('[aria-roledescription="point"]')]
        expect(points.length).toBe(6)
        for (const point of points) {
            const p = middle(point)
            pointer(document.elementFromPoint(p.x, p.y)!, 'pointermove', p.x, p.y)
            await waitFor(() => {
                const dot = middle(plot.querySelector('[data-chart-point]')!)
                expect(Math.abs(dot.x - p.x)).toBeLessThan(1)
                expect(Math.abs(dot.y - p.y)).toBeLessThan(1)
            })
        }
    },
}

/** Exactly 2 points — `fitTrend` requires >=3, so no trend line and no trend math (only the
 *  definition line renders). */
export const TwoPoints: Story = {
    render: () => {
        const view = { type: 'line' as const, x: 'due', y: 'priority' }
        const rows: Partial<Row>[] = [
            { note: { due: '2026-08-01', priority: 2 } },
            { note: { due: '2026-08-08', priority: 5 } },
        ]
        return (
            <LineView
                result={sampleViewResult(rows, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
}

/** 400 daily points in a normal-width pane: every one is on the line, the dots are left out where
 *  they would run together, and the axis names months. */
export const FourHundredDays: Story = {
    render: () => {
        const view = { type: 'line' as const, x: 'due', y: 'priority' }
        const rows: Partial<Row>[] = Array.from({ length: 400 }, (_, i) => {
            const d = new Date(2025, 0, 1 + i)
            const iso = d.toISOString().slice(0, 10)
            return { note: { due: iso, priority: (i % 7) + 1 } }
        })
        return (
            <LineView
                result={sampleViewResult(rows, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const plot = await drawnPlot(canvasElement)
        const line = plot.querySelector('[aria-roledescription="line mark"]')!
        expect(line.getAttribute('d')!.match(/L/g)).toHaveLength(399)
        expect(plot.querySelector('[aria-roledescription="point"]')).toBeNull()
        expect(words(plot).some(w => /^[A-Z][a-z]{2} 2025$/.test(w.text))).toBe(true)
    },
}

/** Values on both sides of zero: the axis spans them all, with 0 inside it. */
export const NegativeValues: Story = {
    render: () => {
        const view = { type: 'line' as const, x: 'due', y: 'delta' }
        const rows: Partial<Row>[] = [
            { note: { due: '2026-08-01', delta: -10 } },
            { note: { due: '2026-08-08', delta: 8 } },
            { note: { due: '2026-08-15', delta: -4 } },
            { note: { due: '2026-08-22', delta: 6 } },
        ]
        return (
            <LineView
                result={sampleViewResult(rows, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
}

/** A ~300px pane: fewer dates are named, and nothing runs past the edge. */
export const Narrow: Story = {
    render: () => {
        const view = { type: 'line' as const }
        return (
            <div style={{ width: '300px' }}>
                <LineView
                    result={sampleViewResult(undefined, { view })}
                    config={sampleBaseConfig({ view })}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => expectCleanAxisLabels(canvasElement),
}

/** No rows: the one shared empty state, not a blank plot. */
export const Empty: Story = {
    render: () => {
        const view = { type: 'line' as const, x: 'due', y: 'priority' }
        return (
            <LineView
                result={sampleViewResult([], { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain('no matches'))
        expect(canvasElement.querySelector('svg')).toBeNull()
    },
}

/** `bin: "month"` over dates six months apart — the x labels are months and the points are spaced
 *  by real calendar distance. */
export const MonthBin: Story = {
    render: () => {
        const view = { type: 'line' as const, x: 'due', y: 'amount', bin: 'month' as const }
        const rows: Partial<Row>[] = [
            { note: { due: '2026-01-05', amount: 4 } },
            { note: { due: '2026-01-20', amount: 3 } },
            { note: { due: '2026-03-10', amount: 9 } },
            { note: { due: '2026-07-02', amount: 6 } },
        ]
        return (
            <LineView
                result={sampleViewResult(rows, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const named = words(await drawnPlot(canvasElement)).map(w => w.text)
        expect(named).toContain('Jan 2026')
        expect(named).toContain('Jul 2026')
    },
}

/** `bin: "day"` over a fortnight of daily rows — one point per day, day labels on the axis. */
export const DayBin: Story = {
    render: () => {
        const view = { type: 'line' as const, x: 'due', y: 'amount', bin: 'day' as const }
        const rows: Partial<Row>[] = Array.from({ length: 14 }, (_, i) => ({
            note: { due: `2026-08-${String(i + 1).padStart(2, '0')}`, amount: (i * 5) % 9 },
        }))
        return (
            <LineView
                result={sampleViewResult(rows, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
}

/** A categorical x (`status`, not a date): points sit at even index spacing, there is no trend
 *  line, and the axis labels are the category names. */
export const CategoricalX: Story = {
    render: () => {
        const view = { type: 'line' as const, x: 'status', y: 'priority', aggregate: 'sum' as const }
        return (
            <LineView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const named = words(await drawnPlot(canvasElement)).map(w => w.text)
        expect(named).toContain('Doing')
    },
}

/** `onOpen` wired: with an opener the drill rows are note links. Activating a point with the
 *  keyboard opens the drill, and clicking a row link fires the app-wide `bismuth-open` event —
 *  captured into state and shown, so the click is proven rather than assumed. */
export const OnOpenWired: Story = {
    render: () => {
        const view = { type: 'line' as const }
        const [opened, setOpened] = createSignal<string>('nothing yet')
        const onOpenEvent = (e: Event) => setOpened((e as CustomEvent<string>).detail)
        window.addEventListener('bismuth-open', onOpenEvent)
        onCleanup(() => window.removeEventListener('bismuth-open', onOpenEvent))
        return (
            <div>
                <LineView
                    result={sampleViewResult(undefined, { view })}
                    config={sampleBaseConfig({ view })}
                    onOpen={() => {}}
                />
                <div data-testid="opened">opened: {opened()}</div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await drawnPlot(canvasElement)
        const plot = surface(canvasElement)
        plot.focus()
        await userEvent.keyboard('{ArrowRight}{Enter}')
        const link = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('[role="treeitem"]')
            if (!el) throw new Error('drill has no note row yet')
            return el
        })
        await userEvent.click(link)
        await waitFor(() => expect(canvasElement.textContent).toMatch(/opened: .+\.md/))
    },
}

/** Keyboard only: the plot takes focus, the arrows walk the points (the readout follows),
 *  Home/End jump to the ends, Enter opens the drill for the point and Enter again closes it.
 *  No pointer event is dispatched. */
export const KeyboardReach: Story = {
    render: () => {
        const view = { type: 'line' as const }
        return (
            <LineView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
                onOpen={() => {}}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await drawnPlot(canvasElement)
        const plot = surface(canvasElement)
        expect(plot.tabIndex).toBe(-1) // pane home: reached by Tab routing and click, never by plain DOM Tab order
        expect(plot.hasAttribute('data-tab-home')).toBe(true)
        plot.focus()
        expect(document.activeElement).toBe(plot)

        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => expect(canvasElement.querySelector('[class*="active"]')).not.toBeNull())
        const first = canvasElement.querySelector('[class*="active"]')!.textContent
        await userEvent.keyboard('{End}')
        await waitFor(() =>
            expect(canvasElement.querySelector('[class*="active"]')!.textContent).not.toBe(first),
        )
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(canvas.getByText('clear')).toBeInTheDocument())
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(canvas.queryByText('clear')).toBeNull())
    },
}

/** Space on the focused plot with no point picked is swallowed — the page must not scroll. */
export const SpaceWithoutHoverDoesNotScroll: Story = {
    render: () => {
        const view = { type: 'line' as const }
        return (
            <LineView
                result={sampleViewResult(undefined, { view })}
                config={sampleBaseConfig({ view })}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await drawnPlot(canvasElement)
        const plot = surface(canvasElement)
        plot.focus()
        const ev = new KeyboardEvent('keydown', {
            key: ' ',
            code: 'Space',
            bubbles: true,
            cancelable: true,
        })
        plot.dispatchEvent(ev)
        expect(ev.defaultPrevented).toBe(true)
        expect(canvasElement.textContent).not.toContain('clear')
    },
}
