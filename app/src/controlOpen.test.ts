// decideControlOpen: where `bismuth app open` lands: a named pane, a focused empty pane, or the
// ordinary file open.
import { test, expect } from 'bun:test'
import { decideControlOpen, makeTab, splitLeaf, type Tab } from './panes'
import { EMPTY_PANE } from './tabIds'

function splitWithEmpty(content: string): Tab {
    const t = makeTab(content)
    const { root, newLeafId } = splitLeaf(t.root, t.root.id, 'row', EMPTY_PANE)
    return { ...t, root, focusId: newLeafId }
}

test('after a split, open fills the focused empty pane instead of a new tab', () => {
    const t = splitWithEmpty('a.md')
    expect(decideControlOpen([t], t, 'b.md')).toEqual({
        kind: 'fill',
        tabId: t.id,
        leafId: t.focusId,
    })
})

test('a named pane is filled, in any tab, even when the file is open elsewhere', () => {
    const a = makeTab('a.md')
    const b = splitWithEmpty('b.md')
    const left = b.root.kind === 'split' ? b.root.a.id : ''
    expect(decideControlOpen([a, b], a, 'a.md', left)).toEqual({
        kind: 'fill',
        tabId: b.id,
        leafId: left,
    })
})

test('an unknown pane is an error', () => {
    const t = makeTab('a.md')
    expect(decideControlOpen([t], t, 'b.md', 'nope')).toEqual({
        kind: 'error',
        error: 'no pane "nope"',
    })
})

test('a focused pane with content opens like any file', () => {
    const t = makeTab('a.md')
    expect(decideControlOpen([t], t, 'b.md')).toEqual({ kind: 'new' })
    expect(decideControlOpen([t], t, 'a.md')).toEqual({ kind: 'noop' })
})
