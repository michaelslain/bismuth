import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import NoteDropLine from './NoteDropLine'

const meta = {
    title: 'Editor/NoteDropLine',
    component: NoteDropLine,
    args: { x: 40, y: 60, length: 400, upright: false },
} satisfies Meta<typeof NoteDropLine>
export default meta
type Story = StoryObj<typeof meta>

/** Under or over a part of the page. */
export const Across: Story = {}
/** Beside a part. */
export const Upright: Story = { args: { x: 460, y: 40, length: 200, upright: true } }
