// Visual spec for <NoteTemplates>: the notes tab on its own, over a fake vault that already holds a
// `Book.md`. Starting the book template makes `Book 2.md`, leaves `Book.md` as it was, and opens it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, Show } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { api } from '../api'
import Text from '../ui/Text'
import { dismissToast, ToastHost, toasts } from '../ui/ToastHost'
import NoteTemplates from './NoteTemplates'
import { installNoteVault } from './_noteVault'

const meta = {
    title: 'Templates/NoteTemplates',
    component: NoteTemplates,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof NoteTemplates>

export default meta
type Story = StoryObj<typeof meta>

/** Pick the book template and start a note from it. */
export const StartANote: Story = {
    render: () => {
        installNoteVault()
        toasts().forEach(t => dismissToast(t.id))
        const [opened, setOpened] = createSignal<string>()
        return (
            <div style={{ height: '100vh', background: 'var(--editor)', display: 'flex', 'flex-direction': 'column' }}>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <NoteTemplates onOpen={setOpened} />
                </div>
                <Show when={opened()}>
                    <Text as="div" size="ui" tone="muted" data-testid="opened">
                        opened {opened()}
                    </Text>
                </Show>
                <ToastHost />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole('button', { name: 'book' }))
        await userEvent.click(canvas.getByRole('button', { name: 'start a note' }))
        await waitFor(() => expect(canvas.getByTestId('opened')).toHaveTextContent('opened Book 2.md'))
        await expect(await api.read('Book.md')).toBe('my own book notes\n')
        await expect(await api.read('Book 2.md')).toContain('## Why')
    },
}
