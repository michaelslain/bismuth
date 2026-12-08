// Visual spec for <DragGhost>, the floating chip that follows the cursor while a tab or pane is
// being dragged. `pointer-events: none` so `elementFromPoint` resolves the drop target beneath it.
//
// Every ghost is framed by the typed accent box. `Tab` and `Pane` show a short and a pane label,
// `LongLabel` the 280px `max-width` ellipsis. Position is `fixed` in the real app, so each story
// wraps in a `position: relative` box with room to see the ghost sitting away from the origin.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { DragGhost } from './DragGhost'

const meta = {
    title: 'Shell/DragGhost',
    component: DragGhost,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof DragGhost>

export default meta
type Story = StoryObj<typeof meta>

const Wrap = (props: { children: unknown }) => (
    <div
        style={{
            position: 'relative',
            width: '360px',
            height: '160px',
            border: 'var(--rule-soft)',
        }}
    >
        {props.children as never}
    </div>
)

/** Every ghost draws the typed accent box on all four edges, with its label inside. */
const typedBox = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const edges = await waitFor(() => {
        const el = canvasElement.querySelector<HTMLElement>('[data-edges]')
        if (!el) throw new Error('ghost frame not drawn')
        return el
    })
    expect(edges.dataset.edges).toBe('top right bottom left')
}

/** A dragged tab chip. */
export const Tab: Story = {
    render: () => (
        <Wrap>
            <DragGhost
                label="design-notes.md"
                x={40}
                y={40}
                width={160}
            />
        </Wrap>
    ),
    play: typedBox,
}

/** A dragged pane. */
export const Pane: Story = {
    render: () => (
        <Wrap>
            <DragGhost
                label="Knowledge Graph"
                x={40}
                y={40}
                width={160}
            />
        </Wrap>
    ),
    play: typedBox,
}

/** A label long enough to exercise the 280px `max-width` ellipsis. */
export const LongLabel: Story = {
    render: () => (
        <Wrap>
            <DragGhost
                label="a-very-long-note-title-that-should-be-truncated-with-an-ellipsis.md"
                x={20}
                y={40}
                width={280}
            />
        </Wrap>
    ),
    play: typedBox,
}
