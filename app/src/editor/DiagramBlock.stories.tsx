// Visual spec for diagramBlock.ts — a ```mermaid or ```vega-lite fence in a note drawn as its picture, and the
// raw fence a double-click reveals (numbered like a revealed button block). Click outside it, and
// it draws again.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'
import { CmHarness } from '../ui/_cmHarness'
import { diagramBlock } from './diagramBlock'
import { FLOWCHART, FUNCTIONS, LORENZ } from './_diagramSamples'

const meta = {
    title: 'Editor/DiagramBlock',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const DOC = [
    '# How a thought moves',
    '',
    'Everything starts in the inbox.',
    '',
    '```mermaid',
    FLOWCHART,
    '```',
    '',
    'Text after the diagram.',
].join('\n')

const PLOTS = [
    '# Inequality',
    '',
    'The further the curve sags below the dashed line, the less equal the country.',
    '',
    '```vega-lite',
    LORENZ,
    '```',
    '',
    'The same block draws a function.',
    '',
    '```vega-lite',
    FUNCTIONS,
    '```',
    '',
    'Text after the plots.',
].join('\n')

const frame = (doc = DOC) => (
    <div style={{ height: '960px', width: 'min(760px, 100%)' }}>
        <CmHarness {...{ doc }} extensions={[diagramBlock()]} />
    </div>
)

const block = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-diagram-block]')

export const InANote: Story = {
    render: () => frame(),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(block(canvasElement)?.querySelector('svg')).toBeTruthy(), {
            timeout: 8000,
        })
        await expect(canvasElement.textContent).not.toContain('```mermaid')
    },
}

/** A double-click on the diagram reveals the raw fence for editing. */
export const RevealedSource: Story = {
    render: () => frame(),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(block(canvasElement)?.querySelector('svg')).toBeTruthy(), {
            timeout: 8000,
        })
        await userEvent.dblClick(block(canvasElement)!)
        await waitFor(() => expect(block(canvasElement)).toBeNull())
        await expect(canvasElement.textContent).toContain('```mermaid')
        await expect(canvasElement.textContent).toContain('graph TD')
    },
}

/** Plots in a note, one written as JSON and one as YAML. A double-click edits the one under the
 *  pointer and leaves the other drawn. */
export const PlotsInANote: Story = {
    render: () => frame(PLOTS),
    play: async ({ canvasElement }) => {
        const plots = () => canvasElement.querySelectorAll<HTMLElement>('[data-diagram-block]')
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-diagram] svg').length).toBe(2), {
            timeout: 8000,
        })
        await userEvent.dblClick(plots()[1]!)
        await waitFor(() => expect(plots().length).toBe(1))
        await expect(canvasElement.textContent).toContain('calculate: sin(datum.x)')
        await userEvent.click(canvasElement.querySelector('.cm-line')!)
        await waitFor(() => expect(plots().length).toBe(2))
    },
}
