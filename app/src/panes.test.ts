// app/src/panes.test.ts
import { test, expect } from 'bun:test'
import {
    makeTab,
    makeLeaf,
    splitLeaf,
    closeLeaf,
    leaves,
    fillLeaf,
    type Split,
    type Leaf,
    type PaneNode,
} from './panes'

test('makeTab produces a single-leaf tree focused on that leaf', () => {
    const tab = makeTab('a.md')
    expect(tab.root.kind).toBe('leaf')
    expect((tab.root as Leaf).content).toBe('a.md')
    expect(tab.focusId).toBe(tab.root.id)
})

test('splitLeaf replaces the leaf with a split whose two children share the content', () => {
    const root = makeLeaf('a.md')
    const { root: next, newLeafId } = splitLeaf(root, root.id, 'row')
    expect(next.kind).toBe('split')
    const s = next as Split
    expect(s.dir).toBe('row')
    expect(s.ratio).toBe(0.5)
    expect((s.a as Leaf).content).toBe('a.md')
    expect((s.b as Leaf).content).toBe('a.md')
    expect(s.b.id).toBe(newLeafId)
    expect(s.a.id).not.toBe(s.b.id)
})

test('splitLeaf only touches the targeted leaf in a nested tree', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row') // a | a'
    const target = (r1 as Split).b.id
    const { root: r2 } = splitLeaf(r1, target, 'col')
    const s = r2 as Split
    expect(s.a.kind).toBe('leaf') // left side untouched
    expect(s.b.kind).toBe('split') // right side became a col split
    expect((s.b as Split).dir).toBe('col')
})

test('closeLeaf collapses the parent split into the surviving sibling', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row') // a | a'
    const s = r1 as Split
    const next = closeLeaf(r1, s.b.id)
    expect(next).not.toBeNull()
    expect(next!.kind).toBe('leaf')
    expect((next as Leaf).id).toBe(s.a.id)
})

test('closeLeaf on the last remaining leaf returns null', () => {
    const root = makeLeaf('a.md')
    expect(closeLeaf(root, root.id)).toBeNull()
})

test('leaves lists every leaf left-to-right', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const ids = leaves(r1).map(l => l.id)
    expect(ids.length).toBe(2)
    expect(ids).toContain((r1 as Split).a.id)
    expect(ids).toContain((r1 as Split).b.id)
})

import { equalize, setContent, findLeafByContent, leafCount } from './panes'

test('leafCount counts leaves in a tree', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const { root: r2 } = splitLeaf(r1, (r1 as Split).b.id, 'col')
    expect(leafCount(r2)).toBe(3)
})

test('equalize weights ratios by leaf count so all leaves get equal area', () => {
    // a | (b / c): left subtree has 1 leaf, right subtree has 2 leaves.
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const { root: r2 } = splitLeaf(r1, (r1 as Split).b.id, 'col')
    const eq = equalize(r2) as Split
    // top split should give 1/3 to the single leaf, 2/3 to the pair
    expect(eq.ratio).toBeCloseTo(1 / 3, 5)
    // the nested col split should be an even 1/2
    expect((eq.b as Split).ratio).toBeCloseTo(0.5, 5)
})

test('equalize on a single leaf returns it unchanged', () => {
    const root = makeLeaf('a.md')
    expect(equalize(root)).toBe(root)
})

// Regression: equal AREAS must not depend on split ORDER. The user reported
// "split horizontal->vertical equalizes but split vertical->horizontal doesn't".
// computeRects(equalize(x)) should give every leaf the same w*h regardless of nesting.
function areas(root: PaneNode): number[] {
    const rects = computeRects(root)
    return leaves(root).map(l => {
        const r = rects.get(l.id)!
        return r.w * r.h
    })
}

test('equalize gives equal areas: row first, then col on the right child', () => {
    // a | (b / c) — outer row, inner col on the right.
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const { root: r2 } = splitLeaf(r1, (r1 as Split).b.id, 'col')
    const eq = equalize(r2)
    const out = areas(eq)
    expect(out.length).toBe(3)
    for (const a of out) expect(a).toBeCloseTo(1 / 3, 5)
})

test('equalize gives equal areas: col first, then row on the bottom child', () => {
    // a / (b | c) — outer col, inner row on the bottom. Mirror of the case above.
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'col')
    const { root: r2 } = splitLeaf(r1, (r1 as Split).b.id, 'row')
    const eq = equalize(r2)
    const out = areas(eq)
    expect(out.length).toBe(3)
    for (const a of out) expect(a).toBeCloseTo(1 / 3, 5)
})

test('equalize equal areas are independent of split order (row->col == col->row)', () => {
    // Build both nesting orders and assert each leaf ends up with exactly 1/3 area,
    // proving area-equality does not depend on whether the row or the col was first.
    const rowFirstBase = makeLeaf('a.md')
    const { root: rf1 } = splitLeaf(rowFirstBase, rowFirstBase.id, 'row')
    const { root: rf2 } = splitLeaf(rf1, (rf1 as Split).b.id, 'col')

    const colFirstBase = makeLeaf('a.md')
    const { root: cf1 } = splitLeaf(colFirstBase, colFirstBase.id, 'col')
    const { root: cf2 } = splitLeaf(cf1, (cf1 as Split).b.id, 'row')

    const rowFirst = areas(equalize(rf2)).sort()
    const colFirst = areas(equalize(cf2)).sort()
    expect(rowFirst.length).toBe(3)
    expect(colFirst.length).toBe(3)
    for (let i = 0; i < 3; i++) {
        expect(rowFirst[i]).toBeCloseTo(1 / 3, 5)
        expect(colFirst[i]).toBeCloseTo(1 / 3, 5)
        expect(rowFirst[i]).toBeCloseTo(colFirst[i], 5)
    }
})

test('equalize is idempotent: equalize(equalize(x)) keeps equal areas', () => {
    // Lopsided 4-leaf tree: a | (b / (c | d)).
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const { root: r2 } = splitLeaf(r1, (r1 as Split).b.id, 'col')
    const { root: r3 } = splitLeaf(r2, ((r2 as Split).b as Split).b.id, 'row')
    const once = equalize(r3)
    const twice = equalize(once)
    const a1 = areas(once)
    const a2 = areas(twice)
    expect(a1.length).toBe(4)
    expect(a2.length).toBe(4)
    for (const a of a1) expect(a).toBeCloseTo(1 / 4, 5)
    for (const a of a2) expect(a).toBeCloseTo(1 / 4, 5)
})

test('setContent retargets exactly one leaf', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const targetId = (r1 as Split).b.id
    const next = setContent(r1, targetId, 'b.md') as Split
    expect((next.a as Leaf).content).toBe('a.md')
    expect((next.b as Leaf).content).toBe('b.md')
})

test('findLeafByContent returns the first leaf with matching content', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const found = findLeafByContent(r1, 'a.md')
    expect(found).not.toBeNull()
    expect(found!.content).toBe('a.md')
    expect(findLeafByContent(r1, 'missing.md')).toBeNull()
})

import { movePane } from './panes'

test('movePane reorders two side-by-side panes when dropped on the far edge', () => {
    // row(a | b); drag a onto b's RIGHT edge -> b ends up left, a right.
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const s = r1 as Split
    const r2 = setContent(r1, s.b.id, 'b.md') // a | b
    const aId = (r2 as Split).a.id
    const bId = (r2 as Split).b.id
    const res = movePane(r2, aId, bId, 'right')!
    expect(res).not.toBeNull()
    const out = res.root as Split
    expect(out.kind).toBe('split')
    expect((out.a as Leaf).content).toBe('b.md') // b moved to the left
    expect((out.b as Leaf).content).toBe('a.md') // a dropped on the right
    expect(res.focusId).toBe(out.b.id) // moved pane is focused
})

test('movePane changes split direction when dropped on a perpendicular edge', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const s = r1 as Split
    const r2 = setContent(r1, s.b.id, 'b.md') // a | b
    // drop a onto b's BOTTOM edge -> a stacked under b (col split).
    const out = movePane(r2, (r2 as Split).a.id, (r2 as Split).b.id, 'down')!
        .root as Split
    expect(out.dir).toBe('col')
    expect((out.a as Leaf).content).toBe('b.md')
    expect((out.b as Leaf).content).toBe('a.md')
})

test('movePane is a no-op onto itself or for the only pane', () => {
    const root = makeLeaf('a.md')
    expect(movePane(root, root.id, root.id, 'right')).toBeNull() // onto itself
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const s = r1 as Split
    expect(movePane(r1, s.a.id, s.a.id, 'left')).toBeNull() // onto itself
})

import { computeRects, focusNeighbor } from './panes'

test('computeRects splits normalized space by ratio and direction', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row') // ratio 0.5, side-by-side
    const s = r1 as Split
    const rects = computeRects(r1)
    const a = rects.get(s.a.id)!
    const b = rects.get(s.b.id)!
    expect(a.x).toBeCloseTo(0, 5)
    expect(a.w).toBeCloseTo(0.5, 5)
    expect(b.x).toBeCloseTo(0.5, 5)
    expect(b.w).toBeCloseTo(0.5, 5)
    expect(a.h).toBeCloseTo(1, 5)
})

test('focusNeighbor finds the pane to the right', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row') // a | b
    const s = r1 as Split
    expect(focusNeighbor(r1, s.a.id, 'right')).toBe(s.b.id)
    expect(focusNeighbor(r1, s.b.id, 'left')).toBe(s.a.id)
    expect(focusNeighbor(r1, s.a.id, 'up')).toBeNull() // nothing above
})

test('focusNeighbor picks the straight-across pane in a 2x2 grid', () => {
    // Build row( col(A,B), col(C,D) ): A top-left, B bottom-left, C top-right, D bottom-right.
    const root = makeLeaf('A')
    const { root: r1 } = splitLeaf(root, root.id, 'row') // A | A'(right)
    const r2 = setContent(r1, (r1 as Split).b.id, 'C') // right side becomes C
    const left = splitLeaf(r2, (r2 as Split).a.id, 'col') // left: A / B
    const rightCol = splitLeaf(
        left.root,
        ((left.root as Split).b as Leaf).id,
        'col',
    ) // right: C / D
    const tree = rightCol.root as Split
    const leftSplit = tree.a as Split
    const rightSplit = tree.b as Split
    const A = leftSplit.a.id
    const C = rightSplit.a.id // top-right, straight across from A
    const D = rightSplit.b.id // bottom-right, diagonal
    // From A pressing right must land on C (same row band), not the diagonal D.
    expect(focusNeighbor(tree, A, 'right')).toBe(C)
    expect(focusNeighbor(tree, A, 'right')).not.toBe(D)
    // And down from A is its column sibling B.
    expect(focusNeighbor(tree, A, 'down')).toBe(leftSplit.b.id)
})

import { pruneMissing, serializeTabs, deserializeTabs } from './panes'

test('pruneMissing drops leaves that no longer exist and collapses splits', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row') // a | a'
    // rename one side so contents differ
    const s = r1 as Split
    const r2 = setContent(r1, s.b.id, 'gone.md')
    const pruned = pruneMissing(r2, c => c === 'a.md')
    expect(pruned).not.toBeNull()
    expect(pruned!.kind).toBe('leaf')
    expect((pruned as Leaf).content).toBe('a.md')
})

test('pruneMissing returns null when nothing survives', () => {
    const root = makeLeaf('gone.md')
    expect(pruneMissing(root, () => false)).toBeNull()
})

test('pruneMissing collapses nested splits when an interior leaf is dropped', () => {
    // a | (b / c) — drop b, expect a | c (the inner col split collapses to c).
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const { root: r2 } = splitLeaf(r1, (r1 as Split).b.id, 'col') // right = (a' / a'')
    const inner = (r2 as Split).b as Split
    const r3 = setContent(r2, inner.a.id, 'b.md') // b on top-right
    const r4 = setContent(r3, inner.b.id, 'c.md') // c on bottom-right
    const pruned = pruneMissing(r4, x => x !== 'b.md') as Split
    expect(pruned.kind).toBe('split')
    expect((pruned.a as Leaf).content).toBe('a.md')
    expect((pruned.b as Leaf).kind).toBe('leaf') // inner split collapsed to a single leaf
    expect((pruned.b as Leaf).content).toBe('c.md')
})

test('serialize/deserialize round-trips tab content and active tab', () => {
    const tab = makeTab('a.md')
    const json = serializeTabs([tab], tab.id)
    const { tabs, activeTabId } = deserializeTabs(json, c => c === 'a.md')
    expect(tabs.length).toBe(1)
    expect((tabs[0].root as Leaf).content).toBe('a.md')
    // Nodes are re-ided on load (see heal test), so the active tab is identified by the
    // restored tab's id, not the original.
    expect(activeTabId).toBe(tabs[0].id)
})

test('deserialize tolerates malformed JSON', () => {
    const { tabs, activeTabId } = deserializeTabs('not json{', () => true)
    expect(tabs).toEqual([])
    expect(activeTabId).toBeNull()
})

test('deserialize drops a tab whose entire tree is missing and resets focus', () => {
    const tab = makeTab('gone.md')
    const json = serializeTabs([tab], tab.id)
    const { tabs } = deserializeTabs(json, () => false)
    expect(tabs).toEqual([])
})

test("reopen round-trip preserves a chat tab's ::chat: content id (BUG #66 resume anchor)", () => {
    // Cmd+Shift+T revives a closed tab via serialize→deserialize. The chat's ::chat:<uuid> content id
    // is what ChatView.props.chatId keys recallChatSession() on to RESUME the conversation, so it MUST
    // survive the round-trip byte-for-byte — a re-id or migration of it would silently reopen a blank
    // chat instead of the prior conversation. Guards the row-66 regression.
    const chatContent = '::chat:11111111-2222-3333-4444-555555555555'
    const tab = makeTab(chatContent)
    const { tabs } = deserializeTabs(serializeTabs([tab], tab.id), () => true)
    expect(tabs.length).toBe(1)
    expect((tabs[0].root as Leaf).content).toBe(chatContent)
})

test('reopen round-trip preserves a user-set tab name (FEATURE #75 chat rename persistence)', () => {
    const tab = { ...makeTab('::chat:abc'), name: 'My Secret Chat' }
    const { tabs } = deserializeTabs(serializeTabs([tab], tab.id), () => true)
    expect(tabs[0].name).toBe('My Secret Chat')
    expect((tabs[0].root as Leaf).content).toBe('::chat:abc')
})

test('deserialize re-ids nodes so a layout with duplicate ids is healed', () => {
    // Simulates the counter-reset-across-reload bug: a persisted tree whose nodes share
    // ids. Without re-iding, splitLeaf/closeLeaf (which match by id) would hit every node
    // with that id — e.g. splitting one pane splits its twin too.
    const corrupt = JSON.stringify({
        tabs: [
            {
                id: 'dup',
                focusId: 'dup',
                root: {
                    kind: 'split',
                    id: 'dup',
                    dir: 'row',
                    ratio: 0.5,
                    a: { kind: 'leaf', id: 'dup', content: 'a.md' },
                    b: { kind: 'leaf', id: 'dup', content: 'b.md' },
                },
            },
        ],
        activeTabId: 'dup',
    })
    const { tabs, activeTabId } = deserializeTabs(corrupt, () => true)
    expect(tabs.length).toBe(1)
    const ids: string[] = []
    const walk = (n: any) => {
        ids.push(n.id)
        if (n.kind === 'split') {
            walk(n.a)
            walk(n.b)
        }
    }
    walk(tabs[0].root)
    expect(new Set(ids).size).toBe(ids.length) // every node id unique after heal
    expect(tabs[0].id).not.toBe(tabs[0].root.id) // tab id distinct from node ids
    // focusId resolves to a real leaf, and activeTabId to a real tab.
    expect(leaves(tabs[0].root).some(l => l.id === tabs[0].focusId)).toBe(true)
    expect(activeTabId).toBe(tabs[0].id)
})

import { migrateLegacyContent, LEGACY_CONTENT_IDS } from './panes'

// #8 (unified search): the ::search tab was removed — search IS the Cmd+O switcher now. A layout
// persisted by an older build may still hold a ::search leaf; restore must migrate it to a graph
// home tab rather than crash or route it to a removed view.
test('deserialize migrates a persisted ::search tab to ::graph (the Search tab is gone)', () => {
    const tab = makeTab('::search')
    const json = serializeTabs([tab], tab.id)
    const { tabs, activeTabId } = deserializeTabs(json, () => true)
    expect(tabs.length).toBe(1)
    expect((tabs[0].root as Leaf).content).toBe('::graph')
    expect(activeTabId).toBe(tabs[0].id)
})

test('deserialize migrates a ::search leaf inside a split, leaving its sibling untouched', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const r2 = setContent(r1, (r1 as Split).b.id, '::search')
    const tab = { ...makeTab('x'), root: r2, focusId: (r2 as Split).a.id }
    const { tabs } = deserializeTabs(serializeTabs([tab], tab.id), () => true)
    const restored = tabs[0].root as Split
    expect((restored.a as Leaf).content).toBe('a.md')
    expect((restored.b as Leaf).content).toBe('::graph')
})

test('a persisted daemon list tab restores as itself', () => {
    for (const id of ['::inbox', '::crons', '::services', '::daemon-log']) {
        const tab = makeTab(id)
        const { tabs } = deserializeTabs(serializeTabs([tab], tab.id), () => true)
        expect((tabs[0].root as Leaf).content).toBe(id)
    }
})

test('no retired page id restores as a chat or a terminal, which would start one at launch', () => {
    const tab = makeTab('::daemon')
    const { tabs } = deserializeTabs(serializeTabs([tab], tab.id), () => true)
    expect((tabs[0].root as Leaf).content).toBe('::inbox')
    for (const to of Object.values(LEGACY_CONTENT_IDS)) expect(to).not.toMatch(/^::(chat|term):/)
})

test('migrateLegacyContent returns the SAME node when nothing needs rewriting', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    expect(migrateLegacyContent(r1)).toBe(r1) // identity — no churn on modern layouts
    expect(Object.keys(LEGACY_CONTENT_IDS)).toContain('::search')
})

import { legacyContentId } from './panes'

// App control's open-tab routes its content id through the same map, so an old script's
// `bismuth app open ::search` lands on the graph instead of the unknown-sentinel pane.
test('legacyContentId maps retired sentinels and passes everything else through', () => {
    expect(legacyContentId('::inbox')).toBe('::inbox')
    expect(legacyContentId('::search')).toBe('::graph')
    expect(legacyContentId('::daemon')).toBe('::inbox')
    expect(legacyContentId('notes/a.md')).toBe('notes/a.md')
    // An own-key lookup: a prototype member name is content, not a mapping.
    expect(legacyContentId('constructor')).toBe('constructor')
    expect(legacyContentId('toString')).toBe('toString')
})

import { setRatio } from './panes'

test('setRatio updates only the targeted split', () => {
    const root = makeLeaf('a.md')
    const { root: r1 } = splitLeaf(root, root.id, 'row')
    const s = r1 as Split
    const next = setRatio(r1, s.id, 0.3) as Split
    expect(next.ratio).toBeCloseTo(0.3, 5)
})

test('splitLeaf with newContent puts that content in the new leaf, original in the kept side', () => {
    const root = makeLeaf('a.md')
    const { root: next, newLeafId } = splitLeaf(root, root.id, 'row', '::empty')
    const s = next as Split
    expect((s.a as Leaf).content).toBe('a.md')
    expect((s.b as Leaf).content).toBe('::empty')
    expect(s.b.id).toBe(newLeafId)
})

test('splitLeaf without newContent still duplicates (backwards compat)', () => {
    const root = makeLeaf('a.md')
    const { root: next } = splitLeaf(root, root.id, 'row')
    const s = next as Split
    expect((s.a as Leaf).content).toBe('a.md')
    expect((s.b as Leaf).content).toBe('a.md')
})

// --- Pinned tabs ---
import {
    sortPinned,
    setTabPinned,
    reorderTabs,
    type Tab,
} from './panes'

// Build a list of single-leaf tabs by content, marking the given contents as pinned.
function tabsFrom(contents: string[], pinned: string[] = []): Tab[] {
    const set = new Set(pinned)
    return contents.map(c => {
        const t = makeTab(c)
        return set.has(c) ? { ...t, pinned: true } : t
    })
}
const contentsOf = (tabs: Tab[]): string[] =>
    tabs.map(t => (t.root as Leaf).content)

test("sortPinned moves pinned tabs before unpinned, preserving each group's order", () => {
    const tabs = tabsFrom(['a', 'b', 'c', 'd'], ['b', 'd'])
    const sorted = sortPinned(tabs)
    // pinned b,d (in original relative order) then unpinned a,c (in original relative order)
    expect(contentsOf(sorted)).toEqual(['b', 'd', 'a', 'c'])
})

test('sortPinned returns the SAME array when already partitioned (no signal churn)', () => {
    const already = tabsFrom(['p', 'q', 'x', 'y'], ['p', 'q'])
    expect(sortPinned(already)).toBe(already)
    // All-unpinned and all-pinned are trivially partitioned too.
    const none = tabsFrom(['x', 'y'])
    expect(sortPinned(none)).toBe(none)
    const all = tabsFrom(['p', 'q'], ['p', 'q'])
    expect(sortPinned(all)).toBe(all)
})

test('setTabPinned pins a tab and floats it to the end of the pinned block', () => {
    const tabs = tabsFrom(['a', 'b', 'c']) // none pinned
    const next = setTabPinned(tabs, tabs[2].id, true) // pin "c"
    expect(contentsOf(next)).toEqual(['c', 'a', 'b'])
    expect(next.find(t => (t.root as Leaf).content === 'c')!.pinned).toBe(true)
})

test('setTabPinned unpinning re-sorts the tab behind the remaining pinned block', () => {
    const tabs = tabsFrom(['a', 'b', 'c'], ['a', 'b']) // [a*, b*, c]
    const next = setTabPinned(tabs, tabs[0].id, false) // unpin "a"
    // a is now unpinned → after pinned b; original unpinned order (c) preserved
    expect(contentsOf(next)).toEqual(['b', 'a', 'c'])
    expect(
        next.find(t => (t.root as Leaf).content === 'a')!.pinned,
    ).toBeUndefined()
})

test('setTabPinned on an unknown id returns the same array', () => {
    const tabs = tabsFrom(['a', 'b'])
    expect(setTabPinned(tabs, 'nope', true)).toBe(tabs)
})

test('reorderTabs cannot drag an unpinned tab in front of a pinned one', () => {
    const tabs = tabsFrom(['p', 'a', 'b'], ['p']) // [p*, a, b]
    // Try to drop "b" at index 0 (before the pinned p); the partition clamps it back.
    const next = reorderTabs(tabs, tabs[2].id, 0)
    expect(contentsOf(next)).toEqual(['p', 'b', 'a']) // p stays first; b reordered among unpinned
    expect(next[0].pinned).toBe(true)
})

test('reorderTabs still reorders freely within the unpinned group', () => {
    const tabs = tabsFrom(['p', 'a', 'b', 'c'], ['p']) // [p*, a, b, c]
    const next = reorderTabs(tabs, tabs[1].id, 4) // move "a" to the end
    expect(contentsOf(next)).toEqual(['p', 'b', 'c', 'a'])
})

test('serialize/deserialize round-trips the pinned flag', () => {
    const tabs = tabsFrom(['a', 'b'], ['b'])
    const json = serializeTabs(tabs, tabs[0].id)
    const { tabs: out } = deserializeTabs(json, () => true)
    // pinned "b" leads after the round-trip; its flag survives.
    expect(contentsOf(out)).toEqual(['b', 'a'])
    expect(out.find(t => (t.root as Leaf).content === 'b')!.pinned).toBe(true)
    expect(
        out.find(t => (t.root as Leaf).content === 'a')!.pinned,
    ).toBeUndefined()
})

test('deserialize normalizes a stored order where a pinned tab trails an unpinned one', () => {
    // Persisted (hand-built) with the pinned tab AFTER an unpinned one — deserialize sorts it front.
    const json = JSON.stringify({
        tabs: [
            {
                id: 'u',
                focusId: 'u',
                root: { kind: 'leaf', id: 'u', content: 'a' },
            },
            {
                id: 'p',
                focusId: 'p',
                pinned: true,
                root: { kind: 'leaf', id: 'p', content: 'b' },
            },
        ],
        activeTabId: 'u',
    })
    const { tabs: out } = deserializeTabs(json, () => true)
    expect(contentsOf(out)).toEqual(['b', 'a']) // pinned "b" pulled to the front
    expect(out[0].pinned).toBe(true)
})

// --- Restore after a quit or restart (App.tsx startup): every tab comes back ---

test('restore: every tab comes back, pinned and unpinned, with the active tab and splits', () => {
    const tabs = tabsFrom(['a', 'b', 'c'], ['b']) // b pinned
    const leaf = tabs[2].root
    const { root: split } = splitLeaf(leaf, leaf.id, 'row', 'd')
    tabs[2] = { ...tabs[2], root: split }
    const layout = deserializeTabs(serializeTabs(tabs, tabs[2].id, 1000), () => true)
    expect(layout.tabs.map(t => leaves(t.root).map(l => l.content))).toEqual([
        ['b'],
        ['a'],
        ['c', 'd'],
    ])
    expect(layout.activeTabId).toBe(layout.tabs[2].id)
    expect(layout.savedAt).toBe(1000)
    // Old ids map to the fresh ones, so state keyed by them can follow the layout.
    expect(layout.ids.get(tabs[2].id)).toBe(layout.tabs[2].id)
    expect(layout.ids.get(split.id)).toBe(layout.tabs[2].root.id)
})

test('restore: a layout saved without savedAt reads back with none', () => {
    const tabs = tabsFrom(['a'])
    expect(deserializeTabs(serializeTabs(tabs, null), () => true).savedAt).toBe(
        undefined,
    )
})

// --- splitBeside (`bismuth app split`) ---
import { splitBeside } from './panes'

test('splitBeside: right puts the new pane second, side by side, at its size', () => {
    const root = makeLeaf('a')
    const out = splitBeside(root, root.id, 'b', 'right', 0.3)!
    const s = out.root as Split
    expect(s.dir).toBe('row')
    expect((s.a as Leaf).content).toBe('a')
    expect((s.b as Leaf).content).toBe('b')
    expect(s.b.id).toBe(out.newLeafId)
    expect(s.ratio).toBeCloseTo(0.7)
})

test('splitBeside: up puts the new pane first, stacked, and its share is the ratio', () => {
    const root = makeLeaf('a')
    const out = splitBeside(root, root.id, 'b', 'up', 0.25)!
    const s = out.root as Split
    expect(s.dir).toBe('col')
    expect((s.a as Leaf).content).toBe('b')
    expect(s.ratio).toBeCloseTo(0.25)
})

test('splitBeside: splits a nested pane and keeps the size inside the divider bounds', () => {
    const root = makeLeaf('a')
    const { root: two, newLeafId } = splitLeaf(root, root.id, 'row', 'b')
    const out = splitBeside(two, newLeafId, 'c', 'down', 0.99)!
    const inner = (out.root as Split).b as Split
    expect(inner.dir).toBe('col')
    expect((inner.b as Leaf).content).toBe('c')
    expect(inner.ratio).toBeCloseTo(0.08)
})

test('splitBeside: null for a pane not in the tree', () => {
    expect(splitBeside(makeLeaf('a'), 'nope', 'b', 'left')).toBeNull()
})

// --- #56: opening a note always opens a new tab (never replaces the active one) ---
import { decideOpen } from './panes'

test("decideOpen: no-op when the active tab's focused pane already shows the content", () => {
    const [active] = tabsFrom(['a'])
    expect(decideOpen([active], active, 'a')).toEqual({ kind: 'noop' })
})

test('decideOpen: new tab when there is no active tab at all', () => {
    const [other] = tabsFrom(['a'])
    expect(decideOpen([other], null, 'b')).toEqual({ kind: 'new' })
})

test("decideOpen: new tab when the content isn't open anywhere, even on a pinned active tab", () => {
    const [pinned] = tabsFrom(['a'], ['a'])
    expect(decideOpen([pinned], pinned, 'b')).toEqual({ kind: 'new' })
})

test('decideOpen: focuses the existing tab when the content is already open elsewhere', () => {
    const [a, b] = tabsFrom(['a', 'b'])
    // Active tab is "a", but "b" is already open in another tab — focus it, don't duplicate.
    const decision = decideOpen([a, b], a, 'b')
    expect(decision).toEqual({
        kind: 'focus',
        tabId: b.id,
        leafId: (b.root as Leaf).id,
    })
})

test('decideOpen: focuses another pane of the ACTIVE tab when it already shows the content', () => {
    const root = makeLeaf('a.md')
    const { root: split, newLeafId } = splitLeaf(root, root.id, 'row', 'b.md') // a.md | b.md
    const active: Tab = { id: 't1', root: split, focusId: root.id } // focused on the a.md pane
    const decision = decideOpen([active], active, 'b.md')
    expect(decision).toEqual({ kind: 'focus', tabId: 't1', leafId: newLeafId })
})

test('decideOpen: new tab (not in-place) when a normal, unpinned active tab shows something else', () => {
    const [normal] = tabsFrom(['a'])
    expect(decideOpen([normal], normal, 'b')).toEqual({ kind: 'new' })
})

// --- a "New tab" (one unpinned pane showing the graph) gives way to what is opened from it ---
import { isNewTab, findNewTab } from './panes'

test('findNewTab: finds the one New tab, or nothing when every tab holds something', () => {
    const [note, home] = tabsFrom(['a.md', GRAPH_TAB])
    expect(findNewTab([note, home])).toBe(home)
    expect(findNewTab([note])).toBeUndefined()
})

test('decideOpen: opening anything from a New tab replaces it in place', () => {
    const [home] = tabsFrom([GRAPH_TAB])
    for (const c of ['b.md', SETTINGS_FILE, TERMINAL_PREFIX + 'x', CHAT_PREFIX + 'x', INBOX_TAB])
        expect(decideOpen([home], home, c)).toEqual({
            kind: 'replace',
            tabId: home.id,
            leafId: (home.root as Leaf).id,
        })
})

test('decideOpen: content already open elsewhere is focused, not loaded into the New tab', () => {
    const [home, b] = tabsFrom([GRAPH_TAB, 'b.md'])
    expect(decideOpen([home, b], home, 'b.md')).toEqual({
        kind: 'focus',
        tabId: b.id,
        leafId: (b.root as Leaf).id,
    })
})

test('isNewTab: only an unpinned single graph pane counts', () => {
    const [home, note] = tabsFrom([GRAPH_TAB, 'a.md'])
    const [pinned] = tabsFrom([GRAPH_TAB], [GRAPH_TAB])
    const root = makeLeaf(GRAPH_TAB)
    const { root: split } = splitLeaf(root, root.id, 'row', 'a.md')
    const splitTab: Tab = { id: 's', root: split, focusId: root.id }
    expect(isNewTab(home)).toBe(true)
    expect(isNewTab(note)).toBe(false)
    expect(isNewTab(pinned)).toBe(false)
    expect(isNewTab(splitTab)).toBe(false)
    expect(decideOpen([pinned], pinned, 'b.md')).toEqual({ kind: 'new' })
    expect(decideOpen([splitTab], splitTab, 'b.md')).toEqual({ kind: 'new' })
})

// --- hasRestorableContent (Reopen closed tab: is a closed window worth bringing back) ---
import {
    hasRestorableContent,
    tabNotePath,
    tabBarLabel,
    tabBarIcon,
} from './panes'
import { GRAPH_TAB, TERMINAL_PREFIX, CHAT_PREFIX } from './tabIds'

test('hasRestorableContent: false for a single graph-home tab (nothing worth stashing)', () => {
    expect(hasRestorableContent([makeTab(GRAPH_TAB)])).toBe(false)
})

test('hasRestorableContent: false for an empty tab list', () => {
    expect(hasRestorableContent([])).toBe(false)
})

test('hasRestorableContent: true for a single tab showing a real note', () => {
    expect(hasRestorableContent([makeTab('a.md')])).toBe(true)
})

test('hasRestorableContent: false for graph tabs and empty panes only', () => {
    const root = makeLeaf(GRAPH_TAB)
    const { root: split } = splitLeaf(root, root.id, 'row', EMPTY_PANE)
    expect(
        hasRestorableContent([
            makeTab(GRAPH_TAB),
            { id: 't1', root: split, focusId: root.id },
        ]),
    ).toBe(false)
})

test('hasRestorableContent: true when a split tab has a non-graph pane alongside the graph', () => {
    const root = makeLeaf(GRAPH_TAB)
    const { root: split } = splitLeaf(root, root.id, 'row', 'a.md')
    expect(
        hasRestorableContent([{ id: 't1', root: split, focusId: root.id }]),
    ).toBe(true)
})

// --- tabNotePath (drag source: which tabs carry a linkable note/image/PDF path) ---

test('tabNotePath: a plain markdown-note tab returns its path', () => {
    expect(tabNotePath(makeTab('folder/Note.md'))).toBe('folder/Note.md')
})

test('tabNotePath: undefined for a sentinel tab (graph/terminal/chat)', () => {
    expect(tabNotePath(makeTab(GRAPH_TAB))).toBeUndefined()
    expect(tabNotePath(makeTab(TERMINAL_PREFIX + 'x'))).toBeUndefined()
})

test('tabNotePath: an image or PDF tab returns its path (it embeds when dropped on a note)', () => {
    expect(tabNotePath(makeTab('assets/pic.png'))).toBe('assets/pic.png')
    expect(tabNotePath(makeTab('papers/x.pdf'))).toBe('papers/x.pdf')
})

test('tabNotePath: undefined for an unlinkable file (sheet/draw/.settings)', () => {
    expect(tabNotePath(makeTab('Sheet1.sheet'))).toBeUndefined()
    expect(tabNotePath(makeTab('.settings'))).toBeUndefined()
})

test('tabNotePath: undefined for a multi-pane ("omnitab") tab', () => {
    const root = makeLeaf('a.md')
    const { root: split, newLeafId } = splitLeaf(root, root.id, 'row', 'b.md')
    expect(
        tabNotePath({ id: 't1', root: split, focusId: newLeafId }),
    ).toBeUndefined()
})

// --- tabBarLabel / tabBarIcon (the tab-rail row's text + glyph) ---

test('tabBarLabel: a user-set name always wins over the content-derived label', () => {
    const t = { ...makeTab('a.md'), name: 'My Tab' }
    expect(tabBarLabel(t, new Map())).toBe('My Tab')
})

test('tabBarLabel: a multi-pane tab shows a pane count, not a joined name', () => {
    const root = makeLeaf('a.md')
    const { root: split, newLeafId } = splitLeaf(root, root.id, 'row', 'b.md')
    const t = { id: 't1', root: split, focusId: newLeafId }
    expect(tabBarLabel(t, new Map())).toBe('2 panes')
})

test('tabBarLabel: a terminal tab reads its 1-based index from the caller-supplied map', () => {
    const content = TERMINAL_PREFIX + 'abc'
    const t = makeTab(content)
    expect(tabBarLabel(t, new Map([[content, 3]]))).toBe('Terminal 3')
    // Falls back to "?" when the index map doesn't know this terminal yet.
    expect(tabBarLabel(t, new Map())).toBe('Terminal ?')
})

test('tabBarLabel: a plain note tab shows its bare name', () => {
    expect(tabBarLabel(makeTab('folder/My Note.md'), new Map())).toBe('My Note')
})

test('tabBarIcon: a multi-pane tab always gets the split-pane glyph', () => {
    const root = makeLeaf('a.md')
    const { root: split, newLeafId } = splitLeaf(root, root.id, 'row', 'b.md')
    const t = { id: 't1', root: split, focusId: newLeafId }
    expect(tabBarIcon(t, new Map())).toBe('Columns2')
})

test('tabBarIcon: an app sentinel tab (graph) gets its fixed content icon, ignoring fileIcons', () => {
    expect(
        tabBarIcon(makeTab(GRAPH_TAB), new Map([[GRAPH_TAB, 'ShouldNotWin']])),
    ).toBe('Share2')
})

test('tabBarIcon: a chat tab gets the chat icon', () => {
    expect(tabBarIcon(makeTab(CHAT_PREFIX + 'x'), new Map())).toBe(
        'MessageSquare',
    )
})

test('tabBarIcon: an unnamed ("Untitled") note gets no icon even if fileIcons has an entry', () => {
    const fileIcons = new Map([['Untitled.md', 'Star']])
    expect(tabBarIcon(makeTab('Untitled.md'), fileIcons)).toBeUndefined()
    expect(tabBarIcon(makeTab('Untitled-ab12.md'), fileIcons)).toBeUndefined()
})

test("tabBarIcon: a named note uses the file tree's frontmatter icon when present", () => {
    const fileIcons = new Map([['Reading.md', 'BookOpen']])
    expect(tabBarIcon(makeTab('Reading.md'), fileIcons)).toBe('BookOpen')
})

test('tabBarIcon: a named note with no frontmatter icon falls back to a generic document glyph', () => {
    expect(tabBarIcon(makeTab('Reading.md'), new Map())).toBe('FileText')
})

// --- tool surfaces (new chat, terminal, settings, graph…) open through decideOpen too ---
import { EMPTY_PANE, SETTINGS_FILE, INBOX_TAB, FEEDBACK_TAB } from './tabIds'

test('decideOpen: every tool surface opens a new tab from a split, leaving both panes alone', () => {
    const root = makeLeaf('a.md')
    const { root: split } = splitLeaf(root, root.id, 'row', 'b.md')
    const active: Tab = { id: 't1', root: split, focusId: root.id }
    for (const c of [GRAPH_TAB, SETTINGS_FILE, TERMINAL_PREFIX + 'y', CHAT_PREFIX + 'z'])
        expect(decideOpen([active], active, c)).toEqual({ kind: 'new' })
})

test('decideOpen: a new chat from an empty split pane still opens a new tab', () => {
    const root = makeLeaf('a.md')
    const { root: split, newLeafId } = splitLeaf(root, root.id, 'row', EMPTY_PANE)
    const active: Tab = { id: 't1', root: split, focusId: newLeafId }
    expect(decideOpen([active], active, CHAT_PREFIX + 'x')).toEqual({ kind: 'new' })
})

test('decideOpen: a tool surface already in a pane of the split is focused, not duplicated', () => {
    const root = makeLeaf('a.md')
    const { root: split, newLeafId } = splitLeaf(root, root.id, 'row', GRAPH_TAB)
    const active: Tab = { id: 't1', root: split, focusId: root.id }
    expect(decideOpen([active], active, GRAPH_TAB)).toEqual({
        kind: 'focus',
        tabId: 't1',
        leafId: newLeafId,
    })
})

test('fillLeaf fills one pane of one tab, focuses it and leaves the other tabs alone', () => {
    const t1 = makeTab('a.md')
    const { root, newLeafId } = splitLeaf(t1.root, t1.root.id, 'row')
    const split = { ...t1, root }
    const t2 = makeTab('b.md')
    const next = fillLeaf([split, t2], split.id, newLeafId, '::chat:x')!
    expect(next).not.toBeNull()
    expect(leaves(next[0].root).map(l => l.content)).toEqual(['a.md', '::chat:x'])
    expect(next[0].focusId).toBe(newLeafId)
    expect(next[1]).toBe(t2)
})

test('fillLeaf returns null once the tab or the pane is gone', () => {
    const t = makeTab('a.md')
    expect(fillLeaf([t], 'gone', t.root.id, 'x.md')).toBeNull()
    expect(fillLeaf([t], t.id, 'gone', 'x.md')).toBeNull()
})

test('a chosen home page is the New tab, and the graph is then an ordinary page', () => {
    const [home, graph] = tabsFrom(['Home.md', GRAPH_TAB])
    expect(isNewTab(home, 'Home.md')).toBe(true)
    expect(isNewTab(graph, 'Home.md')).toBe(false)
    expect(findNewTab([graph, home], 'Home.md')).toBe(home)
    expect(decideOpen([home], home, 'b.md', 'Home.md')).toEqual({
        kind: 'replace',
        tabId: home.id,
        leafId: (home.root as Leaf).id,
    })
    expect(decideOpen([graph], graph, 'b.md', 'Home.md')).toEqual({ kind: 'new' })
})

test('a home page holding a live chat is never replaced by what opens from it', () => {
    const [feedback] = tabsFrom([FEEDBACK_TAB])
    expect(isNewTab(feedback, FEEDBACK_TAB)).toBe(false)
    expect(decideOpen([feedback], feedback, 'b.md', FEEDBACK_TAB)).toEqual({ kind: 'new' })
})

test('hasRestorableContent: a window of only the home page is not worth reopening', () => {
    expect(hasRestorableContent([makeTab('Home.md')], 'Home.md')).toBe(false)
    expect(hasRestorableContent([makeTab('a.md')], 'Home.md')).toBe(true)
})
