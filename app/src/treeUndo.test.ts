import { afterEach, expect, test } from 'bun:test'
import type { TreeEntry } from '../../core/src/graph'
import { beginMove, recordMove, resetMoveTrail } from './editor/moveTrail'
import { deleteUndo, isFolder, moveMessage, moveUndo, undoTarget } from './treeUndo'

afterEach(resetMoveTrail)

const TREE: TreeEntry[] = [
    { path: 'self', kind: 'dir' },
    { path: 'self/a.md', kind: 'file' },
    { path: 'self/deep/b.md', kind: 'file' },
    { path: 'selfie.md', kind: 'file' },
    { path: 'tasks', kind: 'dir' },
]

test('a moved folder is named with what went along and where', () => {
    expect(moveMessage(TREE, 'self', 'tasks')).toBe('Moved self (2 files) into tasks')
    expect(moveMessage(TREE, 'self/deep', '')).toBe('Moved deep (1 file) to the top level')
    expect(moveMessage(TREE, 'tasks', 'self')).toBe('Moved tasks (0 files) into self')
})

test('a moved file carries no count', () => {
    expect(moveMessage(TREE, 'selfie.md', 'tasks')).toBe('Moved selfie.md into tasks')
})

test('a folder the tree lists only through its files is a folder', () => {
    expect(isFolder(TREE, 'self/deep')).toBe(true)
    expect(isFolder(TREE, 'selfie.md')).toBe(false)
})

/** The undo of `from` moved to `to`. */
function moved(from: string, to: string) {
    const undo = moveUndo(1, from)
    beginMove(from, to).land()
    return undo
}

test('an undo follows its item and the folder it goes back to', () => {
    const move = moved('life/self', 'tasks/self')
    expect(move).toMatchObject({ name: 'self', from: 'life/self', to: 'tasks/self' })
    const del = deleteUndo(2, 'a.md', '.trash/1-a.md', 'tasks/self/a.md')
    recordMove('tasks', 'todo')
    expect(move).toMatchObject({ from: 'life/self', to: 'todo/self' })
    recordMove('todo/self', 'todo/me')
    expect(move.to).toBe('todo/me')
    recordMove('life', 'x/life')
    expect(move).toMatchObject({ from: 'x/life/self', to: 'todo/me' })
    expect(del.to).toBe('todo/me/a.md')
})

test('another item leaving the place an undo goes back to changes nothing', () => {
    const move = moved('life/self', 'tasks/self')
    recordMove('life/self', 'life/other')
    expect(move).toMatchObject({ from: 'life/self', to: 'tasks/self' })
    const del = deleteUndo(2, 'a.md', '.trash/1-a.md', 'a.md')
    recordMove('a.md', 'b.md')
    expect(del.to).toBe('a.md')
})

test('undoing a move keeps a name given since', () => {
    const move = moved('life/self', 'tasks/self')
    recordMove('tasks/self', 'tasks/me')
    expect(undoTarget(move)).toBe('life/me')
    expect(undoTarget(moved('a.md', 'x/a.md'))).toBe('a.md')
})

test('moves refused since leave an undo as it was, in either order', () => {
    for (const folderFirst of [true, false]) {
        const move = moved('x/a.md', 'y/a.md')
        const file = beginMove('y/a.md', 'z/a.md')
        const folder = beginMove('z', 'w')
        expect(move.to).toBe('w/a.md')
        const refused = folderFirst ? [folder, file] : [file, folder]
        refused.forEach(m => m.fail())
        expect(move).toMatchObject({ from: 'x/a.md', to: 'y/a.md' })
        resetMoveTrail()
    }
})

test('a refused move of the folder an undo goes back to is forgotten too', () => {
    const move = moved('x/a.md', 'y/a.md')
    const outer = beginMove('x', 'z/x')
    const inner = beginMove('z', 'w')
    expect(move.from).toBe('w/x/a.md')
    outer.fail()
    inner.fail()
    expect(undoTarget(move)).toBe('x/a.md')
})
