// Closes the tabs `layout.closeTabsAfterDays` says are old (tabTidy.ts), looking once a minute. It closes
// only while the window can be seen, so the message about it can be too. The minute starts over whenever the number
// changes: typing 14 passes through 1.
import { createEffect, onCleanup, untrack } from 'solid-js'
import { settings, settingsHydrated } from '../settings'
import { tabsToClose, type TabSeen } from '../tabTidy'
import type { Tab } from '../panes'
import { tabHolds } from './tabHolds'

const TIDY_EVERY_MS = 60_000

export function useTabTidy(deps: {
    tabs: () => Tab[]
    activeId: () => string | null
    seen: TabSeen
    /** A tab is being dragged: the rail holds still. */
    dragging: () => boolean
    close: (tabs: Tab[], days: number) => void
    /** Store the layout: a tab's time changed. */
    save: () => void
}): void {
    const tidy = (days: number): void => {
        const now = Date.now()
        const { close, held } = tabsToClose(deps.tabs(), {
            activeId: deps.activeId(),
            seen: deps.seen.at,
            days,
            now,
            holds: tabHolds,
        })
        // Work that ends while nobody looks, or a pin taken off, leaves the tab its full time again, also
        // when the window was hidden for all of it.
        if (held.length > 0) {
            deps.seen.touch(held.map(t => t.id), now)
            deps.save()
        }
        if (document.visibilityState === 'hidden' || deps.dragging()) return
        if (close.length > 0) deps.close(close, days)
    }
    createEffect(() => {
        // Until this vault's own settings are read, the store holds the last vault's.
        const days = settingsHydrated() ? settings.layout.closeTabsAfterDays : 0
        if (!(days > 0)) return
        const timer = setInterval(() => untrack(() => tidy(days)), TIDY_EVERY_MS)
        onCleanup(() => clearInterval(timer))
    })
}
