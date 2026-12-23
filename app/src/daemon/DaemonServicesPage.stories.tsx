// app/src/daemon/DaemonServicesPage.stories.tsx
// Visual spec for <DaemonServicesPage>, the REAL container over the global fake transport.
// A press really changes the fake daemon; `onOpen` cannot open a file here, so it toasts the path.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { getOwner, onCleanup } from 'solid-js'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import type { DaemonProcess } from '../../../core/src/daemonGraph'
import { sampleDaemonSnapshot } from '../ui/_daemonFixtures'
import DaemonServicesPage from './DaemonServicesPage'
import { settings, setSettings } from '../settings'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { ToastHost, toasts, dismissToast, pushToast } from '../ui/ToastHost'

const meta = {
    title: 'Daemon/DaemonServicesPage',
    component: DaemonServicesPage,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DaemonServicesPage>

export default meta
type Story = StoryObj<typeof meta>

/** Whether the last render ran under a reactive owner: unowned, `onCleanup` is a silent no-op and
 *  the settings write would leak into every later story. */
let owned = false

/** The page on a freshly seeded fake daemon, with the toast stack mounted. */
function freshRender(opts: { processes?: DaemonProcess[]; enabled?: boolean; width?: string } = {}) {
    return () => {
        owned = getOwner() !== null
        resetFakeDaemon(
            opts.processes && sampleDaemonSnapshot({ processes: opts.processes }),
        )
        toasts().forEach(t => dismissToast(t.id))
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', opts.enabled ?? true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        return (
            <div style={{ width: opts.width ?? '100%', height: '100vh' }}>
                <DaemonServicesPage onOpen={path => void pushToast(`opens ${path}`)} />
                <ToastHost />
            </div>
        )
    }
}

const toastTexts = () => toasts().map(t => t.message)
const rowNamed = (root: HTMLElement, name: string) =>
    [...root.querySelectorAll<HTMLElement>('[data-testid="daemon-row"]')].find(r =>
        within(r).queryByText(name),
    )
const waitForSeed = (root: HTMLElement) =>
    waitFor(
        () => {
            expect(within(rowNamed(root, 'web-search')!).getByRole('button', { name: 'off' })).toBeTruthy()
            expect(within(rowNamed(root, 'backup-watcher')!).getByRole('button', { name: 'on' })).toBeTruthy()
        },
        { timeout: 5000 },
    )

export const Default: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        await waitForSeed(canvasElement)
        await userEvent.click(rowNamed(canvasElement, 'web-search')!)
        await expect(toastTexts()).toContain('opens .daemon/processes/web-search.md')
    },
}

/** `off`, `on` and the menu's delete, each read back from the fake daemon. */
export const ToggleDelete: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        const row = () => rowNamed(canvasElement, 'web-search')!
        await waitForSeed(canvasElement)
        await userEvent.click(within(row()).getByRole('button', { name: 'off' }))
        await waitFor(() => expect(within(row()).getByRole('button', { name: 'on' })).toBeInTheDocument())
        await userEvent.click(within(row()).getByRole('button', { name: 'on' }))
        await waitFor(() => expect(within(row()).getByRole('button', { name: 'off' })).toBeInTheDocument())
        fireEvent.contextMenu(row())
        await userEvent.click(await within(document.body).findByText('Delete'))
        await userEvent.click(within(row()).getByRole('button', { name: 'delete' }))
        await waitFor(() => expect(row()).toBeUndefined())
        await expect(rowNamed(canvasElement, 'backup-watcher')).toBeTruthy()
    },
}

export const Empty: Story = {
    render: freshRender({ processes: [] }),
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(canvasElement.querySelector('[data-testid="daemon-processes-empty"]')).not.toBeNull(),
            { timeout: 5000 },
        )
    },
}

export const Off: Story = {
    render: freshRender({ enabled: false }),
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        await expect(
            within(canvasElement).getByText('set daemon.enabled: true in .settings to wake it'),
        ).toBeInTheDocument()
        await expect(canvasElement.querySelector('[data-testid="daemon-processes"]')).toBeNull()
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
