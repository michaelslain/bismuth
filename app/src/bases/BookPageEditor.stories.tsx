// Visual spec for <BookPageEditor> — the book's page sorter. Thumbnails are drawn here; nothing is saved.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import BookPageEditor, { type EditTile } from './BookPageEditor'
import type { Face } from './bookFaces'
import { aiReadout, compareReadout, type CompareProgress } from './mergeProgress'

const meta = {
    title: 'Bases/BookPageEditor',
    component: BookPageEditor,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof BookPageEditor>

export default meta
type Story = StoryObj<typeof meta>

/** A page picture: white paper, a heading and some lines of grey "text". */
const pageFace = (n: number, landscape = false): Face => {
    const c = document.createElement('canvas')
    c.width = landscape ? 260 : 200
    c.height = landscape ? 200 : 260
    const g = c.getContext('2d')!
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = '#1d1b18'
    g.font = 'bold 22px Georgia'
    g.fillText(`Page ${n}`, 20, 44)
    g.fillStyle = '#9a958d'
    for (let y = 70; y < c.height - 20; y += 14) g.fillRect(20, y, c.width - 40 - ((y * 7) % 50), 5)
    return { kind: 'ready', source: c }
}

const tiles = (n: number): EditTile[] =>
    Array.from({ length: n }, (_, i) => ({ key: `p${i}`, label: `${i + 1}`, face: async () => pageFace(i + 1, i === 3) }))

function Live(props: { n: number; pending?: boolean }) {
    const [list, setList] = createSignal<EditTile[]>([
        ...tiles(props.n),
        ...(props.pending ? [{ key: 'new', label: 'scan-0412.jpg', pending: true }, { key: 'blank', label: 'blank page', pending: true }] : []),
    ])
    const [dirty, setDirty] = createSignal(!!props.pending)
    return (
        <div style={{ width: '100%', 'max-width': '1000px', height: '640px', display: 'flex' }}>
            <BookPageEditor
                tiles={list()}
                canBlank
                dirty={dirty()}
                onMove={(from, to) => {
                    const next = [...list()]
                    const [m] = next.splice(from, 1)
                    next.splice(to, 0, m)
                    setList(next)
                    setDirty(true)
                }}
                onRemove={i => {
                    setList(list().filter((_, k) => k !== i))
                    setDirty(true)
                }}
                onAddFiles={() => {}}
                onDropPaths={(at, paths) => {
                    const next = [...list()]
                    next.splice(at, 0, ...paths.map(p => ({ key: `d${p}`, label: p.split('/').pop() ?? p, pending: true })))
                    setList(next)
                    setDirty(true)
                }}
                onAddBlank={at => {
                    const next = [...list()]
                    next.splice(at, 0, { key: `b${at}`, label: 'blank page', pending: true })
                    setList(next)
                    setDirty(true)
                }}
                onSave={() => setDirty(false)}
                onCancel={() => {}}
            />
        </div>
    )
}

/** Eight pages, one of them wide: the grid keeps each page's shape in a cell of one height. */
export const Pages: Story = {
    render: () => <Live n={8} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(8))
        // nothing changed yet: save waits
        await expect(within(canvasElement).getByRole('button', { name: 'save' })).toBeDisabled()
    },
}

/** A mouse press on page `from`, carried to (x, y) in steps, the way a person drags: pointer events,
 *  since the app's WKWebView never delivers HTML5 drag-and-drop. */
const press = (tile: Element) => {
    const r = tile.getBoundingClientRect()
    const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }
    tile.dispatchEvent(new PointerEvent('pointerdown', { ...at, bubbles: true, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' }))
    return at
}
const moveTo = async (x: number, y: number, steps = 6, from = { clientX: x, clientY: y }) => {
    for (let k = 1; k <= steps; k++) {
        const clientX = from.clientX + ((x - from.clientX) * k) / steps
        const clientY = from.clientY + ((y - from.clientY) * k) / steps
        window.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, bubbles: true, buttons: 1, pointerId: 1, pointerType: 'mouse' }))
        await new Promise(r => requestAnimationFrame(r))
    }
}
const release = (x: number, y: number) =>
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, bubbles: true, button: 0, pointerId: 1, pointerType: 'mouse' }))
const tileAt = (root: Element, i: number) => root.querySelector(`[data-book-edit-tile="${i}"]`)!
const order = (root: Element) => Array.from(root.querySelectorAll('[data-book-edit-tile] [data-testid="page-caption"]')).map(e => e.textContent)

/** Drag page 1 onto the right half of page 3: it lands after page 3, and `save` turns on. A press on
 *  the page's `[x]` removes it and never lifts it. */
export const DragToMove: Story = {
    name: 'Drag to move',
    render: () => <Live n={6} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(6))
        const start = press(tileAt(canvasElement, 0))
        const r = tileAt(canvasElement, 2).getBoundingClientRect()
        const x = r.right - 10
        const y = r.top + r.height / 2
        await moveTo(x, y, 8, start)
        await waitFor(() => expect(tileAt(canvasElement, 2).getAttribute('data-drop')).toBe(null))
        await expect(tileAt(canvasElement, 3).getAttribute('data-drop')).toBe('before')
        await expect(within(document.body).getByText('page 1')).toBeTruthy()
        release(x, y)
        await waitFor(() => expect(order(canvasElement)).toEqual(['2', '3', '1', '4', '5', '6']))
        await expect(within(canvasElement).getByRole('button', { name: 'save' })).toBeEnabled()
        // the drop cue and the ghost go with the drag
        await expect(canvasElement.querySelector('[data-drop]')).toBe(null)
        await expect(within(document.body).queryByText('page 1')).toBe(null)
        // Escape mid-drag puts the page back where it was
        const again = press(tileAt(canvasElement, 0))
        const r5 = tileAt(canvasElement, 5).getBoundingClientRect()
        await moveTo(r5.right - 10, r5.top + 20, 6, again)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        release(r5.right - 10, r5.top + 20)
        await expect(order(canvasElement)).toEqual(['2', '3', '1', '4', '5', '6'])
    },
}

/** Mid-drag: page 2 lifted (dimmed), its ghost under the cursor, the accent rule before page 5. */
export const Dragging: Story = {
    render: () => <Live n={8} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(8))
        const start = press(tileAt(canvasElement, 1))
        const r = tileAt(canvasElement, 4).getBoundingClientRect()
        await moveTo(r.left + 12, r.top + r.height / 2, 8, start)
        await waitFor(() => expect(tileAt(canvasElement, 4).getAttribute('data-drop')).toBe('before'))
        await expect(tileAt(canvasElement, 1).hasAttribute('data-dragging')).toBe(true)
    },
}

/** Tauri's native file drop as the app forwards it: a window event with paths and the pointer. */
const nativeDrag = (type: 'enter' | 'over' | 'drop' | 'leave', x: number, y: number, paths: string[] = []) =>
    window.dispatchEvent(new CustomEvent('bismuth-native-drag', { detail: { type, x, y, paths: type === 'drop' || type === 'enter' ? paths : [] } }))

/** Files dragged in from Finder in the desktop app land where they are dropped: hovering the right
 *  half of page 2 shows the accent rule before page 3, and the drop adds the file there. */
export const DropFromFinder: Story = {
    name: 'Drop from Finder',
    render: () => <Live n={4} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(4))
        const r = tileAt(canvasElement, 1).getBoundingClientRect()
        const x = r.right - 10
        const y = r.top + r.height / 2
        nativeDrag('enter', x, y, ['/Users/me/Desktop/scan-0412.jpg'])
        nativeDrag('over', x, y)
        await waitFor(() => expect(tileAt(canvasElement, 2).getAttribute('data-drop')).toBe('before'))
        nativeDrag('drop', x, y, ['/Users/me/Desktop/scan-0412.jpg'])
        await waitFor(() => expect(order(canvasElement)).toEqual(['1', '2', 'scan-0412.jpg', '3', '4']))
        await expect(canvasElement.querySelector('[data-drop]')).toBe(null)
        await expect(within(canvasElement).getByRole('button', { name: 'save' })).toBeEnabled()
        // a drop outside the pages (the head row) adds at the end
        const head = within(canvasElement).getByText('drag a page to move it').getBoundingClientRect()
        nativeDrag('drop', head.left + 5, head.top + 5, ['/Users/me/Desktop/notes.pdf'])
        await waitFor(() => expect(order(canvasElement).at(-1)).toBe('notes.pdf'))
    },
}

/** Pages added since the sorter opened show by name until they are saved. */
export const WithAddedPages: Story = {
    name: 'With added pages',
    render: () => <Live n={4} pending />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getAllByText('scan-0412.jpg').length).toBeGreaterThan(0)
        // the add tile and every new page are framed by the typed box, never a CSS dashed border
        await expect(
            canvasElement.querySelector('[data-book-edit-add] [data-edges="top right bottom left"]'),
        ).not.toBeNull()
        await expect(within(canvasElement).getByRole('button', { name: 'save' })).toBeEnabled()
    },
}

/** `+ blank page` adds a page at the end; the [x] (shown on hover) removes one; the `[+]` tile after
 *  the last page is the add button. */
export const AddAndRemove: Story = {
    name: 'Add and remove',
    render: () => <Live n={3} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await userEvent.click(c.getByRole('button', { name: '+ blank page' }))
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile]').length).toBe(4))
        c.getAllByRole('button', { name: 'remove page' })[0].click()
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile]').length).toBe(3))
        await expect(c.getByRole('button', { name: 'save' })).toBeEnabled()
        // the add tile is last, after every page
        const grid = canvasElement.querySelector('[data-book-edit-add]')!.parentElement!
        await expect(grid.lastElementChild!.hasAttribute('data-book-edit-add')).toBe(true)
        await expect(c.getByRole('button', { name: 'add pages' })).toHaveTextContent('+')
    },
}

/** A newer version merged in: pages 1–4 unchanged, page 5 replaced by its newer copy, two new pages.
 *  `undo merge` puts the five pages back as they were before the merge. The sorter alone cannot read
 *  a pdf, so a merge picked here lays out these same drawn pages under the picked file's name; the
 *  `PDF merge a new version` story of BookView draws the picked file's own pages. */
function Merged() {
    const merged = (): EditTile[] => [
        ...tiles(5).slice(0, 4),
        { key: 'w4', label: '5 // updated', face: async () => pageFace(5) },
        { key: 'w5', label: '6 // new', face: async () => pageFace(6) },
        { key: 'w6', label: '7 // new', face: async () => pageFace(7) },
    ]
    const [list, setList] = createSignal<EditTile[]>(merged())
    const [isMerged, setMerged] = createSignal(true)
    const [name, setName] = createSignal('notebook v2.pdf')
    const relabel = (l: EditTile[]) =>
        l.map((t, i) => ({ ...t, label: t.key.startsWith('w') ? `${i + 1} // ${t.key === 'w4' ? 'updated' : 'new'}` : `${i + 1}` }))
    const note = () => {
        if (!isMerged()) return undefined
        const u = list().filter(t => t.key === 'w4').length
        const a = list().filter(t => t.key.startsWith('w') && t.key !== 'w4').length
        return `merging ${name()} // ${u} updated // ${a} new`
    }
    return (
        <div style={{ width: '100%', 'max-width': '1000px', height: '640px', display: 'flex' }}>
            <BookPageEditor
                tiles={list()}
                canBlank
                canMerge
                note={note()}
                dirty={isMerged()}
                onMove={(from, to) => {
                    const next = [...list()]
                    const [m] = next.splice(from, 1)
                    next.splice(to, 0, m)
                    setList(relabel(next))
                }}
                onRemove={i => setList(relabel(list().filter((_, k) => k !== i)))}
                onAddFiles={() => {}}
                onMerge={f => {
                    setName(f.name)
                    setList(merged())
                    setMerged(true)
                }}
                onUndoMerge={
                    isMerged()
                        ? () => {
                              setList(tiles(5))
                              setMerged(false)
                          }
                        : undefined
                }
                onSave={() => {}}
                onCancel={() => {}}
            />
        </div>
    )
}

export const MergedVersion: Story = {
    name: 'Merged version',
    render: () => <Merged />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await expect(c.getByText('merging notebook v2.pdf // 1 updated // 2 new')).toBeTruthy()
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(7))
        await expect(c.getByText('5 // updated')).toBeTruthy()
        // while a merge is laid out, the head offers to undo it in place of a second merge
        await expect(c.getByRole('button', { name: 'undo merge' })).toBeEnabled()
        await expect(c.queryByRole('button', { name: 'merge a new version' })).toBeNull()
    },
}

/** `undo merge`: the pages before the merge come back, and the head offers the merge again. */
export const MergedUndo: Story = {
    name: 'Merged version, undo',
    render: () => <Merged />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await userEvent.click(c.getByRole('button', { name: 'undo merge' }))
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile]').length).toBe(5))
        await expect(c.getByText('drag a page to move it')).toBeTruthy()
        await expect(c.queryByText('5 // updated')).toBeNull()
        await expect(c.getByRole('button', { name: 'merge a new version' })).toBeEnabled()
        await expect(c.getByRole('button', { name: 'save' })).toBeDisabled()
    },
}

/** At rest the head offers the merge beside the other actions. */
export const MergeOffered: Story = {
    name: 'Merge offered',
    render: () => (
        <div style={{ width: '1000px', height: '400px', display: 'flex' }}>
            <BookPageEditor tiles={tiles(3)} canBlank canMerge dirty={false} onMove={() => {}} onRemove={() => {}} onAddFiles={() => {}} onSave={() => {}} onCancel={() => {}} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByRole('button', { name: 'merge a new version' })).toBeEnabled()
    },
}

/** The sorter while a picked newer version is compared, as BookView drives it: the head names the
 *  file, then says how far the server's comparison is, then the time left; moving dots
 *  sit beside it the whole time. Every control waits but `cancel`, which stops the comparison. */
function Comparing(props: { progress?: CompareProgress; etaMs?: number; width?: number }) {
    const [cancelled, setCancelled] = createSignal(false)
    return (
        <div style={{ width: `${props.width ?? 1000}px`, height: '400px', display: 'flex' }}>
            <BookPageEditor
                tiles={tiles(3)}
                canBlank
                canMerge
                note={cancelled() ? undefined : compareReadout('notebook v2.pdf', props.progress, props.etaMs)}
                waiting={!cancelled()}
                dirty={false}
                onMove={() => {}}
                onRemove={() => {}}
                onAddFiles={() => {}}
                onSave={() => {}}
                onCancel={() => setCancelled(true)}
            />
        </div>
    )
}

const expectComparing = async (root: HTMLElement, text: string) => {
    const c = within(root)
    await expect(c.getByText(text)).toBeTruthy()
    await expect(c.getByRole('status', { name: text })).toBeTruthy()
    await expect(c.getByRole('button', { name: 'merge a new version' })).toBeDisabled()
    await expect(c.getByRole('button', { name: '+ blank page' })).toBeDisabled()
    await expect(c.getByRole('button', { name: 'save' })).toBeDisabled()
    await expect(c.getByRole('button', { name: 'cancel' })).toBeEnabled()
}

/** Just picked: the pdfs are still opening, so the head names the newer one with the dots moving. */
export const ComparingOpening: Story = {
    name: 'Comparing, opening',
    render: () => <Comparing />,
    play: async ({ canvasElement }) => {
        await expectComparing(canvasElement, 'comparing pages with notebook v2.pdf')
    },
}

/** `cancel` while comparing stops it: the dots go and the head is the sorter's own again. */
export const ComparingCancel: Story = {
    name: 'Comparing, cancel',
    render: () => <Comparing progress={{ done: 46, total: 123 }} etaMs={14_000} />,
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'cancel' }))
        await expect(within(canvasElement).queryByRole('status')).toBeNull()
        await expect(within(canvasElement).getByText('drag a page to move it')).toBeTruthy()
    },
}

/** Mid-comparison: 37% of the way, about 15 s left. */
export const ComparingCounted: Story = {
    name: 'Comparing, counted',
    render: () => <Comparing progress={{ done: 46, total: 123 }} etaMs={14_000} />,
    play: async ({ canvasElement }) => {
        await expectComparing(canvasElement, 'comparing pages with notebook v2.pdf // 37% // about 15 s left')
    },
}

/** A narrow pane: the readout wraps under itself and the actions keep their line. */
export const ComparingNarrow: Story = {
    name: 'Comparing, narrow',
    render: () => <Comparing progress={{ done: 46, total: 123 }} etaMs={14_000} width={620} />,
    play: async ({ canvasElement }) => {
        await expectComparing(canvasElement, 'comparing pages with notebook v2.pdf // 37% // about 15 s left')
        const head = canvasElement.querySelector<HTMLElement>('[data-book-page-editor]')!.firstElementChild as HTMLElement
        await expect(head.scrollWidth).toBeLessThanOrEqual(head.clientWidth)
    },
}

/** A phone-wide pane: the head wraps (actions under the summary), nothing sticks out of the pane, the
 *  readout's first word stays whole on one line, and the head stays short. */
const expectPhoneHead = async (root: HTMLElement, readout: HTMLElement) => {
    const editor = root.querySelector<HTMLElement>('[data-book-page-editor]')!
    const head = editor.firstElementChild as HTMLElement
    await expect(head.scrollWidth).toBeLessThanOrEqual(head.clientWidth)
    await expect(head.getBoundingClientRect().height).toBeLessThan(160)
    const pane = editor.getBoundingClientRect()
    const inside = (e: Element) => {
        const r = e.getBoundingClientRect()
        return r.left >= pane.left - 0.5 && r.right <= pane.right + 0.5
    }
    for (const b of Array.from(head.querySelectorAll('button'))) await expect(inside(b)).toBe(true)
    const text = document.createTreeWalker(readout, NodeFilter.SHOW_TEXT).nextNode() as Text
    const word = /^\s*\S+/.exec(text.data)![0]
    const range = document.createRange()
    range.setStart(text, text.data.indexOf(word.trim()))
    range.setEnd(text, text.data.indexOf(word.trim()) + word.trim().length)
    await expect(range.getClientRects().length).toBe(1)
    await expect(range.getBoundingClientRect().height).toBeLessThan(40)
}
/** A 375 px pane while comparing: the actions drop under the readout, which keeps its words whole. */
export const ComparingPhone: Story = {
    name: 'Comparing, phone width',
    render: () => <Comparing progress={{ done: 46, total: 123 }} etaMs={14_000} width={375} />,
    play: async ({ canvasElement }) => {
        await expectComparing(canvasElement, 'comparing pages with notebook v2.pdf // 37% // about 15 s left')
        await expectPhoneHead(canvasElement, within(canvasElement).getByText('comparing pages with notebook v2.pdf // 37% // about 15 s left'))
    },
}

/** A merge laid out: the head says what it holds and offers `undo merge`. */
const MergedHead = (props: { width: number }) => (
    <div style={{ width: `${props.width}px`, height: '420px', display: 'flex' }}>
        <BookPageEditor
            tiles={[...tiles(5).slice(0, 4), { key: 'w4', label: '5 // updated', face: async () => pageFace(5) }, { key: 'w5', label: '6 // new', face: async () => pageFace(6) }]}
            canBlank
            canMerge
            note="merging notebook v2.pdf // 1 updated // 1 new"
            onUndoMerge={() => {}}
            dirty
            onMove={() => {}}
            onRemove={() => {}}
            onAddFiles={() => {}}
            onSave={() => {}}
            onCancel={() => {}}
        />
    </div>
)

/** One line holds every action, and no bracketed label wraps inside itself. */
const expectNoBrokenLabels = async (root: HTMLElement) => {
    const head = root.querySelector<HTMLElement>('[data-book-page-editor]')!.firstElementChild as HTMLElement
    await expect(head.scrollWidth).toBeLessThanOrEqual(head.clientWidth)
    for (const b of Array.from(head.querySelectorAll('button'))) await expect(b.getBoundingClientRect().height).toBeLessThan(40)
    const tops = Array.from(head.querySelectorAll('button:not([data-segmented] button)')).map(b => Math.round(b.getBoundingClientRect().top))
    await expect(new Set(tops).size).toBe(1)
}

/** A 375 px pane with the merge laid out: the actions fit, nothing is clipped. */
export const MergedPhone: Story = {
    name: 'Merged version, phone width',
    render: () => <MergedHead width={375} />,
    play: async ({ canvasElement }) => {
        await expectPhoneHead(canvasElement, within(canvasElement).getByText('merging notebook v2.pdf // 1 updated // 1 new'))
    },
}

/** The ai matching: seconds since the pick beside moving dots, no percentage and no time left;
 *  `cancel` ends the wait. */
function AiMatchingEditor(props: { width?: number }) {
    const [cancelled, setCancelled] = createSignal(false)
    return (
        <div style={{ width: `${props.width ?? 1000}px`, height: '400px', display: 'flex' }}>
            <BookPageEditor
                tiles={tiles(3)}
                canBlank
                canMerge
                note={cancelled() ? 'merging notebook v2.pdf // 1 updated // 2 new' : aiReadout('notebook v2.pdf', 24_000)}
                waiting={!cancelled()}
                onUndoMerge={() => {}}
                dirty
                onMove={() => {}}
                onRemove={() => {}}
                onAddFiles={() => {}}
                onSave={() => {}}
                onCancel={() => setCancelled(true)}
            />
        </div>
    )
}

const expectAiMatching = async (root: HTMLElement) => {
    const c = within(root)
    const text = 'ai is matching pages with notebook v2.pdf // 24 s'
    await expect(c.getByText(text)).toBeTruthy()
    await expect(c.getByRole('status', { name: text })).toBeTruthy()
    await expect(c.queryByText(/%|left/)).toBeNull()
    await expect(c.getByRole('button', { name: 'save' })).toBeDisabled()
    await expect(c.getByRole('button', { name: 'cancel' })).toBeEnabled()
}

export const AiMatching: Story = {
    name: 'Ai matching',
    render: () => <AiMatchingEditor />,
    play: async ({ canvasElement }) => {
        await expectAiMatching(canvasElement)
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'cancel' }))
        await expect(within(canvasElement).queryByRole('status')).toBeNull()
        // the head after the wait is the merge's summary, never the move hint
        await expect(within(canvasElement).getByText('merging notebook v2.pdf // 1 updated // 2 new')).toBeTruthy()
        await expect(within(canvasElement).queryByText('drag a page to move it')).toBeNull()
    },
}

export const AiMatchingNarrow: Story = {
    name: 'Ai matching, narrow',
    render: () => <AiMatchingEditor width={620} />,
    play: async ({ canvasElement }) => {
        await expectAiMatching(canvasElement)
        await expectNoBrokenLabels(canvasElement)
    },
}
