// app/src/treeUndo.ts
// The file tree's undo stack: what a delete or a move needs to be taken back, and where its paths are
// after later moves.
import type { TreeEntry } from '../../core/src/graph'
import { followMoves, moveMark } from './editor/moveTrail'
import { isUnder, joinPath, parentOf } from './fileTreeOps'
import { plural } from './plural'

/** A trashed item and the path it goes back to, or an item moved from one path to another. The paths are
 *  the ones of now, read off the log of moves (editor/moveTrail.ts), so a move refused since, in whatever
 *  order several are, is as if it had never been asked for. `id` is what a toast holds. */
export type TreeUndo = { readonly id: number; readonly name: string } & (
    | { readonly kind: 'delete'; readonly trashPath: string; readonly to: string }
    | { readonly kind: 'move'; readonly from: string; readonly to: string }
)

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

/** The undo of a move of `path`, made before the move is asked for. */
export function moveUndo(id: number, path: string): TreeUndo & { kind: 'move' } {
    const place = placeOf(path)
    const mark = moveMark()
    return {
        id,
        name: path.split('/').pop()!,
        kind: 'move',
        get from() {
            return place()
        },
        get to() {
            return followMoves(path, mark)
        },
    }
}

/** Where undoing `u` puts its item: the folder it was in, under the name it has now. */
export const undoTarget = (u: TreeUndo & { kind: 'move' }) =>
    joinPath(parentOf(u.from), u.to.split('/').pop()!)

/** What the toast says of a move into `targetDir` ("" = the vault root). `entries` is the tree from
 *  before the move, so a folder's line can say how much went with it. */
export function moveMessage(entries: TreeEntry[], from: string, targetDir: string): string {
    const name = from.split('/').pop()!
    const files = entries.filter(e => e.kind === 'file' && isUnder(e.path, from) && e.path !== from).length
    const held = isFolder(entries, from) ? ` (${plural(files, 'file')})` : ''
    return `Moved ${name}${held} ${targetDir ? `into ${targetDir}` : 'to the top level'}`
}

/** Whether `path` is a folder in `entries`; one may be listed only through what it holds. */
export function isFolder(entries: TreeEntry[], path: string): boolean {
    return entries.some(e => (e.path === path ? e.kind === 'dir' : isUnder(e.path, path)))
}
