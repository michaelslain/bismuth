// Visual spec for mermaidBlock.ts — a ```mermaid fence in a note drawn as its diagram, and the
// raw fence a double-click reveals (numbered like a revealed button block). Click outside it, and
// it draws again.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'
import { CmHarness } from '../ui/_cmHarness'
import { mermaidBlock } from './mermaidBlock'
import { FLOWCHART } from './_mermaidSamples'

const meta = {
    title: 'Editor/MermaidBlock',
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

const frame = () => (
    <div style={{ height: '900px', width: 'min(760px, 100%)' }}>
        <CmHarness doc={DOC} extensions={[mermaidBlock()]} />
    </div>
)

const block = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-mermaid-block]')

export const InANote: Story = {
    render: frame,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(block(canvasElement)?.querySelector('svg')).toBeTruthy(), {
            timeout: 8000,
        })
        await expect(canvasElement.textContent).not.toContain('```mermaid')
    },
}

/** A double-click on the diagram reveals the raw fence for editing. */
export const RevealedSource: Story = {
    render: frame,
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
