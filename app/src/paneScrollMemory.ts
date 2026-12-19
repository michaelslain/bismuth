// app/src/paneScrollMemory.ts
// Where each PANE was scrolled, kept across a quit, a reload or a computer restart.
//
// The older memories (scrollMemory.ts for notes, preview/previewViewMemory.ts for PDFs,
// chat/chatScrollMemory.ts for chats) are keyed by path or chat id, so two panes showing one file
// share a single position, and the note and chat ones live only in memory. This store is keyed by
// the pane (its leaf id) and the kind of view in it, and holds the path the spot belongs to: a pane
// that now shows another file ignores it. Views read it first and fall back to their path memory,
// so a file opened in a fresh pane still lands where it was last read.
//
// Leaf ids are minted again on every load (panes.ts `deserializeTabs`), which returns the
// old → new id map; `persistPaneScrollFor` re-keys the stored spots through it before any pane
// mounts. The spots are mirrored into localStorage under a per-vault key by a debounced write,
// flushed on `pagehide`. Every window of the app shares that storage, so a write merges with what
// is stored rather than replacing it: one window never drops another's panes. This window's copy
// of a spot it never saved can be out of date, so only the spots it saved itself (`owned`) are
// laid over storage; every other spot is read back from storage before it is moved or renamed.
//
// A rename or move re-points every spot on the path or under the folder. A view torn down by that
// rename saves its last spot under the old path a moment later; `savePaneScroll` follows the
// rename for that save (`recentMoves`), so the spot is not left on a path no pane shows.
import { readCache, scopedKey, writeCache } from './viewCache'

/** The kinds of view that remember a scroll spot per pane. */
export type PaneScrollKind = 'note' | 'pdf' | 'chat'

/** One remembered spot: the file (or chat id) it belongs to and the view's own position value. */
export type PaneScrollEntry = { path: string; spot: unknown }

/** Where the store is persisted: `read` returns what `write` last stored (or nothing). */
export type PaneScrollStorage = {
    read: () => unknown
    write: (entries: [string, PaneScrollEntry][]) => void
}

/** The most pane spots remembered; the least recently saved one is dropped past this. */
export const PANE_SCROLL_CAP = 400
/** How long a burst of saves (a scroll) waits before one storage write. */
export const PANE_SCROLL_WRITE_MS = 300
/** localStorage key prefix; `persistPaneScrollFor` scopes it to one vault backend. */
export const PANE_SCROLL_KEY = 'bismuth-pane-scroll-v1'

const SEP = '\u0000'
const keyOf = (leafId: string, kind: PaneScrollKind) => `${leafId}${SEP}${kind}`
const leafOf = (key: string) => key.slice(0, key.indexOf(SEP))
const kindOf = (key: string) => key.slice(key.indexOf(SEP) + 1)

const spots = new Map<string, PaneScrollEntry>()
/** Keys this window changed since the last write, and keys it removed (re-keyed or deleted). */
const dirty = new Set<string>()
const removed = new Set<string>()
/** Keys this window saved or moved since it loaded: its own value is the newest for these. */
const owned = new Set<string>()
/** Renames and moves just made (from → to), so a save that still names the old path follows. */
const recentMoves = new Map<string, string>()
/** How long a rename keeps redirecting saves on its old path. */
export const PANE_SCROLL_MOVE_MS = 2000
let storage: PaneScrollStorage | undefined
let writeTimer: ReturnType<typeof setTimeout> | undefined
let persistedFor: string | undefined

function parseEntry(raw: unknown): [string, PaneScrollEntry] | undefined {
    if (!Array.isArray(raw) || typeof raw[0] !== 'string') return undefined
    if (!raw[0].includes(SEP)) return undefined
    const e = raw[1] as PaneScrollEntry
    if (!e || typeof e.path !== 'string' || e.spot === undefined) return undefined
    return [raw[0], { path: e.path, spot: e.spot }]
}

function readStored(): [string, PaneScrollEntry][] {
    const stored = storage?.read()
    if (!Array.isArray(stored)) return []
    const out: [string, PaneScrollEntry][] = []
    for (const raw of stored) {
        const entry = parseEntry(raw)
        if (entry) out.push(entry)
    }
    return out
}

function trim(map: Map<string, PaneScrollEntry>): void {
    while (map.size > PANE_SCROLL_CAP) {
        const oldest = map.keys().next().value
        if (oldest === undefined) break
        map.delete(oldest)
    }
}

/** True when `path` is `base` or lies under the folder `base`. */
function isUnder(path: string, base: string): boolean {
    return path === base || path.startsWith(base + '/')
}

/** Read every spot this window did not save itself back from storage, the newest copy. */
function refreshFromStorage(): void {
    if (!storage) return
    for (const [k, v] of readStored())
        if (!owned.has(k) && !removed.has(k)) spots.set(k, v)
    trim(spots)
}

function touch(key: string): void {
    removed.delete(key)
    dirty.add(key)
    scheduleWrite()
}

function drop(key: string): void {
    if (!spots.delete(key)) return
    owned.delete(key)
    dirty.delete(key)
    removed.add(key)
    scheduleWrite()
}

function scheduleWrite(): void {
    if (!storage || writeTimer !== undefined) return
    writeTimer = setTimeout(flushPaneScroll, PANE_SCROLL_WRITE_MS)
}

/** Write pending changes now: what storage holds, minus what this window removed, with this
 *  window's changed spots laid over it as the most recent. */
export function flushPaneScroll(): void {
    if (writeTimer !== undefined) clearTimeout(writeTimer)
    writeTimer = undefined
    if (!storage) return
    const merged = new Map(readStored())
    for (const k of removed) merged.delete(k)
    for (const k of dirty) {
        const v = spots.get(k)
        merged.delete(k)
        if (v) merged.set(k, v)
    }
    trim(merged)
    storage.write([...merged])
    dirty.clear()
    removed.clear()
}

/** Back the store with `backing` and load what it holds (a spot already saved this session keeps
 *  its newer value). `ids` maps the leaf ids of the layout as stored to the ids this load minted:
 *  every stored spot of a mapped leaf moves to its new id. */
export function attachPaneScrollStorage(
    backing: PaneScrollStorage,
    ids?: ReadonlyMap<string, string>,
): void {
    storage = backing
    const live = new Map(spots)
    spots.clear()
    for (const [k, v] of readStored()) {
        const to = ids?.get(leafOf(k))
        if (to !== undefined) {
            const next = keyOf(to, kindOf(k) as PaneScrollKind)
            removed.add(k)
            if (!live.has(next)) {
                spots.set(next, v)
                dirty.add(next)
                owned.add(next)
            }
        } else if (!live.has(k)) spots.set(k, v)
    }
    for (const [k, v] of live) spots.set(k, v)
    trim(spots)
    // A re-key is written at once: the layout already names the new ids, and a crash before a
    // debounced write would leave the spots under ids no layout holds.
    if (removed.size) flushPaneScroll()
    else if (dirty.size) scheduleWrite()
}

/** Move the spots of revived panes to their new leaf ids. A closed tab or window that comes back
 *  is rebuilt with fresh ids (`ids` maps old → new), and its panes' spots follow them, from this
 *  window's memory or, for panes another window saved, from storage. */
export function remapPaneScroll(ids: ReadonlyMap<string, string>): void {
    if (!ids.size) return
    refreshFromStorage()
    for (const [k, v] of [...spots]) {
        const to = ids.get(leafOf(k))
        if (to === undefined || to === leafOf(k)) continue
        const next = keyOf(to, kindOf(k) as PaneScrollKind)
        spots.delete(k)
        owned.delete(k)
        dirty.delete(k)
        removed.add(k)
        spots.set(next, v)
        owned.add(next)
        touch(next)
    }
    trim(spots)
}

/** Back the store with localStorage under this window's vault (`scope`, from `cacheScope()`:
 *  the vault path in the bundled app, whose backend port changes every launch), re-keying stored
 *  spots through the reload's leaf id map. Only the first call for a vault reads storage. */
export function persistPaneScrollFor(
    scope: string,
    ids?: ReadonlyMap<string, string>,
): void {
    if (persistedFor === scope) return
    if (persistedFor !== undefined) {
        flushPaneScroll()
        spots.clear()
        owned.clear()
    }
    persistedFor = scope
    const key = scopedKey(PANE_SCROLL_KEY, scope)
    attachPaneScrollStorage(
        {
            read: () => readCache<unknown>(key),
            write: entries => writeCache(key, entries),
        },
        ids,
    )
}

/** Remember where pane `leafId`'s `kind` view of `path` is scrolled. */
export function savePaneScroll(
    leafId: string,
    kind: PaneScrollKind,
    path: string,
    spot: unknown,
): void {
    if (spot === undefined) return
    const key = keyOf(leafId, kind)
    spots.delete(key)
    spots.set(key, { path: movedPath(path), spot })
    trim(spots)
    owned.add(key)
    touch(key)
}

/** The spot pane `leafId` last saved for its `kind` view, when that view showed `path`. */
export function loadPaneScroll(
    leafId: string,
    kind: PaneScrollKind,
    path: string,
): unknown {
    const e = spots.get(keyOf(leafId, kind))
    return e && e.path === path ? e.spot : undefined
}

/** Where `path` lives after the renames just made: a save from a view the rename tore down. */
function movedPath(path: string): string {
    for (const [from, to] of recentMoves)
        if (isUnder(path, from)) return to + path.slice(from.length)
    return path
}

/** Re-point every spot on `from`, or under the folder `from`, to `to` (a rename or move). */
export function renamePaneScrollPath(from: string, to: string): void {
    if (from === to) return
    refreshFromStorage()
    for (const [k, e] of spots)
        if (isUnder(e.path, from)) {
            spots.set(k, { path: to + e.path.slice(from.length), spot: e.spot })
            touch(k)
        }
    // A rename back, or on again, replaces the earlier redirect rather than stacking behind it.
    recentMoves.delete(to)
    for (const [f, t] of recentMoves) if (t === from) recentMoves.set(f, to)
    recentMoves.set(from, to)
    setTimeout(() => {
        if (recentMoves.get(from) === to) recentMoves.delete(from)
    }, PANE_SCROLL_MOVE_MS)
}

/** Forget every spot on `path`, or under the folder `path` (a delete). */
export function clearPaneScrollPath(path: string): void {
    refreshFromStorage()
    for (const [k, e] of [...spots]) if (isUnder(e.path, path)) drop(k)
}

/** Empty the store and detach its storage (tests). */
export function resetPaneScroll(): void {
    if (writeTimer !== undefined) clearTimeout(writeTimer)
    writeTimer = undefined
    spots.clear()
    dirty.clear()
    removed.clear()
    owned.clear()
    recentMoves.clear()
    storage = undefined
    persistedFor = undefined
}

if (typeof window !== 'undefined') {
    window.addEventListener('bismuth-moved', e => {
        const { from, to } = (e as CustomEvent).detail as {
            from: string
            to: string
        }
        renamePaneScrollPath(from, to)
    })
    window.addEventListener('bismuth-deleted', e => {
        const path = (e as CustomEvent).detail as string
        if (typeof path === 'string') clearPaneScrollPath(path)
    })
    window.addEventListener('pagehide', flushPaneScroll)
}
