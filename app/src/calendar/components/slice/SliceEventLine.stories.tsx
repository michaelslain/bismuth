import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceEventLine from './SliceEventLine'
import { daysOf } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/SliceEventLine',
    component: SliceEventLine,
    parameters: { layout: 'padded' },
    args: { item: daysOf(1)[0].events[0], onOpen: () => {} },
} satisfies Meta<typeof SliceEventLine>

export default meta
type Story = StoryObj<typeof meta>

export const WithPlace: Story = {}
export const AllDay: Story = { args: { item: daysOf(3)[2].events[0] } }
/** The title under the time, as a day column draws it. */
export const Stacked: Story = {
    args: { stacked: true },
    render: args => (
        <div style={{ width: '13ch' }}>
            <SliceEventLine {...args} />
        </div>
    ),
}
