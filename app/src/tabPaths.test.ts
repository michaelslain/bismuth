// app/src/tabPaths.test.ts
import { describe, expect, it } from 'bun:test'
import {
    pruneClosedEntry,
    pruneHistory,
    remapClosedEntry,
    remapContent,
    remapHistory,
    remapTree,
    showsPath,
} from './tabPaths'
import { EXPORT_PREFIX, GRAPH_TAB } from './tabIds'
import { leaves, makeTab, splitLeaf } from './panes'
import type { ClosedEntry } from './closedStack'

const exp = (p: string) => EXPORT_PREFIX + p

const splitTab = (left: string, right: string) => {
    const tab = makeTab(left)
    const { root, newLeafId } = splitLeaf(tab.root, tab.root.id, 'row', right)
    return { ...tab, root, focusId: newLeafId }
}

describe('rename and move', () => {
    it('remaps an export pane along with its file', () => {
        expect(remapContent(exp('a.md'), 'a.md', 'b.md')).toBe(exp('b.md'))
        expect(remapContent(exp('dir/a.md'), 'dir', 'new')).toBe(exp('new/a.md'))
        expect(remapContent('dirt.md', 'dir', 'new')).toBe('dirt.md')
        expect(remapContent(GRAPH_TAB, 'a.md', 'b.md')).toBe(GRAPH_TAB)
    })

    it('remaps every leaf of a split', () => {
        const tab = splitTab('a.md', exp('a.md'))
        const root = remapTree(tab.root, 'a.md', 'b.md')
        expect(leaves(root).map(l => l.content)).toEqual(['b.md', exp('b.md')])
    })

    it('remaps Back/Forward history', () => {
        expect(
            remapHistory({ stack: [GRAPH_TAB, 'a.md'], idx: 0 }, 'a.md', 'b.md'),
        ).toEqual({ stack: [GRAPH_TAB, 'b.md'], idx: 0 })
    })

    it('remaps closed tabs and closed panes', () => {
        const tab = makeTab('a.md')
        const closedTab: ClosedEntry = { kind: 'tab', tab, index: 0 }
        const next = remapClosedEntry(closedTab, 'a.md', 'b.md')
        expect(next.kind === 'tab' && leaves(next.tab.root)[0].content).toBe('b.md')
        const pane: ClosedEntry = {
            kind: 'pane',
            tabId: tab.id,
            leaf: { kind: 'leaf', id: 'x', content: 'a.md' },
            place: { siblingId: 'y', dir: 'row', ratio: 0.5, side: 'b' },
        }
        const moved = remapClosedEntry(pane, 'a.md', 'b.md')
        expect(moved.kind === 'pane' && moved.leaf.content).toBe('b.md')
    })
})

describe('delete', () => {
    it('counts an export of a file, or of a file in the folder, as showing it', () => {
        expect(showsPath(exp('a.md'), 'a.md')).toBe(true)
        expect(showsPath(exp('dir/a.md'), 'dir')).toBe(true)
        expect(showsPath('dirt.md', 'dir')).toBe(false)
    })

    it('drops the file from history and stays on the same entry', () => {
        expect(
            pruneHistory({ stack: [GRAPH_TAB, 'a.md', 'b.md'], idx: 2 }, 'a.md'),
        ).toEqual({ stack: [GRAPH_TAB, 'b.md'], idx: 1 })
        expect(
            pruneHistory({ stack: [GRAPH_TAB, exp('a.md'), GRAPH_TAB], idx: 2 }, 'a.md'),
        ).toEqual({ stack: [GRAPH_TAB], idx: 0 })
        expect(pruneHistory({ stack: ['a.md'], idx: 0 }, 'a.md')).toBeNull()
    })

    it('drops the file from the reopen stack', () => {
        const only: ClosedEntry = { kind: 'tab', tab: makeTab(exp('a.md')), index: 0 }
        expect(pruneClosedEntry(only, 'a.md')).toBeNull()
        const split: ClosedEntry = { kind: 'tab', tab: splitTab('b.md', 'a.md'), index: 0 }
        const next = pruneClosedEntry(split, 'a.md')
        if (next?.kind !== 'tab') throw new Error('expected a tab entry')
        expect(leaves(next.tab.root).map(l => l.content)).toEqual(['b.md'])
        expect(next.tab.focusId).toBe(leaves(next.tab.root)[0].id)
        const other: ClosedEntry = { kind: 'tab', tab: makeTab('c.md'), index: 0 }
        expect(pruneClosedEntry(other, 'a.md')).toBe(other)
    })
})
