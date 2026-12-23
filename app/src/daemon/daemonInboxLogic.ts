// app/src/daemon/daemonInboxLogic.ts
// Pure sorting/grouping logic for the daemon inbox (core/src/daemonPages.ts), split out from the
// reactive store (daemonInbox.ts) so it's unit-testable headlessly — matches the
// bases/flashcardsQueue.ts split (pure queue logic vs. the Solid-facing FlashcardsView).
import type { DaemonPage, PageStatus } from '../../../core/src/daemonPages'

/** Status → the colour an inbox row's <StatusDot> renders in (InboxRow.tsx) — a pure
 *  presentation lookup, not tied to Solid, so it lives beside the sort/group helpers. Semantic
 *  tokens only, never ramp hues, so a colour means the same thing everywhere: pending=warning
 *  (awaiting review) · working=accent (in flight, the same as a running cron) · done=success ·
 *  failed=danger · dismissed=faint (settled, no longer live). */
export const STATUS_COLOR: Record<PageStatus, string> = {
    pending: 'var(--warning)',
    working: 'var(--accent)',
    done: 'var(--success)',
    failed: 'var(--danger)',
    dismissed: 'var(--faint)',
}

/**
 * Stateless due predicate (no delivery write, no queued/delivered persisted state — see the
 * plan's §3): a page is due once it's still `pending` and its `deliverAt` (or `createdAt` when
 * `deliverAt` is omitted — "deliver on next open") has passed. Re-evaluated fresh on every call.
 */
export function isDue(p: DaemonPage, now: number): boolean {
    if (p.status !== 'pending') return false
    const at = Date.parse(p.deliverAt ?? p.createdAt)
    return Number.isNaN(at) || now >= at // unparseable timestamp => treat as already due
}

/** Status → the word a screen reader hears in place of the dot's colour. */
export const STATUS_WORD: Record<PageStatus, string> = {
    pending: 'needs review',
    working: 'working',
    done: 'done',
    failed: 'failed',
    dismissed: 'dismissed',
}

/** Settled for good. `failed` is NOT here: a failed page keeps its actions live and pressing
 *  again re-runs the round-trip (docs/daemon/pages.md, "Retry"), so it still needs the user. */
const SETTLED: ReadonlySet<DaemonPage['status']> = new Set([
    'done',
    'dismissed',
])

/** "Needs review": due pages, oldest-created first (FIFO — first authored, first reviewed). */
export function dueSorted(pages: DaemonPage[], now: number): DaemonPage[] {
    return pages
        .filter(p => isDue(p, now))
        .sort(
            (a, b) =>
                Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''),
        )
}

/** "Scheduled": pending pages with a future `deliverAt`, soonest first — transparency only,
 *  no actions rendered (mirrors the inbox's read-only "not due yet" section). */
export function scheduledSorted(
    pages: DaemonPage[],
    now: number,
): DaemonPage[] {
    return pages
        .filter(p => p.status === 'pending' && !isDue(p, now))
        .sort(
            (a, b) =>
                Date.parse(a.deliverAt || '') - Date.parse(b.deliverAt || ''),
        )
}

const newestSettledFirst = (a: DaemonPage, b: DaemonPage) =>
    Date.parse(b.completedAt ?? b.pressedAt ?? '') -
    Date.parse(a.completedAt ?? a.pressedAt ?? '')

/** "Failed": pages whose action the daemon could not complete, newest first — retryable. */
export function failedSorted(pages: DaemonPage[]): DaemonPage[] {
    return pages.filter(p => p.status === 'failed').sort(newestSettledFirst)
}

/** Pages the daemon is acting on now, most recently pressed first. */
export function workingSorted(pages: DaemonPage[]): DaemonPage[] {
    return pages.filter(p => p.status === 'working').sort(newestSettledFirst)
}

/** Pages waiting on the user: due ones, and failed ones to try again. */
export function needsYouCount(pages: DaemonPage[], now: number): number {
    return pages.filter(p => p.status === 'failed' || isDue(p, now)).length
}

/** "Recently resolved": settled pages (done/dismissed), most-recently-settled first. */
export function resolvedSorted(pages: DaemonPage[]): DaemonPage[] {
    return pages.filter(p => SETTLED.has(p.status)).sort(newestSettledFirst)
}
