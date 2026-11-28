// app/src/closedStack.ts
// The "Reopen closed tab" (Mod+Shift+T) stack: everything closed in this window's session, newest
// last. A whole tab comes back with its split layout at its old place in the tab rail; a pane closed
// out of a split (Mod+W) comes back into its tab beside the same sibling, on the same side, at the
// same size. Pure (no Solid, no DOM), so App's reopen is unit-testable.
import {
    leaves,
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

export const CLOSED_CAP = 25

/** Push an entry, dropping the oldest past `cap`. Returns a new array. */
export function pushClosed(
    stack: readonly ClosedEntry[],
    entry: ClosedEntry,
    cap = CLOSED_CAP,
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
 *  its id, so its navigation history and anything keyed by it carry over. */
export function reopenPane(
    tabs: readonly Tab[],
    entry: Extract<ClosedEntry, { kind: 'pane' }>,
): { tabs: Tab[]; tabId: string; leafId: string } {
    const { leaf, place } = entry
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
            }
    }
    // A leaf id still live somewhere is never reused: two panes may not share an id.
    const live = tabs.some(t => leaves(t.root).some(l => l.id === leaf.id))
    const own: Tab = live
        ? makeTab(leaf.content)
        : { ...makeTab(leaf.content), root: leaf, focusId: leaf.id }
    return { tabs: [...tabs, own], tabId: own.id, leafId: own.focusId }
}
