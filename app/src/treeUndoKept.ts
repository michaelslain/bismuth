// app/src/treeUndoKept.ts
// The file tree's undo stack over a restart: the last deletes and moves made in this window, kept in local
// storage under the vault's and the window's own key. Only recent ones come back, since taking one back moves a file of
// the person at one key press.
import { newUndoId, undoOf, type KeptUndo, type TreeUndo } from './treeUndo'
import { readArray, scopedKey, writeKept } from './viewCache'

const TREE_UNDO_KEY = 'bismuth-tree-undo-v1'
const MAX_KEPT = 20
const MAX_AGE_MS = 24 * 60 * 60 * 1000

type Stored = KeptUndo & { at: number }

const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

function isStored(v: unknown): v is Stored {
    if (!v || typeof v !== 'object') return false
    const u = v as Record<string, unknown>
    if (!isText(u.name) || !isText(u.to) || typeof u.at !== 'number') return false
    return u.kind === 'delete' ? isText(u.trashPath) : u.kind === 'move' && isText(u.from) && typeof u.rename === 'boolean'
}

/** When each entry was made. One of an earlier launch keeps its time. */
const madeAt = new WeakMap<TreeUndo, number>()

/** Write down `stack`, latest first, with the paths of now. */
export function keepUndos(scope: string, stack: readonly TreeUndo[], now = Date.now()): void {
    const kept = stack.slice(0, MAX_KEPT).map((u): Stored => {
        const at = madeAt.get(u) ?? now
        madeAt.set(u, at)
        const { name, to } = u
        return u.kind === 'delete' ? { kind: 'delete', name, to, trashPath: u.trashPath, at } : { kind: 'move', name, to, from: u.from, rename: u.rename, at }
    })
    writeKept(scopedKey(TREE_UNDO_KEY, scope), kept)
}

/** The stack the last launch left, without what is older than a day. */
export function keptUndos(scope: string, now = Date.now()): TreeUndo[] {
    return readArray(scopedKey(TREE_UNDO_KEY, scope), isStored)
        .filter(u => now - u.at < MAX_AGE_MS)
        .slice(0, MAX_KEPT)
        .map(u => {
            const undo = undoOf(newUndoId(), u)
            madeAt.set(undo, u.at)
            return undo
        })
}
