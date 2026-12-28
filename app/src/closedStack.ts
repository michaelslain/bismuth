// app/src/closedStack.ts
// The "Reopen closed tab" (Mod+Shift+T) stack: everything closed in this window's session, newest
// last. A whole tab comes back with its split layout at its old place in the tab rail; a pane closed
// out of a split (Mod+W) comes back into its tab beside the same sibling, on the same side, at the
// same size. Pure (no Solid, no DOM), so App's reopen is unit-testable. App keeps the stack in
// localStorage per window (windowId.ts closedTabsStorageKey), so it survives a relaunch.
import {
    leaves,
    legacyContentId,
    makeTab,
    mapNodeIds,
    reinsertLeaf,
    type Leaf,
    type LeafPlace,
    type Tab,
} from './panes'

export type ClosedEntry =
    | { kind: 'tab'; tab: Tab; index: number }
    | { kind: 'pane'; tabId: string; leaf: Leaf; place: LeafPlace }

const CLOSED_CAP = 100

/** Room for `closing` tabs the app closes at once (tabTidy.ts), so every one can still come back. A
 *  stack that such a close made longer keeps its length. */
export const closedCap = (stack: readonly ClosedEntry[], closing = 1): number =>
    Math.max(CLOSED_CAP, stack.length, closing)

/** Push an entry, dropping the oldest past `cap`. Returns a new array. */
export function pushClosed(
    stack: readonly ClosedEntry[],
    entry: ClosedEntry,
    cap = closedCap(stack),
): ClosedEntry[] {
    const next = [...stack, entry]
    return next.length > cap ? next.slice(next.length - cap) : next
}

/** A tab came back under fresh ids (deserializeTabs re-ids every node): point the pane entries that
 *  belong to it at the new tab id and node ids, so an older pane close still lands in it. */
export function remapClosed(
    stack: readonly ClosedEntry[],
    before: Tab,
    after: Tab,
): ClosedEntry[] {
    const ids = mapNodeIds(before.root, after.root)
    return stack.map(e =>
        e.kind === 'pane' && e.tabId === before.id
            ? {
                  ...e,
                  tabId: after.id,
                  place: {
                      ...e.place,
                      siblingId: ids.get(e.place.siblingId) ?? e.place.siblingId,
                  },
              }
            : e,
    )
}

/** Reopen a closed pane. Into its tab beside its old sibling when both still exist; beside the tab's
 *  focused pane when the sibling is gone; as a tab of its own when the tab is gone. The leaf keeps
 *  its id, so its navigation history and anything keyed by it carry over. `content` is what the pane
 *  shows, which a history is seeded from: the stored entry can hold an id no page answers to. */
export function reopenPane(
    tabs: readonly Tab[],
    entry: Extract<ClosedEntry, { kind: 'pane' }>,
): { tabs: Tab[]; tabId: string; leafId: string; content: string } {
    const { place } = entry
    // An entry stored by an older build can name a page under an id it has since changed.
    const leaf = { ...entry.leaf, content: legacyContentId(entry.leaf.content) }
    const tab = tabs.find(t => t.id === entry.tabId)
    if (tab && !leaves(tab.root).some(l => l.id === leaf.id)) {
        const root =
            reinsertLeaf(tab.root, leaf, place) ??
            reinsertLeaf(tab.root, leaf, { ...place, siblingId: tab.focusId })
        if (root)
            return {
                tabs: tabs.map(t =>
                    t.id === tab.id ? { ...t, root, focusId: leaf.id } : t,
                ),
                tabId: tab.id,
                leafId: leaf.id,
                content: leaf.content,
            }
    }
    // A leaf id still live somewhere is never reused: two panes may not share an id.
    const live = tabs.some(t => leaves(t.root).some(l => l.id === leaf.id))
    const own: Tab = live
        ? makeTab(leaf.content)
        : { ...makeTab(leaf.content), root: leaf, focusId: leaf.id }
    return { tabs: [...tabs, own], tabId: own.id, leafId: own.focusId, content: leaf.content }
}

/** The layout came back from storage under fresh ids (a relaunch): point every entry that names an
 *  old tab or node id at its new one. A tab entry's own tab is untouched, since reopening it
 *  re-ids it anyway. */
export function remapClosedIds(
    stack: readonly ClosedEntry[],
    ids: ReadonlyMap<string, string>,
): ClosedEntry[] {
    return stack.map(e =>
        e.kind === 'pane'
            ? {
                  ...e,
                  tabId: ids.get(e.tabId) ?? e.tabId,
                  place: {
                      ...e.place,
                      siblingId: ids.get(e.place.siblingId) ?? e.place.siblingId,
                  },
              }
            : e,
    )
}

const isNode = (x: unknown): boolean => {
    const n = x as Record<string, unknown> | null
    if (!n || typeof n !== 'object' || typeof n.id !== 'string') return false
    if (n.kind === 'leaf') return typeof n.content === 'string'
    return (
        n.kind === 'split' &&
        (n.dir === 'row' || n.dir === 'col') &&
        typeof n.ratio === 'number' &&
        isNode(n.a) &&
        isNode(n.b)
    )
}

/** One stored reopen-stack entry, checked deeply enough that reopening it cannot throw. */
export function isClosedEntry(x: unknown): x is ClosedEntry {
    const e = x as Record<string, unknown> | null
    if (!e || typeof e !== 'object') return false
    if (e.kind === 'tab') {
        const t = e.tab as Record<string, unknown> | null
        return (
            typeof e.index === 'number' &&
            !!t &&
            typeof t.id === 'string' &&
            typeof t.focusId === 'string' &&
            isNode(t.root)
        )
    }
    if (e.kind === 'pane') {
        const p = e.place as Record<string, unknown> | null
        const leaf = e.leaf as Record<string, unknown> | null
        return (
            typeof e.tabId === 'string' &&
            !!leaf &&
            leaf.kind === 'leaf' &&
            isNode(leaf) &&
            !!p &&
            typeof p.siblingId === 'string' &&
            (p.dir === 'row' || p.dir === 'col') &&
            typeof p.ratio === 'number' &&
            (p.side === 'a' || p.side === 'b')
        )
    }
    return false
}
