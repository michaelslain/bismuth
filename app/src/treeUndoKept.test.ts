import { afterEach, beforeEach, expect, test } from 'bun:test'
import { beginMove, recordMove, resetMoveTrail } from './editor/moveTrail'
import { deleteUndo, moveUndo, undoTarget, type TreeUndo } from './treeUndo'
import { keepUndos, keptUndos } from './treeUndoKept'

const DAY = 24 * 60 * 60 * 1000
const store = new Map<string, string>()
const had = (globalThis as { localStorage?: unknown }).localStorage
beforeEach(() => {
    store.clear()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
    }
})
afterEach(() => {
    resetMoveTrail()
    ;(globalThis as { localStorage?: unknown }).localStorage = had
})

/** What the next launch finds: nothing of the log of moves, only the storage. */
function restarted(stack: TreeUndo[], now?: number): TreeUndo[] {
    keepUndos('/vault', stack)
    resetMoveTrail()
    return keptUndos('/vault', now)
}

test('a move and a delete can be taken back after a restart, in their order', () => {
    const move = moveUndo(1, 'a/Plan.md')
    beginMove('a/Plan.md', 'b/Plan.md').land()
    const [first, second] = restarted([move, deleteUndo(2, 'Old.md', '.trash/1-Old.md', 'a/Old.md')])
    expect(first).toMatchObject({ kind: 'move', name: 'Plan.md', from: 'a/Plan.md', to: 'b/Plan.md', rename: false })
    expect(undoTarget(first as TreeUndo & { kind: 'move' })).toBe('a/Plan.md')
    expect(second).toMatchObject({ kind: 'delete', trashPath: '.trash/1-Old.md', to: 'a/Old.md' })
    expect(first!.id).not.toBe(second!.id)
})

test('the paths follow what moved before the restart and after it', () => {
    const move = moveUndo(1, 'a/Plan.md', true)
    beginMove('a/Plan.md', 'a/Scheme.md').land()
    recordMove('a', 'x/a')
    const [kept] = restarted([move])
    expect(kept).toMatchObject({ from: 'x/a/Plan.md', to: 'x/a/Scheme.md' })
    recordMove('x', 'y')
    expect(kept).toMatchObject({ from: 'y/a/Plan.md', to: 'y/a/Scheme.md' })
})

test('another vault has its own, and what is older than a day does not come back', () => {
    const undo = deleteUndo(1, 'Old.md', '.trash/1-Old.md', 'Old.md')
    expect(restarted([undo], Date.now() + DAY + 1000)).toEqual([])
    expect(keptUndos('/other')).toEqual([])
    // written again by a later launch it keeps its age
    const [again] = keptUndos('/vault')
    keepUndos('/vault', [again!], Date.now() + DAY / 2)
    expect(keptUndos('/vault', Date.now() + DAY + 1000)).toEqual([])
})

test('storage that holds something else is passed over', () => {
    store.set('bismuth-tree-undo-v1::/vault', JSON.stringify([null, 1, { kind: 'move', name: 'a', to: 'b', at: 1 }, { kind: 'delete' }]))
    expect(keptUndos('/vault')).toEqual([])
    store.set('bismuth-tree-undo-v1::/vault', '{')
    expect(keptUndos('/vault')).toEqual([])
})
