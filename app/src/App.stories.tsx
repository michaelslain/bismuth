// Visual spec for <App> — the root shell: tab/pane tree, sidebar + file tree, the always-
// mounted graph floater, top strip, status bar, global keybindings. App takes NO props (it
// owns its own settings/tree/graph fetches, window id, localStorage-persisted tab layout), so
// this is the one component in the app that can only ever be smoke-tested: mount it over the
// shared fakeTransport with a small seeded vault and assert the real chrome renders — the
// sidebar, the tab rail, the graph home tab — not a reproduction of the whole app's behaviour
// (every piece App composes — Sidebar, FileTree, GraphView, PaneContent, ChatView, Terminal,
// … — already has its own, far more thorough stories).
//
// FRESH STATE PER STORY: App reads its tab layout from localStorage (`windowId.ts`'s
// `tabsStorageKey`), keyed by a window id resolved from `?w=` (absent here, so every story
// shares the SAME default key). `localStorage.clear()` at the top of `render` keeps each story
// independent of whatever a previous one left behind in this browser profile — a real risk here
// since, unlike most stories, App persists state outside Solid/the fake transport entirely.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test'
import { createEffect, onCleanup } from 'solid-js'
import App from './App'
import { installFakeChatSocket } from './chat/_fakeChatSocket'
import { longFrames } from './chat/_transcriptFixtures'
import { setTransport } from './api'
import { fakeTransport } from './ui/_fakeTransport'
import { SAMPLE_ROWS } from './ui/_baseFixtures'
import { recheckUpdate } from './updateCheck'
import { DEFAULTS, markSettingsHydrated, setSettings, settings, type AppSettings } from './settings'
import { setWindowClear } from './app/useTransparentWindow'
import { THEME_NAMES } from '../../core/src/theme/tokens'
import { DESKTOPS, showDesktop, type Desktop } from './ui/_storyDesktop'

const meta = {
    title: 'App/App',
    component: App,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>

export default meta
type Story = StoryObj<typeof meta>

// Fixed px, not vh — same reasoning as GraphView.stories.tsx / Editor.stories.tsx: the
// Storybook preview iframe is short with the Controls panel open, and App fills its parent via
// the app shell's `height: 100%`.
const STORY_H = '760px'

const Frame = (props: { children: unknown }) => (
    <div style={{ height: STORY_H, width: '100%' }}>
        {props.children as never}
    </div>
)

/** A small seeded vault so the file tree and the graph home tab both have real content, not an
 *  empty vault's first-run state. Deliberately ROOT-level paths (not the shared fixture's own
 *  `projects/`/`eng/` folders): FileTree renders folders COLLAPSED by default, so a note inside
 *  one is invisible to a query until something expands it — a root file needs no interaction to
 *  prove the tree has real content. */
function seedVault(
    opts: {
        updateBehind?: number
        /** A `layout:` arrangement for this story; absent = the schema defaults. The store is
         *  module-level and shared by every story in the browser, so it is always reset. */
        layout?: Partial<AppSettings['layout']>
        /** The `homePage` setting for this story; absent = the graph. */
        homePage?: string
        /** Notes beside the sample ones, path to text. */
        notes?: Record<string, string>
        /** The vault's mods; absent = the transport's fixture. */
        mods?: []
    } = {},
): void {
    localStorage.clear()
    setSettings('homePage', opts.homePage ?? '')
    setSettings('layout', { ...DEFAULTS.layout, ...opts.layout })
    const names = SAMPLE_ROWS.map(r => r.file.name)
    const files: Record<string, string> = {
        ...Object.fromEntries(
            names.map(name => [
                `${name}.md`,
                `# ${name}\n\nNotes for **${name}**.\n`,
            ]),
        ),
        ...opts.notes,
    }
    setTransport(
        fakeTransport({
            files,
            mods: opts.mods,
            graph: {
                nodes: names.map(name => ({
                    id: `${name}.md`,
                    kind: 'note',
                    label: name,
                    folder: '',
                })),
                edges: [],
            },
            ...(opts.updateBehind
                ? {
                      updateStatus: {
                          available: true,
                          behind: opts.updateBehind,
                          localSha: 'abc1234',
                          remoteSha: 'def5678',
                          builtSha: 'abc1234',
                          dirty: false,
                      },
                  }
                : {}),
        }),
    )
    // updateCheck.ts's status is a MODULE-level signal shared by every story in this browser, so
    // re-read it against this story's transport — otherwise the banner one story shows would leak
    // into the next.
    recheckUpdate()
}

/** A fresh window: no persisted tabs, so App seeds one Knowledge Graph tab (the "tabs never
 *  empty" invariant — see the component header's Panes/Tabs section) — the app's actual home
 *  screen on first open. Asserts the real chrome mounted: the app shell, the sidebar's file
 *  tree (there is no "VAULT" eyebrow above it — removed 2026-08-28, see Sidebar.tsx's own
 *  header comment — so this checks the tree's `aria-label` instead), and the graph tab's
 *  transparent placeholder host (the real renderer lives in the always-mounted `.graph-floater`
 *  overlay, not inside the pane). */
export const Default: Story = {
    render: () => {
        seedVault()
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
        })
        expect(canvas.getByLabelText('Vault files')).toBeInTheDocument()
        await waitFor(() => {
            expect(
                canvasElement.querySelector(
                    '[data-graph-host], .graph-floater',
                ),
            ).not.toBeNull()
        })
        // The seeded vault's notes are real content, not an empty tree.
        await waitFor(() => {
            expect(canvas.getByText('Draft the roadmap')).toBeInTheDocument()
        })
    },
}

/** The whole app with an update available — the banner in its real place at the top of the
 *  editor column, over the graph tab's view bar, beside the sidebar's toolbar and the tab rail, so
 *  its height, inset and hairline can be checked against the chrome around it. */
export const WithUpdateBanner: Story = {
    render: () => {
        seedVault({ updateBehind: 5 })
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(
                canvas.getByText(/Bismuth update available/),
            ).toBeInTheDocument()
        })
    },
}

// Regression guard for #56 ("opening a file never replaces a pane"). The two removed
// `openFile` bypasses (a Bases card click, app-control's `openTab`) used to pass
// `newTab: true`, which routed to a function that, on an already-split active tab, filled
// the FOCUSED pane in place instead of opening a fresh tab. `onOpen` (App.tsx's
// `bismuth-open` handler) now always calls `openFile`, which never does that. NOTE: this
// asserts on both the `data-pane-content` attribute (the pane's content id) and each pane's
// rendered text, so the guard catches a rewrite either way.
export const OpenWithSplitKeepsPanes: Story = {
    render: () => {
        seedVault()
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
        })

        const noteA = 'Draft the roadmap.md'
        const noteB = 'Ship storybook coverage.md'

        // Open note A — the same path a wikilink/file-tree click/switcher result takes.
        window.dispatchEvent(new CustomEvent('bismuth-open', { detail: noteA }))
        await waitFor(() => {
            expect(
                canvasElement.querySelectorAll('[data-pane-leaf]').length,
            ).toBe(1)
        })

        // Split the focused pane (Mod+D) — the tab now holds two panes: A + an empty one.
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'd',
                code: 'KeyD',
                metaKey: true,
                bubbles: true,
                cancelable: true,
            }),
        )
        await waitFor(() => {
            expect(
                canvasElement.querySelectorAll('[data-pane-leaf]').length,
            ).toBe(2)
        })
        // Multi-pane tabs show a "N panes" chip label (tabBarLabel) instead of the content
        // name — the one handle that still identifies this tab once it's no longer active.
        await waitFor(() => {
            expect(canvas.getByText('2 panes')).toBeInTheDocument()
        })

        const chipsBefore =
            canvasElement.querySelectorAll('[data-tab-chip]').length
        const panesBefore = Array.from(
            canvasElement.querySelectorAll('[data-pane-leaf]'),
        ).map(el => el.textContent)
        const paneContentsBefore = Array.from(
            canvasElement.querySelectorAll('[data-pane-leaf]'),
        ).map(el => el.getAttribute('data-pane-content'))
        // Pins two things at once: the runtime hook actually exists (viewDrag's
        // reference geometry silently degrades without it), and note A really opened
        // before the split (the graph home tab also renders one pane).
        expect(paneContentsBefore.slice().sort()).toEqual(['::empty', noteA])

        // Fire the open event for a DIFFERENT note while this split tab is active and its
        // EMPTY pane is focused — the exact shape that used to clobber the focused pane.
        window.dispatchEvent(
            new CustomEvent('bismuth-open', { detail: { path: noteB } }),
        )
        // A fresh top-level tab must appear — not a rewrite of the focused pane in place.
        await waitFor(() => {
            expect(
                canvasElement.querySelectorAll('[data-tab-chip]').length,
            ).toBe(chipsBefore + 1)
        })

        // Re-activate the split tab (only the ACTIVE tab's panes stay mounted, so this is
        // the only way to see its DOM again) and confirm nothing in it changed.
        fireEvent.click(canvas.getByText('2 panes'))
        await waitFor(() => {
            const leaves = canvasElement.querySelectorAll('[data-pane-leaf]')
            expect(leaves.length).toBe(2)
            expect(Array.from(leaves).map(el => el.textContent)).toEqual(
                panesBefore,
            )
            expect(
                Array.from(leaves).map(el =>
                    el.getAttribute('data-pane-content'),
                ),
            ).toEqual(paneContentsBefore)
        })
        // Neither surviving pane was rewritten to hold the newly-opened note.
        expect(
            Array.from(canvasElement.querySelectorAll('[data-pane-leaf]')).some(
                el => el.textContent?.includes('Ship storybook coverage'),
            ),
        ).toBe(false)
    },
}

// The same guard for TOOL surfaces: New chat (Mod+Shift+C) on a split tab opens its own tab
// and leaves both panes as they were. Every tool surface (terminal, settings, graph, daemon,
// export, feedback) opens through the same `openTool` → `openFile` path.
// Opening from a "New tab" (one pane on the graph): the note takes that tab over, so the strip
// still holds one tab, now showing the note. Opening a second note from that note tab adds a tab.
// Mod+T never makes a second New tab: with one open, it focuses that one.
export const OpenFromNewTabReplacesIt: Story = {
    render: () => {
        seedVault()
        onCleanup(installFakeChatSocket([]))
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
        })
        const chips = () => canvasElement.querySelectorAll('[data-tab-chip]').length
        const contents = () =>
            Array.from(canvasElement.querySelectorAll('[data-pane-leaf]')).map(
                el => el.getAttribute('data-pane-content'),
            )
        await waitFor(() => {
            expect(contents()).toEqual(['::graph'])
        })
        expect(chips()).toBe(1)

        const noteA = 'Draft the roadmap.md'
        window.dispatchEvent(new CustomEvent('bismuth-open', { detail: noteA }))
        await waitFor(() => {
            expect(contents()).toEqual([noteA])
        })
        expect(chips()).toBe(1)

        const noteB = 'Ship storybook coverage.md'
        window.dispatchEvent(new CustomEvent('bismuth-open', { detail: noteB }))
        await waitFor(() => {
            expect(chips()).toBe(2)
        })
        await waitFor(() => {
            expect(contents()).toEqual([noteB])
        })

        // Mod+T opens a third tab on the graph; a new chat (Mod+Shift+C) from it fills that tab.
        const key = (k: string, shift = false) =>
            window.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: k,
                    code: `Key${k.toUpperCase()}`,
                    metaKey: true,
                    shiftKey: shift,
                    bubbles: true,
                    cancelable: true,
                }),
            )
        key('t')
        await waitFor(() => {
            expect(chips()).toBe(3)
            expect(contents()).toEqual(['::graph'])
        })
        // Mod+T on the New tab, or from a note tab while it is open, adds no second New tab.
        key('t')
        expect(chips()).toBe(3)
        fireEvent.click(canvasElement.querySelectorAll('[data-tab-chip]')[0]!)
        await waitFor(() => {
            expect(contents()).toEqual([noteA])
        })
        key('t')
        await waitFor(() => {
            expect(contents()).toEqual(['::graph'])
        })
        expect(chips()).toBe(3)
        key('C', true)
        await waitFor(() => {
            const now = contents()
            expect(now.length).toBe(1)
            expect(now[0]?.startsWith('::chat')).toBe(true)
        })
        expect(chips()).toBe(3)
    },
}

export const NewChatWithSplitKeepsPanes: Story = {
    render: () => {
        seedVault()
        // The new chat connects the moment it opens; the fake socket stands in for core's /chat.
        onCleanup(installFakeChatSocket([]))
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
        })
        const noteA = 'Draft the roadmap.md'
        window.dispatchEvent(new CustomEvent('bismuth-open', { detail: noteA }))
        await waitFor(() => {
            expect(
                Array.from(
                    canvasElement.querySelectorAll('[data-pane-leaf]'),
                ).map(el => el.getAttribute('data-pane-content')),
            ).toEqual([noteA])
        })
        const key = (k: string, shift = false) =>
            window.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: k,
                    code: `Key${k.toUpperCase()}`,
                    metaKey: true,
                    shiftKey: shift,
                    bubbles: true,
                    cancelable: true,
                }),
            )
        key('d')
        await waitFor(() => {
            expect(canvas.getByText('2 panes')).toBeInTheDocument()
        })
        const chipsBefore =
            canvasElement.querySelectorAll('[data-tab-chip]').length
        const contents = () =>
            Array.from(canvasElement.querySelectorAll('[data-pane-leaf]')).map(
                el => el.getAttribute('data-pane-content'),
            )
        const paneContentsBefore = contents()
        expect(paneContentsBefore.slice().sort()).toEqual(['::empty', noteA])

        key('C', true)
        await waitFor(() => {
            expect(
                canvasElement.querySelectorAll('[data-tab-chip]').length,
            ).toBe(chipsBefore + 1)
        })
        // The new tab is a single pane holding the chat.
        await waitFor(() => {
            const now = contents()
            expect(now.length).toBe(1)
            expect(now[0]?.startsWith('::chat')).toBe(true)
        })

        // Back on the split tab, both panes are exactly as they were.
        fireEvent.click(canvas.getByText('2 panes'))
        await waitFor(() => {
            expect(contents()).toEqual(paneContentsBefore)
        })
    },
}

/** Leave a long chat scrolled up in it for a note tab and come back: the chat tab remounts its
 *  transcript, and the same message is at the top at the same offset. Every chat replays the same
 *  120 exchanges from the fake socket. */
export const ChatKeepsScrollAcrossTabs: Story = {
    render: () => {
        seedVault()
        onCleanup(installFakeChatSocket(longFrames(120)))
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
        })
        const note = 'Draft the roadmap.md'
        window.dispatchEvent(new CustomEvent('bismuth-open', { detail: note }))
        const contents = () =>
            Array.from(canvasElement.querySelectorAll('[data-pane-leaf]')).map(
                el => el.getAttribute('data-pane-content'),
            )
        await waitFor(() => expect(contents()).toEqual([note]))
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'C',
                code: 'KeyC',
                metaKey: true,
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }),
        )
        const list = () =>
            canvasElement.querySelector<HTMLElement>('[data-chat-list]')
        await waitFor(
            () => expect(list()?.children.length ?? 0).toBeGreaterThan(200),
            { timeout: 5000 },
        )
        const frames = async (n: number) => {
            for (let i = 0; i < n; i++)
                await new Promise(r => requestAnimationFrame(r))
        }
        await frames(60)
        const ROW = 150
        const offsetOf = (l: HTMLElement) =>
            (l.children[ROW] as HTMLElement).offsetTop - l.offsetTop - l.scrollTop
        const l1 = list()!
        l1.scrollTop = (l1.children[ROW] as HTMLElement).offsetTop - l1.offsetTop + 20
        l1.dispatchEvent(new Event('scroll'))
        await frames(60)
        l1.dispatchEvent(new Event('scroll'))
        const before = offsetOf(l1)
        const chips = () => canvasElement.querySelectorAll<HTMLElement>('[data-tab-chip]')
        fireEvent.click(chips()[0]!)
        await waitFor(() => expect(contents()).toEqual([note]))
        await frames(10)
        fireEvent.click(chips()[chips().length - 1]!)
        await waitFor(
            () => {
                const l2 = list()
                expect(l2).not.toBeNull()
                expect(l2).not.toBe(l1)
                expect(Math.abs(offsetOf(l2!) - before)).toBeLessThanOrEqual(2)
            },
            { timeout: 5000 },
        )
        await frames(60)
        await expect(Math.abs(offsetOf(list()!) - before)).toBeLessThanOrEqual(2)
    },
}

/** `layout:` mirrored — sidebar on the RIGHT, rail on the LEFT, sections `[files, graph, toolbar]`
 *  (toolbar at the bottom with its hairline on top), no status bar. A note is open so the mini
 *  graph docks in the sidebar square; the play function checks the arrangement is real: the cells
 *  swapped edges, the status bar is gone, and the docked graph sits inside the right sidebar. */
export const MirroredLayout: Story = {
    render: () => {
        seedVault({
            layout: {
                sidebarSide: 'right',
                tabRailSide: 'left',
                sidebar: ['files', 'graph', 'toolbar'],
                statusBar: false,
            },
        })
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
        })
        window.dispatchEvent(
            new CustomEvent('bismuth-open', { detail: 'Draft the roadmap.md' }),
        )
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-pane-leaf]')).not.toBeNull()
        })
        const sidebar = canvasElement.querySelector<HTMLElement>(
            '[data-shell-cell="sidebar"]',
        )!
        const rail = canvasElement.querySelector<HTMLElement>(
            '[data-shell-cell="rail"]',
        )!
        const frame = canvasElement.querySelector<HTMLElement>(
            '[data-app-shell]',
        )!.getBoundingClientRect()
        await waitFor(() => {
            expect(
                Math.abs(sidebar.getBoundingClientRect().right - frame.right),
            ).toBeLessThan(2)
            expect(
                Math.abs(rail.getBoundingClientRect().left - frame.left),
            ).toBeLessThan(2)
            // no status bar → the grid reaches the bottom of the frame
            expect(
                Math.abs(sidebar.getBoundingClientRect().bottom - frame.bottom),
            ).toBeLessThan(2)
        })
        // the docked graph sits inside the right sidebar
        await waitFor(() => {
            const f = canvasElement
                .querySelector<HTMLElement>('[data-graph-floater]')!
                .getBoundingClientRect()
            const s = sidebar.getBoundingClientRect()
            expect(f.left).toBeGreaterThanOrEqual(s.left - 1)
            expect(f.right).toBeLessThanOrEqual(s.right + 1)
        })
    },
}

/** The sidebar without its `files` section: a new note, folder and base have no file tree to be made
 *  in, so the app makes them at the vault root, opens the note and the base, and names the folder in
 *  a toast. */
export const NewItemsWithoutTheFileTree: Story = {
    render: () => {
        seedVault({ layout: { sidebar: ['toolbar', 'graph'] } })
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-sidebar-toolbar]')).not.toBeNull()
        })
        expect(canvasElement.querySelector('[data-ft-path]')).toBeNull()
        const create = async (item: RegExp) => {
            await userEvent.click(within(canvasElement).getByRole('button', { name: /^create new/i }))
            await userEvent.click(
                await waitFor(() => {
                    const row = [...document.querySelectorAll<HTMLElement>('[data-popover-row]')].find(r =>
                        item.test(r.textContent?.trim() ?? ''),
                    )
                    expect(row).toBeDefined()
                    return row!
                }),
            )
        }
        const pane = (path: string) =>
            waitFor(() =>
                expect(
                    canvasElement.querySelector(`[data-pane-content="${path}"]`),
                ).not.toBeNull(),
            )
        await create(/^new note$/i)
        await pane('Untitled.md')
        await create(/^new folder/i)
        await screen.findByText('Created New Folder')
    },
}

/** Boot the app on a seeded vault with `layout` applied, open a note so the sidebar's mini graph
 *  docks, and hand back the real geometry the arrangement stories assert on. */
async function openArranged(canvasElement: HTMLElement) {
    await waitFor(() => {
        expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
    })
    window.dispatchEvent(new CustomEvent('bismuth-open', { detail: 'Draft the roadmap.md' }))
    await waitFor(() => {
        expect(canvasElement.querySelector('[data-pane-leaf]')).not.toBeNull()
        expect(canvasElement.querySelector('[data-graph-floater]')).not.toBeNull()
    })
    // `[data-pane-leaf]` is there as soon as the pane's Suspense FALLBACK is, long before the
    // lazy Editor chunk lands. Without this every arrangement story could settle (and be shot) with
    // an empty pane while its layout assertions passed. A real lazy chunk load: more than 1s.
    await waitFor(
        () => {
            expect(canvasElement.querySelector('.cm-content')).not.toBeNull()
        },
        { timeout: 5000 },
    )
    const rect = (sel: string) => canvasElement.querySelector<HTMLElement>(sel)!
    return {
        frame: rect('[data-app-shell]'),
        sidebar: rect('[data-shell-cell="sidebar"]'),
        main: rect('[data-shell-cell="main"]'),
        rail: rect('[data-shell-cell="rail"]'),
        toolbar: rect('[data-sidebar-toolbar]'),
        graph: rect('[data-graph-floater]'),
        files: rect('[data-ft-path]'),
    }
}

/** The three grid cells' left edges, left to right, as names. */
const cellOrder = (els: { sidebar: HTMLElement; main: HTMLElement; rail: HTMLElement }) =>
    (['sidebar', 'main', 'rail'] as const)
        .map(k => [k, els[k].getBoundingClientRect().left] as const)
        .sort((a, b) => a[1] - b[1])
        .map(([k]) => k)

const arranged = (layout: Partial<AppSettings['layout']>) => () => {
    seedVault({ layout })
    return (
        <Frame>
            <App />
        </Frame>
    )
}

/** Sidebar moved to the right edge; the rail defaults right too, so the sidebar is outermost:
 *  editor | rail | sidebar, the sidebar's hairline on its editor-facing (left) edge. */
export const SidebarRight: Story = {
    render: arranged({ sidebarSide: 'right' }),
    play: async ({ canvasElement }) => {
        const e = await openArranged(canvasElement)
        await waitFor(() => expect(cellOrder(e)).toEqual(['main', 'rail', 'sidebar']))
        const cs = getComputedStyle(e.sidebar.querySelector('aside')!)
        expect(cs.borderLeftWidth).toBe('1px')
        expect(cs.borderRightWidth).toBe('0px')
    },
}

/** Tab rail moved to the left edge; the sidebar defaults left too, so the sidebar is outermost:
 *  sidebar | rail | editor, hairline on the sidebar's right edge. */
export const RailLeft: Story = {
    render: arranged({ tabRailSide: 'left' }),
    play: async ({ canvasElement }) => {
        const e = await openArranged(canvasElement)
        await waitFor(() => expect(cellOrder(e)).toEqual(['sidebar', 'rail', 'main']))
        const cs = getComputedStyle(e.sidebar.querySelector('aside')!)
        expect(cs.borderRightWidth).toBe('1px')
        expect(cs.borderLeftWidth).toBe('0px')
    },
}

/** Sidebar and rail both on the left: columns sidebar | rail | editor, hairline on the sidebar's
 *  right edge. */
export const BothLeft: Story = {
    render: arranged({ sidebarSide: 'left', tabRailSide: 'left' }),
    play: async ({ canvasElement }) => {
        const e = await openArranged(canvasElement)
        await waitFor(() => expect(cellOrder(e)).toEqual(['sidebar', 'rail', 'main']))
        const cs = getComputedStyle(e.sidebar.querySelector('aside')!)
        expect(cs.borderRightWidth).toBe('1px')
        expect(cs.borderLeftWidth).toBe('0px')
    },
}

/** Sidebar and rail both on the right: columns editor | rail | sidebar, hairline on the sidebar's
 *  left (editor-facing) edge. */
export const BothRight: Story = {
    render: arranged({ sidebarSide: 'right', tabRailSide: 'right' }),
    play: async ({ canvasElement }) => {
        const e = await openArranged(canvasElement)
        await waitFor(() => expect(cellOrder(e)).toEqual(['main', 'rail', 'sidebar']))
        const cs = getComputedStyle(e.sidebar.querySelector('aside')!)
        expect(cs.borderLeftWidth).toBe('1px')
        expect(cs.borderRightWidth).toBe('0px')
    },
}

/** Sidebar order files, graph, toolbar: the file tree on top, the filled graph square below it,
 *  and the toolbar band as the bottom row of the column. */
export const ToolbarLast: Story = {
    render: arranged({ sidebar: ['files', 'graph', 'toolbar'] }),
    play: async ({ canvasElement }) => {
        const e = await openArranged(canvasElement)
        await waitFor(() => {
            const f = e.files.getBoundingClientRect()
            const g = e.graph.getBoundingClientRect()
            const t = e.toolbar.getBoundingClientRect()
            expect(f.top).toBeLessThan(g.top)
            expect(g.bottom).toBeLessThanOrEqual(t.top + 1)
            expect(Math.abs(t.bottom - e.sidebar.getBoundingClientRect().bottom)).toBeLessThan(2)
        })
    },
}

/** Sidebar order graph, files, toolbar: the graph square at the very top of the column, the file
 *  tree under it, toolbar band last. */
export const GraphFirst: Story = {
    render: arranged({ sidebar: ['graph', 'files', 'toolbar'] }),
    play: async ({ canvasElement }) => {
        const e = await openArranged(canvasElement)
        await waitFor(() => {
            const f = e.files.getBoundingClientRect()
            const g = e.graph.getBoundingClientRect()
            const t = e.toolbar.getBoundingClientRect()
            expect(g.bottom).toBeLessThanOrEqual(f.top + 1)
            expect(f.bottom).toBeLessThanOrEqual(t.top + 1)
            expect(g.top).toBeLessThan(e.sidebar.getBoundingClientRect().top + 40)
        })
    },
}

/** `statusBar: false` — no bottom strip, so the sidebar column runs to the very bottom of the
 *  frame. */
export const NoStatusBar: Story = {
    render: arranged({ statusBar: false }),
    play: async ({ canvasElement }) => {
        const e = await openArranged(canvasElement)
        await waitFor(() => {
            expect(
                Math.abs(
                    e.sidebar.getBoundingClientRect().bottom - e.frame.getBoundingClientRect().bottom,
                ),
            ).toBeLessThan(2)
        })
    },
}

/** `layout.sidebar: [toolbar, files]` — no `graph` section, so with a note open there is no docked
 *  mini graph anywhere: the always-mounted floater is parked (invisible, inert). */
export const GraphNotDocked: Story = {
    render: () => {
        seedVault({ layout: { sidebar: ['toolbar', 'files'] } })
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull()
        })
        window.dispatchEvent(
            new CustomEvent('bismuth-open', { detail: 'Draft the roadmap.md' }),
        )
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-pane-leaf]')).not.toBeNull()
        })
        const floater = canvasElement.querySelector<HTMLElement>('[data-graph-floater]')
        expect(floater).not.toBeNull()
        await waitFor(() => {
            const cs = getComputedStyle(floater!)
            expect(cs.visibility).toBe('hidden')
            expect(cs.pointerEvents).toBe('none')
        })
    },
}

const START_NOTE = `Today is for the roadmap. Everything else can wait until it is out.

## Open now
- [[Draft the roadmap]]
- [[Ship storybook coverage]]

## This week
- [ ] send the draft round
- [ ] book the room for Friday
`

/** Choosing what a new tab opens (`homePage`). Right-click a tab or a file row and pick **Use as new
 *  tab page**: Mod+T, and closing the last tab, open it from then on. The same menu on the chosen
 *  page puts the graph back. The play picks `Start.md`, opens a new tab on it, opens a note from it
 *  (which takes its place, as from the graph), and leaves the app on the chosen page to try. */
export const ChooseTheNewTabPage: Story = {
    render: () => {
        seedVault({ notes: { 'Start.md': START_NOTE } })
        return (
            <Frame>
                <App />
            </Frame>
        )
    },
    play: async ({ canvasElement }) => {
        const chips = () => canvasElement.querySelectorAll<HTMLElement>('[data-tab-chip]')
        const contents = () =>
            Array.from(canvasElement.querySelectorAll('[data-pane-leaf]')).map(el =>
                el.getAttribute('data-pane-content'),
            )
        const open = (path: string) =>
            window.dispatchEvent(new CustomEvent('bismuth-open', { detail: path }))
        const newTab = () =>
            window.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 't',
                    code: 'KeyT',
                    metaKey: true,
                    bubbles: true,
                    cancelable: true,
                }),
            )
        const pick = async (label: string) => {
            const active = Array.from(chips()).at(-1)!
            fireEvent.contextMenu(active, { clientX: 700, clientY: 200 })
            await userEvent.click(await screen.findByText(label))
        }
        const note = 'Draft the roadmap.md'

        await waitFor(() => expect(contents()).toEqual(['::graph']))
        await waitFor(() => {
            expect(within(canvasElement).getByText('Start')).toBeInTheDocument()
        })
        open('Start.md')
        await waitFor(() => expect(contents()).toEqual(['Start.md']))
        await pick('Use as new tab page')
        await waitFor(() => expect(settings.homePage).toBe('Start.md'))

        // A note opened from the chosen page takes its place, and Mod+T brings the page back beside it.
        open(note)
        await waitFor(() => expect(contents()).toEqual([note]))
        expect(chips().length).toBe(1)
        newTab()
        await waitFor(() => expect(contents()).toEqual(['Start.md']))
        expect(chips().length).toBe(2)
        newTab()
        expect(chips().length).toBe(2)

        // Cleared, a new tab is the graph again; picked once more, the story ends on the page.
        await pick('Reset new tab page')
        await waitFor(() => expect(settings.homePage).toBe(''))
        newTab()
        await waitFor(() => expect(contents()).toEqual(['::graph']))
        open('Start.md')
        await waitFor(() => expect(contents()).toEqual(['Start.md']))
        setSettings('homePage', 'Start.md')
    },
}

type TransparentArgs = { theme: string; transparentMode: boolean; transparency: number; transparencyBlur: number; desktop: Desktop }

/** Transparent mode over a drawn desktop, with the three settings and the theme as controls: the whole
 *  app, a note open beside the file tree. In the Mac app the window server blurs the real desktop. */
export const TransparentMode: StoryObj<TransparentArgs> = {
    args: {
        theme: 'ink',
        transparentMode: true,
        transparency: DEFAULTS.appearance.transparency,
        transparencyBlur: DEFAULTS.appearance.transparencyBlur,
        desktop: 'hills',
    },
    argTypes: {
        theme: { control: 'select', options: [...THEME_NAMES] },
        transparency: { control: { type: 'range', min: 5, max: 60 } },
        transparencyBlur: { control: { type: 'range', min: 0, max: 60 } },
        desktop: { control: 'select', options: [...DESKTOPS] },
    },
    render: args => {
        seedVault({
            mods: [],
            notes: {
                'Weekly plan.md': [
                    '# Weekly plan', '',
                    'Finish the **roadmap** draft, then read [[Draft the roadmap]] once more. #planning', '',
                    '## Tasks', '', '- [ ] Book the train [due 2027-01-04] [high]', '- [x] Send the invoice', '',
                    '## Notes', '', '> [!tip] Keep mornings free', '> The best hours go to writing.', '',
                    '| day | plan |', '| --- | --- |', '| Monday | outline |', '| Tuesday | first draft |', '',
                    '```ts', 'const days = plan.filter(d => d.free)', '```', '',
                ].join('\n'),
            },
        })
        const before = { ...settings.appearance }
        // no server answers here, and the app projects no colours until its settings are read
        markSettingsHydrated()
        createEffect(() => {
            setSettings('appearance', {
                theme: args.theme,
                transparentMode: args.transparentMode,
                transparency: args.transparency,
                transparencyBlur: args.transparencyBlur,
            })
            // the Mac shell clears the window; here the drawn desktop is what lies under it
            setWindowClear(args.transparentMode)
            showDesktop(args.desktop, args.transparencyBlur)
        })
        onCleanup(() => {
            setWindowClear(false)
            showDesktop(null)
            setSettings('appearance', before)
        })
        return (
            <div style={{ height: '100vh', width: '100%' }}>
                <App />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const root = getComputedStyle(document.documentElement)
        await waitFor(() => expect(canvasElement.querySelector('[data-app-shell]')).not.toBeNull())
        window.dispatchEvent(new CustomEvent('bismuth-open', { detail: 'Weekly plan.md' }))
        await waitFor(() => expect(canvasElement.querySelector('.cm-content')?.textContent).toContain('Book the train'))
        await waitFor(() => expect(root.getPropertyValue('--clear-ground').trim()).toBe('none'))
        expect(getComputedStyle(canvasElement.querySelector('.cm-editor')!).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    },
}
