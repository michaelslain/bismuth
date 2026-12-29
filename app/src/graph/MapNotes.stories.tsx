import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import MapNotes from './MapNotes'
import { cameraTo, leafOf, PANE, sampleMap, screenAt } from './_mapScreen'

const meta = {
    title: 'Graph/MapNotes',
    component: MapNotes,
    parameters: { layout: 'fullscreen' },
    decorators: [
        Story => (
            <div style={{ position: 'relative', overflow: 'hidden', width: `${PANE.w}px`, height: `${PANE.h}px` }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof MapNotes>

export default meta
type Story = StoryObj<typeof meta>

const leaf = leafOf(sampleMap)

export const Default: Story = { args: { node: leaf, screen: screenAt(cameraTo(leaf)) } }

/** Notes being looked for keep their names. */
export const Lit: Story = { args: { node: leaf, screen: screenAt(cameraTo(leaf), { lit: () => new Set(leaf.notes.slice(-2).map(n => n.node.id)) }) } }
