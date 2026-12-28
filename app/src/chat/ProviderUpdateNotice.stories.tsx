// Visual spec for <ProviderUpdateNotice>: the controls row's word for an outdated ai tool. The tools come
// from the preview's fakeTransport (ui/_fakeProviders.ts): claude is behind, opencode is not. The word in
// a whole chat is App/ChatView's OutdatedTool.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
import ProviderUpdateNotice from './ProviderUpdateNotice'
import { outdatedProvider, resetProviderNotice } from './providerNotice'
import { resetFakeProviders } from '../ui/_fakeProviders'
import { api } from '../api'

const meta = {
    title: 'Chat/ProviderUpdateNotice',
    component: ProviderUpdateNotice,
    beforeEach: () => {
        resetFakeProviders()
        resetProviderNotice()
    },
    args: { provider: 'claude', onOpen: fn() },
} satisfies Meta<typeof ProviderUpdateNotice>

export default meta
type Story = StoryObj<typeof meta>

/** Behind: the word, both versions on hover, and a click that asks for the model dialog. */
export const Outdated: Story = {
    play: async ({ canvasElement, args }) => {
        const word = await within(canvasElement).findByText('update claude code')
        await expect(word.title).toBe('Claude Code is outdated: 2.1.290 → 2.1.316')
        await userEvent.click(word)
        await expect(args.onOpen).toHaveBeenCalled()
    },
}

/** Up to date: nothing is drawn. */
export const UpToDate: Story = {
    args: { provider: 'opencode' },
    play: async ({ canvasElement }) => {
        await waitFor(async () => expect((await api.provider('opencode', true)).newer).toBe(false))
        await expect(outdatedProvider('opencode')).toBeNull()
        await expect(within(canvasElement).queryByTestId('chat-update-notice')).toBeNull()
    },
}
