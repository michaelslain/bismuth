import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceHours from './SliceHours'
import { daysOf, noActions } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/SliceHours',
    component: SliceHours,
    parameters: { layout: 'padded' },
    args: { days: daysOf(3), actions: noActions, width: 600, least: 90 },
} satisfies Meta<typeof SliceHours>

export default meta
type Story = StoryObj<typeof meta>

/** Overlapping events share the width; all-day events and tasks sit above the hours. */
export const ThreeDays: Story = {}
export const WeekWrapped: Story = {
    args: { days: daysOf(7), width: 340 },
    render: args => (
        <div style={{ width: '340px' }}>
            <SliceHours {...args} />
        </div>
    ),
}
