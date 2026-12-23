import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceDayHead from './SliceDayHead'

const meta = {
    title: 'Calendar/Slice/SliceDayHead',
    component: SliceDayHead,
    parameters: { layout: 'padded' },
    args: { date: '2026-05-13', today: true, onOpen: () => {} },
} satisfies Meta<typeof SliceDayHead>

export default meta
type Story = StoryObj<typeof meta>

export const Today: Story = {}
export const TodayShort: Story = { args: { short: true } }
export const AnotherDay: Story = { args: { today: false } }
