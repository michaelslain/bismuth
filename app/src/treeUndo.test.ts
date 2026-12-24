import { expect, test } from 'bun:test'
import type { TreeEntry } from '../../core/src/graph'
import { isFolder, moveMessage, retargetUndo, undoTarget, type TreeUndo } from './treeUndo'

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

const move: TreeUndo = { id: 1, kind: 'move', name: 'self', from: 'life/self', to: 'tasks/self' }

test('an undo follows its item and the folder it goes back to', () => {
    expect(retargetUndo(move, 'tasks', 'todo')).toMatchObject({ from: 'life/self', to: 'todo/self' })
    expect(retargetUndo(move, 'tasks/self', 'tasks/me')).toMatchObject({ to: 'tasks/me' })
    expect(retargetUndo(move, 'life', 'x/life')).toMatchObject({ from: 'x/life/self', to: 'tasks/self' })
    const del: TreeUndo = { id: 2, kind: 'delete', name: 'a.md', trashPath: '.trash/1-a.md', to: 'self/a.md' }
    expect(retargetUndo(del, 'self', 'tasks/self')).toMatchObject({ to: 'tasks/self/a.md' })
})

test('another item leaving the place an undo goes back to changes nothing', () => {
    expect(retargetUndo(move, 'life/self', 'life/other')).toEqual(move)
})

test('undoing a move keeps a name given since', () => {
    const renamed = retargetUndo(move, 'tasks/self', 'tasks/me') as TreeUndo & { kind: 'move' }
    expect(undoTarget(renamed)).toBe('life/me')
    expect(undoTarget({ id: 3, kind: 'move', name: 'a.md', from: 'a.md', to: 'x/a.md' })).toBe('a.md')
})
