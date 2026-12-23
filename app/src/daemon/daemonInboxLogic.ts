// app/src/daemon/daemonInboxLogic.ts
// Pure sorting/grouping logic for the daemon inbox (core/src/daemonPages.ts), split out from the
// reactive store (daemonInbox.ts) so it's unit-testable headlessly — matches the
// bases/flashcardsQueue.ts split (pure queue logic vs. the Solid-facing FlashcardsView).
import { relTimeISO } from '../relTime'
import type { DaemonPage, PageStatus } from '../../../core/src/daemonPages'
import { plainText, proseBlocks } from '../bases/bookProse'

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

/** What a waiting page's row says under its title: the first line of the body in plain words. A
 *  heading that only repeats the title is passed over. */
export function pageExcerpt(page: Pick<DaemonPage, 'title' | 'body'>): string {
    const lines = plainText(proseBlocks(page.body ?? '')).text.split('\n').map(l => l.trim())
    return lines.find(l => l && l !== page.title.trim()) ?? ''
}

/** What a list of remembered pages holds for one: its path and how far its conversation has come, so a
 *  page the daemon hands back with a question counts as new even if nobody saw it leave. */
export function pageKey(page: DaemonPage): string {
    const said = page.thread?.length ?? 0
    return said ? `${page.path}#${said}` : page.path
}

/** `list` without the pages that stopped being due. `before` is what this window saw due last time
 *  (null = its first look): a page it never saw is another window's news, not one that left. */
export function forgetLeft(
    list: readonly string[],
    due: DaemonPage[],
    before: readonly string[] | null,
): string[] {
    const now = new Set(due.map(pageKey))
    return list.filter(key => now.has(key) || (before !== null && !before.includes(key)))
}

/** When a page reached the inbox: the time it was scheduled for, or the time it was written when that
 *  is later or the schedule cannot be read. 0 when neither can. */
export const arrivedAt = (p: Pick<DaemonPage, 'createdAt' | 'deliverAt'>): number =>
    Math.max(Date.parse(p.deliverAt ?? '') || 0, Date.parse(p.createdAt) || 0)

/** How long ago a page reached the inbox, as its sidebar row and its own header say it. */
export const arrivalAge = (p: Pick<DaemonPage, 'createdAt' | 'deliverAt'>, now: number): string => {
    const at = arrivedAt(p)
    return relTimeISO(at ? new Date(at).toISOString() : p.createdAt, now)
}

/** `pages` by arrival, newest first, so one written days ago that just came due is on top. Of two that
 *  arrived together, the later in `pages` comes first. */
export const newestArrivals = (pages: readonly DaemonPage[]): DaemonPage[] =>
    [...pages].reverse().sort((a, b) => arrivedAt(b) - arrivedAt(a))

/** Which due pages have just arrived, newest first, and what to remember for the next look. `seen` is
 *  the record every window of the vault shares; null means nobody has looked yet, so nothing counts as
 *  new. A page this window listed at its last look (`before`) is not new even when the record lacks it:
 *  another window answered it, and this one's list is older than the answer. A page the daemon hands
 *  back with a question has a new key, so it arrives again. */
export function pageArrivals(
    due: DaemonPage[],
    seen: readonly string[] | null,
    before: readonly string[] | null,
): { fresh: DaemonPage[]; seen: string[] } {
    const known = new Set([...(seen ?? due.map(pageKey)), ...(before ?? [])])
    return {
        fresh: newestArrivals(due.filter(p => !known.has(pageKey(p)))),
        seen: [...new Set([...forgetLeft(seen ?? [], due, before), ...due.map(pageKey)])],
    }
}

/** The due pages the sidebar still lists: all but the ones closed there. */
export function pagesNotClosed(due: DaemonPage[], closed: readonly string[]): DaemonPage[] {
    return due.filter(p => !closed.includes(pageKey(p)))
}
