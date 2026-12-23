// app/src/daemonInbox.ts
// Reactive client-side store for the daemon inbox (core/src/daemonPages.ts): fetches
// GET /daemon/pages into a Solid signal and exposes the derived views the UI needs. App.tsx owns
// the poll cadence — mirroring the existing agents/daemon-graph mode-gated polls — and calls
// refreshDaemonPages() on a timer (30s, tightened to ~5s while anyWorking()) plus once on
// lastChange() and cold launch. All the actual sorting/grouping logic is pure and lives in
// daemonInboxLogic.ts so it's unit-testable without Solid.
import { batch, createSignal, createMemo } from 'solid-js'
import { api } from '../api'
import type { DaemonPage } from '../../../core/src/daemonPages'
import { dueSorted } from './daemonInboxLogic'
import { reuseEqual } from './snapshotEquality'
import { now, tickClock } from './clock'

const [pages, setPages] = createSignal<DaemonPage[]>([])

/** Every known daemon-inbox page (any status), in the order the server returned them. */
export const inboxPages = pages

const [loaded, setLoaded] = createSignal(false)

/** True once a first read of the inbox has landed. */
export const inboxPagesLoaded = loaded

const [failed, setFailed] = createSignal(false)

/** True while the latest read of the inbox failed. */
export const inboxPagesFailed = failed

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

/** Re-fetch GET /daemon/pages. Best-effort: a failed fetch leaves the previous snapshot in place
 *  rather than clearing the inbox. Telling the user about a new page is `app/useInboxArrivals.ts`. */
export async function refreshDaemonPages(): Promise<void> {
    let next: DaemonPage[]
    try {
        next = await api.daemonPages()
    } catch {
        // Time passes on a failed poll too: a page can become due or stuck.
        batch(() => {
            setFailed(true)
            tickClock()
        })
        return
    }
    // One update, so nothing sees the new time with the old pages. An unchanged payload keeps the same
    // array (and row objects): no signal write, no re-run.
    batch(() => {
        setPages(prev => reuseEqual(prev, next))
        setLoaded(true)
        setFailed(false)
        tickClock()
    })
}
