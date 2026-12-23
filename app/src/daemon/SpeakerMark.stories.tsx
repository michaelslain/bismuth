// Visual spec for <SpeakerMark>: the daemon's crystal and your accent `>`, at UI text size.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import SpeakerMark from './SpeakerMark'

const meta = {
    title: 'Daemon/SpeakerMark',
    component: SpeakerMark,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof SpeakerMark>

export default meta
type Story = StoryObj<typeof meta>

/** The daemon's crystal. */
export const Daemon: Story = {
    args: { from: 'daemon' },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('[data-testid="daemon-crystal"]')).not.toBeNull()
    },
}

/** You. */
export const You: Story = {
    args: { from: 'you' },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('[aria-label="you"]')?.textContent).toBe('>')
    },
}
