// app/src/daemon/DaemonMoreLine.stories.tsx
// Visual spec for <DaemonMoreLine>: the faint `show 2 disabled` / `hide disabled` line under the
// crons list.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import DaemonMoreLine from './DaemonMoreLine'

const meta = {
    title: 'Daemon/DaemonMoreLine',
    component: DaemonMoreLine,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof DaemonMoreLine>

export default meta
type Story = StoryObj<typeof meta>

export const ShowDisabled: Story = {
    args: { label: 'show 2 disabled', onOpen: fn() },
    play: async ({ canvasElement, args }) => {
        const line = within(canvasElement).getByTestId('daemon-more-line')
        await expect(line.textContent).toBe('show 2 disabled')
        await expect(line.getAttribute('aria-expanded')).toBeNull()
        await userEvent.click(line)
        await expect(args.onOpen).toHaveBeenCalledTimes(1)
    },
}

export const HideDisabled: Story = {
    args: { label: 'hide disabled', onOpen: fn() },
    play: async ({ canvasElement, args }) => {
        const line = within(canvasElement).getByTestId('daemon-more-line')
        await expect(line.textContent).toBe('hide disabled')
        await userEvent.click(line)
        await expect(args.onOpen).toHaveBeenCalledTimes(1)
    },
}
