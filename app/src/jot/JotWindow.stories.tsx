// Visual spec for <JotWindow>, the page inside the menu bar's window, on the app's real api: each
// play files a thought and reads it back from where it went.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { api, setTransport } from '../api'
import { setSettings } from '../settings'
import { fakeTransport } from '../ui/_fakeTransport'
import JotWindow from './JotWindow'

const meta = {
    title: 'Jot/JotWindow',
    component: JotWindow,
} satisfies Meta<typeof JotWindow>

export default meta
type Story = StoryObj<typeof meta>

export const FilesIntoTheNote: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Inbox.md': '- call the bank\n' } }))
        return <JotWindow />
    },
    play: async ({ canvasElement }) => {
        const field = within(canvasElement).getByLabelText('Jot a thought')
        await userEvent.type(field, 'ask Sam about the lease{Enter}')
        await waitFor(() => expect(field).toHaveAttribute('placeholder', 'filed in Inbox'))
        await expect(await api.read('Inbox.md')).toMatch(
            /^- call the bank\n- \d{4}-\d{2}-\d{2} \d{2}:\d{2} ask Sam about the lease\n$/,
        )
    },
}

/** `jot.separateNotes`: the jot is a new note in the jot folder, and the field names the folder. */
export const FilesItsOwnNote: Story = {
    render: () => {
        setSettings('jot', 'separateNotes', true)
        onCleanup(() => setSettings('jot', 'separateNotes', false))
        setTransport(fakeTransport({ files: { 'Inbox.md': '- call the bank\n' } }))
        return <JotWindow />
    },
    play: async ({ canvasElement }) => {
        const field = within(canvasElement).getByLabelText('Jot a thought')
        await userEvent.type(field, 'ask Sam about the lease{Enter}')
        await waitFor(() => expect(field).toHaveAttribute('placeholder', 'filed in Jots'))
        await expect(await api.read('Jots/ask Sam about the lease.md')).toMatch(
            /^---\ncreated: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}\n---\n\nask Sam about the lease\n$/,
        )
        await expect(await api.read('Inbox.md')).toBe('- call the bank\n')
    },
}
