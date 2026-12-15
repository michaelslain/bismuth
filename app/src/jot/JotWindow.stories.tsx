// Visual spec for <JotWindow>, the page inside the menu bar's window, on the app's real api: the
// play files a thought and reads it back from the note.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { api, setTransport } from '../api'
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
        await expect(await api.read('Inbox.md')).toBe('- call the bank\n- ask Sam about the lease\n')
    },
}
