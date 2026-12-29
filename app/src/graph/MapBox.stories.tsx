import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import MapBox from './MapBox'
import { cameraTo, PANE, sampleMap, screenAt } from './_mapScreen'

const meta = {
    title: 'Graph/MapBox',
    component: MapBox,
    parameters: { layout: 'fullscreen' },
    decorators: [
        Story => (
            <div style={{ position: 'relative', overflow: 'hidden', width: `${PANE.w}px`, height: `${PANE.h}px` }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof MapBox>

export default meta
type Story = StoryObj<typeof meta>

const box = sampleMap.children[0]!

/** All of the map in view: a list of what is in it. */
export const List: Story = { args: { node: box, screen: screenAt() } }

/** Near enough to hold its boxes. */
export const Open: Story = { args: { node: box, screen: screenAt(cameraTo(box)) } }

/** It holds a note being looked for. */
export const Lit: Story = { args: { node: box, screen: screenAt(), state: 'lit' } }

/** Another box does. */
export const Dim: Story = { args: { node: box, screen: screenAt(), state: 'dim' } }
