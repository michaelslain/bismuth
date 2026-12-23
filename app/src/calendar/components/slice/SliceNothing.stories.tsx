import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import SliceNothing from './SliceNothing'

const meta = {
    title: 'Calendar/Slice/SliceNothing',
    component: SliceNothing,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof SliceNothing>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
