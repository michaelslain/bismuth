// Visual spec for <InboxMessageHead>: the line over each message of an inbox page's conversation,
// the daemon's crystal or your `>`, then the time.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import InboxMessageHead from './InboxMessageHead'

const ago = (m: number) => new Date(Date.now() - m * 60e3).toISOString()

const meta = {
    title: 'App/InboxMessageHead',
    component: InboxMessageHead,
    parameters: { layout: 'centered' },
    render: args => (
        <div style={{ width: '760px' }}>
            <InboxMessageHead {...args} />
        </div>
    ),
} satisfies Meta<typeof InboxMessageHead>

export default meta
type Story = StoryObj<typeof meta>

/** The daemon. */
export const Daemon: Story = {
    args: { from: 'daemon', at: ago(120) },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent || '').toMatch(/2h ago$/)
        await expect(canvasElement.querySelector('[data-testid="daemon-crystal"]')).not.toBeNull()
    },
}

/** You, by email. */
export const YouByEmail: Story = {
    args: { from: 'you', detail: 'by email', at: ago(3) },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent || '').toMatch(/^>\s*3m ago by email/)
    },
}

/** You, in the app. */
export const You: Story = {
    args: { from: 'you', at: ago(1) },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent || '').not.toMatch(/by email/)
    },
}
