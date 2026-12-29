// Visual spec for <AppFrame> — the outermost shell: top strip, sidebar/editor/rail/graph grid,
// status bar. Every slot is the REAL component, not a placeholder: <TopStrip>, a <Sidebar> with a
// toolbar + a small file tree + a docked <GraphFloater> holding a mini <GraphView>, an <EditorPane>
// with note text, a <TabRail> with <TabRailRow>s, a <StatusBar>, and real <EdgeHandle>s on the
// sidebar and rail lines. `side`/`sections` are passed through so the mirrored stories mirror for
// real. AppFrame itself never learns what those things are, only that it has eight JSX slots.
//
// WHY THIS FILE EXISTS: recorded BEFORE the shell grid and its state rules moved from global.css into
// AppFrame.module.css, and extended when the frame learned which side the sidebar and tab rail sit on
// (`SidebarRight`, `RailLeft`, `BothLeft`, `BothRight`) and to drop the status bar (`NoStatusBar`).
// The real components render at real size: top strip 36px (--h-band), status bar 18px (--row-h), the
// grid filling the rest. The play functions carry the geometry checks (cell order, the sidebar edge
// strip's x and z-order, track widths) that cannot live in a bun test — Solid cannot mount there.
//
// THE GRID STORIES — the ONLY coverage the grid template will ever have; without them a broken
// `grid-template-columns` ships green. `Default` — sidebar visible, rail present, rail unpinned
// (asserts `--rail-w: 46px`). `SidebarHidden` — `.layout[data-sidebar-hidden]`, the highest-consequence
// Trap-1 instance in the whole plan (a missed hash means the sidebar never hides — see
// AppFrame.tsx's header). `SwitcherActive` — both the sidebar AND rail tracks collapse to 0 in
// lockstep (asserts `--rail-w: 0px`). `NoRail` — `hasRail={false}`, a state the real app never
// actually reaches today (App.tsx always passes `true`) but the prop exists to preserve, so this
// is the only story proving the grid still degrades sanely without it. `RailPinned` — queue item 2:
// pinning the rail must reserve the full 232px in the grid, not just widen the overlay (asserts
// `--rail-w: 232px` AND that the grid track followed it). `RailPinnedUnderSwitcher` — pinned AND
// taken over at once, the one interaction `:not([data-switcher-active])` exists for (asserts `--rail-w:
// 0px`). `Default`, `SwitcherActive` and `RailPinnedUnderSwitcher` now ASSERT rather than merely
// render — they describe currently-correct behaviour a future rule change could break.
//
// WHY `waitFor`, even though nothing below is actually caught mid-transition: the grid carries
// `transition: --rail-w 0.26s var(--ease)` (AppFrame.module.css), so a synchronous read is the wrong default
// whenever a transitioning custom property is being asserted — defensive practice, cheap to keep.
// But do not cite these four play functions as proof `waitFor` is catching a live interpolation
// here: each story mounts with `railPinned` already fixed, so there is no PRIOR state for the
// transition to animate FROM, and `--rail-w` reads its resting value on the very first frame the
// element exists. The case that actually exercises a post-mount transition is
// `shell-tabrail--expanded`'s hover interaction — see bench/chromeSession.ts's header, which cites
// that exact story as the reason playCheck.ts runs real, un-forced-motion Chrome for interaction
// assertions in the first place.
//
// EXPLICIT-HEIGHT WRAPPER: the app shell is `height: 100%`, and Storybook's default `layout:
// "centered"` canvas has no intrinsic height, so it would collapse to zero. Uses
// `parameters: { layout: "fullscreen" }` + a `height: 100vh` wrapper instead.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { createSignal, onMount } from 'solid-js'
import { AppFrame } from './AppFrame'
import { TopStrip } from './TopStrip'
import { Sidebar } from './Sidebar'
import { CommandButton } from './CommandButton'
import { EditorPane } from './EditorPane'
import { TabRail } from './TabRail'
import { TabRailRow } from './TabRailRow'
import { StatusBar } from './StatusBar'
import { GraphFloater } from './GraphFloater'
import EdgeHandle from './EdgeHandle'
import PanelToggle from './PanelToggle'
import { GraphView } from '../GraphView'
import { sampleGraphData } from '../ui/_graphFixtures'
import Text from '../ui/Text'
import type { Tab } from '../panes'
import { CHAT_PREFIX } from '../tabIds'
import { chatPaneName, statusLocationText } from './statusLocation'

type FrameProps = Parameters<typeof AppFrame>[0]

const noop = () => {}

/** The real shell slots for one story. Called inside `render` so each story gets its own
 *  components and its own floater placement (what App.tsx's `placeFloater` does: snap the
 *  `position: fixed` floater onto the sidebar's graph slot in `onMount`). */
const frame = (
    p: Partial<FrameProps> = {},
    onToggleRail: () => void = noop,
    onToggleSidebar: () => void = noop,
) => {
    const sidebarSide = p.sidebarSide ?? 'left'
    const tabRailSide = p.tabRailSide ?? 'right'
    // read at use: the stories with live buttons change them after mount
    const sidebarHidden = () => p.sidebarHidden ?? false
    const railPinned = () => p.railPinned ?? false
    let slot: HTMLDivElement | undefined
    let floater: HTMLDivElement | undefined
    onMount(() => {
        if (!slot || !floater) return
        const r = slot.getBoundingClientRect()
        floater.style.top = `${r.top}px`
        floater.style.left = `${r.left}px`
        floater.style.width = `${r.width}px`
        floater.style.height = `${r.height}px`
    })
    return (
        <Wrap>
            <AppFrame
                sidebarHidden={sidebarHidden()}
                switcherActive={false}
                hasRail={true}
                railPinned={railPinned()}
                topStrip={<TopStrip mac={false} dragRegion={false} />}
                sidebar={
                    <Sidebar
                        visible={!sidebarHidden()}
                        graphCollapsed={false}
                        graphSlotRef={el => (slot = el)}
                        side={sidebarSide}
                        toolbar={
                            <>
                                <CommandButton icon="Search" label="Search" onClick={noop} />
                                <CommandButton icon="Inbox" label="Inbox" onClick={noop} />
                                <CommandButton icon="Settings" label="Settings" onClick={noop} />
                                <PanelToggle
                                    panel="sidebar"
                                    open={!sidebarHidden()}
                                    side={sidebarSide}
                                    onToggle={onToggleSidebar}
                                />
                            </>
                        }
                        tree={
                            <div style={{ padding: '4px 8px' }}>
                                <Text size="ui" tone="muted">
                                    projects/
                                </Text>
                                <Text size="ui">roadmap.md</Text>
                                <Text size="ui">reading-list.md</Text>
                                <Text size="ui">design-notes.md</Text>
                                <Text size="ui" tone="muted">
                                    journal/
                                </Text>
                            </div>
                        }
                    />
                }
                main={
                    <EditorPane banner={<></>} switcher={<></>} bodyRef={noop}>
                        <div style={{ padding: '24px 32px' }}>
                            <Text register="prose" size="lead" weight="medium">
                                Roadmap
                            </Text>
                            <Text register="prose" tone="muted">
                                Ship the shell layout, then the graph rework.
                            </Text>
                            <Text register="prose">
                                The sidebar, editor and tab rail share one grid; which side each sits on
                                is a pair of props.
                            </Text>
                        </div>
                    </EditorPane>
                }
                rail={
                    <TabRail
                        side={tabRailSide}
                        pinned={railPinned()}
                        toggle={
                            <PanelToggle
                                panel="tab rail"
                                open={railPinned()}
                                side={tabRailSide}
                                onToggle={onToggleRail}
                            />
                        }
                        actions={
                            <>
                                <CommandButton icon="Plus" label="New tab" onClick={noop} />
                                <CommandButton icon="SquareTerminal" label="New terminal" onClick={noop} />
                            </>
                        }
                        edge={
                            <EdgeHandle
                                panel="tab rail"
                                edge={tabRailSide}
                                open={railPinned()}
                                onActivate={onToggleRail}
                            />
                        }
                    >
                        <TabRailRow
                            label="roadmap.md"
                            icon="File"
                            active={true}
                            pinned={false}
                            dragging={false}
                            renaming={false}
                            onActivate={noop}
                            onPointerDown={noop}
                            onAuxClick={noop}
                            onDblClick={noop}
                            onContextMenu={noop}
                            onClose={noop}
                            onUnpin={noop}
                            onCommitRename={noop}
                            onCancelRename={noop}
                        />
                        <TabRailRow
                            label="Knowledge Graph"
                            icon="Share2"
                            active={false}
                            pinned={true}
                            dragging={false}
                            renaming={false}
                            onActivate={noop}
                            onPointerDown={noop}
                            onAuxClick={noop}
                            onDblClick={noop}
                            onContextMenu={noop}
                            onClose={noop}
                            onUnpin={noop}
                            onCommitRename={noop}
                            onCancelRename={noop}
                        />
                    </TabRail>
                }
                floater={
                    <GraphFloater
                        docked={true}
                        dockSide={sidebarSide}
                        parked={sidebarHidden()}
                        ref={el => (floater = el)}
                    >
                        <GraphView
                            fill
                            mini
                            visible={!sidebarHidden()}
                            graph={sampleGraphData(8)}
                            onOpen={noop}
                            mode="2nd"
                            setMode={noop}
                            active={null}
                        />
                    </GraphFloater>
                }
                overlays={<></>}
                modals={<></>}
                statusBar={
                    <StatusBar
                        location={STATUS_LOCATION}
                        connected={true}
                        daemon="idle"
                        inboxCount={0}
                        onCopyLocation={noop}
                        onOpenInbox={noop}
                    />
                }
                sidebarEdge={
                    <EdgeHandle
                        panel="sidebar"
                        edge={sidebarSide}
                        open={!sidebarHidden()}
                        reveal={sidebarHidden() && sidebarSide !== tabRailSide}
                        onActivate={onToggleSidebar}
                    />
                }
                {...p}
            />
        </Wrap>
    )
}

/** Only the status bar prints this, so `NoStatusBar` can assert it is gone. */
const STATUS_LOCATION = 'vault/projects/roadmap-status.md'

const meta = {
    title: 'Shell/AppFrame',
    component: AppFrame,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof AppFrame>

export default meta
type Story = StoryObj<typeof meta>

const Wrap = (props: { children: unknown }) => (
    <div style={{ height: '100vh' }}>{props.children as never}</div>
)

/** Resting state: sidebar visible, rail present, switcher inactive, rail unpinned. */
export const Default: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: true, railPinned: false }),
    play: async ({ canvasElement }) => {
        const layout = canvasElement.querySelector('[data-sidebar-side]') as HTMLElement
        await waitFor(() =>
            expect(getComputedStyle(layout).getPropertyValue('--rail-w').trim()).toBe('46px'),
        )
        // THE BAND CONTRACT: the shell column has ONE left axis. The top strip and the status bar used
        // to hand-write a 16px inset while every other band (ui/Band) sat on 12px, so the wordmark and
        // the status text started 4px right of the toolbar and the graph header between them. Measured
        // from the rendered frame — the x where each band's CONTENT box starts — one number per band,
        // then compared. Asserting only that each has "a padding-left" would pass with the two axes.
        const shell = canvasElement.querySelector('[data-app-shell]') as HTMLElement
        const contentLeft = (el: Element) => {
            const cs = getComputedStyle(el)
            return (
                el.getBoundingClientRect().left +
                parseFloat(cs.borderLeftWidth) +
                parseFloat(cs.paddingLeft)
            )
        }
        await waitFor(() => {
            const bands = {
                topStrip: shell.firstElementChild,
                sidebarToolbar: canvasElement.querySelector('[data-sidebar-toolbar]'),
                graphHeader: canvasElement.querySelector('[data-viewbar]'),
                statusBar: shell.lastElementChild,
            }
            const xs = Object.fromEntries(
                Object.entries(bands).map(([name, el]) => {
                    if (!el) throw new Error(`band not found: ${name}`)
                    return [name, contentLeft(el)]
                }),
            )
            const first = xs.topStrip
            expect(xs).toEqual({
                topStrip: first,
                sidebarToolbar: first,
                graphHeader: first,
                statusBar: first,
            })
            // ...and that axis is the band's own --sp-5, not some other number all four agree on.
            expect(first).toBe(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sp-5')))
        })
    },
}

/** `.layout[data-sidebar-hidden]` — collapses `--sidebar-w` to 0. The highest-consequence Trap-1
 *  instance in the plan: a missed hash here means the sidebar never hides. */
export const SidebarHidden: Story = {
    render: () => frame({ sidebarHidden: true, switcherActive: false, hasRail: true, railPinned: false }),
}

/** `.layout[data-switcher-active]` — both the sidebar and rail grid tracks collapse to 0 in lockstep
 *  with the Cmd+O quick switcher taking over the whole window. */
export const SwitcherActive: Story = {
    render: () => frame({ sidebarHidden: true, switcherActive: true, hasRail: true, railPinned: false }),
    play: async ({ canvasElement }) => {
        const layout = canvasElement.querySelector('[data-sidebar-side]') as HTMLElement
        await waitFor(() =>
            expect(getComputedStyle(layout).getPropertyValue('--rail-w').trim()).toBe('0px'),
        )
    },
}

/** `hasRail={false}` — a state the shipped app never actually reaches today (App.tsx always
 *  passes `true`), but the prop is real, so this is the only story proving the grid still
 *  degrades sanely without `.layout[data-has-rail]`. */
export const NoRail: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: false, railPinned: false }),
    play: async ({ canvasElement }) => {
        // The rail slot is not rendered at all — not a 0px track with a 46px panel painting over the note.
        const cell = canvasElement.querySelector('[data-shell-cell="rail"]') as HTMLElement
        expect(cell.childElementCount).toBe(0)
        expect(canvasElement.querySelector('[data-tab-rail]')).toBeNull()
    },
}

/** THE BUG THIS PINS (queue item 2, 2026-09-01, user-reported as "when the sidebar is permanently
 *  out, it covers the right side of the note"). Pinning widened an absolutely-positioned overlay
 *  from 46px to 232px while the grid kept reserving 46px, so 186px of opaque rail sat on top of the
 *  note.
 *  This story CANNOT stand alone: a stylesheet that reserved 232px unconditionally would satisfy it
 *  while breaking the hover flyout. `Default`'s 46px assertion above is the other half of the pair,
 *  and `SwitcherActive`'s 0px assertion is what proves the takeover still wins. */
export const RailPinned: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: true, railPinned: true }),
    play: async ({ canvasElement }) => {
        const layout = canvasElement.querySelector('[data-sidebar-side]') as HTMLElement
        expect(layout).toBeTruthy()
        await waitFor(() =>
            expect(getComputedStyle(layout).getPropertyValue('--rail-w').trim()).toBe('232px'),
        )
        // …and the reserved TRACK actually followed the variable. Asserting only the custom property
        // would pass against a `grid-template-columns` that had stopped referencing it.
        const cols = getComputedStyle(layout).gridTemplateColumns.split(' ')
        expect(parseFloat(cols[cols.length - 1])).toBeCloseTo(232, 0)
    },
}

/** Pinned AND taken over. `.layout[data-has-rail][data-rail-pinned]:not([data-switcher-active])` is written the way it
 *  is precisely so this case has one answer regardless of rule order; without a story it would be
 *  the state nobody checked. */
export const RailPinnedUnderSwitcher: Story = {
    render: () => frame({ sidebarHidden: true, switcherActive: true, hasRail: true, railPinned: true }),
    play: async ({ canvasElement }) => {
        const layout = canvasElement.querySelector('[data-sidebar-side]') as HTMLElement
        await waitFor(() =>
            expect(getComputedStyle(layout).getPropertyValue('--rail-w').trim()).toBe('0px'),
        )
    },
}

/** Sidebar against the window's right edge, rail on the right too: `editor | rail | sidebar`. */
export const SidebarRight: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: true, railPinned: false, sidebarSide: 'right', tabRailSide: 'right' }),
    play: async ({ canvasElement }) => {
        const sidebar = canvasElement.querySelector('[data-shell-cell="sidebar"]') as HTMLElement
        const main = canvasElement.querySelector('[data-shell-cell="main"]') as HTMLElement
        await waitFor(() =>
            expect(sidebar.getBoundingClientRect().left).toBeGreaterThan(main.getBoundingClientRect().left),
        )
    },
}

/** Sidebar on the right, rail on the left: `rail | editor | sidebar`. */
export const RailLeft: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: true, railPinned: false, sidebarSide: 'right', tabRailSide: 'left' }),
    play: async ({ canvasElement }) => {
        const rail = canvasElement.querySelector('[data-shell-cell="rail"]') as HTMLElement
        const main = canvasElement.querySelector('[data-shell-cell="main"]') as HTMLElement
        await waitFor(() =>
            expect(rail.getBoundingClientRect().left).toBeLessThan(main.getBoundingClientRect().left),
        )
    },
}

/** Both on the left: `sidebar | rail | editor` — the sidebar outermost. */
export const BothLeft: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: true, railPinned: false, sidebarSide: 'left', tabRailSide: 'left' }),
    play: async ({ canvasElement }) => {
        const rect = (c: string) =>
            (canvasElement.querySelector(`[data-shell-cell="${c}"]`) as HTMLElement).getBoundingClientRect()
        const edgeEl = canvasElement.querySelector('[data-sidebar-side] > [data-side]') as HTMLElement
        await waitFor(() => {
        expect(rect('sidebar').right).toBeCloseTo(rect('rail').left, 0)
        expect(rect('rail').right).toBeCloseTo(rect('main').left, 0)
        expect(edgeEl.getBoundingClientRect().left).toBeCloseTo(rect('sidebar').right, 0)
        })
        // The strip must be the topmost thing at its own pixels, not buried under the rail.
        const e = edgeEl.getBoundingClientRect()
        expect(edgeEl.contains(document.elementFromPoint(e.left + 2, e.top + e.height / 2))).toBe(true)
    },
}

/** Both on the right: `editor | rail | sidebar` — the mirror image. */
export const BothRight: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: true, railPinned: false, sidebarSide: 'right', tabRailSide: 'right' }),
    play: async ({ canvasElement }) => {
        const rect = (c: string) =>
            (canvasElement.querySelector(`[data-shell-cell="${c}"]`) as HTMLElement).getBoundingClientRect()
        const edgeEl = canvasElement.querySelector('[data-sidebar-side] > [data-side]') as HTMLElement
        await waitFor(() => {
        expect(rect('main').right).toBeCloseTo(rect('rail').left, 0)
        expect(rect('rail').right).toBeCloseTo(rect('sidebar').left, 0)
        expect(edgeEl.getBoundingClientRect().right).toBeCloseTo(rect('sidebar').left, 0)
        })
        // The strip must be the topmost thing at its own pixels, not buried under the rail.
        const e = edgeEl.getBoundingClientRect()
        expect(edgeEl.contains(document.elementFromPoint(e.right - 2, e.top + e.height / 2))).toBe(true)
    },
}

/** `statusBarVisible={false}` — no bottom bar; the grid reaches the window's bottom edge. */
export const NoStatusBar: Story = {
    render: () => frame({ sidebarHidden: false, switcherActive: false, hasRail: true, railPinned: false, statusBarVisible: false }),
    play: async ({ canvasElement }) => {
        expect(canvasElement.textContent).not.toContain(STATUS_LOCATION)
    },
}

/** Both panels hidden and brought back by their own buttons and what each leaves behind. */
const PanelButtonsFrame = (props: { mirrored?: boolean }) => {
    const [pinned, setPinned] = createSignal(true)
    const [hidden, setHidden] = createSignal(false)
    return frame(
        {
            tabRailSide: props.mirrored ? 'left' : 'right',
            sidebarSide: props.mirrored ? 'right' : 'left',
            get railPinned() {
                return pinned()
            },
            get sidebarHidden() {
                return hidden()
            },
        },
        () => setPinned(v => !v),
        () => setHidden(v => !v),
    )
}

const hideBothAndBringBack = async (root: HTMLElement) => {
    const layout = root.querySelector('[data-sidebar-side]') as HTMLElement
    const track = (name: string) => getComputedStyle(layout).getPropertyValue(name).trim()
    const rail = root.querySelector('[data-tab-rail]') as HTMLElement
    const arrow = root.querySelector('[data-edge-button]:has([aria-label$=" sidebar"])') as HTMLElement
    const shown = (el: HTMLElement) => getComputedStyle(el).visibility === 'visible'
    const railButton = () => rail.querySelector('button[aria-label$=" open"], button[aria-label="hide tab rail"]') as HTMLElement
    const drawn = (el: HTMLElement) => el.getClientRects().length > 0

    await waitFor(() => expect(track('--rail-w')).toBe('232px'))
    // each button ends its own toolbar
    for (const button of [railButton(), root.querySelector('[data-sidebar-toolbar] [aria-label="hide sidebar"]') as HTMLElement]) {
        const bar = (button.closest('[role="toolbar"]') as HTMLElement).getBoundingClientRect()
        const gap = bar.right - button.getBoundingClientRect().right
        expect(gap).toBeGreaterThanOrEqual(0)
        expect(gap).toBeLessThan(16)
    }
    expect(shown(arrow)).toBe(false)

    await userEvent.click(root.querySelector('[data-sidebar-toolbar] [aria-label="hide sidebar"]') as HTMLElement)
    await waitFor(() => expect(track('--sidebar-w')).toBe('0px'))
    // nothing points at the edge, and the arrow is there
    await waitFor(() => expect(shown(arrow)).toBe(true))
    // at rest it takes no press of its own: what is under it does, and brings the sidebar back
    expect(getComputedStyle(arrow).pointerEvents).toBe('none')
    // the press lands on the edge under the arrow in the app; here the arrow's own button is pressed
    ;(arrow.querySelector('button') as HTMLElement).click()
    await waitFor(() => expect(track('--sidebar-w')).not.toBe('0px'))

    await userEvent.click(railButton())
    await waitFor(() => expect(track('--rail-w')).toBe('46px'))
    // it stays under the pointer that pressed it, and goes once the pointer leaves the rail
    expect(drawn(railButton())).toBe(true)
    fireEvent.pointerLeave(rail)
    await waitFor(() => expect(drawn(railButton())).toBe(false))
}

/** Each panel's button ends its own toolbar and goes with the panel. Press the sidebar's: the sidebar
 *  hides and an arrow stays on the window's edge; press the arrow to bring it back. Press the rail's: the
 *  rail goes back to its column of icons, the button with it until the pointer leaves; point at it and the button is there to keep it open. */
export const PanelButtons: Story = {
    render: () => <PanelButtonsFrame />,
    play: async ({ canvasElement }) => hideBothAndBringBack(canvasElement),
}

/** The same with the panels on each other's side. */
export const PanelButtonsMirrored: Story = {
    render: () => <PanelButtonsFrame mirrored />,
    play: async ({ canvasElement }) => hideBothAndBringBack(canvasElement),
}

const CHAT = `${CHAT_PREFIX}finances`
const CHAT_TITLE =
    'lets manage my finances into one spreadsheet please. what information are u missing (probably my recent statements?)'
const VAULT = '/Users/m/Documents/library of alexandria'

/** A chat renamed from its tab: double-click the chat's tab, type a name, press Enter, and the
 *  status line reads the new name at once. The tab, the rename and the status line's text go
 *  through the same `chatPaneName` / `statusLocationText` App uses; only the tab list is local. */
const ChatRenameFrame = () => {
    const [tabs, setTabs] = createSignal<Tab[]>([
        { id: 't1', focusId: 'l1', root: { kind: 'leaf', id: 'l1', content: CHAT } as Tab['root'] },
    ])
    const [renaming, setRenaming] = createSignal(false)
    const noRename = () => undefined
    const label = (c: string) => chatPaneName(c, noRename, tabs()) ?? CHAT_TITLE
    const commit = (value: string) => {
        setTabs(ts => ts.map(t => ({ ...t, name: value.trim() || undefined })))
        setRenaming(false)
    }
    return frame({
        railPinned: true,
        main: (
            <EditorPane banner={<></>} switcher={<></>} bodyRef={noop}>
                <div style={{ padding: '24px 32px' }}>
                    <Text register="prose">{`${CHAT_TITLE} i also have some receipts in my downloads.`}</Text>
                </div>
            </EditorPane>
        ),
        rail: (
            <TabRail
                side="right"
                pinned={true}
                actions={<CommandButton icon="Plus" label="New tab" onClick={noop} />}
                edge={<EdgeHandle panel="tab rail" edge="right" open={true} onActivate={noop} />}
            >
                <TabRailRow
                    label={label(CHAT)}
                    icon="MessageSquare"
                    active={true}
                    pinned={false}
                    dragging={false}
                    renaming={renaming()}
                    onActivate={noop}
                    onPointerDown={noop}
                    onAuxClick={noop}
                    onDblClick={() => setRenaming(true)}
                    onContextMenu={noop}
                    onClose={noop}
                    onUnpin={noop}
                    onCommitRename={commit}
                    onCancelRename={() => setRenaming(false)}
                />
            </TabRail>
        ),
        statusBar: (
            <StatusBar
                location={statusLocationText(CHAT, VAULT, label)}
                connected={true}
                daemon="idle"
                inboxCount={0}
                onCopyLocation={noop}
                onOpenInbox={noop}
            />
        ),
    })
}

/** Double-click the chat's tab on the right, type a new name and press Enter: the status line at the
 *  bottom follows at once. Clearing the name brings the chat's first message back. */
export const ChatRenamed: Story = {
    render: () => <ChatRenameFrame />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const shell = canvasElement.querySelector('[data-app-shell]') as HTMLElement
        const status = () => shell.lastElementChild?.textContent ?? ''
        await waitFor(() => expect(status()).toContain(`${VAULT} // lets manage my finances`))
        await userEvent.dblClick(canvas.getByText(CHAT_TITLE))
        const input = await waitFor(() => canvasElement.querySelector('input') as HTMLInputElement)
        await userEvent.clear(input)
        await userEvent.type(input, 'budget 2027{Enter}')
        await waitFor(() => expect(status()).toContain(`${VAULT} // budget 2027`))
    },
}
