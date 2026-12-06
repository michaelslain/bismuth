// Visual spec for <FeedbackErrorList> — the saved errors a feedback report carries, in full, in the
// text the developer's email prints. Every story's text comes from errorText, the same formatter
// the relay mirrors.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import FeedbackErrorList from './FeedbackErrorList'
import { SAVED_ERRORS } from './_feedbackFixtures'

const meta = {
    title: 'Feedback/FeedbackErrorList',
    component: FeedbackErrorList,
    decorators: [
        Story => (
            <div style={{ width: '560px', 'max-width': '100%' }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof FeedbackErrorList>

export default meta
type Story = StoryObj<typeof meta>

/** Four errors: one per kind, with and without a stack, the last from before builds were stamped. */
export const Several: Story = {
    args: { errors: SAVED_ERRORS },
    play: async ({ canvasElement }) => {
        const list = within(canvasElement).getByTestId('feedback-error-list')
        await expect(list.textContent).toContain('0.1.0+63d24c5b22fd built 2026-12-05T09:12:44Z')
        await expect(list.textContent).toContain('build unknown')
    },
}

/** One error, so the block shrinks to fit it. */
export const One: Story = { args: { errors: SAVED_ERRORS.slice(1, 2) } }

/** Many errors with long stacks: the block caps its height and scrolls inside. */
export const Long: Story = {
    args: {
        errors: Array.from({ length: 10 }, (_, i) => ({
            ...SAVED_ERRORS[0],
            ts: `2026-12-05T16:${String(40 - i).padStart(2, '0')}:10.118Z`,
        })),
    },
    play: async ({ canvasElement }) => {
        const list = within(canvasElement).getByTestId('feedback-error-list')
        await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    },
}
