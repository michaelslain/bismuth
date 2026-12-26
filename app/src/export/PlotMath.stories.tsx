// A plot with math in its title, axis titles (the y one turned) and a category name, through the
// real export pipeline (`renderExport`): the HTML document shown wide and narrow, and the PNG the
// same document rasterizes to. The document runs no script, so the set math has to hold its place by
// itself.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createResource, Show } from 'solid-js'
import { drawExportDiagrams } from './exportDiagrams'
import { renderExport } from './exporters'
import { htmlToPng, htmlToPdf } from './htmlToPdf'
import { drawingToPng } from './drawingRaster'
import type { ExportDeps, ExportTheme } from './types'

const meta = {
    title: 'Export/PlotMath',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const PATH = 'plot.md'

const PLOT = {
    width: 520,
    height: 240,
    title: 'growth of $f(x) = x^2$',
    data: {
        values: [
            { kind: '$\\alpha$ decay', n: 4 },
            { kind: '$\\beta^2$', n: 9 },
            { kind: 'gamma', n: 6 },
        ],
    },
    mark: 'bar',
    encoding: {
        x: { field: 'kind', type: 'nominal', title: 'isotope $N_i$' },
        y: { field: 'n', type: 'quantitative', title: 'rate $\\lambda / s^{-1}$' },
    },
}

const NOTE = `# Decay

The counts from tuesday.

\`\`\`vega-lite
${JSON.stringify(PLOT)}
\`\`\`

Measured with the old counter.
`

/** Set lines: the title, both axis titles and two category names. */
const LINES = 5
const WIDTHS = [760, 380]

const deps = {
    read: async () => NOTE,
    resolveRows: async () => [],
    htmlToPng,
    htmlToPdf,
    drawingToPng,
    drawDiagrams: drawExportDiagrams,
    katexCss: async () => (await import('./katexCss')).katexInlineCss(),
    docFontCss: async (stack: string, html: string) =>
        (await import('./docFontCss')).docFontInlineCss(stack, html),
} as unknown as ExportDeps

function both(theme: ExportTheme): Story['render'] {
    return () => {
        const [html] = createResource(async () =>
            new TextDecoder().decode((await renderExport(PATH, 'html', deps, theme)).bytes),
        )
        const [png] = createResource(async () => {
            const r = await renderExport(PATH, 'png', deps, theme)
            return URL.createObjectURL(new Blob([r.bytes as BlobPart], { type: 'image/png' }))
        })
        return (
            <div style={{ display: 'flex', gap: '8px', 'align-items': 'flex-start' }}>
                <Show when={html()}>
                    {WIDTHS.map(width => (
                        <iframe
                            srcdoc={html()}
                            data-testid="html"
                            title={`html export at ${width}px`}
                            style={{ flex: 'none', width: `${width}px`, height: '520px', border: '0' }}
                        />
                    ))}
                </Show>
                <Show when={png()}>
                    <img src={png()} data-testid="png" alt="png export" style={{ flex: 'none', width: '816px' }} />
                </Show>
            </div>
        )
    }
}

/** The words a reader of `doc` sees: every text node that is not hidden. */
function shownText(doc: Document): string {
    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    let out = ''
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const el = n.parentElement!
        const style = doc.defaultView!.getComputedStyle(el)
        // MathML is KaTeX's copy for screen readers, clipped out of sight.
        if (style.visibility === 'hidden' || el.closest('style, script, .katex-mathml')) continue
        out += n.textContent
    }
    return out
}

/** The point `el` shares with its text: its centre, or across it the edge the text is anchored by,
 *  since the set math is not as wide as its source. */
const point = (el: Element, anchor: string) => {
    const r = el.getBoundingClientRect()
    const x = anchor === 'start' ? r.left : anchor === 'end' ? r.right : r.left + r.width / 2
    return { x, y: r.top + r.height / 2 }
}

const play: Story['play'] = async ({ canvasElement }) => {
    const frames = await waitFor(
        () => {
            const all = Array.from(canvasElement.querySelectorAll<HTMLIFrameElement>('[data-testid="html"]'))
            expect(all.length).toBe(WIDTHS.length)
            for (const f of all) expect(f.contentDocument?.querySelector('[data-plot-math]')).toBeTruthy()
            return all
        },
        { timeout: 15000 },
    )
    const plotWidths: number[] = []
    for (const frame of frames) {
        const doc = frame.contentDocument!
        await doc.fonts.ready
        await expect(doc.querySelector('script')).toBeNull()
        await expect(shownText(doc)).not.toContain('$')
        const hidden = Array.from(doc.querySelectorAll<SVGElement>('svg [style*="visibility: hidden"]'))
        const boxes = Array.from(doc.querySelectorAll('[data-plot-math] > div > div'))
        await expect(boxes.length).toBe(LINES)
        await expect(hidden.length).toBe(LINES)
        boxes.forEach((box, i) => {
            const anchor = hidden[i]!.closest('[text-anchor]')?.getAttribute('text-anchor') ?? 'start'
            const at = point(box, anchor)
            const was = point(hidden[i]!, anchor)
            expect(Math.abs(at.x - was.x)).toBeLessThanOrEqual(3)
            expect(Math.abs(at.y - was.y)).toBeLessThanOrEqual(3)
        })
        plotWidths.push(doc.querySelector('.bismuth-diagram svg')!.getBoundingClientRect().width)
    }
    // the narrow frame really does draw the plot smaller
    await expect(plotWidths[1]!).toBeLessThan(plotWidths[0]! * 0.75)
    await waitFor(
        () =>
            expect(
                canvasElement.querySelector<HTMLImageElement>('[data-testid="png"]')?.naturalWidth,
            ).toBeGreaterThan(0),
        { timeout: 15000 },
    )
    // nothing measured is left behind in the app's own page
    await expect(document.querySelector('[data-plot-math]')).toBeNull()
}

export const Dark: Story = { render: both('dark'), play }

export const Light: Story = { render: both('light'), play }
