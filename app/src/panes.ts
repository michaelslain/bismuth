// app/src/panes.ts
// Pure model for per-tab pane layouts. A tab's content is a binary tree: a Leaf
// holds one content id (a note path or a ::sentinel), a Split divides space between
// two children. No DOM, no Solid — fully unit-testable.
import {
    FEEDBACK_TAB,
    EMPTY_PANE,
    GRAPH_TAB,
    TERMINAL_PREFIX,
    isSentinel,
    isUnnamedNote,
    contentLabel,
    contentIcon,
} from './tabIds'
import { isLinkablePath } from './dnd/noteRef'

export type Leaf = { kind: 'leaf'; id: string; content: string }
export type Split = {
    kind: 'split'
    id: string
    dir: 'row' | 'col' // row = side-by-side, col = stacked
    ratio: number // fraction of space given to child `a` (0..1)
    a: PaneNode
    b: PaneNode
}
export type PaneNode = Leaf | Split
// `name` is an optional user-set label that overrides the content-derived tab title
// (see contentLabel/tabBarLabel). Undefined = fall back to the automatic label.
// `pinned` marks a tab as pinned: pinned tabs always render before unpinned ones (the
// strip maintains that partition via sortPinned), show compact (icon + pin glyph, no
// close X), and survive reload. Undefined/false = a normal tab.
export type Tab = {
    id: string
    root: PaneNode
    focusId: string
    name?: string
    pinned?: boolean
}

// Stable partition so pinned tabs render before unpinned ones, preserving each group's
// existing relative order. Every strip mutation that could break the invariant (reorder,
// detach-to-tab, reopen, deserialize) funnels through here, so pins stay stuck to the
// front across reorders and reloads. Returns the SAME array when already partitioned, so
// callers don't churn the reactive signal on a no-op.
export function sortPinned(tabs: Tab[]): Tab[] {
    const pinned = tabs.filter(t => t.pinned)
    if (pinned.length === 0 || pinned.length === tabs.length) return tabs // all one group
    const rest = tabs.filter(t => !t.pinned)
    const merged = [...pinned, ...rest]
    return merged.every((t, i) => t === tabs[i]) ? tabs : merged
}

// Opening a file ALWAYS opens a new tab — it never replaces the active tab's content in place
// (#56: a wikilink/file-tree/switcher/search click used to clobber whatever tab you were on).
// The only exceptions, in priority order: the active tab's focused pane is already showing
// that exact content (nothing to do — "noop"), or the content is already open in SOME tab
// (this one or another, any pane) — then we just focus it rather than spawn a duplicate
// ("focus"). Otherwise, when the active tab is a "New tab" (isNewTab), the opened content
// takes that tab over ("replace") instead of stacking a second tab beside an untouched home,
// the way a browser's new-tab page gives way to the first page you open. Otherwise a fresh tab
// ("new"). Pure, so App's openFile decision is unit-testable without a DOM.
export type OpenDecision =
    | { kind: 'noop' }
    | { kind: 'focus'; tabId: string; leafId: string }
    | { kind: 'replace'; tabId: string; leafId: string }
    | { kind: 'new' }

// A "New tab": an unpinned tab that is a single pane showing `home`, the page a new tab opens
// (homePage.ts homeContent; the graph by default). A split, or a pinned home tab, is a layout the
// user built, so it never counts. Neither does a page holding a live chat: replacing it ends the chat.
export function isNewTab(tab: Tab, home: string = GRAPH_TAB): boolean {
    return (
        !tab.pinned &&
        tab.root.kind === 'leaf' &&
        tab.root.content === home &&
        !holdsLiveChat(home)
    )
}

/** Pages whose docked conversation ends when their last pane goes. */
export function holdsLiveChat(content: string): boolean {
    return content === FEEDBACK_TAB
}

// The one "New tab" a window holds, if any: Mod+T focuses it rather than adding a second.
export function findNewTab(tabs: Tab[], home: string = GRAPH_TAB): Tab | undefined {
    return tabs.find(t => isNewTab(t, home))
}

// Where an app-control open (`bismuth app open`) lands. `leafId` names a pane (any tab): the
// content fills that pane ("fill"). Without one, a focused EMPTY pane of the active tab is filled,
// so `app run split-right` then `app open <file>` shows the file in the split it just made.
// Otherwise it opens like any file (decideOpen). The app's own opens never fill a pane this way:
// an empty pane fills from its own buttons.
export type ControlOpenDecision =
    | OpenDecision
    | { kind: 'fill'; tabId: string; leafId: string }
    | { kind: 'error'; error: string }

export function decideControlOpen(
    tabs: Tab[],
    activeTab: Tab | null,
    content: string,
    leafId?: string,
    home: string = GRAPH_TAB,
): ControlOpenDecision {
    if (leafId) {
        const tab = tabs.find(t => leaves(t.root).some(l => l.id === leafId))
        if (!tab) return { kind: 'error', error: `no pane "${leafId}"` }
        return { kind: 'fill', tabId: tab.id, leafId }
    }
    if (activeTab) {
        const focused = leaves(activeTab.root).find(
            l => l.id === activeTab.focusId,
        )
        if (focused?.content === EMPTY_PANE)
            return { kind: 'fill', tabId: activeTab.id, leafId: focused.id }
    }
    return decideOpen(tabs, activeTab, content, home)
}

export function decideOpen(
    tabs: Tab[],
    activeTab: Tab | null,
    content: string,
    home: string = GRAPH_TAB,
): OpenDecision {
    if (activeTab) {
        const focused = leaves(activeTab.root).find(
            l => l.id === activeTab.focusId,
        )
        if (focused?.content === content) return { kind: 'noop' }
    }
    for (const t of tabs) {
        const existing = findLeafByContent(t.root, content)
        if (existing) return { kind: 'focus', tabId: t.id, leafId: existing.id }
    }
    if (activeTab && isNewTab(activeTab, home))
        return { kind: 'replace', tabId: activeTab.id, leafId: activeTab.root.id }
    return { kind: 'new' }
}

// Flip a tab's pinned flag by id, then re-normalize the partition. Unknown id → unchanged.
// Setting pinned:false stores `undefined` (keeps the optional field absent rather than
// serializing `pinned:false` noise).
export function setTabPinned(
    tabs: Tab[],
    tabId: string,
    pinned: boolean,
): Tab[] {
    let changed = false
    const next = tabs.map(t => {
        if (t.id !== tabId) return t
        changed = true
        return { ...t, pinned: pinned ? true : undefined }
    })
    return changed ? sortPinned(next) : tabs
}

// A closed window "worth reopening": some pane shows something other than the graph, the home page or
// an empty pane. A window of only those holds nothing a person would want back,
// so Reopen closed tab skips it rather than bringing back a blank layout.
export function hasRestorableContent(tabs: Tab[], home: string = GRAPH_TAB): boolean {
    return tabs.some(t =>
        leaves(t.root).some(l => ![GRAPH_TAB, EMPTY_PANE, home].includes(l.content)),
    )
}

// Globally-unique ids. A counter would reset to 0 on page reload while persisted layouts
// keep their old ids — so a fresh split could mint an id that collides with an existing
// pane, and since ops match by id they'd hit both. crypto.randomUUID never repeats.
function newId(): string {
    if (typeof crypto !== 'undefined' && crypto.randomUUID)
        return crypto.randomUUID()
    return (
        'id-' +
        Math.random().toString(36).slice(2) +
        '-' +
        Math.random().toString(36).slice(2)
    )
}

export function makeLeaf(content: string): Leaf {
    return { kind: 'leaf', id: newId(), content }
}

export function makeTab(content: string): Tab {
    const root = makeLeaf(content)
    return { id: newId(), root, focusId: root.id }
}

// Replace the target leaf with a split: original content on side `a`, and on side `b`
// either `newContent` (when provided) or a duplicate of the original. Returns the new
// root and the new leaf's id.
export function splitLeaf(
    root: PaneNode,
    leafId: string,
    dir: 'row' | 'col',
    newContent?: string,
): { root: PaneNode; newLeafId: string } {
    let newLeafId = ''
    const walk = (node: PaneNode): PaneNode => {
        if (node.kind === 'leaf') {
            if (node.id !== leafId) return node
            const dup = makeLeaf(newContent ?? node.content)
            newLeafId = dup.id
            return {
                kind: 'split',
                id: newId(),
                dir,
                ratio: 0.5,
                a: node,
                b: dup,
            }
        }
        return { ...node, a: walk(node.a), b: walk(node.b) }
    }
    return { root: walk(root), newLeafId }
}

// Remove the target leaf; its sibling takes the parent split's place. Returns the
// new root, or null when the tree becomes empty (closing the last pane).
export function closeLeaf(root: PaneNode, leafId: string): PaneNode | null {
    const walk = (node: PaneNode): PaneNode | null => {
        if (node.kind === 'leaf') return node.id === leafId ? null : node
        const a = walk(node.a)
        const b = walk(node.b)
        if (a === null) return b // collapse to surviving sibling
        if (b === null) return a
        if (a === node.a && b === node.b) return node
        return { ...node, a, b }
    }
    return walk(root)
}

// Where a leaf sits in its tab, read just before it closes, so "Reopen closed tab" can put it back:
// the split that held it (`dir`, `ratio`), which side it was on, and the id of the sibling subtree
// that takes the split's place once it closes (closeLeaf keeps that subtree's node id). Null for a
// leaf that is the whole tree (closing it closes the tab) or is not in the tree.
export type LeafPlace = {
    siblingId: string
    dir: 'row' | 'col'
    ratio: number
    side: 'a' | 'b'
}

export function leafPlace(root: PaneNode, leafId: string): LeafPlace | null {
    if (root.kind === 'leaf') return null
    for (const side of ['a', 'b'] as const) {
        const child = root[side]
        if (child.kind === 'leaf' && child.id === leafId) {
            const sibling = side === 'a' ? root.b : root.a
            return { siblingId: sibling.id, dir: root.dir, ratio: root.ratio, side }
        }
    }
    return leafPlace(root.a, leafId) ?? leafPlace(root.b, leafId)
}

// Put `leaf` back beside the node `place.siblingId`: that node becomes one side of a new split with
// the closed leaf on its old side, at its old direction and ratio. Null when the sibling node is no
// longer in the tree (the layout changed since), so the caller falls back to another spot.
export function reinsertLeaf(
    root: PaneNode,
    leaf: Leaf,
    place: LeafPlace,
): PaneNode | null {
    let found = false
    const walk = (node: PaneNode): PaneNode => {
        if (node.id === place.siblingId) {
            found = true
            return {
                kind: 'split',
                id: newId(),
                dir: place.dir,
                ratio: place.ratio,
                a: place.side === 'a' ? leaf : node,
                b: place.side === 'a' ? node : leaf,
            }
        }
        if (node.kind === 'leaf') return node
        const a = walk(node.a)
        const b = walk(node.b)
        return a === node.a && b === node.b ? node : { ...node, a, b }
    }
    const next = walk(root)
    return found ? next : null
}

// Old node id → new node id for two trees of the same shape (a tab before and after the
// id-reviving round-trip of deserializeTabs with nothing pruned). Ids map pairwise in walk order.
export function mapNodeIds(
    before: PaneNode,
    after: PaneNode,
    into = new Map<string, string>(),
): Map<string, string> {
    into.set(before.id, after.id)
    if (before.kind === 'split' && after.kind === 'split') {
        mapNodeIds(before.a, after.a, into)
        mapNodeIds(before.b, after.b, into)
    }
    return into
}

export function leaves(root: PaneNode): Leaf[] {
    return root.kind === 'leaf'
        ? [root]
        : [...leaves(root.a), ...leaves(root.b)]
}

// After a tree was pruned/rebuilt, keep the old focus if its leaf survived, else fall
// back to the first surviving leaf. The single source of truth for the focus invariant.
export function resolveFocus(root: PaneNode, preferred: string): string {
    const ls = leaves(root)
    return ls.some(l => l.id === preferred) ? preferred : ls[0].id
}

export function leafCount(node: PaneNode): number {
    return node.kind === 'leaf' ? 1 : leafCount(node.a) + leafCount(node.b)
}

// Recompute every split's ratio by leaf-count weighting so all leaves end up with
// equal area, even when nesting is uneven. Structure is unchanged.
export function equalize(root: PaneNode): PaneNode {
    if (root.kind === 'leaf') return root
    const a = equalize(root.a)
    const b = equalize(root.b)
    const ca = leafCount(a)
    const cb = leafCount(b)
    return { ...root, ratio: ca / (ca + cb), a, b }
}

// Fill one pane of one tab with `content` and focus it — what an empty pane's picked action does
// (App.tsx fillEmptyLeaf). Returns null when that tab or pane is gone (closed while the Cmd+O
// switcher was open for it), so the caller can open the content the ordinary way instead.
export function fillLeaf(
    tabs: Tab[],
    tabId: string,
    leafId: string,
    content: string,
): Tab[] | null {
    const tab = tabs.find(t => t.id === tabId)
    if (!tab || !leaves(tab.root).some(l => l.id === leafId)) return null
    return tabs.map(t =>
        t.id === tabId
            ? { ...t, root: setContent(t.root, leafId, content), focusId: leafId }
            : t,
    )
}

export function setContent(
    root: PaneNode,
    leafId: string,
    content: string,
): PaneNode {
    const walk = (node: PaneNode): PaneNode => {
        if (node.kind === 'leaf')
            return node.id === leafId ? { ...node, content } : node
        return { ...node, a: walk(node.a), b: walk(node.b) }
    }
    return walk(root)
}

export function findLeafByContent(
    root: PaneNode,
    content: string,
): Leaf | null {
    if (root.kind === 'leaf') return root.content === content ? root : null
    return (
        findLeafByContent(root.a, content) ?? findLeafByContent(root.b, content)
    )
}

// Move one pane next to another: remove the dragged leaf (collapsing its parent), then
// split the target along `dir` and place the dragged pane's content in the half nearest
// the drop. Returns the new root and the moved pane's id, or null if the move is a no-op
// (onto itself, dragged leaf missing, or dragging the tab's only pane).
export function movePane(
    root: PaneNode,
    draggedId: string,
    targetId: string,
    dir: Dir,
): { root: PaneNode; focusId: string } | null {
    if (draggedId === targetId) return null
    const dragged = leaves(root).find(l => l.id === draggedId)
    if (!dragged) return null
    const afterClose = closeLeaf(root, draggedId)
    if (afterClose === null) return null // can't move the only pane
    if (!leaves(afterClose).some(l => l.id === targetId)) return null // target gone (shouldn't happen)
    const splitDir = dir === 'left' || dir === 'right' ? 'row' : 'col'
    const { root: splitRoot, newLeafId } = splitLeaf(
        afterClose,
        targetId,
        splitDir,
    )
    const moved = dir === 'right' || dir === 'down' ? newLeafId : targetId
    return {
        root: setContent(splitRoot, moved, dragged.content),
        focusId: moved,
    }
}

// Reorder a tab to a target insertion index (0..n, as produced by the drag
// controller from chip midpoints). The index is in the *original* array's
// coordinates; we adjust for the removal of the moved tab so dropping a tab
// just left or right of its own slot is a no-op. Unknown id → unchanged.
export function reorderTabs(
    tabs: Tab[],
    tabId: string,
    toIndex: number,
): Tab[] {
    const from = tabs.findIndex(t => t.id === tabId)
    if (from === -1) return tabs
    const adjusted = from < toIndex ? toIndex - 1 : toIndex
    const clamped = clamp(adjusted, 0, tabs.length - 1)
    if (clamped === from) return tabs
    const next = tabs.slice()
    const [moved] = next.splice(from, 1)
    next.splice(clamped, 0, moved)
    // Keep the pinned block at the front: a drag that crosses the pin boundary clamps the
    // moved tab back to its own group's edge rather than mixing pinned + unpinned.
    return sortPinned(next)
}

// Split the target leaf and graft an existing subtree `node` (a leaf or a whole
// split) into one half — `nodeFirst` puts it on side a (left/up), else side b
// (right/down). Unlike splitLeaf, `node` keeps its identity and internal layout,
// so a multi-pane tab dropped onto a pane preserves its structure.
export function splitLeafWithNode(
    root: PaneNode,
    targetId: string,
    dir: 'row' | 'col',
    node: PaneNode,
    nodeFirst: boolean,
): { root: PaneNode } {
    const walk = (n: PaneNode): PaneNode => {
        if (n.kind === 'leaf') {
            if (n.id !== targetId) return n
            const a = nodeFirst ? node : n
            const b = nodeFirst ? n : node
            return { kind: 'split', id: newId(), dir, ratio: 0.5, a, b }
        }
        return { ...n, a: walk(n.a), b: walk(n.b) }
    }
    return { root: walk(root) }
}

export type SplitSide = 'left' | 'right' | 'up' | 'down'

// The share of a split one side may take, the same bounds a drag on the divider keeps (PaneTree).
const MIN_SPLIT_SIZE = 0.08
const MAX_SPLIT_SIZE = 0.92

// Open `content` in a new pane on `side` of the leaf `targetId`, the new pane taking `size` (0-1,
// clamped to the divider's bounds) of the space the two share. Left/right split side by side,
// up/down stack. Null when the leaf is not in the tree. Backs `bismuth app split`.
export function splitBeside(
    root: PaneNode,
    targetId: string,
    content: string,
    side: SplitSide,
    size = 0.5,
): { root: PaneNode; newLeafId: string } | null {
    const leaf = makeLeaf(content)
    const share = Math.min(MAX_SPLIT_SIZE, Math.max(MIN_SPLIT_SIZE, size))
    const first = side === 'left' || side === 'up'
    let found = false
    const walk = (n: PaneNode): PaneNode => {
        if (n.kind === 'leaf') {
            if (n.id !== targetId) return n
            found = true
            return {
                kind: 'split',
                id: newId(),
                dir: side === 'left' || side === 'right' ? 'row' : 'col',
                ratio: first ? share : 1 - share,
                a: first ? leaf : n,
                b: first ? n : leaf,
            }
        }
        const a = walk(n.a)
        const b = walk(n.b)
        return a === n.a && b === n.b ? n : { ...n, a, b }
    }
    const next = walk(root)
    return found ? { root: next, newLeafId: leaf.id } : null
}

// Replace the target leaf in place with `node` (a leaf or a whole subtree),
// keeping `node`'s identity/layout. Used when a multi-pane tab is dropped onto
// an empty pane or a pane's center — the pane *becomes* that layout rather than
// splitting beside it (which would orphan the old/empty leaf). Unchanged if the
// leaf id is absent.
export function replaceLeafWithNode(
    root: PaneNode,
    leafId: string,
    node: PaneNode,
): PaneNode {
    const walk = (n: PaneNode): PaneNode => {
        if (n.kind === 'leaf') return n.id === leafId ? node : n
        return { ...n, a: walk(n.a), b: walk(n.b) }
    }
    return walk(root)
}

// Center-drop: move the source pane's content into the target pane, then close
// the source (collapsing its split). Returns the new root + focus (the target),
// or null onto itself / missing panes / when the source is the only pane.
export function replacePaneWithPane(
    root: PaneNode,
    targetId: string,
    srcId: string,
): { root: PaneNode; focusId: string } | null {
    if (targetId === srcId) return null
    const src = leaves(root).find(l => l.id === srcId)
    if (!src) return null
    if (!leaves(root).some(l => l.id === targetId)) return null
    const closed = closeLeaf(setContent(root, targetId, src.content), srcId)
    if (closed === null) return null
    return { root: closed, focusId: targetId }
}

// Detach a pane (leaf) from its tab into a fresh top-level tab inserted at
// `toIndex`. The source tab keeps its remaining panes (its split collapses); a
// focus pointing at the detached pane is reset to a survivor. Returns null for
// an unknown tab/leaf or when the pane is its tab's only one (no split to leave).
export function detachLeafToTab(
    tabs: Tab[],
    srcTabId: string,
    leafId: string,
    toIndex: number,
): { tabs: Tab[]; newTabId: string } | null {
    const src = tabs.find(t => t.id === srcTabId)
    if (!src) return null
    const leaf = leaves(src.root).find(l => l.id === leafId)
    if (!leaf) return null
    const afterClose = closeLeaf(src.root, leafId)
    if (afterClose === null) return null
    const ls = leaves(afterClose)
    const focusId = ls.some(l => l.id === src.focusId) ? src.focusId : ls[0].id
    const newTab = makeTab(leaf.content)
    const next = tabs.map(t =>
        t.id === srcTabId ? { ...t, root: afterClose, focusId } : t,
    )
    const clamped = clamp(toIndex, 0, next.length)
    next.splice(clamped, 0, newTab)
    // The detached tab is unpinned; if it landed inside the pinned block, push it back out.
    return { tabs: sortPinned(next), newTabId: newTab.id }
}

// Insert an already-built tab at a tab-strip position (a sidebar note dropped onto the tab
// rail). Index is clamped to [0, tabs.length] and the result re-partitioned via sortPinned —
// the same clamp-then-sortPinned shape detachLeafToTab uses above, so an inserted unpinned
// tab that lands inside the pinned block gets pushed back out.
export function insertTabAt(tabs: Tab[], tab: Tab, index: number): Tab[] {
    const clamped = clamp(index, 0, tabs.length)
    const next = tabs.slice()
    next.splice(clamped, 0, tab)
    return sortPinned(next)
}

import type { Rect } from './dnd/geometry'
import { clamp } from './math'
export type { Rect }
export type Dir = 'left' | 'right' | 'up' | 'down'

// Normalized layout rectangles (0..1) for every leaf, derived from split ratios.
export function computeRects(
    root: PaneNode,
    rect: Rect = { x: 0, y: 0, w: 1, h: 1 },
): Map<string, Rect> {
    const map = new Map<string, Rect>()
    const walk = (node: PaneNode, r: Rect) => {
        if (node.kind === 'leaf') {
            map.set(node.id, r)
            return
        }
        if (node.dir === 'row') {
            const wa = r.w * node.ratio
            walk(node.a, { x: r.x, y: r.y, w: wa, h: r.h })
            walk(node.b, { x: r.x + wa, y: r.y, w: r.w - wa, h: r.h })
        } else {
            const ha = r.h * node.ratio
            walk(node.a, { x: r.x, y: r.y, w: r.w, h: ha })
            walk(node.b, { x: r.x, y: r.y + ha, w: r.w, h: r.h - ha })
        }
    }
    walk(root, rect)
    return map
}

// Nearest leaf whose center lies in the given direction from `fromId`.
export function focusNeighbor(
    root: PaneNode,
    fromId: string,
    dir: Dir,
): string | null {
    const rects = computeRects(root)
    const from = rects.get(fromId)
    if (!from) return null
    const fcx = from.x + from.w / 2
    const fcy = from.y + from.h / 2
    const horizontal = dir === 'left' || dir === 'right'
    let best: string | null = null
    let bestScore = Infinity
    for (const [id, r] of rects) {
        if (id === fromId) continue
        const dx = r.x + r.w / 2 - fcx
        const dy = r.y + r.h / 2 - fcy

        // Check if neighbor is in the target direction
        let inDir: boolean
        switch (dir) {
            case 'right':
                inDir = dx > 0.001 && Math.abs(dy) <= Math.abs(dx)
                break
            case 'left':
                inDir = dx < -0.001 && Math.abs(dy) <= Math.abs(dx)
                break
            case 'down':
                inDir = dy > 0.001 && Math.abs(dx) <= Math.abs(dy)
                break
            case 'up':
                inDir = dy < -0.001 && Math.abs(dx) <= Math.abs(dy)
                break
        }
        if (!inDir) continue
        // Rank by distance along the travel axis first, breaking ties by the smaller
        // cross-axis offset — so "right" lands on the pane straight across, not a
        // diagonal one that merely happens to be closer in 2D.
        const primary = horizontal ? Math.abs(dx) : Math.abs(dy)
        const secondary = horizontal ? Math.abs(dy) : Math.abs(dx)
        const score = primary * 1000 + secondary
        if (score < bestScore) {
            bestScore = score
            best = id
        }
    }
    return best
}

// Drop leaves for which exists(content) is false; collapse splits accordingly.
export function pruneMissing(
    root: PaneNode,
    exists: (content: string) => boolean,
): PaneNode | null {
    if (root.kind === 'leaf') return exists(root.content) ? root : null
    const a = pruneMissing(root.a, exists)
    const b = pruneMissing(root.b, exists)
    if (a === null && b === null) return null
    if (a === null) return b
    if (b === null) return a
    if (a === root.a && b === root.b) return root
    return { ...root, a, b }
}

export function setRatio(
    root: PaneNode,
    splitId: string,
    ratio: number,
): PaneNode {
    const walk = (node: PaneNode): PaneNode => {
        if (node.kind === 'leaf') return node
        if (node.id === splitId) return { ...node, ratio }
        const a = walk(node.a)
        const b = walk(node.b)
        return a === node.a && b === node.b ? node : { ...node, a, b }
    }
    return walk(root)
}

// `savedAt` (epoch ms) is stamped by the window's persist effect, so layouts left behind by closed
// windows can be put on the reopen stack oldest first (closedSession.ts). `vault` is the folder the
// window showed: windows of every vault share one storage, and a rename in one vault may only edit
// the layouts of that vault.
// A stored tab's `seenAt` (epoch ms) is when it was last on screen (tabTidy.ts); it is kept beside the
// live tabs, not on them, so looking at a tab does not make it a changed tab.
export type Persisted = {
    tabs: (Tab & { seenAt?: number })[]
    activeTabId: string | null
    savedAt?: number
    vault?: string
}

export function serializeTabs(
    tabs: Tab[],
    activeTabId: string | null,
    savedAt?: number,
    vault?: string,
    seen?: ReadonlyMap<string, number>,
): string {
    const payload: Persisted = {
        tabs: seen ? tabs.map(t => ({ ...t, seenAt: seen.get(t.id) })) : tabs,
        activeTabId,
    }
    if (savedAt !== undefined) payload.savedAt = savedAt
    if (vault) payload.vault = vault
    return JSON.stringify(payload)
}

// Content ids that no longer exist, mapped to their modern equivalent. A layout persisted by
// an older build may still hold them; deserializeTabs rewrites each leaf through this map so
// a restored tab never routes to a removed view. "::search" is the former Search tab — search
// was unified into the Cmd+O switcher takeover (#8: "the search tab and the cmd+o should be
// the same thing"), so a persisted search tab becomes a graph home tab.
export const LEGACY_CONTENT_IDS: Record<string, string> = {
    '::search': '::graph',
    // The daemon page's lists are pages of their own; the inbox is the first of them. Never a chat id:
    // a restored chat pane starts an agent at launch, and one fixed id is shared by every window.
    '::daemon': '::inbox',
}

/** The modern id for a content id: its LEGACY_CONTENT_IDS target, else the id itself. An own-key
 *  lookup, so a content id that happens to name an Object.prototype member (`constructor`, from
 *  an app-control caller) passes through unchanged. Used by restore AND app control's open-tab. */
export function legacyContentId(content: string): string {
    return Object.prototype.hasOwnProperty.call(LEGACY_CONTENT_IDS, content)
        ? LEGACY_CONTENT_IDS[content]
        : content
}

/** Rewrite legacy leaf content ids (see LEGACY_CONTENT_IDS); returns the same node when
 *  nothing changes so no-op restores don't churn. Exported for tests. */
export function migrateLegacyContent(node: PaneNode): PaneNode {
    if (node.kind === 'leaf') {
        const to = legacyContentId(node.content)
        return to !== node.content ? { ...node, content: to } : node
    }
    const a = migrateLegacyContent(node.a)
    const b = migrateLegacyContent(node.b)
    return a === node.a && b === node.b ? node : { ...node, a, b }
}

// Give every node a fresh unique id, recording old→new so references (focusId) can be
// remapped. Heals layouts persisted with duplicate ids (the counter-reset bug) and
// guarantees uniqueness regardless of what was stored.
function reassignIds(node: PaneNode, map: Map<string, string>): PaneNode {
    const id = newId()
    map.set(node.id, id)
    if (node.kind === 'leaf') return { ...node, id }
    return {
        kind: 'split',
        id,
        dir: node.dir,
        ratio: node.ratio,
        a: reassignIds(node.a, map),
        b: reassignIds(node.b, map),
    }
}

// Parse stored layout, pruning leaves whose content no longer exists, and re-id every
// node/tab so no two share an id. A tab whose whole tree is gone is dropped; a focusId
// pointing at a pruned leaf is reset to the tab's first surviving leaf. Malformed input
// yields an empty layout. `ids` maps every stored tab and node id to its new id, so state
// keyed by the old ids (the persisted reopen stack) can follow the layout. `seen` holds when each tab
// was last on screen, under its new id, for the tabs whose record says.
export function deserializeTabs(
    json: string | null,
    exists: (content: string) => boolean,
): Persisted & { ids: Map<string, string>; seen: Map<string, number> } {
    const ids = new Map<string, string>()
    const seen = new Map<string, number>()
    if (!json) return { tabs: [], activeTabId: null, ids, seen }
    let parsed: Persisted
    try {
        parsed = JSON.parse(json) as Persisted
    } catch {
        return { tabs: [], activeTabId: null, ids, seen }
    }
    if (!parsed || !Array.isArray(parsed.tabs))
        return { tabs: [], activeTabId: null, ids, seen }
    const tabs: Tab[] = []
    const tabIdMap = ids
    for (const t of parsed.tabs) {
        // Rewrite legacy content ids FIRST (e.g. the removed "::search" tab → "::graph") so the
        // exists() prune and everything downstream only ever sees current ids.
        const pruned = pruneMissing(migrateLegacyContent(t.root), exists)
        if (!pruned) continue
        const idMap = new Map<string, string>()
        const root = reassignIds(pruned, idMap)
        for (const [from, to] of idMap) ids.set(from, to)
        const focusId = resolveFocus(root, idMap.get(t.focusId) ?? '')
        const tabId = newId()
        tabIdMap.set(t.id, tabId)
        // Preserve a user-set tab name across reloads; ignore non-string/blank values.
        const name =
            typeof t.name === 'string' && t.name.trim() ? t.name : undefined
        // Preserve the pinned flag across reloads (only the truthy case; absent otherwise).
        const pinned = t.pinned === true ? true : undefined
        if (typeof t.seenAt === 'number') seen.set(tabId, t.seenAt)
        tabs.push({ id: tabId, root, focusId, name, pinned })
    }
    // Normalize the partition so pinned tabs lead even if the stored order was inconsistent.
    const sorted = sortPinned(tabs)
    const activeTabId =
        tabIdMap.get(parsed.activeTabId ?? '') ?? sorted[0]?.id ?? null
    const savedAt =
        typeof parsed.savedAt === 'number' ? parsed.savedAt : undefined
    return { tabs: sorted, activeTabId, savedAt, ids, seen }
}

// === Tab-bar presentation (the tab rail — App.tsx renders these, dragging reads tabNotePath) ===

// The note, image or PDF path a tab displays (so dragging it works as a Row-74 reference source —
// dropping the tab onto a chat inserts a [[mention]], onto a note's middle a [[wikilink]] or
// ![[embed]]), or undefined for sentinels, other files and any multi-pane ("omnitab") tab.
export function tabNotePath(t: Tab): string | undefined {
    const r = t.root
    return r.kind === 'leaf' && !isSentinel(r.content) && isLinkablePath(r.content)
        ? r.content
        : undefined
}

// A single-pane tab shows its note name; a split ("omnitab") shows a pane count, since
// joining every pane name doesn't scale. Terminal tabs get a 1-based index ("Terminal N"),
// numbered by the caller via `terminalIndex` (terminalContentIndex in App.tsx — consistent
// across the tab bar and pane headers regardless of split state).
export function tabBarLabel(
    t: Tab,
    terminalIndex: Map<string, number>,
): string {
    if (t.name) return t.name // user-set name overrides the content-derived label
    const ls = leaves(t.root)
    if (ls.length > 1) return `${ls.length} panes`
    const content = ls[0].content
    if (content.startsWith(TERMINAL_PREFIX)) {
        return contentLabel(content, terminalIndex.get(content))
    }
    return contentLabel(content)
}

// icon name for a tab: a split-pane glyph for "omnitab"s; else the content's app
// icon (search/graph/terminal/settings/spreadsheet/drawing/export); else, for a named
// note, its own frontmatter icon from `fileIcons` (App.tsx's path -> icon map, sourced
// from the file tree), falling back to a generic document. Unnamed notes and empty
// panes get none.
export function tabBarIcon(
    t: Tab,
    fileIcons: Map<string, string>,
): string | undefined {
    const ls = leaves(t.root)
    if (ls.length > 1) return 'Columns2'
    const content = ls[0].content
    const appIcon = contentIcon(content)
    if (appIcon) return appIcon
    if (isSentinel(content) || isUnnamedNote(content)) return undefined
    return fileIcons.get(content) ?? 'FileText'
}
