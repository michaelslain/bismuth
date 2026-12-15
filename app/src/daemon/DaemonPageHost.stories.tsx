// app/src/daemon/DaemonPageHost.stories.tsx
// Visual spec for <DaemonPageHost> — the daemon page's real container: polls GET /daemon/snapshot
// + GET /daemon/logs against the global fakeTransport (app/.storybook/preview.ts), reads the
// shared inbox store, and derives the hub's mood/status before handing everything to the
// presentational <DaemonPage> (whose own layout stories live in DaemonPage.stories.tsx — that
// file's own `Host` story already renders this same container for its layout assertions; these
// stories instead prove HOST's OWN job: the poll actually lands data into the overview column,
// and `daemon.enabled: false` skips it entirely — never wiring or fetch, not layout).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { getOwner, onCleanup, type JSX } from 'solid-js'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import DaemonPageHost from './DaemonPageHost'
import { settings, setSettings } from '../settings'
import { refreshDaemonPages } from './daemonInboxApi'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { sampleDaemonSnapshot } from '../ui/_daemonFixtures'
import { ToastHost, toasts, dismissToast } from '../ui/ToastHost'

const meta = {
    title: 'Daemon/DaemonPageHost',
    component: DaemonPageHost,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DaemonPageHost>

export default meta
type Story = StoryObj<typeof meta>

const noNames = () => []
const noop = () => {}

function Frame(props: { children: JSX.Element }) {
    return (
        <div style={{ width: '100%', height: '100vh', 'max-width': '100%' }}>
            {props.children}
        </div>
    )
}

/** Whether the story's render ran under a reactive owner — `onCleanup` (which restores
 *  `settings.daemon.enabled` afterwards) is a silent no-op unowned, so play() fails loudly
 *  instead of leaking the write into every later story (same trap DaemonPage.stories.tsx's own
 *  `Host` story documents). */
let owned = false

/** `daemon.enabled: true` — the container's poll effect fires on mount, lands the fake
 *  `/daemon/snapshot` + `/daemon/logs` data, and hands it down: the overview column showing
 *  `morning-brief` proves /daemon/snapshot's data reached the crons section THROUGH this
 *  container, not just that DaemonCrons itself can render it. */
export const Awake: Story = {
    render: () => {
        owned = getOwner() !== null
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        void refreshDaemonPages()
        return (
            <Frame>
                <DaemonPageHost
                    onOpen={noop}
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        await expect(owned).toBe(true)
        const overview = () =>
            canvasElement.querySelector<HTMLElement>(
                '[data-testid="daemon-page-overview"]',
            )!
        // Every section shows at once now, so "morning-brief" (the cron name) can legitimately
        // appear more than once — in the crons row AND in the log's own entries for it. Any
        // match proves the data landed through this container.
        await waitFor(
            () =>
                expect(
                    within(overview()).getAllByText('morning-brief').length,
                ).toBeGreaterThan(0),
            { timeout: 5000 },
        )
        await expect(
            canvasElement.querySelector('[data-testid="daemon-face"]'),
        ).not.toBeNull()
        await expect(
            canvasElement.querySelector('[data-testid="daemon-chat-composer"]'),
        ).not.toBeNull()
    },
}

/** `daemon.enabled: false` — the poll effect never fires at all (it's gated on `enabled()`
 *  before touching the network), and the page renders its asleep/off face with no chat and no
 *  overview column — proving the container withholds the fetch, not just that DaemonPage can
 *  render an empty snapshot. */
export const Off: Story = {
    render: () => {
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', false)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        return (
            <Frame>
                <DaemonPageHost
                    onOpen={noop}
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        await expect(
            canvasElement.querySelector('[data-testid="daemon-chat-composer"]'),
        ).toBeNull()
        // The overview column never mounts at all while off (DaemonPage's own `enabled` branch),
        // which is also proof no snapshot fetch ever landed data to render one from.
        await expect(
            canvasElement.querySelector('[data-testid="daemon-page-overview"]'),
        ).toBeNull()
    },
}

/** Renders the awake host — shared by the open/close stories. */
function awakeRender() {
    const previous = settings.daemon.enabled
    setSettings('daemon', 'enabled', true)
    onCleanup(() => setSettings('daemon', 'enabled', previous))
    void refreshDaemonPages()
    return (
        <Frame>
            <DaemonPageHost
                onOpen={noop}
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </Frame>
    )
}

const composerInput = (root: HTMLElement) =>
    root
        .querySelector<HTMLElement>('[data-testid="daemon-page-hub"]')
        ?.querySelector<HTMLElement>('[contenteditable="true"]') ?? null

/** Open a section and close it again: the half-typed composer draft must survive. NOTE: this story
 *  cannot arm the chat (synthetic events are untrusted; `retainChatSessions` throws in Storybook),
 *  so the draft is the composer's LOCAL draft, which survives only because the hub stays mounted (hidden) while a section is open. */
export const OpenAndClose: Story = {
    render: awakeRender,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => expect(composerInput(canvasElement)).not.toBeNull(),
            {
                timeout: 5000,
            },
        )
        const overviewText = () =>
            canvasElement.querySelector<HTMLElement>(
                '[data-testid="daemon-page-overview"]',
            )?.innerText ?? ''
        await waitFor(() => expect(overviewText()).toContain('morning-brief'), {
            timeout: 5000,
        })
        // let the overview's ResizeObserver settle its row limits before the baseline
        await new Promise(r => setTimeout(r, 300))
        const before = overviewText()
        const input = composerInput(canvasElement)!
        await userEvent.type(input, 'half a thought')
        await expect(input.textContent, 'typed into the composer').toContain(
            'half a thought',
        )
        await userEvent.click(await canvas.findByLabelText('open crons'))
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-testid="daemon-takeover"]'),
            ).not.toBeNull(),
        )
        // Visible behind the growing box until the grow ends, then hidden (still mounted).
        await waitFor(() =>
            expect(
                canvasElement
                    .querySelector<HTMLElement>('[data-testid="daemon-page-hub"]')!
                    .getClientRects().length,
                'hub stays mounted but not rendered while opened',
            ).toBe(0),
        )
        await userEvent.click(
            canvasElement.querySelector<HTMLElement>(
                '[data-testid="daemon-takeover-close"]',
            )!,
        )
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-testid="daemon-takeover"]'),
            ).toBeNull(),
        )
        // the overview was measured at 0 height while hidden — its ResizeObserver must re-fit on
        // return, so the rows (and any `+N more` lines) read exactly as before
        await waitFor(() => expect(overviewText()).toBe(before), {
            timeout: 3000,
        })
        const back = composerInput(canvasElement)!
        await expect(back.textContent, 'draft after close').toContain(
            'half a thought',
        )
    },
}

/** The dismiss key on `document` closes an opened section. */
export const EscCloses: Story = {
    render: awakeRender,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByLabelText('open crons'))
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-testid="daemon-takeover"]'),
            ).not.toBeNull(),
        )
        await fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-testid="daemon-takeover"]'),
            ).toBeNull(),
        )
    },
}

/** The awake host on a fresh fake daemon (crons and runs back at their seed), with the toast stack
 *  mounted so the story shows what the user would see. `crons: []` poses a daemon with none. */
function freshRender(opts: { noCrons?: boolean; width?: string } = {}) {
    return () => {
        resetFakeDaemon(
            opts.noCrons ? sampleDaemonSnapshot({ crons: [] }) : undefined,
        )
        toasts().forEach(t => dismissToast(t.id))
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        void refreshDaemonPages()
        return (
            <div style={{ width: opts.width ?? '100%', height: '100vh' }}>
                <DaemonPageHost
                    onOpen={noop}
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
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

/** A run's changes in the opened log: put back, redo, and the toast's undo (a redo) all go through
 *  the real host, store and fake routes; the box's own log then shows the same state. */
export const PutBackAndRedo: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByLabelText('open log'))
        const takeover = () =>
            canvasElement.querySelector<HTMLElement>('[data-testid="daemon-takeover"]')!
        await waitFor(() => expect(byText(takeover(), '[data-testid="daemon-log-row"]', '4 files')).toBeTruthy(), { timeout: 5000 })
        await userEvent.click(lineOf(byText(takeover(), '[data-testid="daemon-log-row"]', '4 files')!))
        const block = () => takeover().querySelector<HTMLElement>('[data-testid="run-changes"]')!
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
        // the box's log reads the same state
        await userEvent.click(
            canvasElement.querySelector<HTMLElement>('[data-testid="daemon-takeover-close"]')!,
        )
        await waitFor(() => expect(canvasElement.querySelector('[data-testid="daemon-takeover"]')).toBeNull())
        const overview = () => canvasElement.querySelector<HTMLElement>('[data-testid="daemon-page-overview"]')!
        await waitFor(() => expect(byText(overview(), '[data-testid="daemon-log-row"]', '4 files')).toBeTruthy())
        await userEvent.click(lineOf(byText(overview(), '[data-testid="daemon-log-row"]', '4 files')!))
        await waitFor(() =>
            expect(overview().querySelector('[data-testid="run-changes"]')?.textContent).toContain('changes put back'),
        )
    },
}

/** A run with files the put back leaves alone: the toast counts them and the block names them. */
export const PutBackLeavesFiles: Story = {
    render: freshRender(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByLabelText('open log'))
        const takeover = () =>
            canvasElement.querySelector<HTMLElement>('[data-testid="daemon-takeover"]')!
        const rowsWith = () =>
            [...takeover().querySelectorAll<HTMLElement>('[data-testid="daemon-log-row"]')].filter(e =>
                (e.textContent ?? '').includes('morning-brief') && (e.textContent ?? '').includes('4 files'),
            )
        await waitFor(() => expect(rowsWith().length).toBe(1), { timeout: 5000 })
        await userEvent.click(lineOf(rowsWith()[0]))
        const block = () => takeover().querySelector<HTMLElement>('[data-testid="run-changes"]')!
        await waitFor(() => expect(block()).not.toBeNull(), { timeout: 5000 })
        await userEvent.click(press(block(), /put back/))
        await waitFor(() => expect(block().textContent).toContain('changes put back'))
        await expect(toastTexts()).toContain('put back 2 of 4 files')
        await expect(block().textContent).toContain('left as it is // you edited the same lines since')
    },
}
