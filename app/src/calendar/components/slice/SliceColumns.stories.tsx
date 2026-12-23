import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceColumns from './SliceColumns'
import { daysOf, noActions } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/SliceColumns',
    component: SliceColumns,
    parameters: { layout: 'padded' },
    args: { days: daysOf(3), actions: noActions, width: 600, least: 90 },
} satisfies Meta<typeof SliceColumns>

export default meta
type Story = StoryObj<typeof meta>

export const ThreeDays: Story = {}
/** A week in half a page: the days wrap. */
export const WeekWrapped: Story = {
    args: { days: daysOf(7), width: 300 },
    render: args => (
        <div style={{ width: '300px' }}>
            <SliceColumns {...args} />
        </div>
    ),
}
