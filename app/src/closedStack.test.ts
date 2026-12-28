// app/src/closedStack.test.ts
import { test, expect } from 'bun:test'
import {
    closeLeaf,
    deserializeTabs,
    insertTabAt,
    leafPlace,
    leaves,
    makeTab,
    serializeTabs,
    splitLeaf,
    setRatio,
    type Leaf,
    type Split,
    type Tab,
} from './panes'
import {
    closedCap,
    pushClosed,
    remapClosed,
    reopenPane,
    type ClosedEntry,
} from './closedStack'

// note | chat, the chat on the right at 30% width.
function noteAndChat(): { tab: Tab; note: Leaf; chat: Leaf } {
    const t = makeTab('a.md')
    const { root, newLeafId } = splitLeaf(t.root, t.root.id, 'row', '::chat:c1')
    const split = root as Split
    const tab = { ...t, root: setRatio(root, split.id, 0.7), focusId: newLeafId }
    const [note, chat] = leaves(tab.root)
    return { tab, note, chat }
}

function closePaneEntry(tab: Tab, leafId: string) {
    const leaf = leaves(tab.root).find(l => l.id === leafId)!
    const place = leafPlace(tab.root, leafId)!
    const root = closeLeaf(tab.root, leafId)!
    const entry: ClosedEntry = { kind: 'pane', tabId: tab.id, leaf, place }
    return { after: { ...tab, root, focusId: leaves(root)[0].id }, entry }
}

test('a pane closed out of a split comes back on the same side at the same size', () => {
    const { tab, chat } = noteAndChat()
    const { after, entry } = closePaneEntry(tab, chat.id)
    expect(leaves(after.root).map(l => l.content)).toEqual(['a.md'])
    const out = reopenPane([after], entry as Extract<ClosedEntry, { kind: 'pane' }>)
    const root = out.tabs[0].root as Split
    expect(root.kind).toBe('split')
    expect(root.dir).toBe('row')
    expect(root.ratio).toBe(0.7)
    expect((root.a as Leaf).content).toBe('a.md')
    expect((root.b as Leaf).id).toBe(chat.id)
    expect(out.tabs[0].focusId).toBe(chat.id)
})

test('a left-hand pane goes back on the left', () => {
    const { tab, note } = noteAndChat()
    const { after, entry } = closePaneEntry(tab, note.id)
    const out = reopenPane([after], entry as Extract<ClosedEntry, { kind: 'pane' }>)
    const root = out.tabs[0].root as Split
    expect((root.a as Leaf).id).toBe(note.id)
    expect((root.b as Leaf).content).toBe('::chat:c1')
})

test('closing every pane of a split, then reopening twice, rebuilds the split', () => {
    const { tab } = noteAndChat()
    // Mod+W on the chat, then Mod+W on the note closes the tab.
    const one = closePaneEntry(tab, leaves(tab.root)[1].id)
    let stack = pushClosed([], one.entry)
    stack = pushClosed(stack, { kind: 'tab', tab: one.after, index: 0 })
    // Reopen the tab (fresh ids, as App does), then remap the older pane entry onto it.
    const top = stack.pop() as Extract<ClosedEntry, { kind: 'tab' }>
    const revived = deserializeTabs(serializeTabs([top.tab], top.tab.id), () => true).tabs[0]
    stack = remapClosed(stack, top.tab, revived)
    const pane = stack.pop() as Extract<ClosedEntry, { kind: 'pane' }>
    const out = reopenPane([revived], pane)
    expect(out.tabs).toHaveLength(1)
    const root = out.tabs[0].root as Split
    expect(root.ratio).toBe(0.7)
    expect(leaves(root).map(l => l.content)).toEqual(['a.md', '::chat:c1'])
})

test('a pane whose sibling is gone lands beside the focused pane', () => {
    const { tab, chat } = noteAndChat()
    const { after, entry } = closePaneEntry(tab, chat.id)
    const other = makeTab('b.md')
    const moved = { ...after, root: other.root, focusId: other.root.id }
    const out = reopenPane([moved], entry as Extract<ClosedEntry, { kind: 'pane' }>)
    expect(leaves(out.tabs[0].root).map(l => l.content)).toEqual(['b.md', '::chat:c1'])
})

test('a pane whose tab is gone opens as its own tab', () => {
    const { tab, chat } = noteAndChat()
    const { entry } = closePaneEntry(tab, chat.id)
    const out = reopenPane([makeTab('z.md')], entry as Extract<ClosedEntry, { kind: 'pane' }>)
    expect(out.tabs).toHaveLength(2)
    expect((out.tabs[1].root as Leaf).id).toBe(chat.id)
    expect(out.tabId).toBe(out.tabs[1].id)
})

test('a reopened tab returns to its old place in the rail, pins still first', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(makeTab)
    const pinned = { ...makeTab('p.md'), pinned: true }
    expect(insertTabAt([a, c], b, 1).map(t => t.id)).toEqual([a.id, b.id, c.id])
    expect(insertTabAt([a], b, 9).map(t => t.id)).toEqual([a.id, b.id])
    expect(insertTabAt([pinned, a], b, 0).map(t => t.id)).toEqual([pinned.id, b.id, a.id])
})

test('the stack keeps the newest entries past its cap', () => {
    let s: ClosedEntry[] = []
    for (let i = 0; i < 5; i++) s = pushClosed(s, { kind: 'tab', tab: makeTab(`${i}.md`), index: i }, 3)
    expect(s.map(e => (e.kind === 'tab' ? e.index : -1))).toEqual([2, 3, 4])
})

test('every tab of one large close stays on the stack, also after the next close', () => {
    const entry = (index: number): ClosedEntry => ({ kind: 'tab', tab: makeTab(`${index}.md`), index })
    let s: ClosedEntry[] = [entry(-1)]
    for (let i = 0; i < 130; i++) s = pushClosed(s, entry(i), closedCap(s, 130))
    expect(s).toHaveLength(130)
    expect(s[0]).toMatchObject({ index: 0 })
    expect(pushClosed(s, entry(130))).toHaveLength(130)
})

// --- Persisted across a relaunch: the stack is stored and follows the restored layout's ids ---
import { isClosedEntry, remapClosedIds } from './closedStack'

test('a pane closed before a relaunch goes back into its split after it', () => {
    const { tab, chat } = noteAndChat()
    const place = leafPlace(tab.root, chat.id)!
    const closed = { ...tab, root: closeLeaf(tab.root, chat.id)!, focusId: leaves(tab.root)[0].id }
    const entry: ClosedEntry = { kind: 'pane', tabId: tab.id, leaf: chat, place }
    // What storage holds, read back the way App reads it.
    const stored = JSON.parse(JSON.stringify([entry])) as unknown[]
    expect(stored.every(isClosedEntry)).toBe(true)
    const restored = deserializeTabs(serializeTabs([closed], closed.id), () => true)
    const stack = remapClosedIds(stored as ClosedEntry[], restored.ids)
    const out = reopenPane(restored.tabs, stack[0] as Extract<ClosedEntry, { kind: 'pane' }>)
    // Back in the same tab, beside the note, not as a tab of its own.
    expect(out.tabs.length).toBe(1)
    expect(leaves(out.tabs[0].root).map(l => l.content)).toEqual(['a.md', '::chat:c1'])
    expect((out.tabs[0].root as Split).ratio).toBeCloseTo(0.7)
})

test('isClosedEntry rejects malformed stored entries', () => {
    expect(isClosedEntry(null)).toBe(false)
    expect(isClosedEntry({ kind: 'tab', index: 0 })).toBe(false)
    expect(isClosedEntry({ kind: 'tab', index: 0, tab: { id: 't', focusId: 'x', root: { kind: 'leaf', id: 'x' } } })).toBe(false)
    expect(isClosedEntry({ kind: 'pane', tabId: 't', leaf: { kind: 'leaf', id: 'l', content: 'a' }, place: { siblingId: 's', dir: 'row', ratio: 0.5, side: 'c' } })).toBe(false)
    expect(isClosedEntry({ kind: 'tab', index: 1, tab: makeTab('a.md') })).toBe(true)
})

test('a closed pane stored under a page id that has since changed comes back under the new one', () => {
    const { tab, chat } = noteAndChat()
    const { after, entry } = closePaneEntry(tab, chat.id)
    const pane = entry as Extract<ClosedEntry, { kind: 'pane' }>
    const out = reopenPane([after], { ...pane, leaf: { ...pane.leaf, content: '::daemon' } })
    expect(leaves(out.tabs[0].root).map(l => l.content)).toEqual(['a.md', '::inbox'])
    expect(out.content).toBe('::inbox')
    // Its tab is gone: the pane comes back as a tab of its own, under the same id.
    expect(reopenPane([], { ...pane, leaf: { ...pane.leaf, content: '::daemon' } }).content).toBe('::inbox')
})
