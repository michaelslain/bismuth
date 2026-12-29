import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import MapInside from './MapInside'
import { cameraTo, leafOf, PANE, sampleMap, screenAt } from './_mapScreen'

const meta = {
    title: 'Graph/MapInside',
    component: MapInside,
    parameters: { layout: 'fullscreen' },
    decorators: [
        Story => (
            <div style={{ position: 'relative', overflow: 'hidden', width: `${PANE.w}px`, height: `${PANE.h}px` }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof MapInside>

export default meta
type Story = StoryObj<typeof meta>

/** Boxes, and the strongest lines between them. */
export const Boxes: Story = { args: { node: sampleMap, screen: screenAt() } }

/** One box under the pointer: all of its own lines. */
export const Hovered: Story = { args: { node: sampleMap, screen: screenAt(undefined, { hovered: () => sampleMap.children[0]! }) } }

const leaf = leafOf(sampleMap)
/** A group that does not divide holds its notes. */
export const Notes: Story = { args: { node: leaf, screen: screenAt(cameraTo(leaf)) } }
