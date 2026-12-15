// app/src/preview/pdfDocCacheCore.ts
// The PURE, refcounted LRU factory behind pdfDocCache.ts's session-wide PDF document cache.
// No pdf.js, no DOM, no `serverVersion` import — this module is what pdfDocCache.test.ts
// exercises directly under Bun, so it must never pull in the api/transport stack.
//
// REFCOUNT + LRU, TOGETHER: a document can be both "cached" (present, eligible for LRU
// eviction) and "retained" (a live PdfPages instance holds it, via `acquire`/`put`'s
// `release`). Retained entries are NEVER evicted by capacity pressure (rule 3) — eviction
// only ever removes entries with a zero refcount, oldest first. `invalidate`/`remove` work
// the same way from the other direction: they take an entry out of the map immediately (so
// a fresh `acquire` misses) but defer the actual `destroy()` until nothing retains it any
// more, in case a caller is mid-render against the stale doc.
export type CachedPdf<D> = {
    doc: D
    destroy: () => void
    /** The file's validator (its ETag) as of load, when known — what `revalidateAll`'s check
     *  compares against the server. Opaque here. */
    validator?: Promise<string | undefined>
}

export type PdfDocCache<D> = {
    /** A live entry for `key` (retained — call the returned release exactly once), or
     *  undefined on a miss. */
    acquire: (
        key: string,
    ) => { value: CachedPdf<D>; release: () => void } | undefined
    /** Insert a freshly-loaded document, retained by the caller; returns its release. */
    put: (key: string, value: CachedPdf<D>) => () => void
    /** The file changed: new acquires miss; the old entry is destroyed once nothing
     *  retains it. */
    invalidate: (key: string) => void
    invalidateAll: () => void
    /** The extent of a change is unknown (a path-less server event, e.g. the stream's connect
     *  snapshot): ask `isFresh` about every live entry and drop only those answering false. A
     *  throwing check keeps its entry (offline is not a change). An entry replaced while its check
     *  was in flight is left alone. `dropped` hears each key dropped, so a document already open on
     *  that file (whose range reads would now fetch another file's bytes) can be let go too. */
    revalidateAll: (
        isFresh: (key: string, value: CachedPdf<D>) => Promise<boolean>,
        dropped?: (key: string) => void,
    ) => Promise<void>
    rename: (from: string, to: string) => void
    /** Deleted: same as invalidate. */
    remove: (key: string) => void
}

type Entry<D> = {
    value: CachedPdf<D>
    refCount: number
    // false once invalidate/remove/rename-away/put-over has taken this key out of the live
    // map — the object survives only so its (possibly still-retained) handles can still
    // release it, at which point it is destroyed.
    live: boolean
}

export function createPdfDocCache<D>(opts: { max: number }): PdfDocCache<D> {
    const max = opts.max
    // Map iteration order doubles as LRU recency: an entry is deleted + re-set on every
    // acquire hit (and on insert), which moves it to the "most recently used" end — the
    // same trick noteCache.ts uses. Eviction walks from the front (least recently used).
    const entries = new Map<string, Entry<D>>()

    function touch(key: string, entry: Entry<D>) {
        entries.delete(key)
        entries.set(key, entry)
    }

    /** Evict unretained entries, oldest first, until back at/under capacity. A run of
     *  retained entries can leave the cache over capacity — that's rule 3: retained
     *  entries are never evicted by LRU pressure alone. */
    function evictExcess() {
        if (entries.size <= max) return
        for (const [key, entry] of entries) {
            if (entries.size <= max) break
            if (entry.refCount > 0) continue
            entries.delete(key)
            entry.live = false
            entry.value.destroy()
        }
    }

    function makeRelease(entry: Entry<D>) {
        let released = false
        return () => {
            if (released || entry.refCount <= 0) return
            released = true
            entry.refCount--
            if (entry.refCount > 0) return
            if (!entry.live) entry.value.destroy()
            else evictExcess()
        }
    }

    /** Takes `key`'s current entry (if any) out of the live map and destroys it once
     *  nothing retains it — immediately if it's already unretained. */
    function evictKey(key: string) {
        const entry = entries.get(key)
        if (!entry) return
        entries.delete(key)
        entry.live = false
        if (entry.refCount <= 0) entry.value.destroy()
    }

    return {
        acquire(key) {
            const entry = entries.get(key)
            if (!entry || !entry.live) return undefined
            entry.refCount++
            touch(key, entry)
            return { value: entry.value, release: makeRelease(entry) }
        },
        put(key, value) {
            evictKey(key) // a reload over an existing key follows the invalidate rules
            const entry: Entry<D> = { value, refCount: 1, live: true }
            entries.set(key, entry)
            evictExcess()
            return makeRelease(entry)
        },
        invalidate(key) {
            evictKey(key)
        },
        invalidateAll() {
            for (const key of [...entries.keys()]) evictKey(key)
        },
        async revalidateAll(isFresh, dropped) {
            await Promise.all(
                [...entries].map(async ([key, entry]) => {
                    let fresh = true
                    try {
                        fresh = await isFresh(key, entry.value)
                    } catch {
                        return
                    }
                    if (fresh || entries.get(key) !== entry) return
                    evictKey(key)
                    dropped?.(key)
                }),
            )
        },
        rename(from, to) {
            const entry = entries.get(from)
            if (!entry || !entry.live) return
            entries.delete(from)
            if (to !== from) evictKey(to) // an entry already at `to` follows invalidate rules
            entries.set(to, entry)
        },
        remove(key) {
            evictKey(key)
        },
    }
}

/** Paths whose NEXT change notification is the echo of this window's own write. `expect` arms a
 *  path (arming twice still covers one echo); `consume` answers whether a change naming it is that
 *  echo, and disarms it so the change after that is treated as external. */
export function createSelfWriteGate() {
    const armed = new Set<string>()
    return {
        expect(path: string): void {
            armed.add(path)
        },
        consume(path: string): boolean {
            return armed.delete(path)
        },
        /** Disarms a path whose write failed, so no echo is expected for it. */
        cancel(path: string): void {
            armed.delete(path)
        },
    }
}

/** `samePages`: this window wrote highlights into it, so its pages are the ones already on screen. */
export type ReplacedListener = (samePages: boolean) => void

/** Subscribers told that a path's file was rewritten under an open document (its range reads
 *  would otherwise hit the new bytes at the old offsets). */
export function createReplacedListeners() {
    const listeners = new Map<string, Set<ReplacedListener>>()
    return {
        on(key: string, cb: ReplacedListener): () => void {
            let set = listeners.get(key)
            if (!set) listeners.set(key, (set = new Set()))
            set.add(cb)
            return () => {
                set.delete(cb)
                if (set.size === 0 && listeners.get(key) === set) listeners.delete(key)
            }
        },
        fire(key: string, samePages = false): void {
            const set = listeners.get(key)
            if (set) for (const f of [...set]) f(samePages)
        },
    }
}

/** A server change naming `paths`: every path the self-write gate does not consume was written by
 *  someone else (or another window) and goes to `replaced`. */
export function routePathChange(
    paths: readonly string[],
    gate: ReturnType<typeof createSelfWriteGate>,
    replaced: (path: string) => void,
): void {
    for (const p of paths) {
        if (gate.consume(p)) continue
        replaced(p)
    }
}

/** A server change, routed: a change naming paths goes per path through `routePathChange`; a
 *  path-less change with a version past every one seen so far means an unknown extent and calls
 *  `revalidate` once. A repeated or older version does nothing. The version gate lives here, so
 *  the wiring keeps no counter of its own. */
export function createServerChangeRouter(deps: {
    gate: ReturnType<typeof createSelfWriteGate>
    replaced: (path: string) => void
    revalidate: () => void
}): (c: { paths: readonly string[]; version: number }) => void {
    let lastVersion = 0
    return c => {
        if (c.paths.length > 0) {
            routePathChange(c.paths, deps.gate, deps.replaced)
        } else if (c.version > lastVersion) {
            deps.revalidate()
        }
        if (c.version > lastVersion) lastVersion = c.version
    }
}

/** The freshness check behind a path-less server change: is the cached document for `key` still
 *  the file on disk? Asks the server with the validator the document was loaded under: 304 =
 *  unchanged, anything else = the file changed or went away. A document that cannot be asked (no
 *  validator, or a base that is not http) is dropped, since its file may have changed during the
 *  unknown extent; a failed request keeps it (offline is not a change). Every dependency is
 *  injected so this stays free of the api/transport stack. */
export function createFreshness<D>(deps: {
    apiBase: () => string
    buildUrl: (base: string, key: string) => string
    fetch: (url: string, init: RequestInit) => Promise<{ status: number }>
    dropStash: (key: string) => void
}): (key: string, value: CachedPdf<D>) => Promise<boolean> {
    return async (key, value) => {
        const etag = await value.validator
        const base = deps.apiBase()
        if (!etag || !/^https?:/.test(base)) {
            deps.dropStash(key)
            return false
        }
        const ac = new AbortController()
        try {
            const r = await deps.fetch(deps.buildUrl(base, key), {
                headers: { 'If-None-Match': etag },
                cache: 'no-store',
                signal: ac.signal,
            })
            const fresh = r.status === 304
            if (!fresh) deps.dropStash(key)
            return fresh
        } finally {
            ac.abort() // a 200 would stream the whole file; only the status mattered
        }
    }
}
