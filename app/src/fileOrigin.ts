// Which file the text of a note was read from, apart from its name: core's `X-Bismuth-File`.
//
// A save says which file its text came from, so core can tell a note renamed in Finder from the other file that
// took its name, however often that name was read since. The answer to a read holds only text, and the text then
// travels through caches and props to the buffer, so it is looked up here by the text itself: the last text read
// or saved at a path, and the file it was in. A text that is not that one has no known file, and core falls back
// on what it remembers of the name.

import { takeMoved } from './movedPath'

/** Paths kept at most; the one read longest ago goes first. The note cache holds the same strings. */
const KEEP = 200
const origins = new Map<string, { text: string; file: string }>()

export function keepOrigin(path: string, text: string, file: string | null | undefined): void {
    origins.delete(path)
    if (!file) return
    origins.set(path, { text, file })
    if (origins.size > KEEP) origins.delete(origins.keys().next().value!)
}

export function originOf(path: string, text: string): string | undefined {
    const o = origins.get(path)
    return o?.text === text ? o.file : undefined
}

// A move keeps the file: the note's next buffer opens on the cached body under the new path. After a rename
// made outside the app (`outside`) or a move that failed, what was read last at that name may be another file's.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
    window.addEventListener('bismuth-moved', e => {
        const { from, to, outside, failed } = (e as CustomEvent<{ from: string; to: string; outside?: boolean; failed?: boolean }>).detail
        for (const [path, o] of takeMoved(origins, from, to)) if (!outside && !failed) keepOrigin(path, o.text, o.file)
    })
