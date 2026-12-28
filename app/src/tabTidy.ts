// app/src/tabTidy.ts
// Which tabs `layout.closeTabsAfterDays` closes: the ones not on screen for that many days. Pure (no
// Solid, no DOM). app/useTabTidy.ts runs it on a timer, app/tabHolds.ts says which tabs hold work.
import { leaves, type Tab } from './panes'

const DAY_MS = 24 * 60 * 60 * 1000

export type TabSeen = {
    /** When each tab was last on screen (epoch ms), by tab id. */
    readonly at: ReadonlyMap<string, number>
    /** Take note of the tabs and which one is on screen. A tab counts as seen until the moment another
     *  takes the screen; one met for the first time counts from now. */
    look(tabs: readonly Tab[], activeId: string | null, now: number): void
    /** Count these tabs as seen now. */
    touch(ids: readonly string[], now: number): void
}

export function createTabSeen(stored: ReadonlyMap<string, number> = new Map()): TabSeen {
    const at = new Map(stored)
    let shown: string | null = null
    return {
        at,
        look(tabs, activeId, now) {
            const live = new Set(tabs.map(t => t.id))
            for (const id of at.keys()) if (!live.has(id)) at.delete(id)
            for (const id of live)
                if (id === activeId || id === shown || !at.has(id)) at.set(id, now)
            shown = activeId
        },
        touch(ids, now) {
            for (const id of ids) at.set(id, now)
        },
    }
}

/** The tabs to close, and the ones that stay however old: pinned, or with a pane that holds work.
 *  Neither has the tab on screen. A clock that was set back makes a tab younger, never older. */
export function tabsToClose(
    tabs: readonly Tab[],
    o: {
        activeId: string | null
        seen: ReadonlyMap<string, number>
        days: number
        now: number
        /** Whether a pane showing this content holds work that closing it would end or lose. */
        holds: (content: string) => boolean
    },
): { close: Tab[]; held: Tab[] } {
    const close: Tab[] = []
    const held: Tab[] = []
    if (!(o.days > 0)) return { close, held }
    for (const t of tabs) {
        const at = o.seen.get(t.id)
        if (t.id === o.activeId || at === undefined) continue
        if (t.pinned || leaves(t.root).some(l => o.holds(l.content))) held.push(t)
        else if (o.now - at >= o.days * DAY_MS) close.push(t)
    }
    return { close, held }
}

/** What the message says once tabs closed. */
export function tidiedMessage(names: readonly string[], days: number): string {
    const what = names.length === 1 ? names[0] : `${names.length} tabs`
    return `Closed ${what}, not looked at for ${days} ${days === 1 ? 'day' : 'days'}`
}
