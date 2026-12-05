// Visual spec for <LoadingDots>: three muted dots stepping in turn, the quiet loading mark. A
// still shot catches one moment of the cycle, so the play checks the dots and their animation.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import LoadingDots from './LoadingDots'

const meta = {
    title: 'UI/LoadingDots',
    component: LoadingDots,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof LoadingDots>

export default meta
type Story = StoryObj<typeof meta>

/** Centred in a reserved block, as a diagram placeholder shows it. */
export const InABlock: Story = {
    render: () => (
        <div
            style={{
                width: '320px',
                height: '160px',
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'center',
            }}
        >
            <LoadingDots label="drawing diagram" />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const dots = canvasElement.querySelectorAll('[role=status] > span')
        await expect(dots).toHaveLength(3)
        await expect(getComputedStyle(dots[0]!).animationName).not.toBe('none')
        await expect(canvasElement.querySelector('[role=status]')?.getAttribute('aria-label')).toBe(
            'drawing diagram',
        )
    },
}
