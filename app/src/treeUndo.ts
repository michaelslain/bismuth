// app/src/treeUndo.ts
// The file tree's undo stack, pure: what a delete or a move needs to be taken back, and how those
// paths follow later moves.
import type { TreeEntry } from '../../core/src/graph'
import { isUnder, joinPath, parentOf } from './fileTreeOps'
import { plural } from './plural'

/** A trashed item and the path it goes back to, or an item moved from one path to another. `id` is
 *  what a toast holds: the paths change under it (`retargetUndo`). */
export type TreeUndo = { id: number; name: string } & (
    | { kind: 'delete'; trashPath: string; to: string }
    | { kind: 'move'; from: string; to: string }
)

const follow = (path: string, from: string, to: string) =>
    isUnder(path, from) ? to + path.slice(from.length) : path

/** `path` after the folder it sits in moved. The item at `path` itself moving leaves it alone: that
 *  is another item, since this one is not there now. */
const followParent = (path: string, from: string, to: string) =>
    isUnder(parentOf(path), from) ? to + path.slice(from.length) : path

/** `u` after something else moved `from` to `to`, so undoing it still finds its item and its place. */
export function retargetUndo(u: TreeUndo, from: string, to: string): TreeUndo {
    return u.kind === 'delete'
        ? { ...u, to: followParent(u.to, from, to) }
        : { ...u, from: followParent(u.from, from, to), to: follow(u.to, from, to) }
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
