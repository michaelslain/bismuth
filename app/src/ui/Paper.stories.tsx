// The paper of each kind, under ordinary words: the grid, the grain, and none. The sheet covers the
// whole canvas, and takes its ink from the toolbar's theme.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import Paper from './Paper'
import Text from './Text'
import type { PaperKind } from './paperTiles'

const meta = {
    title: 'UI/Paper',
    component: Paper,
    parameters: { layout: 'fullscreen' },
    argTypes: { kind: { control: 'inline-radio', options: ['none', 'grid', 'grain'] } },
} satisfies Meta<typeof Paper>

export default meta
type Story = StoryObj<typeof meta>

const sheet = (kind: PaperKind): Story => ({
    args: { kind },
    // the preview's own paper follows the toolbar's theme; `theirs` keeps it out of this one's way
    parameters: { paper: 'own' },
    render: args => (
        <div style={{ height: '320px', padding: 'var(--sp-6)' }}>
            <Paper kind={args.kind} />
            <Text as="div" size="ui">{kind}: words are drawn over the paper, never through it</Text>
        </div>
    ),
    play: async () => {
        const root = document.documentElement
        expect(root.dataset.paper).toBe(kind === 'none' ? undefined : kind)
        expect(root.style.getPropertyValue('--paper-layer').startsWith('url(data:image/png')).toBe(kind !== 'none')
        expect(document.querySelectorAll('[data-paper-sheet]').length).toBe(kind === 'none' ? 0 : 1)
    },
})

export const Grid: Story = sheet('grid')
export const Grain: Story = sheet('grain')
export const None: Story = sheet('none')
