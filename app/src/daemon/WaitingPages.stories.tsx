// Visual spec for <WaitingPages> — the inbox pages on the first branches of the file tree. `InTheApp` is the whole
// window with the real inbox, the real pages and the real `daemon.openNewPages` hook over a stand-in
// daemon that finishes two seconds after it is answered.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { createSignal, Match, onCleanup, onMount, Switch } from 'solid-js'
import type { DaemonPage } from '../../../core/src/daemonPages'
import type { TreeEntry } from '../../../core/src/graph'
import WaitingPages from './WaitingPages'
import DaemonInboxPage from './DaemonInboxPage'
import { dueCount, refreshDaemonPages } from './daemonInboxApi'
import { useInboxArrivals } from '../app/useInboxArrivals'
import { useSidebarPages } from '../app/useSidebarPages'
import { vaultListKey } from '../app/vaultList'
import { InboxPageView } from '../InboxPageView'
import { setTransport, type Transport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import { setSettings, settings } from '../settings'
import { AppFrame } from '../shell/AppFrame'
import { TopStrip } from '../shell/TopStrip'
import { Sidebar } from '../shell/Sidebar'
import { CommandButton } from '../shell/CommandButton'
import { EditorPane } from '../shell/EditorPane'
import { StatusBar } from '../shell/StatusBar'
import { FileTree } from '../FileTree'
import Heading from '../ui/Heading'
import NoteProse from '../ui/NoteProse'
import TextButton from '../ui/TextButton'
import ToggleRow from '../ui/ToggleRow'

const meta = {
    title: 'Daemon/WaitingPages',
    component: WaitingPages,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof WaitingPages>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}
const noNames = () => []
const noDrop = () => null
const PAGES: [title: string, minutesAgo: number, body: string, yes: string, no: string][] = [
    ['Weekly reflection: December 20', 4300, 'Three questions about the week. Answer any of them, in a line or a page.\n\n1. The essay was done two days early. What made that possible?\n2. The reading plan has six books. Which one do you want to read first?', 'Done', 'Skip this week'],
    ['3 reply drafts ready', 130, 'Jane, Omar and the reading group wrote yesterday.\n\n**Jane**: the budget looks fine, talk Friday.\n\n**Omar**: yes to the draft, by Sunday.', 'Send all', 'Discard'],
    ['Two events overlap on Friday', 45, 'The dentist at 14:00 runs into the call with Omar at 14:30. Move the call to 16:00?', 'Move it', 'Leave both'],
    ['Lisbon notes sorted into days', 12, 'Forty lines became four days. Nothing was deleted.', 'Keep it', 'Put it back'],
    ['7 links point at notes that moved', 2, 'Each has one likely new target.', 'Fix them', 'Leave them'],
]
const page = (i: number, arriving = false): DaemonPage => {
    const [title, min, body, yes, no] = PAGES[i % PAGES.length]!
    return {
        path: `.daemon/pages/page-${i}.md`,
        slug: `page-${i}`,
        title,
        createdAt: new Date(Date.now() - (arriving ? 0 : min) * 60_000).toISOString(),
        actions: [
            { id: 'no', label: no, kind: 'default' },
            { id: 'yes', label: yes, kind: 'primary', prompt: 'x' },
        ],
        body,
        status: 'pending',
        thread: [],
    }
}

/** The page as it is on disk. The editor re-reads it, and an unseeded path reads as empty. */
const text = (p: DaemonPage) => `---\ntype: daemon-page\ntitle: "${p.title}"\n---\n\n${p.body}\n`
const FILES = Object.fromEntries(Array.from({ length: 30 }, (_, i) => page(i)).map(p => [p.path, text(p)]))

const TREE: TreeEntry[] = [
    { path: 'journal', kind: 'dir' },
    { path: 'journal/2026-12-22.md', kind: 'file' },
    { path: 'journal/2026-12-23.md', kind: 'file' },
    { path: 'projects', kind: 'dir' },
    { path: 'projects/reading group.md', kind: 'file' },
    { path: 'recipes', kind: 'dir' },
    { path: 'recipes/bread.md', kind: 'file' },
    { path: 'Books.md', kind: 'file' },
    { path: 'Budget.sheet', kind: 'file' },
    { path: 'reading group.md', kind: 'file' },
    { path: '.daemon', kind: 'dir', isSystemFolder: true, label: 'bismuth' },
    { path: '.settings', kind: 'file' },
]

/** A daemon that holds `pages`, takes a press or a reply, and is done two seconds later. */
function standInDaemon(pages: DaemonPage[]): Transport {
    const base = fakeTransport({ files: FILES, tree: TREE })
    const finish = (p: DaemonPage) =>
        setTimeout(() => {
            Object.assign(p, { status: 'done', replying: false, daemonNote: 'finished', completedAt: new Date().toISOString() })
            void refreshDaemonPages()
        }, 2000)
    return {
        ...base,
        getJson: async <T,>(path: string): Promise<T> =>
            path === '/daemon/pages' ? (structuredClone(pages) as T) : base.getJson<T>(path),
        postJson: async <T,>(path: string, body: unknown): Promise<T> => {
            const sent = body as { path: string; actionId?: string; text?: string }
            const p = pages.find(x => x.path === sent?.path)
            if (!p || !/^\/daemon\/pages\/(reply|resolve)$/.test(path)) return base.postJson<T>(path, body)
            const at = new Date().toISOString()
            if (sent.actionId === 'no') Object.assign(p, { status: 'dismissed', pressedAt: at, completedAt: at })
            else {
                Object.assign(p, { status: 'working', pressedAt: at, replying: !!sent.text })
                if (sent.text) p.thread = [...(p.thread ?? []), { from: 'you', text: sent.text, at }]
                finish(p)
            }
            return { status: p.status, alreadyResolved: false } as T
        },
        post: async (path: string, body?: unknown) => {
            if (path !== '/daemon/pages/archive') return base.post(path, body)
            pages.splice(pages.findIndex(p => p.path === (body as { path: string }).path), 1)
            return new Response('{}')
        },
    }
}

const NOTE_PATH = 'reading group.md'
const NOTE = `The reading group starts on the 4th. Six people so far, and the room is booked until nine.

- [x] Ask Omar about the draft
- [ ] Pick the first chapter
- [ ] Print the map`

// A busy machine takes longer than waitFor's one second.
const SLOW = { timeout: 5000 }

const App = (props: { count: number; comesDue?: boolean }) => {
    const pages = Array.from({ length: props.count }, (_, i) => page(i))
    // The oldest was scheduled, and its time came a moment ago.
    if (props.comesDue) pages[0]!.deliverAt = new Date(Date.now() - 1000).toISOString()
    const [open, setOpen] = createSignal(NOTE_PATH)
    // Its own record: two tabs may open in the same millisecond.
    const vault = `/story/${crypto.randomUUID()}`
    const before = { enabled: settings.daemon.enabled, openNewPages: settings.daemon.openNewPages }
    setTransport(standInDaemon(pages))
    setSettings('daemon', 'enabled', true)
    onMount(() => void refreshDaemonPages())
    onCleanup(() => {
        setSettings('daemon', before)
        localStorage.removeItem(vaultListKey('inbox.seen', vault))
        localStorage.removeItem(vaultListKey('inbox.closed', vault))
    })
    useInboxArrivals({ vaultPath: () => vault, openPage: setOpen, settingsRead: () => true })
    const listed = useSidebarPages(() => vault)
    const unlisted = () => (listed.pages().length < dueCount() ? dueCount() : undefined)
    const arrive = () => {
        pages.push(page(pages.length, true))
        void refreshDaemonPages()
    }
    const inbox = () => setOpen('inbox')
    return (
        <div style={{ height: '100vh', display: 'grid', 'grid-template-rows': 'auto minmax(0, 1fr)' }}>
            <div style={{ display: 'flex', 'align-items': 'center', gap: 'var(--sp-6)', padding: 'var(--sp-4) var(--sp-5)', background: 'var(--surface-1)' }}>
                <TextButton onClick={arrive}>try: a new page arrives</TextButton>
                <ToggleRow
                    label="open new pages right away"
                    checked={settings.daemon.openNewPages}
                    onToggle={() => setSettings('daemon', 'openNewPages', on => !on)}
                />
            </div>
            <div style={{ 'min-height': 0, transform: 'translateZ(0)' }}>
                <AppFrame
                    sidebarHidden={false}
                    switcherActive={false}
                    hasRail={false}
                    railPinned={false}
                    topStrip={<TopStrip mac={false} dragRegion={false} />}
                    sidebar={
                        <Sidebar
                            visible
                            graphCollapsed
                            graphSlotRef={noop}
                            toolbar={
                                <>
                                    <CommandButton icon="Search" label="Search" onClick={noop} />
                                    <CommandButton icon="Inbox" label="Inbox" badge={unlisted()} onClick={inbox} />
                                </>
                            }
                            waiting={<WaitingPages pages={listed.pages()} onOpen={setOpen} onOpenInbox={inbox} onClose={listed.close} />}
                            tree={<FileTree onOpen={() => setOpen(NOTE_PATH)} activeFile={open()} startItemDrag={noop} dropHighlight={noDrop} />}
                        />
                    }
                    main={
                        <EditorPane banner={<></>} switcher={<></>} bodyRef={noop}>
                            <Switch>
                                <Match when={open() === NOTE_PATH}>
                                    <div style={{ 'max-width': 'var(--note-column)', margin: '0 auto', padding: 'var(--sp-7) var(--sp-6)' }}>
                                        <Heading level={1}>reading group</Heading>
                                        <NoteProse text={NOTE} foldKey="waiting-pages-story" />
                                    </div>
                                </Match>
                                <Match when={open() === 'inbox'}>
                                    <DaemonInboxPage onOpen={setOpen} />
                                </Match>
                                <Match when={open()} keyed>
                                    {path => (
                                        <InboxPageView
                                            path={path}
                                            initialText={FILES[path] ?? ''}
                                            onSaved={noop}
                                            noteNames={noNames}
                                            memoryNames={noNames}
                                            tagNames={noNames}
                                        />
                                    )}
                                </Match>
                            </Switch>
                        </EditorPane>
                    }
                    rail={<></>}
                    floater={<></>}
                    overlays={<></>}
                    modals={<></>}
                    statusBar={
                        <StatusBar
                            location="~/notes/projects/reading group.md"
                            connected
                            daemon="idle"
                            inboxCount={dueCount()}
                            onCopyLocation={noop}
                            onOpenInbox={inbox}
                        />
                    }
                />
            </div>
        </div>
    )
}

const rows = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('[data-testid="waiting-pages"] button')]
        .filter(b => !b.ariaLabel?.startsWith('close'))
        .map(b => b.title || b.textContent?.replace('|--', ''))

/** Two waiting, newest first, live: open one, answer it, let another arrive. */
export const InTheApp: Story = { render: () => <App count={2} /> }

/** Five waiting: the newest three, then a line for the rest. */
export const Many: Story = {
    render: () => <App count={5} />,
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(rows(canvasElement)).toEqual([PAGES[4]![0], PAGES[3]![0], PAGES[2]![0], '2 more in the inbox']),
        )
    },
}

/** The first page was written three days ago for a time that just came: it is on top, not under the
 *  line for the rest. */
export const ScheduledComesDue: Story = {
    render: () => <App count={5} comesDue />,
    play: async ({ canvasElement }) => {
        await waitFor(
            () => expect(rows(canvasElement)).toEqual([PAGES[0]![0], PAGES[4]![0], PAGES[3]![0], '2 more in the inbox']),
            SLOW,
        )
    },
}

/** A pressed button takes the page off the list, a new page joins on top without opening, and with
 *  the setting on the next one opens itself. */
export const AnswerAndArrive: Story = {
    render: () => <App count={1} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(rows(canvasElement)).toEqual([PAGES[0]![0]]), SLOW)
        await userEvent.click(canvas.getByRole('button', { name: /^Weekly reflection.*needs review/ }))
        await userEvent.click(await canvas.findByRole('button', { name: /skip this week/i }))
        await waitFor(() => expect(canvas.queryByTestId('waiting-pages')).toBeNull(), SLOW)
        await userEvent.click(canvas.getByRole('button', { name: /a new page arrives/ }))
        await waitFor(() => expect(rows(canvasElement)).toEqual([PAGES[1]![0]]), SLOW)
        await expect(canvas.queryByRole('button', { name: /send all/i })).toBeNull()
        await userEvent.click(canvas.getByRole('switch'))
        await userEvent.click(canvas.getByRole('button', { name: /a new page arrives/ }))
        await expect(await canvas.findByRole('button', { name: /move it/i }, SLOW)).toBeInTheDocument()
    },
}

/** `[x]` takes one page off the sidebar and the one on the sidebar's border the rest. They still wait: the status bar keeps its
 *  count, the inbox button shows one, and the inbox lists every page. */
export const CloseHere: Story = {
    render: () => <App count={3} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(rows(canvasElement).length).toBe(3), SLOW)
        const first = canvas.getAllByRole('button', { name: 'close here, keep in the inbox' })[0]!
        first.focus()
        await userEvent.click(first)
        await waitFor(() => expect(rows(canvasElement)).toEqual([PAGES[1]![0], PAGES[0]![0]]), SLOW)
        const all = canvas.getByRole('button', { name: 'close all here, keep them in the inbox' })
        all.focus()
        await userEvent.click(all)
        await waitFor(() => expect(canvas.queryByTestId('waiting-pages')).toBeNull(), SLOW)
        await expect(canvas.getByRole('button', { name: /^Inbox: 3 pages awaiting review/ })).toBeInTheDocument()
        await userEvent.click(canvas.getByRole('button', { name: /^Inbox: 3/ }))
        await expect(await canvas.findByText('3 need you')).toBeInTheDocument()
    },
}

/** The left edge of each row's connector, top to bottom, and the gap between each row and the next. */
const stem = (root: HTMLElement) => {
    const boxes = [
        ...root.querySelectorAll<HTMLElement>('[data-testid="waiting-pages"] [aria-hidden="true"], [data-ft-path] > [aria-hidden="true"]'),
    ]
        .filter(b => /^[|`]/.test(b.textContent ?? ''))
        .map(b => b.getBoundingClientRect())
        .filter(b => b.height > 0)
    return {
        lefts: boxes.map(b => b.left),
        steps: boxes.slice(1).map((b, i) => b.top + b.height / 2 - (boxes[i]!.top + boxes[i]!.height / 2)),
    }
}

const oneLine = async (root: HTMLElement) =>
    waitFor(() => {
        // Four pages' rows and the bare `|`, then the vault's eight top rows.
        const { lefts, steps } = stem(root)
        expect(lefts.length).toBe(13)
        for (const left of lefts) expect(Math.abs(left - lefts[0]!)).toBeLessThan(0.1)
        for (const step of steps) expect(Math.abs(step - steps[0]!)).toBeLessThan(0.1)
    }, SLOW)

/** The pages and the files hang on one line: the same `|` column, one row apart all the way down,
 *  also when a list in the sidebar starts with a space above it (`--list-lead`). */
export const OnTheTree: Story = {
    render: () => <App count={8} />,
    play: async ({ canvasElement }) => {
        await oneLine(canvasElement)
        const files = within(canvasElement).getByTestId('waiting-pages').nextElementSibling as HTMLElement
        const frame = files.parentElement!
        frame.style.setProperty('--list-lead', '9px')
        files.style.paddingTop = 'var(--list-lead)'
        try {
            await oneLine(canvasElement)
        } finally {
            frame.style.removeProperty('--list-lead')
            files.style.removeProperty('padding-top')
        }
    },
}
