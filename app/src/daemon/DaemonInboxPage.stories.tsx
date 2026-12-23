// app/src/daemon/DaemonInboxPage.stories.tsx
// Visual spec for <DaemonInboxPage>, the REAL container over the global fake transport posed with one page per
// status, each its own row.
// A press really changes the fake daemon; `onOpen` cannot open a file here, so it toasts the path.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { getOwner, onCleanup } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import type { DaemonPage } from '../../../core/src/daemonPages'
import { sampleDaemonPages } from '../ui/_daemonFixtures'
import DaemonInboxPage from './DaemonInboxPage'
import { settings, setSettings } from '../settings'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { ToastHost, toasts, dismissToast, pushToast } from '../ui/ToastHost'

const meta = {
    title: 'Daemon/DaemonInboxPage',
    component: DaemonInboxPage,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DaemonInboxPage>

export default meta
type Story = StoryObj<typeof meta>

/** Whether the last render ran under a reactive owner: unowned, `onCleanup` is a silent no-op and
 *  the settings write would leak into every later story. */
let owned = false

/** The page on a freshly seeded fake daemon, with the toast stack mounted. */
function freshRender(opts: { pages?: DaemonPage[]; enabled?: boolean; width?: string } = {}) {
    return () => {
        owned = getOwner() !== null
        resetFakeDaemon(undefined, { pages: opts.pages ?? sampleDaemonPages() })
        toasts().forEach(t => dismissToast(t.id))
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', opts.enabled ?? true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        return (
            <div style={{ width: opts.width ?? '100%', height: '100vh' }}>
                <DaemonInboxPage onOpen={path => void pushToast(`opens ${path}`)} />
                <ToastHost />
            </div>
        )
    }
}

const toastTexts = () => toasts().map(t => t.message)
const inboxRows = (root: HTMLElement) =>
    root.querySelectorAll<HTMLElement>('[data-testid="inbox-row"]')

export const Default: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        const canvas = within(canvasElement)
        await waitFor(() => expect(inboxRows(canvasElement).length).toBe(5), { timeout: 5000 })
        await expect(canvas.getByText('2 need you')).toBeInTheDocument()
        await userEvent.click(canvas.getByRole('button', { name: /^3 reply drafts ready/ }))
        await expect(toastTexts()).toContain('opens .daemon/pages/reply-drafts.md')
    },
}

/** `archive` takes the page out of the fake daemon's inbox, and the bar's count follows. */
export const Archive: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(inboxRows(canvasElement).length).toBe(5), { timeout: 5000 })
        const row = [...inboxRows(canvasElement)].find(r => within(r).queryByText('3 reply drafts ready'))!
        // the button takes pointer events once the row has hover or focus
        const archive = within(row).getByRole('button', { name: 'archive' })
        archive.focus()
        await userEvent.click(archive)
        await waitFor(() => expect(inboxRows(canvasElement).length).toBe(4))
        await expect(canvas.queryByText('3 reply drafts ready')).toBeNull()
        await expect(canvas.getByText('1 needs you')).toBeInTheDocument()
    },
}

export const Empty: Story = {
    render: freshRender({ pages: [] }),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvas.getByText('nothing needs you')).toBeInTheDocument(), { timeout: 5000 })
        await waitFor(() => expect(inboxRows(canvasElement).length).toBe(0))
        await expect(canvas.queryByText(/^\d+ needs? you$/)).toBeNull()
    },
}

export const Off: Story = {
    render: freshRender({ enabled: false }),
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        await expect(
            within(canvasElement).getByText('set daemon.enabled: true in .settings to wake it'),
        ).toBeInTheDocument()
        await expect(canvasElement.querySelector('[data-testid="daemon-inbox"]')).toBeNull()
    },
}

export const Narrow: Story = {
    render: freshRender({ width: '380px' }),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(inboxRows(canvasElement).length).toBe(5), { timeout: 5000 })
        const page = canvasElement.querySelector<HTMLElement>('[data-testid="daemon-list-page"]')!
        await expect(page.getBoundingClientRect().width).toBeLessThanOrEqual(380)
        await expect(page.scrollWidth).toBeLessThanOrEqual(page.clientWidth)
    },
}
