// app/src/treeUndo.ts
// The file tree's undo stack: what a delete or a move needs to be taken back, and where its paths are
// after later moves.
import type { TreeEntry } from '../../core/src/graph'
import type { MovedLinks } from '../../core/src/linkFollow'
import { followMoves, moveMark } from './editor/moveTrail'
import { isUnder, joinPath, parentOf } from './fileTreeOps'
import { plural } from './plural'

/** A trashed item and the path it goes back to, or an item moved from one path to another. The paths are
 *  the ones of now, read off the log of moves (editor/moveTrail.ts), so a move refused since, in whatever
 *  order several are, is as if it had never been asked for. `id` is what a toast holds. */
export type TreeUndo = { readonly id: number; readonly name: string } & (
    | { readonly kind: 'delete'; readonly trashPath: string; readonly to: string }
    | { readonly kind: 'move'; readonly from: string; readonly to: string; readonly rename: boolean }
)

/** How `u` is written down for the next launch (treeUndoKept.ts): the paths are plain ones then. */
export type KeptUndo = { name: string } & (
    | { kind: 'delete'; trashPath: string; to: string }
    | { kind: 'move'; from: string; to: string; rename: boolean }
)

let lastId = 0
/** An id no other undo entry has, whoever makes it. */
export const newUndoId = (): number => ++lastId

/** Where `path` is as a place, whatever has it: only the folders it is in take it along. The item at
 *  `path` itself moving leaves it alone, since that is another item: this one is not there now. */
function placeOf(path: string): () => string {
    const mark = moveMark()
    const name = path.split('/').pop()!
    return () => joinPath(followMoves(parentOf(path), mark), name)
}

/** The undo of a delete that put what was at `to` in the trash. */
export function deleteUndo(id: number, name: string, trashPath: string, to: string): TreeUndo {
    const place = placeOf(to)
    return {
        id,
        name,
        kind: 'delete',
        trashPath,
        get to() {
            return place()
        },
    }
}

/** The undo of a move of `path`, made before the move is asked for. `rename`: the move gives it another
 *  name, which the undo takes back too. */
export function moveUndo(id: number, path: string, rename = false): TreeUndo & { kind: 'move' } {
    const place = placeOf(path)
    const mark = moveMark()
    return {
        id,
        name: path.split('/').pop()!,
        kind: 'move',
        rename,
        get from() {
            return place()
        },
        get to() {
            return followMoves(path, mark)
        },
    }
}

/** An undo of an earlier launch, whose paths are the ones of now. */
export function undoOf(id: number, kept: KeptUndo): TreeUndo {
    if (kept.kind === 'delete') return deleteUndo(id, kept.name, kept.trashPath, kept.to)
    const place = placeOf(kept.from)
    const { name, rename, to } = kept
    const mark = moveMark()
    return {
        id,
        name,
        kind: 'move',
        rename,
        get from() {
            return place()
        },
        get to() {
            return followMoves(to, mark)
        },
    }
}

const baseName = (path: string) => path.split('/').pop()!

/** Where undoing `u` puts its item: for a rename the path it had, for a move the folder it was in, under
 *  the name it has now. */
export const undoTarget = (u: TreeUndo & { kind: 'move' }) =>
    u.rename ? u.from : joinPath(parentOf(u.from), baseName(u.to))

/** What a move or rename says of the links in other notes, to end its message with; "" when there is
 *  nothing to say. */
export function linksSaid({ notes, left }: MovedLinks): string {
    const updated = notes.length ? `, updated links in ${plural(notes.length, 'note')}` : ''
    if (!left.length) return updated
    const more = left.length > 1 ? ` and ${left.length - 1} more` : ''
    return `${updated}; the links in ${baseName(left[0])}${more} could not be changed`
}

/** What the toast says of a rename that changed, or could not change, links in other notes. */
export const renameMessage = (from: string, to: string, links: MovedLinks) =>
    `Renamed ${baseName(from)} to ${baseName(to)}${linksSaid(links)}`

/** What the toast says of a move into `targetDir` ("" = the vault root). `entries` is the tree from
 *  before the move, so a folder's line can say how much went with it. */
export function moveMessage(
    entries: TreeEntry[],
    from: string,
    targetDir: string,
    links: MovedLinks = { notes: [], left: [] },
): string {
    const name = from.split('/').pop()!
    const files = entries.filter(e => e.kind === 'file' && isUnder(e.path, from) && e.path !== from).length
    const said = linksSaid(links)
    // one count is enough for one line
    const held = isFolder(entries, from) && !said ? ` (${plural(files, 'file')})` : ''
    return `Moved ${name}${held} ${targetDir ? `into ${targetDir}` : 'to the top level'}${said}`
}

/** Whether `path` is a folder in `entries`; one may be listed only through what it holds. */
export function isFolder(entries: TreeEntry[], path: string): boolean {
    return entries.some(e => (e.path === path ? e.kind === 'dir' : isUnder(e.path, path)))
}
