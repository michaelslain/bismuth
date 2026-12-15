// A flashcard side's markdown as the review card renders it: prose, a typed table, code.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import CardMarkdown from './CardMarkdown'

const meta = {
    title: 'Bases/CardMarkdown',
    component: CardMarkdown,
} satisfies Meta<typeof CardMarkdown>

export default meta
type Story = StoryObj<typeof meta>

const HTML =
    '<p>the <strong>capital</strong> of France</p>' +
    '<table><thead><tr><th>city</th><th>country</th></tr></thead>' +
    '<tbody><tr><td>Paris</td><td>France</td></tr></tbody></table>' +
    '<pre><code>paris()</code></pre>'

/** One side, with its table typed in the app's `+ - - +` glyphs like a note's. */
export const WithTable: Story = {
    args: { html: HTML, face: 'back' },
    render: args => (
        <div style={{ width: '420px', padding: '12px' }}>
            <CardMarkdown {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const side = canvasElement.querySelector('[data-face="back"]') as HTMLElement
        await expect(side.textContent).toContain('capital')
        await waitFor(() => expect(side.querySelector('table [data-edges]')).not.toBeNull())
    },
}
