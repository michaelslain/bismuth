// Visual spec for <JotStamp>: the stamp a saved jot gets.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import JotStamp from './JotStamp'

const meta = {
    title: 'Jot/JotStamp',
    component: JotStamp,
    parameters: { layout: 'centered' },
    args: { at: new Date(2026, 11, 26, 22, 17) },
} satisfies Meta<typeof JotStamp>

export default meta

export const Saved: StoryObj<typeof meta> = {}
