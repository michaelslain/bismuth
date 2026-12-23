// app/src/preview/createAnnotationStore.stories.tsx
// Behavioural spec for createAnnotationStore.ts — NOT a visual component (see taskStatusMenu
// .stories.tsx for the same shape: a `Meta` with no `component`, just `title`). Storybook is
// used here purely because it's the one surface in this repo where solid-js's REAL reactive
// build runs: bare `solid-js` under `bun test` resolves to its SSR/server build (verified while
// writing these fixes — `createEffect` never fires there, at all, even once), the same trap
// documented for `solid-js/web` elsewhere in this codebase. A pure `.test.ts` therefore can't
// exercise createAnnotationStore's reload effect or `edit`'s undo/save side effects; only a real
// browser can.
//
// Two chunk-1-review findings, both about a safety property the OLD code only claimed:
//   1. the reload effect was keyed off the RAW `sidecarPath`/`binaryPath` accessors, and `on()`
//      has no equality check of its own — a re-notify carrying the IDENTICAL path string still
//      flushed, reset undo and re-read the sidecar. Fixed by memoizing both inside the store.
//   2. `edit()` pushed an undo entry and scheduled a save even when `fn` handed back its input
//      doc UNCHANGED — including synthesizing and then writing a brand-new empty `.draw`
//      sidecar for a no-op edit on a file that had none yet, breaking the documented "nothing is
//      written until the user actually edits" contract.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { flushSidecarsAtOrUnder } from '../editorRegistry'
import createAnnotationStore from './createAnnotationStore'
import { api, setTransport } from '../api'
import { start as startServerEvents } from '../serverVersion'
import { fakeTransport } from '../ui/_fakeTransport'
import { emptyDoc, parseDoc, serializeDoc } from '../../../core/src/drawing/model'
import type { AnnotationStore } from './annotationTypes'

const meta = {
    title: 'Preview/AnnotationStore',
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** No `waitFor`-able DOM signal to key off (there's nothing to render) — a short real delay past
 *  the store's own microtask/promise chain (the fake transport resolves synchronously-ish, but
 *  `api.read`/`api.writeChecked` still go through real Promises). */
const settle = () => new Promise<void>(r => setTimeout(r, 30))

// ── ReloadEffectIsMemoized ───────────────────────────────────────────────────────────────────

const RELOAD_SIDECAR = 'docs/reload.pdf.draw'
let reads = 0
let pathSetter: ((p: string) => void) | undefined
let storeForReloadTest: AnnotationStore | undefined

/** Mounts the real store under a real Solid owner (needed for its `onCleanup`s) with a `path`
 *  signal this story's play() can re-fire from outside. `equals: false` matters: a PLAIN
 *  `createSignal` already dedupes identical values at the signal level, which would make this
 *  story pass whether or not the store memoizes internally — it wouldn't be testing anything.
 *  The real-world caller this guards against (per the diagnosis) is an accessor sitting
 *  downstream of something that re-notifies on every parent render regardless of value; `equals:
 *  false` reproduces exactly that "always notify" shape without needing to build one. */
function ReloadHost() {
    const [path, setPath] = createSignal(RELOAD_SIDECAR, { equals: false })
    pathSetter = setPath
    const store = createAnnotationStore(path, () => 'docs/reload.pdf')
    storeForReloadTest = store
    // Visible text, not just an empty div — there's no UI here to look at (play() asserts
    // directly against the store instance), but the story audit's "empty render" check
    // (correctly) treats a fully blank root as suspicious, so the store's own live loadState is
    // shown instead of a decoy.
    return (
        <div data-testid="annotation-store-host">loadState: {store.loadState()}</div>
    )
}

/** A caller's `sidecarPath` accessor re-notifying with the SAME string (exactly what happens
 *  when it sits downstream of a parent re-render, per the diagnosis) must not re-read the
 *  sidecar a second time. */
export const ReloadEffectIsMemoized: Story = {
    render: () => {
        reads = 0
        storeForReloadTest = undefined
        const t = fakeTransport({
            files: { [RELOAD_SIDECAR]: serializeDoc(emptyDoc()) },
        })
        const originalGetText = t.getText.bind(t)
        t.getText = (p: string) => {
            reads++
            return originalGetText(p)
        }
        setTransport(t)
        return <ReloadHost />
    },
    play: async () => {
        await waitFor(
            () => {
                expect(storeForReloadTest?.loadState()).toBe('ready')
            },
            { timeout: 5000 },
        )
        expect(reads).toBe(1)

        // Re-notify with the IDENTICAL string.
        pathSetter?.(RELOAD_SIDECAR)
        await settle()
        expect(reads).toBe(1)
        expect(storeForReloadTest?.loadState()).toBe('ready')
    },
}

// ── EditNoOpsWhenUnchanged ───────────────────────────────────────────────────────────────────

const NOOP_SIDECAR = 'assets/noop.png.draw'
let putCalls = 0
let storeForEditTest: AnnotationStore | undefined

function EditHost() {
    const store = createAnnotationStore(() => NOOP_SIDECAR, () => 'assets/noop.png')
    storeForEditTest = store
    return (
        <div data-testid="annotation-store-host">loadState: {store.loadState()}</div>
    )
}

/** `edit(d => d)` — the shape `addHighlight`/`removeHighlight`/`removeBookmark` return when
 *  there's nothing to change — must save nothing and push no undo entry, whether or not a doc
 *  already exists. A real edit alongside it proves the guard isn't just refusing everything. */
export const EditNoOpsWhenUnchanged: Story = {
    render: () => {
        putCalls = 0
        storeForEditTest = undefined
        const t = fakeTransport({ files: {} })
        const write = t.writeFileChecked.bind(t)
        t.writeFileChecked = (...args) => {
            putCalls++
            return write(...args)
        }
        setTransport(t)
        return <EditHost />
    },
    play: async () => {
        await waitFor(
            () => {
                expect(storeForEditTest?.loadState()).toBe('ready')
            },
            { timeout: 5000 },
        )
        const store = storeForEditTest!

        // No doc yet: a no-op edit must not synthesize and then save a blank sidecar. `flush()`,
        // not `settle()` (final review — the save is debounced 600ms, so the previous 30ms
        // `settle()` here could never actually observe a save that DID happen): `flush()` clears
        // the timer and, per createAnnotationStore.ts, resolves as a no-op UNLESS `edit` actually
        // set `dirty` — so this proves the guard by the store's own accounting, not by outrunning
        // a timer.
        store.edit(d => d)
        await store.flush()
        expect(putCalls).toBe(0)
        expect(store.doc()).toBeNull()
        store.undo() // nothing was ever pushed
        expect(store.doc()).toBeNull()

        // A real edit DOES save and push undo — and, unlike a fresh blank doc, is observably
        // DIFFERENT (a highlight), so later assertions can tell "reverted all the way back" from
        // "reverted to a doc that happens to look the same".
        store.edit(d => ({
            ...d,
            pages: [
                {
                    strokes: [],
                    highlights: [
                        { id: 'h1', c: 'hl', rects: [{ x: 0, y: 0, w: 10, h: 10 }] },
                    ],
                },
            ],
        }))
        await waitFor(
            () => {
                expect(putCalls).toBeGreaterThan(0)
            },
            { timeout: 2000 },
        )
        const callsAfterRealEdit = putCalls
        expect(store.doc()?.pages[0]?.highlights).toHaveLength(1)

        // Now a no-op edit on an EXISTING doc — the more common real caller shape
        // (addHighlight with empty rects, removeHighlight/removeBookmark on an id that isn't
        // there). Must not save again, and must not push a SECOND undo entry: one undo() should
        // land all the way back at the pre-real-edit blank doc (no highlight), not merely back
        // at the same edited doc — which is what an extra undo entry from the no-op would give.
        store.edit(d => d)
        await store.flush()
        expect(putCalls).toBe(callsAfterRealEdit)
        store.undo()
        expect(store.doc()?.pages[0]?.highlights ?? []).toHaveLength(0)
    },
}

// ── CorruptSidecarIsNeverOverwritten ─────────────────────────────────────────────────────────

const CORRUPT_SIDECAR = 'docs/corrupt.pdf.draw'
let corruptPuts = 0
let storeForCorruptTest: AnnotationStore | undefined

function CorruptHost() {
    const store = createAnnotationStore(() => CORRUPT_SIDECAR, () => 'docs/corrupt.pdf')
    storeForCorruptTest = store
    return (
        <div data-testid="annotation-store-host">loadState: {store.loadState()}</div>
    )
}

/** A sidecar with a bad JSON Lines line fails the load; an edit attempt must not write over it. */
export const CorruptSidecarIsNeverOverwritten: Story = {
    render: () => {
        corruptPuts = 0
        storeForCorruptTest = undefined
        const t = fakeTransport({
            files: { [CORRUPT_SIDECAR]: '{"v":1}\n{not json\n' },
        })
        const write = t.writeFileChecked.bind(t)
        t.writeFileChecked = (...args) => {
            corruptPuts++
            return write(...args)
        }
        setTransport(t)
        return <CorruptHost />
    },
    play: async () => {
        await waitFor(
            () => {
                expect(storeForCorruptTest?.loadState()).toBe('failed')
            },
            { timeout: 5000 },
        )
        const store = storeForCorruptTest!
        store.edit(d => ({ ...d, pages: [{ strokes: [], highlights: [] }] }))
        await store.flush()
        await settle()
        expect(corruptPuts).toBe(0)
        expect(store.doc()).toBeNull()
    },
}

const SHARED_SIDECAR = 'assets/shared.png.draw'
const pen = (n: number) => ({ t: 'pen' as const, c: '#000', w: 2, pts: [n, n, 255] })
const inkOf = (pages: number[][], arranged?: string) =>
    serializeDoc({ ...emptyDoc(), ...(arranged ? { arranged } : {}), pages: pages.map(ns => ({ strokes: ns.map(pen) })) })
const strokesOf = (pages?: { strokes: { pts: number[] }[] }[]) =>
    pages?.map(p => p.strokes.map(s => s.pts[0]))
let sharedStore: AnnotationStore | undefined

function SharedHost() {
    const store = createAnnotationStore(() => SHARED_SIDECAR, () => 'assets/shared.png')
    sharedStore = store
    return <div data-testid="annotation-store-host">loadState: {store.loadState()}</div>
}

/** Another window writes the same ink file: strokes on other pages are combined, and ink drawn on pages
 *  that have since been rearranged is refused instead of landing on the wrong page. */
export const InkChangedElsewhere: Story = {
    render: () => {
        sharedStore = undefined
        setTransport(fakeTransport({ files: { [SHARED_SIDECAR]: inkOf([[1], [2], [3]]) } }))
        return <SharedHost />
    },
    play: async () => {
        const onDisk = async () => strokesOf(parseDoc(await api.read(SHARED_SIDECAR)).pages)
        const draw = (page: number, n: number) =>
            sharedStore!.edit(d => ({
                ...d,
                pages: d.pages.map((p, i) => (i === page ? { ...p, strokes: [...p.strokes, pen(n)] } : p)),
            }))
        const held = () => strokesOf(sharedStore?.doc()?.pages as never)
        await waitFor(() => expect(sharedStore?.loadState()).toBe('ready'), { timeout: 5000 })

        await api.write(SHARED_SIDECAR, inkOf([[1], [2, 20], [3]]))
        draw(0, 10)
        await sharedStore!.flush()
        expect(await onDisk()).toEqual([[1, 10], [2, 20], [3]])
        await waitFor(() => expect(held()).toEqual([[1, 10], [2, 20], [3]]))

        await api.write(SHARED_SIDECAR, inkOf([[3], [1, 10], [2, 20]], 'moved'))
        draw(0, 11)
        await sharedStore!.flush()
        expect(await onDisk()).toEqual([[3], [1, 10], [2, 20]])
    },
}

const mark = (id: string) => ({ id, c: '#ffee00', rects: [{ x: 1, y: 1, w: 5, h: 5 }] })
const SHARED_PDF_SIDECAR = 'docs/shared.pdf.draw'
let sharedPdfStore: AnnotationStore | undefined

function SharedPdfHost() {
    const store = createAnnotationStore(() => SHARED_PDF_SIDECAR, () => 'docs/shared.pdf')
    sharedPdfStore = store
    return <div data-testid="annotation-store-host">loadState: {store.loadState()}</div>
}

/** A PDF's highlights stay on screen when only its ink file changed elsewhere; a half-written file leaves
 *  the view alone and is merged once it is whole. After the PDF's pages were rearranged nothing is added
 *  until the PDF is shown anew, and then the same store goes on saving, with ink for the new order. */
export const PdfInkChangedElsewhere: Story = {
    render: () => {
        sharedPdfStore = undefined
        setTransport(fakeTransport({ files: { [SHARED_PDF_SIDECAR]: inkOf([[1], [2]]) } }))
        return <SharedPdfHost />
    },
    play: async () => {
        const store = () => sharedPdfStore!
        const onDisk = async () => strokesOf(parseDoc(await api.read(SHARED_PDF_SIDECAR)).pages)
        const draw = (page: number, n: number) =>
            store().edit(d => ({
                ...d,
                pages: d.pages.map((p, i) => (i === page ? { ...p, strokes: [...p.strokes, pen(n)] } : p)),
            }))
        const held = () => strokesOf(store().doc()?.pages as never)
        const highlights = () => store().doc()?.pages.map(p => p.highlights?.map(h => h.id) ?? [])
        await waitFor(() => expect(sharedPdfStore?.loadState()).toBe('ready'), { timeout: 5000 })
        store().setPdfHighlights([[mark('pdf-1')], []])

        await api.write(SHARED_PDF_SIDECAR, inkOf([[1], [2, 20]]))
        draw(0, 10)
        await store().flush()
        await waitFor(() => expect(held()).toEqual([[1, 10], [2, 20]]))
        expect(highlights()).toEqual([['pdf-1'], []])

        // moved or deleted from the tree: the pending stroke is still saved first
        draw(0, 11)
        await flushSidecarsAtOrUnder('docs/shared.pdf')
        expect(await onDisk()).toEqual([[1, 10, 11], [2, 20]])

        await api.write(SHARED_PDF_SIDECAR, 'half a fi')
        draw(0, 12)
        await store().flush()
        expect(store().unsaved?.()).toBe(true)
        expect(held()).toEqual([[1, 10, 11, 12], [2, 20]])
        await api.write(SHARED_PDF_SIDECAR, inkOf([[1, 10, 11], [2, 20, 21]]))
        await store().flush()
        expect(await onDisk()).toEqual([[1, 10, 11, 12], [2, 20, 21]])
        await waitFor(() => expect(held()).toEqual([[1, 10, 11, 12], [2, 20, 21]]))

        // the file is gone: what is on screen goes back whole with the next stroke
        await api.write(SHARED_PDF_SIDECAR, '')
        draw(1, 22)
        await store().flush()
        expect(await onDisk()).toEqual([[1, 10, 11, 12], [2, 20, 21, 22]])

        // a report of the PDF while a stroke is unsaved
        draw(1, 23)
        store().setPdfHighlights([[], [mark('pdf-2')]])
        await waitFor(() => expect(highlights()).toEqual([[], ['pdf-2']]))
        expect(held()).toEqual([[1, 10, 11, 12], [2, 20, 21, 22, 23]])

        const moved = [[2, 20], [1, 10]]
        await api.write(SHARED_PDF_SIDECAR, inkOf(moved, 'moved'))
        draw(0, 13)
        await store().flush()
        draw(0, 14)
        await store().flush()
        expect(await onDisk()).toEqual(moved)
        store().setPdfHighlights([[mark('pdf-3')], []])
        await waitFor(() => expect(held()).toEqual(moved))
        expect(highlights()).toEqual([['pdf-3'], []])
        draw(1, 15)
        await store().flush()
        expect(await onDisk()).toEqual([[2, 20], [1, 10, 15]])
    },
}

const LIVE_SIDECAR = 'assets/live.png.draw'
let liveStore: AnnotationStore | undefined
let liveEvents: { onmessage?: (e: { data: string }) => void; close: () => void } = { close: () => {} }
let stopLiveEvents: (() => void) | undefined

function LiveHost() {
    const store = createAnnotationStore(() => LIVE_SIDECAR, () => 'assets/live.png')
    liveStore = store
    return <div data-testid="annotation-store-host">loadState: {store.loadState()}</div>
}

/** Two windows draw on the same file at once. Each shows the other's strokes as they land, the page drawn
 *  on in both keeps both windows' strokes, and undo takes back only this window's stroke. */
export const TwoWindowsDrawAtOnce: Story = {
    render: () => {
        liveStore = undefined
        stopLiveEvents?.()
        liveEvents = { close: () => {} }
        setTransport(fakeTransport({ files: { [LIVE_SIDECAR]: inkOf([[1], [2]]) } }))
        stopLiveEvents = startServerEvents({
            eventSourceFactory: () => liveEvents as unknown as EventSource,
            fetchVersion: async () => ({ version: 0 }),
            setIntervalFn: () => 0 as never,
            clearIntervalFn: () => {},
        })
        return <LiveHost />
    },
    play: async () => {
        let version = 1000
        const store = () => liveStore!
        const otherWindowWrites = async (pages: number[][]) => {
            await api.write(LIVE_SIDECAR, inkOf(pages))
            liveEvents.onmessage?.({ data: JSON.stringify({ version: ++version, paths: [LIVE_SIDECAR] }) })
        }
        const onDisk = async () => strokesOf(parseDoc(await api.read(LIVE_SIDECAR)).pages)
        const draw = (page: number, n: number) =>
            store().edit(d => ({
                ...d,
                pages: d.pages.map((p, i) => (i === page ? { ...p, strokes: [...p.strokes, pen(n)] } : p)),
            }))
        const held = () => strokesOf(store().doc()?.pages as never)
        await waitFor(() => expect(liveStore?.loadState()).toBe('ready'), { timeout: 5000 })

        // a stroke here, not yet saved, while the other window saves one on another page
        draw(0, 10)
        await otherWindowWrites([[1], [2, 20]])
        await waitFor(() => expect(held()).toEqual([[1, 10], [2, 20]]))
        store().undo()
        expect(held()).toEqual([[1], [2, 20]])
        store().redo()
        await store().flush()
        expect(await onDisk()).toEqual([[1, 10], [2, 20]])

        // both draw on the same page
        draw(0, 12)
        await otherWindowWrites([[1, 10, 11], [2, 20]])
        await waitFor(() => expect(held()).toEqual([[1, 10, 11, 12], [2, 20]]))
        await store().flush()
        expect(await onDisk()).toEqual([[1, 10, 11, 12], [2, 20]])
        await waitFor(() => expect(held()).toEqual([[1, 10, 11, 12], [2, 20]]))
        stopLiveEvents?.()
    },
}
