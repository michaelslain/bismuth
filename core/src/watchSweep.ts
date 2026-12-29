// The two halves of a watch's sweep (liveWatch.ts): list what is under a folder, and tell from two
// listings and the watcher's own reports which changes the watcher never reported.
import { statSync, type Stats } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

type Entry = {
    /** A file: any value that changes on every write. A folder: which folder it is, whatever is in it. */
    stamp: string
    /** When its content last changed; 0 for a folder. */
    mtimeMs: number
    /** When anything about it last changed, a rename of the file itself included. */
    ctimeMs: number
    /** When the listing had read it. */
    readAt: number
}

/** Every file and folder under a root by its path, a folder before what is in it. */
export type Listing = {
    entries: Map<string, Entry>
    /** Folders that are there and could not be read: what is in them is not known. */
    unread: string[]
    readAt: number
}

const codeOf = (e: unknown) => (e as { code?: string }).code
const isGone = (e: unknown) => codeOf(e) === 'ENOENT' || codeOf(e) === 'ENOTDIR'

const stampOf = (st: Stats, isDir = st.isDirectory()) => (isDir ? `folder ${st.ino}` : `${st.ino}:${st.mtimeMs}:${st.size}`)

/** The stamp a listing would give this path now: null when nothing is there, undefined when it cannot be read. */
export function stampNow(path: string): string | null | undefined {
    try {
        return stampOf(statSync(path))
    } catch (e) {
        return isGone(e) ? null : undefined
    }
}

/** Lists what is under `root`, without `skip` and the folders `skipDir` names. A link to a folder is an
 *  entry of its own and is not followed. Null when the root itself cannot be read. */
export async function listTree(
    root: string,
    skip: (rel: string) => boolean,
    skipDir?: (rel: string) => boolean,
): Promise<Listing | null> {
    const entries: Listing['entries'] = new Map()
    const unread: string[] = []
    const walk = async (rel: string): Promise<boolean> => {
        let children
        try {
            children = await readdir(join(root, rel), { withFileTypes: true })
        } catch (e) {
            if (!isGone(e)) unread.push(rel)
            return false
        }
        for (const c of children) {
            const childRel = rel ? `${rel}/${c.name}` : c.name
            const isDir = c.isDirectory()
            if (skip(childRel) || (isDir && skipDir?.(childRel))) continue
            let st
            try {
                st = await stat(join(root, childRel))
            } catch (e) {
                if (!isGone(e)) unread.push(childRel)
                continue // removed mid-walk, or a link to nothing
            }
            const isFolder = isDir || st.isDirectory()
            entries.set(childRel, {
                stamp: stampOf(st, isFolder),
                mtimeMs: isFolder ? 0 : st.mtimeMs,
                ctimeMs: st.ctimeMs,
                readAt: Date.now(),
            })
            if (isDir) await walk(childRel)
        }
        return true
    }
    return (await walk('')) ? { entries, unread, readAt: Date.now() } : null
}

function* foldersAbove(rel: string): Generator<string> {
    for (let i = rel.lastIndexOf('/'); i > 0; i = rel.lastIndexOf('/', i - 1)) yield rel.slice(0, i)
}

/** What was on disk when the watcher last reported a path: the state whoever listens has heard of. */
export type Report = { at: number; stamp: string | null | undefined }

type Change = { stamp: string | null; readAt: number; from: number; withFolder: boolean }

/**
 * Takes one listing after another and returns the paths whose change was never reported. A change found
 * in one listing is given until the next for its event to arrive.
 *
 * A change is reported when the last report of its path found the file as the listing did, or came after
 * the listing read it. A report of an earlier change in the same interval therefore hides nothing.
 */
export function createLostFinder(watch: {
    reports: ReadonlyMap<string, Report>
    /** When a change of unknown extent was last reported. */
    allSeenAt: () => number
    /** When the watch went live. The first listing has nothing to be compared with, so a file written
     *  after that moment counts as changed in it. */
    since: number
    /** Whether a listing holds this path when it is there. */
    isListed: (rel: string, isFolder: boolean) => boolean
    stampNow: (rel: string) => string | null | undefined
}): (now: Listing, startedAt: number) => string[] {
    let before: { entries: Listing['entries']; startedAt: number } | null = null
    let waiting = new Map<string, Change>()

    return (now, startedAt) => {
        const { entries } = now
        const isUnread = (rel: string) => now.unread.length > 0 && [rel, ...foldersAbove(rel)].some(p => now.unread.includes(p))
        // What is in a folder that cannot be read is taken to be as it was.
        if (before && now.unread.length > 0)
            for (const [rel, e] of before.entries) if (!entries.has(rel) && isUnread(rel)) entries.set(rel, e)

        const changed = new Map<string, Change>()
        const note = (rel: string, e: Entry | undefined, was: Entry | undefined, floor: number) => {
            // Only a report of unknown extent made after a change covers it. When a file went is not known,
            // so nothing before the listing covers that. A time still to come (a wrong clock) says nothing.
            const written = e && e.mtimeMs > 0 && e.ctimeMs <= e.readAt ? e.ctimeMs : 0
            changed.set(rel, {
                stamp: e?.stamp ?? null,
                readAt: e?.readAt ?? now.readAt,
                from: e ? Math.max(floor, written) : now.readAt,
                // Moving a folder leaves what is in it untouched, and only the folder is reported.
                withFolder: !e || (!was && e.ctimeMs < floor),
            })
        }
        if (before) {
            for (const [rel, e] of entries) {
                const was = before.entries.get(rel)
                if (was?.stamp !== e.stamp) note(rel, e, was, before.startedAt)
            }
            for (const [rel, was] of before.entries) if (!entries.has(rel)) note(rel, undefined, was, before.startedAt)
        } else {
            for (const [rel, e] of entries)
                if (e.mtimeMs > watch.since && e.mtimeMs <= e.readAt) note(rel, e, undefined, watch.since)
        }
        // Reported as there, and gone with no word of it, or of the folder it was in, before any listing saw it.
        const wentWithFolder = (rel: string, at: number) =>
            [...foldersAbove(rel)].some(f => {
                const r = watch.reports.get(f)
                return r?.stamp === null && r.at >= at
            })
        const since = before?.startedAt ?? watch.since
        for (const [rel, r] of watch.reports)
            if (
                r.stamp &&
                r.at >= since &&
                r.at < startedAt &&
                !entries.has(rel) &&
                !changed.has(rel) &&
                !isUnread(rel) &&
                watch.isListed(rel, r.stamp.startsWith('folder')) &&
                !wentWithFolder(rel, r.at) &&
                watch.stampNow(rel) === null
            )
                note(rel, undefined, undefined, 0)

        // `a.md` renamed to `A.md`: where names differ by letter case alone the disk finds the file under
        // the old name too, so the report of the old name finds the file and not that it is gone.
        const isCaseRename = (rel: string, r: Report): boolean => {
            const folded = rel.toLowerCase()
            for (const [other, e] of entries) if (e.stamp === r.stamp && other.toLowerCase() === folded) return r.at >= e.ctimeMs
            return false
        }
        const isReported = (rel: string, c: Change): boolean => {
            const r = watch.reports.get(rel)
            if (r && (r.stamp === c.stamp || r.at > c.readAt + 1)) return true
            if (r?.stamp && c.stamp === null && isCaseRename(rel, r)) return true
            return watch.allSeenAt() >= c.from
        }
        const isSeen = (rel: string, c: Change) =>
            isReported(rel, c) ||
            (c.withFolder &&
                [...foldersAbove(rel)].some(f => {
                    const folder = changed.get(f) ?? waiting.get(f)
                    return folder !== undefined && isReported(f, folder)
                }))
        const lost = new Set<string>()
        for (const [rel, c] of waiting) {
            // a folder stands before what is in it, and is reported for all that came or went with it
            const inLost = c.withFolder && [...foldersAbove(rel)].some(f => lost.has(f))
            // it may have changed again since, and that change been reported
            const later = changed.get(rel)
            if (!inLost && !isSeen(rel, c) && !(later && isReported(rel, later))) lost.add(rel)
        }
        const told = (rel: string) => lost.has(rel) || (waiting.has(rel) && [...foldersAbove(rel)].some(f => lost.has(f)))
        waiting = new Map([...changed].filter(([rel, c]) => !told(rel) && !isSeen(rel, c)))
        before = { entries, startedAt }
        return [...lost]
    }
}
