// Visual spec for <MermaidDiagram> — a ```mermaid fence's body drawn in the live theme's inks: a
// flowchart, a sequence diagram, a pie (the one kind that uses the category ramp), a diagram wider
// than its column (it shrinks to 75%, then scrolls), and a source mermaid cannot read (the code stays, under one
// `mermaid // <why>` line).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import MermaidDiagram from './MermaidDiagram'
import { FLOWCHART, INVALID, PIE, SEQUENCE, WIDE } from './_mermaidSamples'

const meta = {
    title: 'Editor/MermaidDiagram',
    component: MermaidDiagram,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof MermaidDiagram>

export default meta
type Story = StoryObj<typeof meta>

const frame = (source: string, width = '640px') => (
    <div style={{ width, background: 'var(--editor)', padding: '12px' }}>
        <MermaidDiagram {...{ source }} />
    </div>
)

const svgOf = (el: HTMLElement) => el.querySelector<SVGSVGElement>('[data-mermaid-diagram] svg')

const drawn = async (el: HTMLElement) => {
    await waitFor(() => expect(svgOf(el)).not.toBeNull(), { timeout: 8000 })
    const box = svgOf(el)!.getBoundingClientRect()
    await expect(box.width).toBeGreaterThan(40)
    await expect(box.height).toBeGreaterThan(40)
}

export const Flowchart: Story = {
    args: { source: FLOWCHART },
    render: () => frame(FLOWCHART),
    play: async ({ canvasElement }) => {
        await drawn(canvasElement)
        await expect(svgOf(canvasElement)!.querySelectorAll('g.node').length).toBe(6)
    },
}

export const Sequence: Story = {
    args: { source: SEQUENCE },
    render: () => frame(SEQUENCE),
    play: async ({ canvasElement }) => drawn(canvasElement),
}

export const Pie: Story = {
    args: { source: PIE },
    render: () => frame(PIE),
    play: async ({ canvasElement }) => drawn(canvasElement),
}

/** Twice as wide as its 360px column: it shrinks only to 75% of its natural width, so its labels
 *  stay readable, and its block scrolls sideways for the rest. */
export const WiderThanItsColumn: Story = {
    args: { source: WIDE },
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
    args: { source: INVALID },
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
