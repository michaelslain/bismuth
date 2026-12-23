// Visual spec for <PaneContent> — the router that turns one pane's content id (a note path or a
// `::sentinel`, see tabIds.ts) into the right view. It is a ROUTER, not a leaf component: the
// job worth verifying here is "does this content id reach the branch it should", not the full
// behaviour of whatever it routes to (FileView/BaseView/SheetView/DrawingPage/PreviewView/
// ExportView all have their own, more thorough stories). So this file is one smoke
// story PER BRANCH the `<Switch>` in PaneContent.tsx actually has, each asserting the one thing
// that branch is responsible for getting right — far more valuable than a single story that
// only proves the default (note) case mounts.
//
// Every routed view is `lazy()`, so every story renders inside the SAME `<Suspense>` boundary
// PaneContent itself wraps each Match in — a real chunk-load happens, not a stubbed-out import.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, getOwner, onCleanup } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { PaneContent } from './PaneContent'
import { setTransport } from './api'
import type { ChatFrame } from '../../core/src/chat'
import { retainFakeChat } from './chat/_fakeChatSocket'
import { settings, setSettings } from './settings'
import { refreshDaemonPages } from './daemon/daemonInboxApi'
import { fakeTransport, resetFakeDaemon } from './ui/_fakeTransport'
import SegmentedToggle from './ui/SegmentedToggle'
import { ToastHost, pushToast } from './ui/ToastHost'
import {
    GRAPH_TAB,
    TERMINAL_PREFIX,
    EXPORT_PREFIX,
    CHAT_PREFIX,
    INBOX_TAB,
    CRONS_TAB,
    SERVICES_TAB,
    DAEMON_LOG_TAB,
    contentLabel,
} from './tabIds'

const meta = {
    title: 'App/PaneContent',
    component: PaneContent,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PaneContent>

export default meta
type Story = StoryObj<typeof meta>

// Fixed px, not vh — the same reasoning as App.stories.tsx's `Frame`: a pane leaf is ALWAYS given a
// definite height in the app, and Univer's grid host depends on that contract: it
// is a percentage of its parent (0 under an auto-height one). A bare render gave a story root
// 141px high — the frame showed nothing while the play passed. This is the pane's height, restated.
const PANE_H = '700px'

const Pane = (props: { children: unknown }) => (
    <div style={{ height: PANE_H, width: '100%' }}>{props.children as never}</div>
)

const noop = () => {}
const noNames = () => []
const baseProps = {
    onSaved: noop,
    onOpen: noop,
    onEmptyPick: noop,
    noteNames: noNames,
    memoryNames: noNames,
    tagNames: noNames,
}

const NOTE_PATH = 'projects/roadmap.md'
const NOTE_BODY = '# Roadmap\n\nA plain note routes to FileView -> Editor.\n'
const BASE_PATH = 'boards/tasks.md'
const BASE_BODY =
    '---\ntype: base\nviews:\n  - type: table\n---\n'
const SHEET_PATH = 'ledgers/q1.sheet'
const DRAW_PATH = 'sketches/idea.draw'
const CODE_PATH = 'src/example.ts'
const CODE_BODY = 'export const answer = 42\n'

/** Falls through to the `<Switch>`'s `fallback` — the SOLE default arm: FileView, which reads
 *  the file and (since it's a plain note, no `type: base`) mounts the CodeMirror Editor. */
export const Note: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [NOTE_PATH]: NOTE_BODY } }))
        return <PaneContent path={NOTE_PATH} {...baseProps} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(
                canvasElement.querySelector('.cm-editor'),
            ).not.toBeNull()
        })
    },
}

/** Also the fallback arm (a base file has no dedicated PaneContent Match — FileView itself
 *  branches on the frontmatter), but exercised separately since it lands on BaseView, not the
 *  editor — proving the SAME routing arm correctly serves two different downstream views. */
export const Base: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [BASE_PATH]: BASE_BODY } }))
        return <PaneContent path={BASE_PATH} {...baseProps} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // BaseView's ViewBar crumb shows the base FILE's name — "tasks" — not the view type;
        // the view-type label only appears once a base declares more than one view (see
        // BaseView.tsx's `SegmentedToggle`, gated on `views.length > 1`), which this single-view
        // fixture deliberately doesn't.
        await waitFor(() => {
            expect(canvas.getByText('tasks')).toBeInTheDocument()
        })
    },
}

/** `GRAPH_TAB` renders a transparent placeholder host, NOT a real GraphView — the actual
 *  renderer lives in App.tsx's always-mounted `.graph-floater` overlay, repositioned over this
 *  host so its renderer/camera survive a split or tab switch. The one thing to verify here is
 *  that the host div with the right marker attribute exists. */
export const GraphSentinel: Story = {
    render: () => <PaneContent path={GRAPH_TAB} {...baseProps} />,
    play: async ({ canvasElement }) => {
        expect(canvasElement.querySelector('[data-graph-host]')).not.toBeNull()
    },
}

/** `TERMINAL_PREFIX + <id>` — same overlay-host pattern as the graph sentinel, for the same
 *  reason: the real xterm view lives in an always-mounted overlay so its WebSocket/scrollback
 *  survive a pane switch. */
export const TerminalSentinel: Story = {
    render: () => (
        <PaneContent path={`${TERMINAL_PREFIX}demo-1`} {...baseProps} />
    ),
    play: async ({ canvasElement }) => {
        const host = canvasElement.querySelector(
            `[data-terminal-host="${TERMINAL_PREFIX}demo-1"]`,
        )
        expect(host).not.toBeNull()
    },
}

/** Retains `chatId`'s session over a fake `/chat` socket for this story's lifetime — the job App's
 *  `retainChatSessions` effect does in the app (order: fake socket, forget, retain; see
 *  chat/_fakeChatSocket.ts). */
function RetainedChat(props: { chatId: string }) {
    retainFakeChat(props.chatId)
    return (
        <div style={{ height: '480px' }}>
            <PaneContent path={`${CHAT_PREFIX}${props.chatId}`} {...baseProps} />
        </div>
    )
}

/** `CHAT_PREFIX + <id>` routes INLINE to the (lazy) ChatView — no overlay placeholder, since the
 *  chat's session lives in the registry rather than the view. What this proves is the route: the
 *  chat's header and composer mount for that id. */
export const ChatSentinel: Story = {
    render: () => <RetainedChat chatId="pane-demo-1" />,
    play: async ({ canvasElement }) => {
        await waitFor(
            () => {
                expect(canvasElement.querySelector('[data-viewbar]')).not.toBeNull()
                expect(
                    canvasElement.querySelector('.cm-content'),
                ).not.toBeNull()
            },
            // A real lazy chunk load — give it more than waitFor's 1s default.
            { timeout: 5000 },
        )
        expect(canvasElement.querySelector('[data-chat-host]')).toBeNull()
    },
}

const DAEMON_CHAT = CHAT_PREFIX + 'pane-daemon'
const DAEMON_CHAT_FRAMES: ChatFrame[] = [
    {
        type: 'manifest',
        manifest: {
            model: 'claude-opus-4-8',
            permissionMode: 'default',
            slashCommands: ['clear', 'compact'],
            tools: ['Read', 'Bash'],
            mcpServers: [{ name: 'bismuth', status: 'connected' }],
        },
    },
    { type: 'user-message', text: 'What ran last night?' },
    {
        type: 'assistant-text',
        text: 'The morning brief ran at 7:00 and the vault review at 18:00. Two pages in your inbox wait for an answer.',
    },
    { type: 'result', isError: false, numTurns: 1, costUsd: 0 },
    { type: 'done' },
]
const DAEMON_LISTS = [INBOX_TAB, CRONS_TAB, SERVICES_TAB, DAEMON_LOG_TAB]

/** The chat with the daemon and its four pages, each its own pane content. The row of names on top
 *  stands in for the tab rail. */
export const DaemonPages: Story = {
    render: () => {
        resetFakeDaemon()
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', true)
        if (getOwner()) onCleanup(() => setSettings('daemon', 'enabled', previous))
        void refreshDaemonPages()
        retainFakeChat('pane-daemon', DAEMON_CHAT_FRAMES)
        const tabs = [DAEMON_CHAT, ...DAEMON_LISTS]
        const [path, setPath] = createSignal(DAEMON_CHAT)
        const open = (id: string) =>
            tabs.includes(id) ? void setPath(id) : void pushToast(`opens ${id}`)
        return (
            <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column' }}>
                <div style={{ padding: 'var(--sp-3) var(--sp-5)' }}>
                    <SegmentedToggle
                        options={tabs.map(id => ({
                            id,
                            label: id === DAEMON_CHAT ? 'chat' : contentLabel(id),
                            ariaLabel: `${id === DAEMON_CHAT ? 'chat' : contentLabel(id)} tab`,
                        }))}
                        value={path()}
                        onChange={setPath}
                    />
                </div>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <PaneContent path={path()} {...baseProps} onOpen={open} />
                </div>
                <ToastHost />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const list = () =>
            canvasElement.querySelector<HTMLElement>('[data-testid="daemon-list-page"]')?.dataset.page
        const crystal = () => canvasElement.querySelector('[data-testid="daemon-crystal"]')
        // The chat goes under the daemon's name, with its crystal beside the last reply.
        await waitFor(() => expect(crystal()).not.toBeNull(), { timeout: 5000 })
        await expect(canvasElement.textContent).toContain('daemon')
        for (const id of DAEMON_LISTS) {
            await userEvent.click(canvas.getByRole('button', { name: `${contentLabel(id)} tab` }))
            await waitFor(() => expect(list()).toBe(contentLabel(id)), { timeout: 5000 })
            await expect(crystal()).toBeNull()
        }
        await userEvent.click(canvas.getByRole('button', { name: 'chat tab' }))
        await waitFor(() => expect(crystal()).not.toBeNull(), { timeout: 5000 })
    },
}

/** `EXPORT_PREFIX + <path>` must win over every extension-based Match below it (a `.sheet`/
 *  `.draw` file can itself be exported) — this story's path deliberately carries BOTH the
 *  export prefix and a plain `.md` suffix to prove the ordering PaneContent.tsx's own comment
 *  calls out ("Export must win before the extension arms below"). */
export const Export: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [NOTE_PATH]: NOTE_BODY } }))
        return (
            <PaneContent
                path={`${EXPORT_PREFIX}${NOTE_PATH}`}
                {...baseProps}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // A real lazy chunk load — give it more than waitFor's 1s default.
        await waitFor(() => expect(canvas.getByText(NOTE_PATH)).toBeInTheDocument(), { timeout: 5000 })
    },
}

/** A path ending `.sheet` routes to the (lazy) SheetView. No workbook is seeded — SheetView's
 *  `parseSnapshot('')` returns `{}` (an empty-but-valid workbook, not an error — see
 *  sheet/snapshot.ts), so it mounts a REAL Univer sheet, not an error fallback.
 *
 *  `.univer-container`/`.sheet-root` do not exist anywhere in this codebase — an earlier draft
 *  of this assertion checked for them `?? canvasElement.textContent`, which is truthy for
 *  ANY rendered text at all, including SheetView's own error fallback (SheetView.tsx's
 *  `<Show when={!error()} fallback={<div>{error()}</div>}>`) — so it would have passed
 *  identically whether the sheet mounted or SheetView caught a parse/mount failure. Asserting
 *  `canvas` specifically is the one thing that actually distinguishes "Univer mounted" from
 *  "SheetView rendered its own failure text" — Univer paints its grid via canvas, the error
 *  fallback is a plain styled `<div>`. Univer's chunk is a real dynamic `import()`
 *  (sheet/univerSheet.ts), so this waits for it rather than asserting immediately. */
export const Sheet: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return (
            <Pane>
                <PaneContent path={SHEET_PATH} {...baseProps} />
            </Pane>
        )
    },
    play: async ({ canvasElement }) => {
        // The GRID's canvas, not any canvas: the formula bar paints its own (about 1072x27), which
        // is what let this pass while the grid host was 0 high. The grid fills what is left of the
        // 700px pane under the ribbon + formula bar (measured 1280x559), so demand a big one.
        await waitFor(
            () => {
                const grid = Array.from(
                    canvasElement.querySelectorAll('canvas'),
                ).find(c => c.clientWidth > 400 && c.clientHeight > 300)
                expect(grid).toBeDefined()
            },
            { timeout: 5000 },
        )
    },
}

/** A path ending `.draw` routes to the (lazy) DrawingPage — DrawingPage.stories.tsx covers its
 *  own rendering + pixel-sampling in depth; this only proves the extension routes here. */
export const Drawing: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return <PaneContent path={DRAW_PATH} {...baseProps} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(await canvas.findByText('add page')).toBeInTheDocument()
    },
}

/** A code/text extension (`.ts`, not `.md`/`.yaml`/`.draw`/`.sheet`) routes to the read-only
 *  PreviewView, per `isPreviewPath`/`previewKind`. */
export const Preview: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [CODE_PATH]: CODE_BODY } }))
        return <PaneContent path={CODE_PATH} {...baseProps} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(canvas.getByText(/answer/)).toBeInTheDocument()
        })
    },
}

/** Any other `::sentinel` PaneContent doesn't recognise (e.g. a stale pre-migration
 *  `::tasks` tab) falls back to `<EmptyPane>` instead of trying to load it as a file path. */
export const UnknownSentinel: Story = {
    render: () => <PaneContent path="::tasks" {...baseProps} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        expect(
            await canvas.findByText(/drag a note here/i),
        ).toBeInTheDocument()
    },
}
