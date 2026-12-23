import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceHourBlock from './SliceHourBlock'
import { hourBlocks } from '../../slice'
import { daysOf } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/SliceHourBlock',
    component: SliceHourBlock,
    parameters: { layout: 'padded' },
    args: { block: hourBlocks(daysOf(1)[0].events, 9)[0], onOpen: () => {} },
    render: args => (
        <div style={{ position: 'relative', height: '120px', width: '180px', '--hour-h': 'calc(2 * var(--row-h))' }}>
            <SliceHourBlock {...args} />
        </div>
    ),
} satisfies Meta<typeof SliceHourBlock>

export default meta
type Story = StoryObj<typeof meta>

export const InALane: Story = {}
export const FullWidth: Story = { args: { block: hourBlocks(daysOf(1)[0].events.slice(0, 1), 9)[0] } }
