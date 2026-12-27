// app/src/jot/savedJot.ts
// What the jot panel shows for a moment once a jot is saved: the end of the jot note with the new
// bullet in it, or the jot folder with the new note in it. Pure.
import type { TreeEntry } from '../../../core/src/graph'

/** How long the saved jot is shown, then how long it takes to fade (app/src-tauri/src/menu_bar.rs). */
export const SAVED_MS = 2600
/** Where the panel keeps the keys meanwhile, it is shown for less. */
export const SAVED_WITH_KEYS_MS = 1200
export const SAVED_FADE_MS = 360
/** How much larger the sheet is as it starts to come down. */
export const PRESS_FROM = 1.35

/** The room a sheet of this length needs on each side to come down without being cut. */
export const pressRoom = (length: number) => Math.ceil((length * (PRESS_FROM - 1)) / 2)

export type SavedJot = {
    /** The note or folder the jot went to. */
    place: string
    at: Date
    /** Nothing when the note or the folder could not be read: the jot is saved all the same. */
    shows?:
        | { kind: 'note'; before: string; jot: string }
        | { kind: 'folder'; notes: { path: string; name: string }[]; path: string }
}

/** The jot is the note's last bullet, and its further lines are indented under it (core/src/jotText.ts).
 *  `before` is the few lines above it, without headings: the sheet names the note itself. */
export function endOfNote(note: string, linesBefore = 3): { before: string; jot: string } | undefined {
    const lines = note.replace(/\r\n/g, '\n').trimEnd().split('\n')
    const start = lines.findLastIndex(l => l.startsWith('- '))
    if (start < 0) return undefined
    let above = lines.slice(0, start)
    const closes = above[0] === '---' ? above.indexOf('---', 1) : -1
    if (closes > 0) above = above.slice(closes + 1)
    return {
        before: above.filter(l => l.trim() !== '' && !/^#{1,6}\s/.test(l)).slice(-linesBefore).join('\n'),
        jot: lines.slice(start).join('\n'),
    }
}

/** The notes directly in the folder of `path`, in name order, `path` among its `count - 1` nearest. */
export function notesAround(entries: Pick<TreeEntry, 'path' | 'kind'>[], path: string, count = 4) {
    const folder = path.slice(0, path.lastIndexOf('/') + 1)
    const paths = new Set(
        entries
            .filter(e => e.kind !== 'dir' && e.path.startsWith(folder) && e.path.endsWith('.md'))
            .map(e => e.path)
            .filter(p => !p.slice(folder.length).includes('/')),
    )
    // The list can be a moment older than the note.
    paths.add(path)
    const notes = [...paths]
        .map(p => ({ path: p, name: p.slice(folder.length, -'.md'.length) }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    const at = notes.findIndex(n => n.path === path)
    const from = Math.max(0, Math.min(at - Math.floor(count / 2), notes.length - count))
    return notes.slice(from, from + count)
}
