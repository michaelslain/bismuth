import { constants } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { listNotes, memoryNotePath, parseNoteRef, parseNoteBytes } from './graph'
import type { MemoryNote } from './graph'
import { openPlain } from './plainFile'

/** Which file, in which state: size and `mtimeMs` alone are easily given to another file. `nlink` is how many names it has. */
export type NoteVersion = { dev: number; ino: number; nlink: number; ctimeMs: number; mtimeMs: number; size: number }
/** A note and the very file its text came from. */
export type LoadedNote = { note: MemoryNote; version: NoteVersion }

export const isSameVersion = (a: NoteVersion, b: NoteVersion) =>
    a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs && a.size === b.size

const caches = new Map<string, Map<string, LoadedNote>>()

/** The note at `path` with the version of the file it was read from, through one open file: a path looked up twice may
 *  lead to two files. Null when it is gone, or is a link. */
async function readVersion(ref: string, path: string): Promise<LoadedNote | null> {
    const file = await openPlain(path, constants.O_NOFOLLOW ?? 0).catch(() => null)
    if (!file) return null
    try {
        const { dev, ino, nlink, ctimeMs, mtimeMs, size } = await file.stat()
        return { note: parseNoteBytes(ref, await file.readFile()), version: { dev, ino, nlink, ctimeMs, mtimeMs, size } }
    } finally {
        await file.close()
    }
}

/**
 * `loadAllNotes(dir)` with a per-file cache keyed on the file and its times and size, each note with the version it
 * was read at. Only new or changed files are re-read; entries whose file is gone are dropped. A note's `backlinks` are
 * the `[[links]]` found in ITS OWN content (see `parseNoteFile`), so they are derived from the file the entry caches:
 * a re-read of a changed file recomputes them, and no other note's backlinks depend on it.
 */
export async function loadNoteVersions(dir: string): Promise<LoadedNote[]> {
    const refs = await listNotes(dir)
    let cache = caches.get(dir)
    if (!cache) {
        cache = new Map()
        caches.set(dir, cache)
    }
    const live = cache
    const notes = await Promise.all(
        refs.map(async ref => {
            const parsed = parseNoteRef(ref)
            const path = memoryNotePath(parsed.name, dir, parsed.folder)
            const st = await lstat(path).catch(() => null)
            const hit = live.get(ref)
            if (st && hit && isSameVersion(hit.version, st)) return hit
            const read = st && (await readVersion(ref, path))
            if (read) live.set(ref, read)
            else live.delete(ref)
            return read
        }),
    )
    const present = new Set(refs)
    for (const key of live.keys()) if (!present.has(key)) live.delete(key)
    return notes.filter((n): n is LoadedNote => n !== null)
}

/** The notes of {@link loadNoteVersions} alone. */
export const loadAllNotesCached = async (dir: string): Promise<MemoryNote[]> => (await loadNoteVersions(dir)).map(n => n.note)

/** Drop one dir's cache, or every dir's when omitted. */
export function clearNoteCache(dir?: string): void {
    if (dir === undefined) caches.clear()
    else caches.delete(dir)
}
