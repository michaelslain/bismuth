// app/src/daemonInbox.ts
// Reactive client-side store for the daemon inbox (core/src/daemonPages.ts): fetches
// GET /daemon/pages into a Solid signal and exposes the derived views the UI needs. App.tsx owns
// the poll cadence — mirroring the existing agents/daemon-graph mode-gated polls — and calls
// refreshDaemonPages() on a timer (30s, tightened to ~5s while anyWorking()) plus once on
// lastChange() and cold launch. All the actual sorting/grouping logic is pure and lives in
// daemonInboxLogic.ts so it's unit-testable without Solid.
import { createSignal, createMemo } from 'solid-js'
import { api } from '../api'
import type { DaemonPage } from '../../../core/src/daemonPages'
import { isDue, dueSorted } from './daemonInboxLogic'
import { pushToast } from '../ui/ToastHost'
import { reuseEqual } from './snapshotEquality'
import { now, tickClock } from './clock'

const [pages, setPages] = createSignal<DaemonPage[]>([])

/** Every known daemon-inbox page (any status), in the order the server returned them. */
export const inboxPages = pages

const [loaded, setLoaded] = createSignal(false)

/** True once a first read of the inbox has landed. */
export const inboxPagesLoaded = loaded

/** "Needs review": due pages, oldest-created first. */
export const duePages = createMemo<DaemonPage[]>(() =>
    dueSorted(pages(), now()),
)

/** Count of due pages — drives the sidebar-toolbar inbox button's badge (App.tsx). */
export const dueCount = createMemo<number>(() => duePages().length)

/** True while any page is mid-run — App.tsx tightens its poll interval on this. */
export const anyWorking = createMemo<boolean>(() =>
    pages().some(p => p.status === 'working'),
)

// Previous refresh's due-id set, so we only toast pages that just BECAME due (not ones that
// were already sitting there due on the last poll).
let lastDueIds = new Set<string>()

/**
 * Re-fetch GET /daemon/pages and toast any page that newly became due since the previous
 * refresh (diffed by path). Best-effort: a failed fetch leaves the previous snapshot in place
 * rather than clearing the inbox. `onReview`, when given, becomes the toast's action (open the
 * inbox tab) — batched to one toast per refresh even when several pages became due at once.
 */
export async function refreshDaemonPages(onReview?: () => void): Promise<void> {
    let next: DaemonPage[]
    try {
        next = await api.daemonPages()
    } catch {
        return
    } finally {
        // Time passes on a failed poll too: a page can become due or stuck.
        tickClock()
    }
    // An unchanged payload keeps the same array (and row objects): no signal write, no re-run.
    setPages(prev => reuseEqual(prev, next))
    setLoaded(true)

    const at = Date.now()
    const nowDue = next.filter(p => isDue(p, at))
    const nowDueIds = new Set(nowDue.map(p => p.path))
    const newlyDue = nowDue.filter(p => !lastDueIds.has(p.path))
    lastDueIds = nowDueIds
    if (newlyDue.length === 0) return

    const message =
        newlyDue.length === 1
            ? `${newlyDue[0].title || 'A page'} ready for review`
            : `${newlyDue.length} pages ready for review`
    pushToast(message, {
        action: onReview ? { label: 'Review', onClick: onReview } : undefined,
    })
}
