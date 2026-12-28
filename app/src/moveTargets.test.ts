import { expect, test } from 'bun:test'
import type { TreeEntry } from '../../core/src/graph'
import { moveTargets } from './moveTargets'

const TREE: TreeEntry[] = [
    { path: '.daemon', kind: 'dir', isSystemFolder: true },
    { path: '.daemon/crons/a.md', kind: 'file' },
    { path: 'work/.cache/x.md', kind: 'file' },
    { path: 'work/deep/b.md', kind: 'file' },
    { path: 'empty', kind: 'dir' },
    { path: 'a.md', kind: 'file' },
]
const listed = (...paths: string[]) => moveTargets(TREE, paths).map(t => t.label)

test('a file in the root is offered every folder, not the root it is in', () => {
    expect(listed('a.md')).toEqual(['empty', 'work', 'work/deep'])
})

test('a nested file is offered the root, and not its own folder', () => {
    expect(listed('work/deep/b.md')).toEqual(['top level', 'empty', 'work'])
    expect(moveTargets(TREE, ['work/deep/b.md'])[0]).toEqual({ path: '', label: 'top level' })
})

test('a folder is offered neither itself, what is under it, nor where it is', () => {
    expect(listed('work')).toEqual(['empty'])
    expect(listed('work/deep')).toEqual(['top level', 'empty'])
})

test('several items are offered a folder unless all are in it or one of them holds it', () => {
    expect(listed('a.md', 'work/deep/b.md')).toEqual(['top level', 'empty', 'work', 'work/deep'])
    expect(listed('a.md', 'work')).toEqual(['empty'])
})
