// Tiny stale-while-revalidate cache over localStorage. The sidebar tree and the graph are
// re-fetched from the server on every launch; persisting the last good response and
// painting it on the next boot makes both appear instantly while the fresh data loads.
// All access is guarded — localStorage can be absent (test/SSR) or throw (quota, private
// mode) — so a cache miss or write failure degrades to "no cache", never an error.
//
// localStorage is scoped by ORIGIN, not by window — every Bismuth window shares one
// instance of it (all windows load the same http://localhost:1420 / tauri://localhost
// origin, differing only in a `?api=` query param). A plain cache key is therefore shared
// across every open vault: opening a second vault via "Open folder" would seed its sidebar
// tree / graph from whatever vault a DIFFERENT window last cached. scopedKey() namespaces a
// key by the window's own resolved backend, so each vault gets its own cache slot.
export function scopedKey(key: string, apiBase: string): string {
    return `${key}::${apiBase}`
}

export function readCache<T>(key: string): T | undefined {
    try {
        if (typeof localStorage === 'undefined') return undefined
        const raw = localStorage.getItem(key)
        return raw === null ? undefined : (JSON.parse(raw) as T)
    } catch {
        return undefined
    }
}

/** Raw string read for keys whose stored format is not JSON (flags, opaque blobs). Never throws. */
export function readRaw(key: string): string | null {
    try {
        if (typeof localStorage === 'undefined') return null
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

/** Raw string write, the counterpart of readRaw. Never throws — a blocked store skips persistence. */
export function writeRaw(key: string, value: string): void {
    try {
        if (typeof localStorage === 'undefined') return
        localStorage.setItem(key, value)
    } catch {
        // unavailable or over quota — skip persisting; the app works without it
    }
}

/** A JSON array under `key`, keeping only the entries `isEntry` accepts; missing, malformed or
 *  non-array storage reads as an empty list. */
export function readArray<T>(
    key: string,
    isEntry: (x: unknown) => x is T,
): T[] {
    const arr = readCache<unknown>(key)
    return Array.isArray(arr) ? arr.filter(isEntry) : []
}

export function writeCache(key: string, value: unknown): void {
    // unavailable or over quota — skip caching; the app works without it
    trySet(key, JSON.stringify(value))
}

function trySet(key: string, value: string): boolean {
    try {
        if (typeof localStorage === 'undefined') return false
        localStorage.setItem(key, value)
        return true
    } catch {
        return false
    }
}

/** The boot seeds, which the next fetch rebuilds. They are by far the largest entries. */
export const TREE_CACHE_KEY = 'bismuth-tree-cache-v1'
// Bump this whenever core/src/layout-cache.ts's CACHE_VERSION changes in a way that moves
// positions: this cache seeds the graph() signal directly from localStorage on boot (below),
// and AsciiGraphRenderer early-returns on an unchanged structural signature
// (graphStability.ts, which deliberately excludes positions) — so a stale-but-structurally-
// identical cached layout silently survives a server-side CACHE_VERSION bump until the NEXT
// launch. Bumping this key forces one cold boot (no instant-paint) that repaints with the
// new positions immediately instead of self-healing a launch late.
export const GRAPH_CACHE_KEY = 'bismuth-graph-cache-v3'
const SEED = /^bismuth-(tree|graph)-cache-/

/** `writeCache` for what cannot be fetched again (how a file was left). When storage is full, boot
 *  seeds are dropped until it fits: first those of a backend address, which a later launch cannot
 *  reach again (its port is new each time), then the rest. False when nothing could be written. */
export function writeKept(key: string, value: unknown): boolean {
    const json = JSON.stringify(value)
    if (trySet(key, json)) return true
    try {
        const seeds = Object.keys(localStorage).filter(k => SEED.test(k))
        const byAddress = (k: string) => (/::https?:/.test(k) ? 0 : 1)
        for (const seed of seeds.sort((a, b) => byAddress(a) - byAddress(b))) {
            localStorage.removeItem(seed)
            if (trySet(key, json)) return true
        }
    } catch {
        // storage unavailable
    }
    return false
}
