import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import CalendarPick from './CalendarPick'
import { setTransport } from '../../../api'
import { sliceFiles, sliceTransport } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/CalendarPick',
    component: CalendarPick,
    parameters: { layout: 'padded' },
    args: { onPick: () => {} },
    render: args => {
        setTransport(sliceTransport(sliceFiles()))
        return <CalendarPick {...args} />
    },
} satisfies Meta<typeof CalendarPick>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
export const EmptyVault: Story = {
    render: args => {
        setTransport(sliceTransport({}))
        return <CalendarPick {...args} />
    },
}
