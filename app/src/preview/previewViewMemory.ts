// app/src/preview/previewViewMemory.ts
// Remembers where the reader was in each PDF and image — a PDF's zoom, bookmarks-panel-open state
// and scroll position; an image's zoom and the picture point at the centre of the view — so coming
// back to a preview by any route (a tab switch, Cmd+Shift+T, the file tree, a reload, an app
// restart) lands where they left it instead of at fit-width, page one.
//
// The state lives in a Map keyed by vault-relative path, which every save updates at once, and is
// mirrored into a storage backing (`attachPreviewViewStorage`; the app passes localStorage under a
// per-vault key) by a debounced write, flushed on `pagehide`. Storage is optional: with none
// attached the memory still holds for the session.
//
// Every window of the app shares that storage, so a write merges with what is stored, and a view is
// read back from it before use: only the FIELDS this window changed since its last write (`dirty`),
// and the paths it re-keyed (`removed`), outrank the stored copy, so a scroll here never undoes a mode
// picked in another window. A delete keeps the view for that path, so a file that is put back, or
// replaced by a newer copy, opens the way it was left; the cap is what forgets.
import type { PdfPosition } from './annotationTypes'
import { takeMoved } from '../movedPath'
import { isUnder } from '../fileTreeOps'
import { readCache, scopedKey, writeKept } from '../viewCache'

/** An image's view: its zoom (1 = fit) and the picture point under the centre of the view, as
 *  fractions of the rendered picture (0..1 across, 0..1 down; past either end when the view is
 *  scrolled against an edge and its centre sits in the gutter). */
export type ImageView = {
    zoom: number
    fx: number
    fy: number
}

/** What a PDF or image shows in the book reader: its pages, their text, or each page beside its
 *  text. Absent is the pages scrolled in the viewer. */
export type ReadMode = 'pages' | 'text' | 'side'

export type PreviewViewState = {
    position?: PdfPosition
    zoom: number
    panelOpen: boolean
    image?: ImageView
    readMode?: ReadMode
    /** `flip` turns a page at a time; absent is scroll, except that `readMode: pages` alone flips. */
    flow?: 'scroll' | 'flip'
    /** The book reader's layout when it is `single`; absent is two pages when they fit. */
    bookLayout?: 'single'
    /** Where the book reader was: the page (from 0) and how far into its text. */
    bookAt?: { leaf: number; frac: number }
    /** Deleted in the app: kept for a file put back at this path, never handed to another file. */
    deleted?: boolean
}

/** Where the memory is persisted: `read` returns what any window last stored (or nothing), and
 *  `write` returns false when nothing was stored. */
export type PreviewViewStorage = {
    read: () => unknown
    write: (entries: [string, PreviewViewState][]) => boolean | void
}

/** The most paths remembered; the least recently saved one is dropped past this. */
export const PREVIEW_VIEW_CAP = 500
/** How long a burst of saves (a scroll) waits before one storage write. */
export const WRITE_DELAY_MS = 300

const viewByPath = new Map<string, PreviewViewState>()
/** The fields this window changed per path, and paths it re-keyed or cleared, since its last write. */
const dirty = new Map<string, Partial<PreviewViewState>>()
const removed = new Set<string>()
let storage: PreviewViewStorage | undefined
let writeTimer: ReturnType<typeof setTimeout> | undefined

const isNum = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v)

/** A well-formed stored PDF position. */
export function isPdfPosition(v: unknown): v is PdfPosition {
    const p = v as PdfPosition
    return !!p && isNum(p.index) && isNum(p.yFraction) && isNum(p.xFraction)
}

function isImageView(v: unknown): v is ImageView {
    const i = v as ImageView
    return !!i && isNum(i.zoom) && isNum(i.fx) && isNum(i.fy)
}

/** One stored entry, or undefined when it is not a well-formed `[path, state]` pair. */
function parseEntry(raw: unknown): [string, PreviewViewState] | undefined {
    if (!Array.isArray(raw) || typeof raw[0] !== 'string') return undefined
    const s = raw[1] as PreviewViewState
    if (!s || !isNum(s.zoom) || typeof s.panelOpen !== 'boolean')
        return undefined
    const state: PreviewViewState = { zoom: s.zoom, panelOpen: s.panelOpen }
    if (isPdfPosition(s.position)) state.position = s.position
    if (isImageView(s.image)) state.image = s.image
    if (s.readMode === 'pages' || s.readMode === 'text' || s.readMode === 'side') state.readMode = s.readMode
    if (s.flow === 'scroll' || s.flow === 'flip') state.flow = s.flow
    if (s.bookLayout === 'single') state.bookLayout = 'single'
    if (s.bookAt && isNum(s.bookAt.leaf) && isNum(s.bookAt.frac)) state.bookAt = { leaf: s.bookAt.leaf, frac: s.bookAt.frac }
    if (s.deleted === true) state.deleted = true
    return [raw[0], state]
}

/** The well-formed entries storage holds now, least recently saved first; undefined when it cannot
 *  be read or holds nothing. */
function readStored(): Map<string, PreviewViewState> | undefined {
    const stored = storage?.read()
    return Array.isArray(stored) ? new Map(stored.map(parseEntry).filter(e => e !== undefined)) : undefined
}

/** What storage holds with this window's own changes over it, the changed paths most recent. */
function merged(stored: Map<string, PreviewViewState>): Map<string, PreviewViewState> {
    const out = new Map(stored)
    for (const path of removed) out.delete(path)
    for (const [path, patch] of dirty) {
        const base = out.get(path) ?? viewByPath.get(path) ?? { zoom: 1, panelOpen: false }
        out.delete(path)
        out.set(path, { ...base, ...patch })
    }
    trim(out)
    return out
}

function replaceViews(next: Map<string, PreviewViewState>): void {
    viewByPath.clear()
    for (const [path, state] of next) viewByPath.set(path, state)
}

/** Take in what any window has stored: a path another window re-keyed goes here too. */
function refresh(): void {
    const stored = readStored()
    if (stored) replaceViews(merged(stored))
}

/** Back the memory with `backing`: entries it holds are loaded (a path already saved this session
 *  keeps its newer state) and every later save is written back to it. */
export function attachPreviewViewStorage(backing: PreviewViewStorage): void {
    storage = backing
    for (const [path, state] of viewByPath) dirty.set(path, state)
    refresh()
}

/** localStorage key prefix; `persistPreviewViewFor` scopes it to one vault backend. */
const PREVIEW_VIEW_KEY = 'bismuth-preview-view'
let persistedFor: string | undefined

/** Back the memory with localStorage under this window's vault (`apiBase`, from `cacheScope()`).
 *  App calls it at boot; a preview's own call does nothing after that. */
export function persistPreviewViewFor(apiBase: string): void {
    if (persistedFor === apiBase) return
    // Another vault took over this window: its paths name other files, so start from its store.
    if (persistedFor !== undefined) {
        flushPreviewView()
        viewByPath.clear()
        dirty.clear()
        removed.clear()
    }
    persistedFor = apiBase
    const key = scopedKey(PREVIEW_VIEW_KEY, apiBase)
    attachPreviewViewStorage({
        read: () => readCache<unknown>(key),
        write: entries => writeKept(key, entries),
    })
}

/** Write any pending change to the attached storage now, over what the other windows stored. What
 *  could not be written stays pending, so it still outranks the older stored copy. */
export function flushPreviewView(): void {
    if (writeTimer !== undefined) clearTimeout(writeTimer)
    writeTimer = undefined
    if (!storage || (!dirty.size && !removed.size)) return
    const next = merged(readStored() ?? new Map())
    if (storage.write([...next]) === false) return
    replaceViews(next)
    dirty.clear()
    removed.clear()
}

function scheduleWrite(): void {
    if (!storage || writeTimer !== undefined) return
    writeTimer = setTimeout(flushPreviewView, WRITE_DELAY_MS)
}

function trim(map: Map<string, PreviewViewState>): void {
    while (map.size > PREVIEW_VIEW_CAP) {
        const oldest = map.keys().next().value
        if (oldest === undefined) break
        map.delete(oldest)
    }
}

/** The remembered view state for a preview, whichever window saved it, or undefined if none. */
export function loadPreviewView(path: string): PreviewViewState | undefined {
    refresh()
    return viewByPath.get(path)
}

/** Merge `patch` into the remembered state for `path`, creating `{ zoom: 1, panelOpen: false }`
 *  first if nothing was stored yet. The path becomes the most recently saved one. A pick (the
 *  mode, the flow, the layout) is written at once, since quitting the app may not say so first;
 *  a scroll or a zoom waits for its burst to end. */
export function savePreviewView(
    path: string,
    patch: Partial<PreviewViewState>,
): void {
    const current = viewByPath.get(path) ?? { zoom: 1, panelOpen: false }
    // a file being read is there, whatever was deleted at its path before
    const change = current.deleted ? { deleted: undefined, ...patch } : patch
    viewByPath.delete(path)
    viewByPath.set(path, { ...current, ...change })
    dirty.set(path, { ...dirty.get(path), ...change })
    trim(viewByPath)
    if ('readMode' in patch || 'flow' in patch || 'bookLayout' in patch) flushPreviewView()
    else scheduleWrite()
}

/** Forget a preview's view state. */
export function clearPreviewView(path: string): void {
    viewByPath.delete(path)
    dirty.delete(path)
    removed.add(path)
    scheduleWrite()
}

/** Re-key a remembered view state across a rename/move, so the renamed file keeps its place
 *  instead of resetting. No-op when nothing was stored for `from`. */
export function renamePreviewView(from: string, to: string): void {
    if (from === to) return
    refresh()
    const before = [...viewByPath.keys()]
    const moved = takeMoved(viewByPath, from, to)
    // what is at `to` now is the moved file, never the deleted one a view is still kept for
    if (viewByPath.get(to)?.deleted) clearPreviewView(to)
    for (const path of before) {
        if (viewByPath.has(path) || !isUnder(path, from)) continue
        dirty.delete(path)
        removed.add(path)
    }
    for (const [path, v] of moved) {
        // a file that is moved is there, so it is not a deleted one
        const view = path === to ? { ...v, deleted: undefined } : v
        viewByPath.delete(path)
        viewByPath.set(path, view)
        // replaced whole: nothing stored at `to` before shows through
        removed.add(path)
        dirty.set(path, view)
    }
    if (moved.length) scheduleWrite()
}

/** For a file with no view of its own that was moved where the app could not see it (Finder, a
 *  shell, while Bismuth was closed): take over the view of a file with the same name whose path is
 *  gone. `vaultPaths` are the vault's paths now; until they hold `path`, nothing can be told. */
export function adoptMovedPreviewView(path: string, vaultPaths: () => string[]): void {
    if (loadPreviewView(path)) return
    const files = new Set(vaultPaths())
    if (!files.has(path)) return
    const name = path.slice(path.lastIndexOf('/') + 1)
    const gone = [...viewByPath].flatMap(([p, view]) =>
        !view.deleted && !files.has(p) && p.slice(p.lastIndexOf('/') + 1) === name ? [p] : [],
    )
    // two gone files of one name: which of them this is cannot be told
    if (gone.length === 1) renamePreviewView(gone[0], path)
}

/** A file or folder was deleted in the app: what was read there keeps its view for that path only. */
export function markPreviewViewDeleted(path: string): void {
    refresh()
    for (const p of [...viewByPath.keys()]) if (isUnder(p, path)) savePreviewView(p, { deleted: true })
}

// Keep a preview's view state attached across a rename/move (the `bismuth-moved` idiom
// `scrollMemory.ts` listens for) and write a pending change before the page goes away.
if (typeof window !== 'undefined') {
    window.addEventListener('bismuth-moved', e => {
        const { from, to } = (e as CustomEvent).detail as {
            from: string
            to: string
        }
        renamePreviewView(from, to)
    })
    window.addEventListener('bismuth-deleted', e => markPreviewViewDeleted((e as CustomEvent<string>).detail))
    window.addEventListener('pagehide', flushPreviewView)
}
