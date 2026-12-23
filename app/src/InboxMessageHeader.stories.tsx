// Visual spec for <InboxMessageHeader>: the subject of an inbox page and when it came. 1300px pane,
// 760px note column, like the page it sits on.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import InboxMessageHeader from './InboxMessageHeader'

const ago = (h: number) => new Date(Date.now() - h * 3600e3).toISOString()

const meta = {
    title: 'App/InboxMessageHeader',
    component: InboxMessageHeader,
    parameters: { layout: 'fullscreen' },
    render: args => (
        <div style={{ width: 'min(1300px, 100%)', '--note-column': '760px' }}>
            <InboxMessageHeader {...args} />
        </div>
    ),
} satisfies Meta<typeof InboxMessageHeader>

export default meta
type Story = StoryObj<typeof meta>

const when = (el: HTMLElement) =>
    el.querySelector<HTMLElement>('[data-testid="inbox-message-header"] span')!

/** From a scheduled job: its name is on the time's hover, not on the page. */
export const FromCron: Story = {
    args: { page: { title: '3 reply drafts ready', source: 'cron:answer-emails', createdAt: ago(2) } },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent).toMatch(/3 reply drafts ready\s*2h ago/)
        await expect(when(canvasElement).dataset.tooltip).toBe('from answer-emails')
    },
}

/** A long subject wraps; the time stays on its first line. */
export const LongSubject: Story = {
    args: {
        page: {
            title: 'Three replies to the people who wrote about the winter reading group are drafted and wait for you',
            createdAt: ago(26),
        },
    },
    play: async ({ canvasElement }) => {
        const h = canvasElement.querySelector('h1')!.getBoundingClientRect()
        const w = when(canvasElement).getBoundingClientRect()
        await expect(w.left).toBeGreaterThanOrEqual(h.right)
        await expect(w.bottom).toBeLessThan(h.bottom - h.height / 3)
    },
}
