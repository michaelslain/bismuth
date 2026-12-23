// app/src/daemon/DaemonLogPage.stories.tsx
// Visual spec for <DaemonLogPage>, the REAL container over the global fake transport.
// A press really changes the fake daemon; `onOpen` cannot open a file here, so it toasts the path.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { getOwner, onCleanup } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import DaemonLogPage from './DaemonLogPage'
import { settings, setSettings } from '../settings'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { ToastHost, toasts, dismissToast, pushToast } from '../ui/ToastHost'

const meta = {
    title: 'Daemon/DaemonLogPage',
    component: DaemonLogPage,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DaemonLogPage>

export default meta
type Story = StoryObj<typeof meta>

/** Whether the last render ran under a reactive owner: unowned, `onCleanup` is a silent no-op and
 *  the settings write would leak into every later story. */
let owned = false

/** The page on a freshly seeded fake daemon, with the toast stack mounted. */
function freshRender(opts: { logs?: ActivityEvent[]; failReads?: boolean; enabled?: boolean; width?: string } = {}) {
    return () => {
        owned = getOwner() !== null
        resetFakeDaemon(undefined, { logs: opts.logs, failReads: opts.failReads })
        toasts().forEach(t => dismissToast(t.id))
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', opts.enabled ?? true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        return (
            <div style={{ width: opts.width ?? '100%', height: '100vh' }}>
                <DaemonLogPage onOpen={path => void pushToast(`opens ${path}`)} />
                <ToastHost />
            </div>
        )
    }
}

const toastTexts = () => toasts().map(t => t.message)
const pressToastUndo = () => toasts().at(-1)!.action!.onClick()
const byText = (root: HTMLElement, sel: string, text: string) =>
    [...root.querySelectorAll<HTMLElement>(sel)].find(e =>
        (e.textContent ?? '').includes(text),
    )
/** Opens a log row: the press lands on its line button, not the row. */
const lineOf = (row: HTMLElement) =>
    row.querySelector<HTMLElement>('button[aria-expanded]')!
const press = (root: HTMLElement, name: RegExp) =>
    within(root).getByRole('button', { name })

const logRows = (root: HTMLElement) => [
    ...root.querySelectorAll<HTMLElement>('[data-testid="daemon-log-row"]'),
]
const waitForSeed = (root: HTMLElement) =>
    waitFor(() => expect(logRows(root).length).toBe(12), { timeout: 5000 })

export const Default: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        await waitForSeed(canvasElement)
        const row = byText(canvasElement, '[data-testid="daemon-log-row"]', 'web-search')!
        await userEvent.click(lineOf(row))
        await userEvent.click(press(row, /^open$/))
        await expect(toastTexts().some(t => t.startsWith('opens .daemon/logs/activity-'))).toBe(true)
    },
}

/** `delete` takes the entry out of the fake daemon's log, and the toast's undo writes it back. */
export const DeleteAndUndo: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        await waitForSeed(canvasElement)
        const row = byText(canvasElement, '[data-testid="daemon-log-row"]', 'backup-watcher')!
        await userEvent.click(lineOf(row))
        await userEvent.click(press(row, /^delete$/))
        await waitFor(() => expect(logRows(canvasElement).length).toBe(11))
        await expect(toastTexts()).toContain('deleted log entry: backup-watcher')
        pressToastUndo()
        await waitFor(() => expect(logRows(canvasElement).length).toBe(12))
    },
}

/** A run's changes on the page: put back, redo, and the toast's undo (a redo) all go through the
 *  real container, store and fake routes. */
export const PutBackAndRedo: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        await waitForSeed(canvasElement)
        const row = () => byText(canvasElement, '[data-testid="daemon-log-row"]', '4 files')!
        await userEvent.click(lineOf(row()))
        const block = () => canvasElement.querySelector<HTMLElement>('[data-testid="run-changes"]')!
        await waitFor(() => expect(block()).not.toBeNull(), { timeout: 5000 })
        await expect(block().textContent).toContain('4 files changed')
        await userEvent.click(press(block(), /put back/))
        await waitFor(() => expect(block().textContent).toContain('changes put back'))
        await expect(toastTexts()).toContain('put back 4 files')
        // the toast's undo is a redo
        pressToastUndo()
        await waitFor(() => expect(block().textContent).toContain('4 files changed'))
        await expect(block().textContent).not.toContain('changes put back')
        await userEvent.click(press(block(), /put back/))
        await waitFor(() => expect(block().textContent).toContain('changes put back'))
        await userEvent.click(press(block(), /redo/))
        await waitFor(() => expect(block().textContent).not.toContain('changes put back'))
        await expect(toastTexts()).toContain('brought back 4 files')
        await userEvent.click(press(block(), /put back/))
        await waitFor(() => expect(block().textContent).toContain('changes put back'))
    },
}

/** A run with files the put back leaves alone: the toast counts them and the block names them. */
export const PutBackLeavesFiles: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        await waitForSeed(canvasElement)
        const rowsWith = () =>
            logRows(canvasElement).filter(e =>
                (e.textContent ?? '').includes('morning-brief') && (e.textContent ?? '').includes('4 files'),
            )
        await expect(rowsWith().length).toBe(1)
        await userEvent.click(lineOf(rowsWith()[0]))
        const block = () => canvasElement.querySelector<HTMLElement>('[data-testid="run-changes"]')!
        await waitFor(() => expect(block()).not.toBeNull(), { timeout: 5000 })
        await userEvent.click(press(block(), /put back/))
        await waitFor(() => expect(block().textContent).toContain('changes put back'))
        await expect(toastTexts()).toContain('put back 2 of 4 files')
        await expect(block().textContent).toContain('left as it is // you edited the same lines since')
    },
}

export const Empty: Story = {
    render: freshRender({ logs: [] }),
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(within(canvasElement).getByText('nothing logged yet')).toBeInTheDocument(),
            { timeout: 5000 },
        )
    },
}

/** The log cannot be read when the page opens: it says so, and the list lands once a poll gets through. */
export const FirstReadFails: Story = {
    render: freshRender({ failReads: true }),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() =>
            expect(canvas.getByText("couldn't read the daemon, trying again")).toBeInTheDocument(),
        )
        resetFakeDaemon()
        await waitFor(() => expect(logRows(canvasElement).length).toBe(12), { timeout: 8000 })
        await expect(canvas.queryByText(/couldn't read/)).toBeNull()
    },
}

export const Off: Story = {
    render: freshRender({ enabled: false }),
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        await expect(
            within(canvasElement).getByText('set daemon.enabled: true in .settings to wake it'),
        ).toBeInTheDocument()
        await expect(canvasElement.querySelector('[data-testid="daemon-log"]')).toBeNull()
    },
}

export const Narrow: Story = {
    render: freshRender({ width: '380px' }),
    play: async ({ canvasElement }) => {
        await waitForSeed(canvasElement)
        const page = canvasElement.querySelector<HTMLElement>('[data-testid="daemon-list-page"]')!
        await expect(page.getBoundingClientRect().width).toBeLessThanOrEqual(380)
        await expect(page.scrollWidth).toBeLessThanOrEqual(page.clientWidth)
    },
}
