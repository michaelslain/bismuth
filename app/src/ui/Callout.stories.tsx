// Visual spec for <Callout> — the typed box around a page's own hint (Kanban without a group). A note's
// `> [!type]` callout is drawn by global.css's "Callouts" section instead: editor/Callouts.stories.tsx.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import Callout from './Callout'

const meta = {
    title: 'UI/Callout',
    component: Callout,
    parameters: { layout: 'padded' },
    args: {
        children:
            'This board needs a "group by" property. Open Settings and set one.',
    },
} satisfies Meta<typeof Callout>

export default meta
type Story = StoryObj<typeof meta>

/** Fully controllable single callout. */
export const Playground: Story = {}

/** A title over a body that wraps. */
export const MultiLine: Story = {
    render: () => (
        <Callout>
            <div style={{ 'font-weight': 600, 'margin-bottom': '4px' }}>
                No group yet
            </div>
            <div>
                This board draws one column for each value of a property.
                Open Settings and choose the property to group by, or switch
                to the table to add one first.
            </div>
        </Callout>
    ),
}
