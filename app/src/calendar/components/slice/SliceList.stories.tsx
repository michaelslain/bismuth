import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceList from './SliceList'
import { daysOf, noActions } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/SliceList',
    component: SliceList,
    parameters: { layout: 'padded' },
    args: { days: daysOf(3), actions: noActions },
} satisfies Meta<typeof SliceList>

export default meta
type Story = StoryObj<typeof meta>

export const EventsAndTasks: Story = {}
/** Days with nothing on them are left out, today is not. */
export const OneArea: Story = { args: { days: daysOf(7, ['life']) } }
export const Nothing: Story = { args: { days: daysOf(3, ['none']) } }
