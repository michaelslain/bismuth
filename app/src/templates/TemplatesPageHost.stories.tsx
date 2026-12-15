// Visual spec for <TemplatesPageHost>: the whole templates page as the app opens it, over a fake
// vault whose notes and crons really change.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onCleanup, Show } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { api } from '../api'
import { setSettings, settings } from '../settings'
import { sampleDaemonSnapshot } from '../ui/_daemonFixtures'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { dismissToast, ToastHost, toasts } from '../ui/ToastHost'
import Text from '../ui/Text'
import { setTemplatesTab } from './templatesTab'
import TemplatesPageHost from './TemplatesPageHost'
import { installNoteVault } from './_noteVault'

const meta = {
    title: 'Templates/TemplatesPageHost',
    component: TemplatesPageHost,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof TemplatesPageHost>

export default meta
type Story = StoryObj<typeof meta>

const Frame = (props: { children: unknown }) => (
    <div style={{ height: '100vh', background: 'var(--editor)', display: 'flex', 'flex-direction': 'column' }}>
        {props.children as never}
    </div>
)

/** Opened from `+` > `New note from a template`: pick a note template and start it. The vault already
 *  has a `Book.md`, so the book template makes `Book 2.md` and opens it. */
export const Notes: Story = {
    render: () => {
        installNoteVault()
        setTemplatesTab('notes')
        toasts().forEach(t => dismissToast(t.id))
        const [opened, setOpened] = createSignal<string>()
        return (
            <Frame>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <TemplatesPageHost onOpen={setOpened} />
                </div>
                <Show when={opened()}>
                    <Text as="div" size="ui" tone="muted" data-testid="opened">
                        opened {opened()}
                    </Text>
                </Show>
                <ToastHost />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole('button', { name: 'book' }))
        await userEvent.click(canvas.getByRole('button', { name: 'start a note' }))
        await waitFor(() => expect(canvas.getByTestId('opened')).toHaveTextContent('opened Book 2.md'))
        await expect(await api.read('Book.md')).toBe('my own book notes\n')
        await expect(await api.read('Book 2.md')).toContain('tags:')
    },
}

/** The crons tab: pick a template and add it. */
export const Crons: Story = {
    render: () => {
        resetFakeDaemon(sampleDaemonSnapshot({ crons: [] }))
        toasts().forEach(t => dismissToast(t.id))
        setTemplatesTab('crons')
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        return (
            <Frame>
                <TemplatesPageHost />
                <ToastHost />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole('button', { name: 'exam prep' }))
        await expect(canvas.getByRole('button', { name: 'add' })).toBeInTheDocument()
    },
}
