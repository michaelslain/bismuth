// Visual spec for <ProviderBar>: the model dialog's line about the connector on screen. The providers and
// what their updates do come from the preview's fakeTransport (ui/_fakeProviders.ts).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
import ProviderBar from './ProviderBar'
import { resetFakeProviders } from '../ui/_fakeProviders'
import { ToastHost } from '../ui/ToastHost'

const meta = {
    title: 'Chat/ProviderBar',
    component: ProviderBar,
    beforeEach: resetFakeProviders,
    args: { provider: 'claude', onClose: fn(), pollMs: 150 },
    decorators: [
        Story => (
            <div style={{ width: '460px' }}>
                <Story />
                <ToastHost />
            </div>
        ),
    ],
} satisfies Meta<typeof ProviderBar>

export default meta
type Story = StoryObj<typeof meta>

/** A newer version is out: both versions, and `[update]`. */
export const Newer: Story = {
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await expect((await c.findByText('2.1.290 → 2.1.316')).title).toBe('2.1.316 is out')
        await expect(c.getByText('update')).not.toBeNull()
    },
}

/** The newest version is installed: no `[update]`. */
export const Newest: Story = {
    args: { provider: 'opencode' },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('1.19.6').title).toBe('the newest version'))
        await expect(c.queryByText('update')).toBeNull()
    },
}

/** This copy came inside a desktop app, which updates it. */
export const FromAnApp: Story = {
    args: { provider: 'codex' },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await c.findByText('comes with the ChatGPT app, which updates it')
        await expect(c.queryByText('update')).toBeNull()
    },
}

export const NotInstalled: Story = {
    args: { provider: 'hermes' },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await c.findByText('not installed')
        await expect(c.queryByText('terminal')).toBeNull()
    },
}

/** One press updates; the line ends on the new version and a toast says so. */
export const Update: Story = {
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await userEvent.click(await c.findByText('update'))
        await expect((await c.findByText('updating')).closest('button')!.disabled).toBe(true)
        await expect(c.getByText('2.1.290')).not.toBeNull()
        await c.findByText('2.1.316')
        await within(document.body).findByText('claude code is now 2.1.316. New chats use it.')
        await expect(c.queryByText('update')).toBeNull()
    },
}

/** An update that failed says why, and can be tried again. */
export const UpdateFails: Story = {
    args: { provider: 'goose' },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await userEvent.click(await c.findByText('update'))
        await expect((await c.findByRole('alert')).textContent).toContain('permission denied')
        await expect(c.getByText('update')).not.toBeNull()
    },
}

/** `[terminal]` asks for a terminal tab running the provider and closes the dialog. */
export const Terminal: Story = {
    play: async ({ canvasElement, args }) => {
        const c = within(canvasElement)
        const asked: unknown[] = []
        const heard = (e: Event) => asked.push((e as CustomEvent).detail)
        window.addEventListener('bismuth-open-terminal', heard)
        try {
            await userEvent.click(await c.findByText('terminal'))
            await expect(asked).toEqual([{ start: 'claude' }])
            await expect(args.onClose).toHaveBeenCalled()
        } finally {
            window.removeEventListener('bismuth-open-terminal', heard)
        }
    },
}
