import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceTaskLine from './SliceTaskLine'
import { daysOf } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/SliceTaskLine',
    component: SliceTaskLine,
    parameters: { layout: 'padded' },
    args: { item: daysOf(1)[0].tasks[0], onToggle: () => {}, onSetStatus: () => {}, onOpen: () => {} },
} satisfies Meta<typeof SliceTaskLine>

export default meta
type Story = StoryObj<typeof meta>

export const Late: Story = {}
/** The box under event times. */
export const Timed: Story = { args: { timed: true } }
export const Done: Story = { args: { item: daysOf(1)[0].tasks.find(t => t.task.row.note.resolved)! } }
export const Stacked: Story = {
    args: { stacked: true },
    render: args => (
        <div style={{ width: '13ch' }}>
            <SliceTaskLine {...args} />
        </div>
    ),
}
