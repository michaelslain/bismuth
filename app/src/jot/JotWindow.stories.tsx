// Visual spec for <JotWindow>, the page inside the menu bar's window, on the app's real api: each
// play files a thought and reads it back from where it went.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup } from 'solid-js'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { api, setTransport } from '../api'
import { setSettings } from '../settings'
import { sampleDaemonSnapshot } from '../ui/_daemonFixtures'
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
        const saved = await within(canvasElement).findByRole('status', { name: 'saved to Inbox' })
        await waitFor(() => expect(saved).toHaveTextContent('ask Sam about the lease'))
        // Its moment over, the panel is back for the next jot.
        await within(canvasElement).findByLabelText('Jot a thought', {}, { timeout: 6000 })
        await expect(await api.read('Inbox.md')).toMatch(
            /^- call the bank\n- \d{4}-\d{2}-\d{2} \d{2}:\d{2} ask Sam about the lease\n$/,
        )
    },
}

/** Typing on while a slow save runs: the words filed leave the field, so the next Enter files only the
 *  new ones. */
export const TypingOnWhileItSaves: Story = {
    render: () => {
        const t = fakeTransport({ files: { 'Inbox.md': '- call the bank\n' } })
        setTransport({
            ...t,
            postJson: async (path: string, body: unknown, ...rest: unknown[]) => {
                if (path === '/jot') await new Promise(done => setTimeout(done, 400))
                return (t.postJson as (...a: unknown[]) => Promise<unknown>)(path, body, ...rest)
            },
        } as typeof t)
        return <JotWindow />
    },
    play: async ({ canvasElement }) => {
        const field = within(canvasElement).getByLabelText('Jot a thought')
        await userEvent.type(field, 'buy milk{Enter} call Sam')
        await waitFor(() => expect(field).toHaveValue('call Sam'))
        await userEvent.type(field, '{Enter}')
        await within(canvasElement).findByRole('status', { name: 'saved to Inbox' })
        const note = await api.read('Inbox.md')
        await expect(note.match(/buy milk/g)).toHaveLength(1)
        await expect(note).toMatch(/ call Sam\n$/)
    },
}

/** Typing on once the jot is filed, while the note is read back: the field stays, with its words. */
export const TypingOnOnceItIsFiled: Story = {
    render: () => {
        const t = fakeTransport({ files: { 'Inbox.md': '- call the bank\n' } })
        setTransport({
            ...t,
            getText: async (path: string, ...rest: unknown[]) => {
                await new Promise(done => setTimeout(done, 300))
                return (t.getText as (...a: unknown[]) => Promise<string>)(path, ...rest)
            },
        } as typeof t)
        return <JotWindow />
    },
    play: async ({ canvasElement }) => {
        const field = within(canvasElement).getByLabelText('Jot a thought')
        await userEvent.type(field, 'buy milk{Enter}')
        await waitFor(() => expect(field).toHaveValue(''))
        await userEvent.type(field, 'call Sam')
        await new Promise(done => setTimeout(done, 700))
        await expect(within(canvasElement).getByLabelText('Jot a thought')).toHaveValue('call Sam')
        await expect(within(canvasElement).queryByRole('status', { name: 'saved to Inbox' })).toBeNull()
    },
}

/** `jot.separateNotes`: the jot is a new note in the jot folder, and the folder shows it. */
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
        const saved = await within(canvasElement).findByRole('status', { name: 'saved to Jots' })
        await expect(saved).toHaveTextContent('ask Sam about the lease')
        await expect(await api.read('Jots/ask Sam about the lease.md')).toMatch(
            /^---\ncreated: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}\n---\n\nask Sam about the lease\n$/,
        )
        await expect(await api.read('Inbox.md')).toBe('- call the bank\n')
    },
}

const snapshot = (running: boolean) =>
    sampleDaemonSnapshot({
        crons: [
            {
                name: 'answer-emails',
                file: 'answer-emails',
                schedule: '0 * * * *',
                on: 'schedule',
                watch: null,
                enabled: true,
                lastFired: null,
                running,
                startedAt: null,
            },
        ],
    })

/** The panel opens on what the daemon is doing now, not on what it did the last time. */
export const CrystalShowsNow: Story = {
    render: () => {
        setSettings('daemon', 'enabled', true)
        onCleanup(() => setSettings('daemon', 'enabled', false))
        setTransport(fakeTransport({ daemonSnapshot: snapshot(false), daemonPages: [] }))
        return <JotWindow />
    },
    play: async ({ canvasElement }) => {
        const crystal = await within(canvasElement).findByRole('img', { name: 'daemon: ready' })
        setTransport(fakeTransport({ daemonSnapshot: snapshot(true), daemonPages: [] }))
        fireEvent(window, new Event('focus'))
        // Well inside the time a change is held back for (MOOD_SETTLE_MS).
        await waitFor(() => expect(crystal).toHaveAttribute('data-mood', 'busy'), { timeout: 1200 })
    },
}

/** The panel is a window of its own, so it shows the fixes of a misspelled word itself. */
export const Spelling: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Inbox.md': '' } }))
        return <JotWindow />
    },
    play: async ({ canvasElement }) => {
        const field = within(canvasElement).getByLabelText<HTMLInputElement>('Jot a thought')
        await userEvent.type(field, 'diferent thought')
        await waitFor(() => expect(field.style.backgroundImage).toContain('spelling'), { timeout: 20000 })
        const box = field.getBoundingClientRect()
        const cs = getComputedStyle(field)
        fireEvent.contextMenu(field, {
            clientX: box.left + parseFloat(cs.paddingLeft) + 20,
            clientY: box.top + parseFloat(cs.paddingTop) + parseFloat(cs.lineHeight) / 2,
        })
        const fix = await within(document.body).findByText('→ different')
        // the menu shows once it is placed
        await waitFor(() => expect(fix).toBeVisible())
    },
}
