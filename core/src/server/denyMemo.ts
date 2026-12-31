// core/src/server/denyMemo.ts

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { hiddenBy } from '../visibilityFilter'
import type { RequestChannel } from '../ownerToken'
import {
    buildDenyPaths,
    changedElsewhere,
    isWithin,
    leadsTo,
    type DenyEntry,
    type VisibilityChannel,
} from '../visibility'

/** The owner's list: one array, so `underDenyList` sees it never changes. */
const NOTHING_DENIED: DenyEntry[] = []

/** What `make` answers under the list of hidden notes, made again when that list changed meanwhile: what
 *  it read may hold a note hidden since. A write that hides nothing more or less does not count, so
 *  a run of writes does not hold the answer back. `after` is the list to compare with, when `make` reads
 *  the disk itself. */
export async function underDenyList<T>(
    list: () => Promise<DenyEntry[]>,
    make: (denied: DenyEntry[]) => Promise<T>,
    after = list,
): Promise<T> {
    for (let denied = await list(); ; ) {
        const made = await make(denied)
        const now = await after()
        if (now === denied || Bun.deepEquals(now, denied)) return made
        denied = now
    }
}

/** Which notes to leave out of an agent's rows: those denied, and those a feed still holds after they left
 *  the disk, since no list tells whether they were hidden. */
export function hiddenInFeed(vault: string, denied: DenyEntry[]): ((path: string) => boolean) | undefined {
    if (denied === NOTHING_DENIED) return hiddenBy(denied)
    const hidden = hiddenBy(denied)
    const gone = new Map<string, boolean>()
    return path => {
        if (hidden?.(path)) return true
        let is = gone.get(path)
        if (is === undefined) gone.set(path, (is = !existsSync(join(vault, path))))
        return is
    }
}

/** The hidden notes of one channel that a feed built earlier may still hold. */
type Held = {
    /** Every hidden note listed since, by path. */
    seen: Map<string, DenyEntry>
    /** The changed paths the feeds have taken in since the last walk; null when they took in none. */
    taken: Set<string> | null
}

/** Adds to a fresh walk's `list` the notes that were hidden and are not on it any more, while a feed may
 *  still hold what they said: deleting a hidden note must not show it. */
function withHeld(list: DenyEntry[], held: Held, takenAtStart: Held['taken'], isShownElsewhere: (entry: DenyEntry) => boolean): DenyEntry[] {
    const listed = new Set(list.map(e => e.rel))
    const taken = takenAtStart ? [...takenAtStart] : []
    for (const [rel, entry] of held.seen) {
        if (listed.has(rel)) continue
        // the feeds follow what changed: a note named there is out of them, and one still on the disk is
        // hidden no more
        if (isShownElsewhere(entry) || (takenAtStart && (taken.some(p => rel === p || rel.startsWith(`${p}/`)) || existsSync(entry.abs)))) held.seen.delete(rel)
        else list.push(entry)
    }
    for (const e of list) if (!e.kind) held.seen.set(e.rel, e)
    if (held.taken === takenAtStart) held.taken = null
    return list
}

export type DenyLists = {
    /** The list for a request's channel. */
    denyEntriesForRequest(req: Request): Promise<DenyEntry[]>
    /** The same, worked out anew: for an answer read from the disk just now, not from a feed. */
    denyEntriesAfterRead(req: Request): Promise<DenyEntry[]>
    /** The list from before the saves that only changed the text of notes, for a caller that looks at the note it asks about
     *  itself: none of them can have hidden another. */
    denyEntriesKept(req: Request): Promise<DenyEntry[]>
    /** A change of the vault is being taken in. Call what it returns once it is, with whether it only changed the text of
     *  notes. */
    changing(): (isQuiet: boolean) => void
    /** The feeds hold the changes to `paths` now; null when they were dropped as a whole. */
    feedsFollowed(paths: string[] | null): void
}

/** The per-request restricted-path list, memoized per vault version (see below). */
export function createDenyEntries(deps: {
    vault: string
    requestChannel(req: Request): RequestChannel
    /** Goes up before anything read from the vault is updated, and with every invalidation. */
    version(): number
    /** Has `version` go up. */
    forget(): void
}): DenyLists {
    const { vault, requestChannel } = deps
    // The restricted-path list for a request's channel — [] for the owner (never filtered) or for
    // an unrestricted vault (buildDenyPaths itself returns [] when nothing is marked). Memoized
    // PER VAULT VERSION (see `version`, bumped by the file watcher below): on the audited real
    // vault, buildDenyPaths costs 114ms warm / 219ms cold and — with nothing hidden — walks the
    // whole vault to discover exactly zero restricted entries, on every non-owner HTTP request AND
    // every chat turn. `visibility.ts` stays deliberately uncached (its other callers — the daemon,
    // the CLI, the MCP tools — are separate, short-lived, or minutes apart, so a per-call walk there
    // is fine); the memo belongs here instead, where the invalidation signal already lives: a
    // visibility edit writes `.settings`/frontmatter, the watcher classifies it, and `version` bumps
    // (see the `version++` sites below) — so dropping the ENTIRE memo whenever the current version
    // no longer matches the memo's stamped version reproduces the "next request sees the edit"
    // contract exactly, just without re-walking on every OTHER request in between.
    //
    // The owner's requests short-circuit above this and never touch the memo at all. In-flight
    // walks are memoized too (by promise, not just resolved value), so N concurrent non-owner
    // requests during the same version share ONE walk instead of each starting their own. A
    // rejected walk is evicted immediately rather than cached: fail-safe means the next request
    // gets a fresh attempt (and, via the route dispatch's catch-all, a 500 — never a fallback to a
    // permissive `[]`), not a walk permanently wedged in a failed state until the next edit.
    let denyPathsMemoVersion = -1
    let denyPathsMemo = new Map<VisibilityChannel, Promise<DenyEntry[]>>()
    const heldBy = new Map<VisibilityChannel, Held>()

    async function denyEntriesForRequest(
        req: Request,
    ): Promise<DenyEntry[]> {
        const channel = requestChannel(req)
        if (channel === 'owner') return NOTHING_DENIED

        if (denyPathsMemoVersion !== deps.version()) {
            denyPathsMemo = new Map()
            denyPathsMemoVersion = deps.version()
        }

        const cached = denyPathsMemo.get(channel)
        // no version of this vault goes up with the rules of another one
        const isOther = cached !== undefined && (await changedElsewhere(await cached))
        // a write in this vault may have come while that was looked at
        if (denyPathsMemoVersion !== deps.version()) return denyEntriesForRequest(req)
        if (cached && !isOther && denyPathsMemo.get(channel) === cached) return cached
        // another request may have started a new walk meanwhile
        const newer = denyPathsMemo.get(channel)
        if (newer && newer !== cached) return newer

        // another vault hides it no more, and it is the same file as when it was listed: nothing changed in this one, so no feed will tell
        const isShownElsewhere = ({ abs, aliases = [] }: DenyEntry) => {
            const real = leadsTo(abs)
            return cached !== undefined && existsSync(real) && !isWithin(real, leadsTo(vault)) && aliases.includes(real)
        }
        const held = heldBy.get(channel) ?? { seen: new Map(), taken: null }
        heldBy.set(channel, held)
        const taken = held.taken
        const walk: Promise<DenyEntry[]> = buildDenyPaths(vault, channel)
            .then(list => withHeld(list, held, taken, isShownElsewhere))
            .catch(err => {
                if (denyPathsMemo.get(channel) === walk)
                    denyPathsMemo.delete(channel)
                throw err
            })
        denyPathsMemo.set(channel, walk)
        return walk
    }

    // `loud`: the changes that may have hidden or shown a note. `open`: those being taken in, of which that is not told yet.
    let loud = 0
    let open = 0
    const keptLists = new Map<VisibilityChannel, { list: DenyEntry[]; loud: number }>()

    async function denyEntriesKept(req: Request): Promise<DenyEntry[]> {
        const channel = requestChannel(req)
        if (channel === 'owner') return NOTHING_DENIED
        const at = loud
        const isSettled = () => open === 0 && loud === at
        const was = keptLists.get(channel)
        if (was?.loud === at && isSettled() && !(await changedElsewhere(was.list)) && isSettled()) return was.list
        const isWhole = isSettled()
        const list = await denyEntriesForRequest(req)
        if (isWhole && isSettled()) keptLists.set(channel, { list, loud: at })
        return list
    }

    return {
        denyEntriesForRequest,
        denyEntriesKept,
        changing() {
            open++
            return isQuiet => {
                open--
                if (!isQuiet) loud++
            }
        },
        denyEntriesAfterRead(req) {
            if (requestChannel(req) !== 'owner') deps.forget()
            return denyEntriesForRequest(req)
        },
        feedsFollowed(paths) {
            for (const held of heldBy.values()) {
                if (paths) held.taken = new Set([...(held.taken ?? []), ...paths])
                else held.seen.clear()
            }
        },
    }
}
