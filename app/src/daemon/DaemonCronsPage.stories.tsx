// app/src/daemon/DaemonCronsPage.stories.tsx
// Visual spec for <DaemonCronsPage>, the REAL container over the global fake transport.
// A press really changes the fake daemon; `onOpen` cannot open a file here, so it toasts the path.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { getOwner, onCleanup } from 'solid-js'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import type { DaemonCron } from '../../../core/src/daemonGraph'
import { sampleDaemonSnapshot } from '../ui/_daemonFixtures'
import DaemonCronsPage from './DaemonCronsPage'
import { settings, setSettings } from '../settings'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { ToastHost, toasts, dismissToast, pushToast } from '../ui/ToastHost'

const meta = {
    title: 'Daemon/DaemonCronsPage',
    component: DaemonCronsPage,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DaemonCronsPage>

export default meta
type Story = StoryObj<typeof meta>

/** Whether the last render ran under a reactive owner: unowned, `onCleanup` is a silent no-op and
 *  the settings write would leak into every later story. */
let owned = false

/** The page on a freshly seeded fake daemon, with the toast stack mounted. */
function freshRender(opts: { crons?: DaemonCron[]; enabled?: boolean; width?: string } = {}) {
    return () => {
        owned = getOwner() !== null
        resetFakeDaemon(opts.crons && sampleDaemonSnapshot({ crons: opts.crons }))
        toasts().forEach(t => dismissToast(t.id))
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', opts.enabled ?? true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        return (
            <div style={{ width: opts.width ?? '100%', height: '100vh' }}>
                <DaemonCronsPage onOpen={path => void pushToast(`opens ${path}`)} />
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
            expect(rowNamed(root, 'answer-emails')).toBeTruthy()
            expect(within(root).getByRole('button', { name: 'show 1 disabled' })).toBeTruthy()
        },
        { timeout: 5000 },
    )

export const Default: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        const canvas = within(canvasElement)
        await waitForSeed(canvasElement)
        await expect(rowNamed(canvasElement, 'morning-brief')).toBeTruthy()
        await userEvent.click(rowNamed(canvasElement, 'answer-emails')!)
        await expect(toastTexts()).toContain('opens .daemon/crons/emails.md')
        await userEvent.click(canvas.getByRole('button', { name: 'browse templates' }))
        await expect(toastTexts()).toContain('opens ::templates')
    },
}

/** `run`, `off`, `on` and the menu's delete, each read back from the fake daemon. */
export const RunToggleDelete: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const row = () => rowNamed(canvasElement, 'answer-emails')!
        await waitForSeed(canvasElement)
        await userEvent.click(within(row()).getByRole('button', { name: 'run' }))
        await waitFor(() => expect(within(row()).getByText('running')).toBeInTheDocument())
        await userEvent.click(within(row()).getByRole('button', { name: 'off' }))
        await waitFor(() => expect(canvas.getByRole('button', { name: 'show 2 disabled' })).toBeInTheDocument())
        await userEvent.click(canvas.getByRole('button', { name: 'show 2 disabled' }))
        await userEvent.click(within(row()).getByRole('button', { name: 'on' }))
        await waitFor(() => expect(canvas.queryByRole('button', { name: 'show 2 disabled' })).toBeNull())
        // the disabled ones are still expanded, so vault-review's row is on the page
        fireEvent.contextMenu(rowNamed(canvasElement, 'vault-review')!)
        await userEvent.click(await within(document.body).findByText('Delete'))
        await userEvent.click(within(rowNamed(canvasElement, 'vault-review')!).getByRole('button', { name: 'delete' }))
        await waitFor(() => expect(rowNamed(canvasElement, 'vault-review')).toBeUndefined())
        await expect(canvas.queryByRole('button', { name: /disabled/ })).toBeNull()
    },
}

export const Empty: Story = {
    render: freshRender({ crons: [] }),
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(canvasElement.querySelector('[data-testid="daemon-crons-empty"]')).not.toBeNull(),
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
        await expect(canvasElement.querySelector('[data-testid="daemon-crons"]')).toBeNull()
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
