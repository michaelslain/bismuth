// Visual spec for <RowDeleteConfirm> — the `delete` / `cancel` pair a cron or service row shows
// after Delete is picked from its menu.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import RowDeleteConfirm from './RowDeleteConfirm'

const meta = {
    title: 'Daemon/RowDeleteConfirm',
    component: RowDeleteConfirm,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof RowDeleteConfirm>

export default meta
type Story = StoryObj<typeof meta>

/** Waiting for an answer: each button calls its own callback. */
export const Asking: Story = {
    args: { busy: false, onConfirm: fn(), onCancel: fn() },
    play: async ({ canvasElement, args }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: 'delete' }))
        await expect(args.onConfirm).toHaveBeenCalled()
        await userEvent.click(canvas.getByRole('button', { name: 'cancel' }))
        await expect(args.onCancel).toHaveBeenCalled()
    },
}

/** The delete is in flight: both buttons are off. */
export const Busy: Story = {
    args: { busy: true, onConfirm: fn(), onCancel: fn() },
    play: async ({ canvasElement }) => {
        for (const button of canvasElement.querySelectorAll('button'))
            await expect(button.disabled).toBe(true)
    },
}
