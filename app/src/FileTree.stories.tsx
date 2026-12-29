// Visual spec for <FileTree> — the sidebar vault tree: ASCII-connector rows (`|--` / `` `-- ``),
// typed folder/file glyphs, sliding folder disclosure, the AI-visibility badge, and the muted
// system entries (`.daemon` / `.settings`) that sink to the bottom of their level.
//
// WHY THIS FILE EXISTS: `.ft-*` moved from the global App.css into FileTree.module.css, which
// HASHES every class name. A class left behind as a string literal still compiles and still
// renders — it just matches nothing, and the tree silently loses its styling. Nothing else in the
// repo can see that: typecheck reads no CSS, and Bun resolves `solid-js/web` to its server build
// so no unit test can mount this component. `bench/cssBaseline.ts` reads computed styles off
// Storybook, so these stories ARE the gate — before them, FileTree had no story at all and the
// migration was unprotected.
//
// FIXTURE SEAM: `FileTree` fetches `GET /tree` through `api` on mount, and the Storybook-wide
// `fakeTransport` (.storybook/preview.ts) derives its tree from `SAMPLE_ROWS` — a FLAT list of
// files with no directories, which would exercise no folder row, no disclosure and no connector
// depth. Each story therefore layers `setTransport(fakeTransport({ tree: TREE }))` on top, the
// same pattern SheetView.stories.tsx and editor/InkOverlay.stories.tsx use. `tree` is a
// first-class seed field of the shared fake (ui/_fakeTransport.ts), not a bespoke transport.
//
// WHAT NEEDS `play` AND WHY: `open` (folder expanded) and `editing` (inline rename) are INTERNAL
// signals of FileTree with no prop to seed them — `open` starts as an empty Set, and `editing` is
// only ever set from the context menu's Rename row. They are unreachable declaratively, so those
// two stories drive the real DOM the way a user would rather than hand-writing markup: a story
// that renders its own `<div class="ft-row">` would prove nothing about the component. `active`
// and `drop-target` ARE props, so their stories stay declarative.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { type JSX } from 'solid-js'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { FileTree } from './FileTree'
import { setTransport } from './api'
import { fakeTransport } from './ui/_fakeTransport'
import { hoverProps } from './ui/_hoverRules'
import { settings, setSettings } from './settings'
import { themeOfFile } from './fileTheme'
import { toasts, dismissToast } from './ui/toastStore'
import { ToastHost } from './ui/ToastHost'
import { createViewDrag } from './dnd/viewDrag'
import { renameEntries } from './fileTreeOps'
import { SETTINGS_FILE } from './tabIds'
import type { TreeEntry } from '../../core/src/graph'
import type { NativeDragDetail } from './nativeDrop'

// A vault with the four row shapes the component distinguishes: folders, files, the visibility
// tiers, and the two runtime-managed system entries. `buildTree` (fileTreeModel.ts) infers
// intermediate directories from the paths, so a dir entry is only listed where it carries its own
// metadata (system flag, label override, resolved visibility).
const TREE: TreeEntry[] = [
    { path: 'projects', kind: 'dir' },
    { path: 'projects/Internship.md', kind: 'file' },
    { path: 'projects/Project Roadmap.md', kind: 'file' },
    // "chat-only" is the milder tier: muted badge, row otherwise normal.
    { path: 'projects/Standup.md', kind: 'file', visibility: 'chat-only' },
    { path: 'reading', kind: 'dir' },
    { path: 'reading/Essay.md', kind: 'file' },
    { path: 'reading/Reading List.md', kind: 'file' },
    // A folder resolved to "hidden" — the danger-tinted badge, cascading onto its children.
    { path: 'journal', kind: 'dir', visibility: 'hidden' },
    { path: 'journal/2026-08-16.md', kind: 'file', visibility: 'hidden' },
    { path: 'Housing.md', kind: 'file' },
    { path: 'Budget.sheet', kind: 'file' },
    // The system pair: both render muted + italic and sort to the bottom of the level.
    { path: '.daemon', kind: 'dir', isSystemFolder: true, label: 'bismuth' },
    { path: SETTINGS_FILE, kind: 'file' },
]

const noop = () => {}
/** No sidebar drag is in flight in most stories, so nothing is a drop target. */
const noDrop = () => null

/** Counts `startItemDrag` calls for `RenameBlocksRowDrag` below — reset in that story's `render`,
 *  read in its `play`. A module-level binding rather than a Storybook `fn()` mock because both
 *  closures just need one shared counter. */
let dragStarts = 0

/** The sidebar's real width, so connector prefixes and row truncation read as they ship. */
function Sidebar(props: { children: JSX.Element }) {
    return <div style={{ width: '260px' }}>{props.children}</div>
}

const meta = {
    title: 'App/FileTree',
    component: FileTree,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof FileTree>

export default meta
type Story = StoryObj<typeof meta>

/** The tree at rest, every folder collapsed. Covers the row grid (`ft-row`), the connector
 *  prefixes (`ui/ascii/TreeBranch`), the typed glyphs (`ft-icon`), both visibility badge tiers
 *  (`ft-visibility-badge`, plus its `hidden` danger variant on `journal`), the muted `system`
 *  rows (`.daemon`, `.settings`), and the collapsed disclosure wrapper (`ft-collapse` at 0fr with
 *  `ft-collapse-inner` clipping it) — the folder subtrees are in the DOM but measure zero. */
export const Default: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    // A system row must still get its hover cue. `.ft-row.system` and `.ft-row:hover` are both
    // (0,2,0), so SOURCE ORDER decides who wins `color` — and the system rule once sat last, which
    // left `.settings` / `.daemon` with no cue at all (the hover background that used to reach them
    // was removed). `:hover` cannot be held from a play(), so read the live CSSOM instead: the hover
    // rule must set `color` on the row AND be the last rule that matches the row and sets `color`.
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const colorRules = (row: Element): string[] => {
            const out: string[] = []
            const walk = (list: CSSRuleList) => {
                for (const r of Array.from(list)) {
                    if (r instanceof CSSStyleRule) {
                        if (!r.style.getPropertyValue('color')) continue
                        const hit = r.selectorText
                            .split(',')
                            .map(x => x.trim())
                            .filter(x => !x.includes('ft-icon'))
                            .some(x => {
                                try {
                                    return row.matches(x.replace(/:hover/g, ''))
                                } catch {
                                    return false
                                }
                            })
                        if (hit) out.push(r.selectorText)
                    } else if ('cssRules' in r)
                        walk((r as CSSGroupingRule).cssRules)
                }
            }
            for (const sheet of Array.from(document.styleSheets)) {
                try {
                    walk(sheet.cssRules)
                } catch {
                    /* a cross-origin sheet: not ours */
                }
            }
            return out
        }
        for (const label of [/bismuth/, /settings/]) {
            const text = await canvas.findByText(label)
            const row = text.closest('div') ?? text
            await expect(hoverProps(row, 'color')).toContain('color')
            const rules = colorRules(row)
            await expect(rules[rules.length - 1]).toContain(':hover')
        }
    },
}

/** A folder expanded. The ONLY story that reaches the `open` state class — `ft-collapse` flips
 *  0fr→1fr and its children mount, so this is also the only one that renders depth-1 connector
 *  prefixes (`|--` for middle children, `` `-- `` for the last). `open` lives in an internal
 *  signal with no prop, so the story clicks the real folder row. */
export const FolderOpen: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // testing-library matches on an element's DIRECT text-node children only, so the row div
        // matches as "projects" — the `|--` connector lives in a child <span> and is not folded in,
        // and the wrapper divs contribute no text of their own. One hit, no ambiguity.
        await userEvent.click(await canvas.findByText(/projects/))
        await waitFor(() => canvas.getByText(/Internship/))
    },
}

/** The open note's row, highlighted via the `activeFile` prop (accent fill + glow, and the icon
 *  takes the accent too). Declarative — `activeFile` is a real prop, so no interaction needed. */
export const ActiveFile: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    activeFile="Housing.md"
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
}

/** Mid-drag: `dropHighlight` names the folder under the pointer, tinting that row. Also
 *  declarative — the prop is the drag controller's read seam (App's dnd/viewDrag), so a story can
 *  pose the state without simulating a pointer drag. */
export const DropTarget: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={() => 'reading'}
                />
            </Sidebar>
        )
    },
}

/** Multi-select: three rows marked via Cmd-click, the state Delete and drag-many operate on.
 *  Like `open` and `editing`, the selection lives in an internal signal with no prop, so the story
 *  drives real clicks. `fireEvent.click` with `metaKey` is the route — `userEvent.click` would need
 *  a held-modifier sequence, and the component reads `e.metaKey || e.ctrlKey` straight off the
 *  event, so a plain synthetic click carrying the flag is exactly what a real Cmd-click delivers.
 *
 *  This story is the whole reason the `.ft-row.selected` rule now exists: the selection logic was
 *  already complete and correct, but nothing rendered it, so the feature looked broken. Without a
 *  story reaching this state the computed-style gate could never have told the difference between
 *  "selected rows are styled" and "selected rows are styled by nothing". */
export const MultiSelected: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    activeFile="Housing.md"
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // Budget and Housing are top-level files, so they need no folder expanded first. Housing is
        // also `activeFile`, which is the point: a row that is BOTH active and selected must still read
        // as active, and only a story holding both states at once can show that.
        fireEvent.click(await canvas.findByText(/Budget/), { metaKey: true })
        fireEvent.click(await canvas.findByText(/Housing/), { metaKey: true })
        await waitFor(() =>
            expect(
                canvasElement.querySelectorAll('[class*="selected"]').length,
            ).toBe(2),
        )
    },
}

/** Inline rename (`ft-edit-input`): the accent-bordered input sitting in place of a row's label.
 *  `editing` is an internal signal set only from the context menu, so the story takes the real
 *  route — right-click the row, then activate Rename. `fireEvent.contextMenu` carries explicit
 *  client coordinates because the menu positions itself from them; a synthesized right-click at
 *  0,0 would pin the menu to the viewport corner. */
export const Renaming: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        fireEvent.contextMenu(await canvas.findByText(/Housing/), {
            clientX: 150,
            clientY: 120,
        })
        // The context menu renders through a Portal into the body, outside the canvas.
        await userEvent.click(await within(document.body).findByText('Rename'))
        await waitFor(() => canvas.getByDisplayValue('Housing'))
    },
}

/** Regression cover for the row's drag-start guard (`Level`'s `onRowPointerDown` in FileTree.tsx):
 *  a press inside the OPEN rename input must place the caret, never start a row-drag of the note
 *  being renamed. The row starts a drag on `onPointerDown`, a different event from the `onClick`
 *  the input already stops — so the input declares the pointerdown as its own too (its own
 *  `onPointerDown` stops propagation), rather than the row DOM-matching a hashed class name to
 *  find out whether the press landed inside the input.
 *
 *  `startItemDrag` is the row's only drag entry point, so counting its calls is a direct proof.
 *  The first press (an ORDINARY, non-editing row) is a sanity check that the counter is wired to
 *  something real — without it, the zero-count assertion on the input press would pass even if
 *  `startItemDrag` were never wired up at all. */
export const RenameBlocksRowDrag: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        dragStarts = 0
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={() => {
                        dragStarts++
                    }}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)

        // Sanity check: pressing an ordinary (non-editing) row DOES reach startItemDrag, so the
        // "unchanged" assertion below is proving something rather than trivially passing.
        fireEvent.pointerDown(await canvas.findByText(/Budget/), {
            button: 0,
        })
        await waitFor(() => expect(dragStarts).toBe(1))

        // Enter rename on Housing, same route as the Renaming story above.
        fireEvent.contextMenu(await canvas.findByText(/Housing/), {
            clientX: 150,
            clientY: 120,
        })
        // The context menu renders through a Portal into the body, outside the canvas.
        await userEvent.click(await within(document.body).findByText('Rename'))
        const input = await canvas.findByDisplayValue('Housing')

        // A press placing the caret inside the open rename input must not register as a row-drag.
        fireEvent.pointerDown(input, { button: 0 })
        expect(dragStarts).toBe(1) // unchanged
    },
}

/** Captures every `uploadAsset(targetPath, bytes)` call for `NativeOsDropUpload` below — reset in
 *  that story's `render`, read in its `play`. */
let uploads: { target: string; bytes: ArrayBuffer }[] = []

/** Task 3: dropping OS files onto the tree (Tauri's native-drag path — `bismuth-native-drag`,
 *  nativeDrop.ts) uploads each into the folder under the cursor and skips anything the tree
 *  doesn't list. This is the ONLY story exercising `bismuth-native-drag` end to end (not just the
 *  drop-affordance highlight Terminal.stories.tsx covers): `@tauri-apps/plugin-fs`'s `readFile`
 *  calls the real Tauri IPC bridge, which throws outside an actual Tauri window — `mockIPC` (the
 *  package's own testing seam, `@tauri-apps/api/mocks`) intercepts `plugin:fs|read_file` so the
 *  real upload code path runs against fake bytes instead of a special test-only seam in FileTree
 *  itself. `isTauri()` is false in this browser tab either way, which is fine: nothing here reads
 *  it — the native-drag LISTENER is unconditional (the event just never fires in a real browser
 *  outside a test dispatching it by hand, exactly as Terminal.stories.tsx:208 already does). */
export const NativeOsDropUpload: Story = {
    render: () => {
        uploads = []
        setTransport(
            fakeTransport({
                tree: TREE,
                onUpload: (target, bytes) => {
                    uploads.push({ target, bytes })
                },
            }),
        )
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await canvas.findByText(/reading/)
        const row = canvasElement.querySelector('[data-drop-folder="reading"]')
        if (!(row instanceof HTMLElement))
            throw new Error('reading row (data-drop-folder) not found')
        const r = row.getBoundingClientRect()
        const point = { x: r.left + r.width / 2, y: r.top + r.height / 2 }

        mockIPC(cmd => {
            if (cmd !== 'plugin:fs|read_file') return null
            // A plain byte array — plugin-fs's readFile accepts either an ArrayBuffer or a
            // plain array from the (mocked) backend and wraps it in a Uint8Array either way.
            return Array.from(new TextEncoder().encode('fake-photo-bytes'))
        })
        try {
            const fire = (detail: NativeDragDetail) =>
                window.dispatchEvent(
                    new CustomEvent('bismuth-native-drag', { detail }),
                )
            fire({ type: 'enter', paths: [], ...point })
            fire({
                type: 'drop',
                paths: [
                    '/Users/x/Desktop/photo.png',
                    '/Users/x/Desktop/archive.zip',
                ],
                ...point,
            })

            await waitFor(() => expect(uploads.length).toBe(1))
            // Lands INSIDE the folder the cursor was over, keeping its own basename.
            expect(uploads[0].target).toBe('reading/photo.png')
            // Real bytes were read through the (mocked) fs plugin, not a stub/empty buffer.
            expect(uploads[0].bytes.byteLength).toBeGreaterThan(0)
            // The rejected .zip never reached uploadAsset at all.
            expect(uploads.some(u => u.target.includes('archive'))).toBe(false)
        } finally {
            clearMocks()
        }
    },
}

/** Right-click a file or folder, **Set Icon…**: the picker lists emoji and icons together, and the one picked
 *  is the row's icon. The play gives a note one emoji by search and Enter, and a folder another by a click. */
export const SetIconToEmoji: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: [...TREE] }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const body = within(document.body)
        const openPicker = async (label: RegExp, name: string) => {
            fireEvent.contextMenu(await canvas.findByText(label))
            await userEvent.click(await body.findByText('Set Icon…'))
            return body.findByPlaceholderText(`Set icon or emoji — ${name}`)
        }
        const field = await openPicker(/Housing/, 'Housing.md')
        // the icon library loads on first use
        await body.findByRole('button', { name: 'red heart' })
        await userEvent.type(field, 'house with garden')
        await userEvent.keyboard('{Enter}')
        await canvas.findByText('🏡')

        await openPicker(/reading/, 'reading')
        await userEvent.click(await body.findByRole('button', { name: 'fire' }))
        await canvas.findByText('🔥')
        await waitFor(() =>
            expect(body.queryByPlaceholderText(/^Set icon/)).toBeNull(),
        )
    },
}

/** Task 7's #44 regression guard. CodeMirror's own `historyKeymap` sets `preventDefault` but not
 *  `stopPropagation` on Mod-z/Mod-Shift-z, so a REDO keystroke still bubbles to this window-level
 *  listener after CodeMirror has already handled it. Before the `matchesKeybinding` migration this
 *  listener matched Mod-Shift-Z too, because `.toLowerCase()` folds the shifted `"Z"` back to `"z"`
 *  regardless of Shift — silently eating the redo as a (usually no-op) "restore last deleted file"
 *  whenever focus wasn't on an editable element. `matchesKeybinding` matches modifiers EXACTLY, so
 *  `undo-delete`'s default `Mod+Z` does not match a `shiftKey: true` event — this story proves that
 *  by deleting a file and confirming Cmd+Shift+Z does NOT bring it back (only Cmd+Z, proven above,
 *  does). It fails against any implementation that folds Shift back into a bare key comparison. */
export const ShiftUndoDoesNotRestore: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        fireEvent.click(await canvas.findByText(/Housing/), { metaKey: true })
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'Delete',
                code: 'Delete',
                bubbles: true,
            }),
        )
        await waitFor(() => expect(canvas.queryByText(/Housing/)).toBeNull())

        // A real shifted Mod+Z reports an UPPERCASE key — faithfully reproduced here, not "Z" typed
        // as a stand-in for "shift held".
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'Z',
                code: 'KeyZ',
                metaKey: true,
                shiftKey: true,
                bubbles: true,
            }),
        )
        // No positive signal to await for a guard that must do nothing — give the (mocked, in-
        // memory) restore round trip, which resolves in a couple of microtasks, ample room to have
        // shown up if the guard had failed.
        await new Promise(r => setTimeout(r, 100))
        expect(canvas.queryByText(/Housing/)).toBeNull()
    },
}

/** Task 7: a rebind of `undo-delete` takes effect immediately (`FileTree` reads
 *  `settings.keybindings['undo-delete']` fresh on every keydown, never a value captured at mount)
 *  and the OLD combo stops working — the third acceptance case (a rebind "moves" the shortcut). */
export const RebindingUndoDeleteMovesIt: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const restore = settings.keybindings['undo-delete']
        // a real key lands on an element, never on the window itself
        setSettings('keybindings', 'undo-delete', 'Mod+Shift+R')
        try {
            fireEvent.click(await canvas.findByText(/Housing/), {
                metaKey: true,
            })
            document.body.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'Delete',
                    code: 'Delete',
                    bubbles: true,
                }),
            )
            await waitFor(() => expect(canvas.queryByText(/Housing/)).toBeNull())

            // The OLD combo (Mod+Z) no longer restores.
            document.body.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'z',
                    code: 'KeyZ',
                    metaKey: true,
                    bubbles: true,
                }),
            )
            await new Promise(r => setTimeout(r, 100))
            expect(canvas.queryByText(/Housing/)).toBeNull()

            // The NEW combo (Mod+Shift+R) does.
            document.body.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'r',
                    code: 'KeyR',
                    metaKey: true,
                    shiftKey: true,
                    bubbles: true,
                }),
            )
            await waitFor(() => canvas.getByText(/Housing/))
        } finally {
            // The settings store is module-level and shared by every story in the run.
            setSettings('keybindings', 'undo-delete', restore)
        }
    },
}

/** Task 7's acceptance case (1): the default `undo-delete` combo (Mod+Z) restores the last
 *  deleted file. Selection is established the same harness-supported way `MultiSelected` does —
 *  a Cmd-click, never a plain click. A plain click COLLAPSES any selection to a single active
 *  file with `selected().size === 0`, so the subsequent Delete becomes a silent no-op — exactly
 *  why the previous attempt at this story went red: nothing was ever deleted, so there was
 *  nothing on the undo stack for Mod+Z to restore. Deliberately one row, not `MultiSelected`'s
 *  two: `undoLastDelete` (FileTree.tsx) pops exactly ONE entry off the LIFO undo stack per
 *  keydown, so a two-row delete would need two Mod+Z presses to fully round-trip — asserting both
 *  rows back after a single dispatched keydown would test a press count this story never sends.
 *  The row's absence is asserted right after Delete, BEFORE Mod+Z runs at all, so a future no-op
 *  delete fails loudly here instead of being masked by an unrelated restore path.
 *
 *  `undo-delete` is pinned to its literal default ('Mod+Z') for the duration, same defensive
 *  shape `RebindingUndoDeleteMovesIt` already uses — `settings.ts` seeds the store by merging
 *  `readCache(SETTINGS_CACHE_KEY)` (an actual browser `localStorage` blob) over DEFAULTS, and
 *  that storage persists across every story and every `verify` run against this same long-lived
 *  Storybook tab. Assuming the ambient binding was still the shipped default (rather than pinning
 *  it) is exactly the kind of unchecked assumption this story exists to avoid. */
export const UndoDeleteRestoresFile: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const restore = settings.keybindings['undo-delete']
        setSettings('keybindings', 'undo-delete', 'Mod+Z')
        // Query the runtime `data-ft-path` hook, never rendered text — the label can be split
        // across elements, which is exactly what made a text matcher miss a row that was
        // genuinely there.
        const housingRow = () =>
            canvasElement.querySelector<HTMLElement>(
                '[data-ft-path="Housing.md"]',
            )
        try {
            const housing = await waitFor(() => {
                const el = housingRow()
                if (!el) throw new Error('Housing.md row not rendered yet')
                return el
            })
            fireEvent.click(housing, { metaKey: true })
            // Confirm the selection actually landed before relying on it — the whole prior
            // failure was an assumption exactly like this one going unchecked.
            await waitFor(() =>
                expect(
                    canvasElement.querySelectorAll('[class*="selected"]')
                        .length,
                ).toBe(1),
            )

            // `onKey` lives on `window`, but it is a real keydown listener, not a synthetic-only
            // seam — focus a row first so the event bubbles up to it the way a real keypress
            // would, rather than firing on `window` itself.
            const row = canvasElement.querySelector<HTMLElement>('[data-ft-path]')!
            row.focus()

            // The delete this story dispatches pushes its own toast (`Deleted 1 items`) via
            // `pushToast`, right after `FileTree.tsx` populates the undo stack — that push is
            // the only observable signal that the delete has actually COMMITTED, as opposed to
            // merely disappeared from the row list (`optimisticRemove` runs the row's removal
            // instantly, well before the `api.del` round trip resolves and undo becomes
            // possible). Snapshot the toast ids already in flight so a lingering toast from an
            // earlier story in the same run can't be mistaken for this one.
            const toastIdsBefore = new Set(toasts().map(t => t.id))

            row.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'Delete',
                    code: 'Delete',
                    bubbles: true,
                    cancelable: true,
                }),
            )
            // The intermediate state: the delete actually happened, proven before undo is
            // even tried. The measured round trip runs ~1.8s under load, so give it real room.
            await waitFor(() => expect(housingRow()).toBeNull(), {
                timeout: 3000,
            })

            // Wait for the real commit signal, not the row's already-true absence. This story's
            // `render` never mounts `<ToastHost>` (that lives near the app root, in `App.tsx`),
            // so the toast never reaches the DOM/canvas here — `toasts()` is the same Solid
            // signal `ToastHost` would render from, read directly from `toastStore.ts`. Without
            // this wait, Mod+Z below can fire while `doDeleteMany`'s `api.del` round trip is
            // still outstanding, i.e. before `setUndoStack` has run — `undoLastDelete` then finds
            // an empty stack and silently no-ops, which is the exact race that made this story
            // flake under load.
            await waitFor(
                () => {
                    const committed = toasts().some(
                        t => !toastIdsBefore.has(t.id) && /Deleted/.test(t.message),
                    )
                    if (!committed)
                        throw new Error('delete has not committed yet (no fresh toast)')
                },
                { timeout: 3000 },
            )

            // The delete above re-renders the row list (one fewer child), which can drop DOM
            // focus even though `row` itself stays mounted (it is never the deleted node) —
            // re-focus it so this keydown bubbles the same way the first one did.
            row.focus()
            row.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'z',
                    code: 'KeyZ',
                    metaKey: true,
                    bubbles: true,
                    cancelable: true,
                }),
            )
            // Measured restore round trip runs ~2.5s under load.
            await waitFor(() => expect(housingRow()).not.toBeNull(), {
                timeout: 4000,
            })
        } finally {
            setSettings('keybindings', 'undo-delete', restore)
        }
    },
}

/** A batch delete where one path fails: the files that were trashed still get the Undo toast, and
 *  the failure names only the one that stayed. */
export const PartialDeleteFailure: Story = {
    render: () => {
        const fake = fakeTransport({ tree: TREE })
        setTransport({
            ...fake,
            postJson: <T,>(path: string, body: unknown): Promise<T> =>
                path === '/delete' && (body as { path: string }).path === 'Budget.sheet'
                    ? Promise.reject(new Error('not found'))
                    : fake.postJson<T>(path, body),
        })
        return (
            <Sidebar>
                <FileTree onOpen={noop} startItemDrag={noop} dropHighlight={noDrop} />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const row = (path: string) =>
            waitFor(() => {
                const el = canvasElement.querySelector<HTMLElement>(`[data-ft-path="${path}"]`)
                if (!el) throw new Error(`${path} row not rendered`)
                return el
            })
        fireEvent.click(await row('Housing.md'), { metaKey: true })
        fireEvent.click(await row('Budget.sheet'), { metaKey: true })
        const before = new Set(toasts().map(t => t.id))
        fireEvent.keyDown(await row('Housing.md'), { key: 'Delete', code: 'Delete' })
        await waitFor(
            () => {
                const fresh = toasts().filter(t => !before.has(t.id)).map(t => t.message)
                expect(fresh).toContain('Deleted 1 item')
                expect(fresh.some(m => m.includes('Delete failed for Budget.sheet'))).toBe(true)
            },
            { timeout: 3000 },
        )
    },
}

/** The tree with the app's own drag, on a disk that keeps what is moved: drag a row onto a folder. */
function DraggableTree() {
    let tree = TREE
    const fake = fakeTransport({ tree: TREE })
    setTransport({
        ...fake,
        getJson: <T,>(path: string): Promise<T> =>
            path.startsWith('/tree') ? Promise.resolve([...tree] as unknown as T) : fake.getJson<T>(path),
        post: (path, body) => {
            if (path === '/move') {
                const { from, to } = body as { from: string; to: string }
                tree = renameEntries(tree, from, to)
            }
            return fake.post(path, body)
        },
    })
    const drag = createViewDrag((d, target) => {
        if (d.kind !== 'note' && d.kind !== 'folder') return
        if (target.kind !== 'folder' && target.kind !== 'root') return
        const targetDir = target.kind === 'folder' ? target.path : ''
        window.dispatchEvent(new CustomEvent('bismuth-move-into', { detail: { from: d.path, targetDir } }))
    })
    const over = () => {
        const { active, target } = drag.state()
        if (!active || !target) return null
        return target.kind === 'folder' ? target.path : target.kind === 'root' ? '' : null
    }
    return (
        <div style={{ height: '420px' }}>
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={(e, kind, path, label) =>
                        kind === 'note' ? drag.startNote(e, path, label) : drag.startFolder(e, path, label)
                    }
                    dropHighlight={over}
                />
            </Sidebar>
            <ToastHost />
        </div>
    )
}

/** Dragging a folder into another says where it went and how much went with it, and `undo` puts it
 *  back. A top-level folder's line stays until it is dismissed. */
export const MoveFolderUndo: Story = {
    render: () => <DraggableTree />,
    play: async ({ canvasElement }) => {
        toasts().forEach(t => dismissToast(t.id))
        const row = (path: string) => canvasElement.querySelector<HTMLElement>(`[data-ft-path="${path}"]`)
        const shown = (path: string) =>
            waitFor(() => {
                const el = row(path)
                if (!el) throw new Error(`${path} row not rendered`)
                return el
            })
        const dragInto = async (from: string, to: string) => {
            const a = (await shown(from)).getBoundingClientRect()
            const b = (await shown(to)).getBoundingClientRect()
            const at = (r: DOMRect) => ({ clientX: r.left + 60, clientY: r.top + r.height / 2 })
            const press = { button: 0, buttons: 1, pointerId: 1, isPrimary: true }
            fireEvent.pointerDown(row(from)!, { ...press, ...at(a) })
            fireEvent.pointerMove(window, { ...press, clientX: at(a).clientX + 20, clientY: at(a).clientY })
            fireEvent.pointerMove(window, { ...press, ...at(b) })
            fireEvent.pointerUp(window, { ...press, buttons: 0, ...at(b) })
        }
        const message = 'Moved projects (3 files) into reading'
        const moved = () => toasts().find(t => t.message === message)

        await dragInto('projects', 'reading')
        await waitFor(() => expect(moved()?.persistent).toBe(true), { timeout: 3000 })
        await shown('reading/projects')
        expect(row('projects')).toBeNull()

        // the toast's button
        await userEvent.click(within(canvasElement).getByText('undo'))
        await shown('projects')
        await waitFor(() => expect(row('reading/projects')).toBeNull())
        expect(moved()).toBeUndefined()

        // the key, which takes the toast down too
        await dragInto('projects', 'reading')
        await waitFor(() => expect(moved()).toBeDefined(), { timeout: 3000 })
        const restore = settings.keybindings['undo-delete']
        setSettings('keybindings', 'undo-delete', 'Mod+Z')
        try {
            // claimed, so the engine's own undo leaves typed text alone
            expect(fireEvent.keyDown(canvasElement, { key: 'z', code: 'KeyZ', metaKey: true })).toBe(false)
            await shown('projects')
            expect(moved()).toBeUndefined()
        } finally {
            setSettings('keybindings', 'undo-delete', restore)
        }
        toasts().forEach(t => dismissToast(t.id))

        // focus in another pane: the move stays, and the key is still claimed
        await dragInto('projects', 'reading')
        await shown('reading/projects')
        const other = document.createElement('div')
        other.tabIndex = -1
        canvasElement.append(other)
        setSettings('keybindings', 'undo-delete', 'Mod+Z')
        try {
            other.focus()
            expect(fireEvent.keyDown(other, { key: 'z', code: 'KeyZ', metaKey: true })).toBe(false)
            await new Promise(r => setTimeout(r, 200))
            expect(row('reading/projects')).not.toBeNull()
        } finally {
            other.remove()
            setSettings('keybindings', 'undo-delete', restore)
        }
        await userEvent.click(within(canvasElement).getByText('undo'))
        await shown('projects')
        toasts().forEach(t => dismissToast(t.id))

        // left moved, with its line up, for whoever opens the story
        await dragInto('projects', 'reading')
        await waitFor(() => expect(moved()).toBeDefined(), { timeout: 3000 })
    },
}

/** Dropping on the vault ROOT (the empty space below the last row): `dropHighlight` names `''`, and
 *  the tree draws the one shared drop cue (ui/DropCue, the typed accent box) over
 *  itself. Before this the root class had no rule at all, so the drop showed nothing. */
export const DropTargetRoot: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={() => ''}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const root = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('[data-drop-root]')
            if (!el) throw new Error('tree root not rendered yet')
            return el
        })
        // The cue is the root's only aria-hidden absolutely-positioned child: a typed box.
        const cue = await waitFor(() => {
            const el = root.querySelector<HTMLElement>(':scope > div[aria-hidden="true"]')
            if (!el) throw new Error('root drop cue not drawn')
            return el
        })
        const cs = getComputedStyle(cue)
        expect(cs.position).toBe('absolute')
        expect(cue.querySelector<HTMLElement>('[data-edges]')?.dataset.edges).toBe('top right bottom left')
    },
}

/** A folder row that is the drop target draws the same cue, INSIDE its row (filling it). */
export const DropTargetFolderCue: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={() => 'reading'}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const row = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('[data-ft-path="reading"]')
            if (!el) throw new Error('reading row not rendered yet')
            return el
        })
        const cue = row.querySelector<HTMLElement>(':scope > div[aria-hidden="true"]')
        expect(cue).not.toBeNull()
        const r = row.getBoundingClientRect()
        const c = cue!.getBoundingClientRect()
        expect(Math.abs(c.height - r.height)).toBeLessThan(1) // fills the row, not a 2px sliver
        expect(canvasElement.querySelectorAll('[data-ft-path="projects"] > div[aria-hidden="true"]').length).toBe(0)
    },
}

/** The connector under a LAST folder is blank, not a `|` running past its `` `-- `` terminator. The
 *  only top-level folder `a` is last, and so is `a/b`: `a/b/c.md` sits two levels down under two
 *  last ancestors, so its prefix is blank columns + `|--`, never `|   |   |--`. */
export const LastFolderBlankColumn: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                tree: [
                    { path: 'a', kind: 'dir' },
                    { path: 'a/b', kind: 'dir' },
                    { path: 'a/b/c.md', kind: 'file' },
                    { path: 'a/b/d.md', kind: 'file' },
                ],
            }),
        )
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByText('a'))
        await userEvent.click(await canvas.findByText('b'))
        const prefixOf = (path: string) =>
            canvasElement.querySelector(`[data-ft-path="${path}"] > span`)?.textContent
        await waitFor(() => expect(prefixOf('a/b/c.md')).toBeTruthy())
        // depth 2, both ancestors last: two blank 4-col runs, then the middle-child connector.
        expect(prefixOf('a/b/c.md')).toBe('        |--')
        expect(prefixOf('a/b/d.md')).toBe('        `--')
        // The `b` folder is its parent's last child: its own terminator is `` `-- ``.
        expect(prefixOf('a/b')).toBe('    `--')
    },
}

/** The `Hide from Graph` / `Show in Graph` row a note's right-click menu carries (the tab's menu is
 *  the same one): it toggles the note's own entry in `graph.exclude`. `play` hides `Housing`, sees
 *  the row flip to `Show in Graph`, shows it again, does the same for the `projects` folder (a
 *  `projects/` entry), and leaves the list as it found it. Right-click any note or folder here to
 *  try it; a sheet, base or drawing is never a graph node and has no such row. */
export const HideFromGraphMenu: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const body = within(document.body)
        const restore = [...(settings.graph.exclude ?? [])]
        setSettings('graph', 'exclude', [])
        try {
            const row = await canvas.findByText(/Housing/)
            fireEvent.contextMenu(row)
            await userEvent.click(await body.findByText('Hide from Graph'))
            await waitFor(() =>
                expect(settings.graph.exclude).toEqual(['Housing']),
            )

            fireEvent.contextMenu(row)
            await userEvent.click(await body.findByText('Show in Graph'))
            await waitFor(() => expect(settings.graph.exclude).toEqual([]))

            // A folder hides every note under it through a trailing-slash entry.
            const folder = await canvas.findByText(/projects/)
            fireEvent.contextMenu(folder)
            await userEvent.click(await body.findByText('Hide from Graph'))
            await waitFor(() =>
                expect(settings.graph.exclude).toEqual(['projects/']),
            )
            fireEvent.contextMenu(folder)
            await userEvent.click(await body.findByText('Show in Graph'))
            await waitFor(() => expect(settings.graph.exclude).toEqual([]))

            // A sheet is never a graph node, so it has no graph row.
            fireEvent.contextMenu(await canvas.findByText(/Budget/))
            await body.findByText('Rename')
            expect(body.queryByText('Hide from Graph')).toBeNull()
            await userEvent.keyboard('{Escape}')

            // `.settings` has no actions, so its right-click opens no menu at all.
            fireEvent.contextMenu(await canvas.findByText(/settings/))
            await new Promise(r => setTimeout(r, 100))
            expect(document.querySelector('[data-popover-row]')).toBeNull()
            await userEvent.keyboard('{Escape}')
        } finally {
            setSettings('graph', 'exclude', restore)
        }
    },
}

/** The `Theme` row of a file's menu (its tab's menu is the same one): the app's own theme, the built-in
 *  ones and the vault's, with a check on the one in use. `play` picks one and leaves the list open. A
 *  folder has no such row. */
export const FileThemeMenu: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree
                    onOpen={noop}
                    startItemDrag={noop}
                    dropHighlight={noDrop}
                />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const body = within(document.body)
        fireEvent.contextMenu(await canvas.findByText(/projects/))
        await body.findByText('Rename')
        expect(body.queryByText('Theme')).toBeNull()
        await userEvent.keyboard('{Escape}')
        const row = await canvas.findByText(/Housing/)
        fireEvent.contextMenu(row)
        await userEvent.hover(await body.findByText('Theme'))
        await userEvent.click(await body.findByText('Blueprint'))
        await waitFor(() => expect(themeOfFile('Housing.md')).toBe('blueprint'))
        fireEvent.contextMenu(row)
        await userEvent.hover(await body.findByText('Theme'))
        await body.findByText('Same as the app')
    },
}

/** `Move to…` from a row's menu: the picker lists `top level` and every folder but the one the file is in.
 *  It is left open to be tried: type to filter, Enter moves, and the toast's undo moves back. */
export const MoveTo: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return (
            <Sidebar>
                <FileTree onOpen={noop} startItemDrag={noop} dropHighlight={noDrop} />
                <ToastHost />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        fireEvent.contextMenu(await canvas.findByText(/Housing/), { clientX: 150, clientY: 120 })
        const body = within(document.body)
        await userEvent.click(await body.findByText('Move to…'))
        await waitFor(() => body.getByRole('option', { name: /reading/ }))
        // the file is in the root already
        await expect(body.queryByRole('option', { name: /top level/ })).toBeNull()
    },
}

/** A move that updated links in other notes: the toast says in how many, with the undo that moves it back. */
export const MovedWithLinksFollowed: Story = {
    render: () => {
        toasts().forEach(t => dismissToast(t.id))
        setTransport(
            fakeTransport({
                tree: TREE,
                movedLinks: () => ({ notes: ['reading/Essay.md', 'reading/Reading List.md', 'Housing.md'], left: [] }),
            }),
        )
        return (
            <Sidebar>
                <FileTree onOpen={noop} startItemDrag={noop} dropHighlight={noDrop} />
                <ToastHost />
            </Sidebar>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        fireEvent.contextMenu(await canvas.findByText(/Budget/), { clientX: 150, clientY: 120 })
        const body = within(document.body)
        await userEvent.click(await body.findByText('Move to…'))
        await userEvent.click(await body.findByRole('option', { name: /reading/ }))
        await waitFor(() => body.getByText('Moved Budget.sheet into reading, updated links in 3 notes'))
    },
}
