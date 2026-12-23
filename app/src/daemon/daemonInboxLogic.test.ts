import { test, expect } from 'bun:test'
import {
    isDue,
    dueSorted,
    scheduledSorted,
    resolvedSorted,
    failedSorted,
    workingSorted,
    forgetLeft,
    needsYouCount,
    pageArrivals,
    pageExcerpt,
    pageKey,
    pagesNotClosed,
} from './daemonInboxLogic'
import type { DaemonPage } from '../../../core/src/daemonPages'

const NOW = Date.parse('2026-07-06T12:00:00.000Z')

// Minimal stub factory — only the fields the pure logic reads.
const page = (
    overrides: Partial<DaemonPage> & { slug: string },
): DaemonPage => ({
    path: `.daemon/pages/${overrides.slug}.md`,
    title: overrides.slug,
    createdAt: '2026-07-06T08:00:00.000Z',
    actions: [],
    body: '',
    status: 'pending',
    ...overrides,
})

test('isDue: pending with no deliverAt is due immediately (deliver on next open)', () => {
    expect(
        isDue(page({ slug: 'a', createdAt: '2026-07-06T08:00:00.000Z' }), NOW),
    ).toBe(true)
})

test('isDue: pending with a future deliverAt is not due yet', () => {
    expect(
        isDue(page({ slug: 'a', deliverAt: '2026-07-06T17:00:00.000Z' }), NOW),
    ).toBe(false)
})

test('isDue: pending with a past deliverAt is due', () => {
    expect(
        isDue(page({ slug: 'a', deliverAt: '2026-07-06T00:00:00.000Z' }), NOW),
    ).toBe(true)
})

test('isDue: an unparseable deliverAt is treated as already due', () => {
    expect(isDue(page({ slug: 'a', deliverAt: 'not-a-date' }), NOW)).toBe(true)
})

test('isDue: non-pending statuses are never due', () => {
    for (const status of ['working', 'done', 'failed', 'dismissed'] as const) {
        expect(isDue(page({ slug: 'a', status }), NOW)).toBe(false)
    }
})

test('dueSorted: due pages only, oldest-created first (FIFO)', () => {
    const pages = [
        page({ slug: 'newer', createdAt: '2026-07-06T10:00:00.000Z' }),
        page({ slug: 'older', createdAt: '2026-07-06T06:00:00.000Z' }),
        page({ slug: 'not-due', deliverAt: '2026-07-07T00:00:00.000Z' }),
        page({ slug: 'resolved', status: 'done' }),
    ]
    expect(dueSorted(pages, NOW).map(p => p.slug)).toEqual(['older', 'newer'])
})

test('scheduledSorted: pending + future deliverAt only, soonest first', () => {
    const pages = [
        page({ slug: 'far', deliverAt: '2026-07-10T00:00:00.000Z' }),
        page({ slug: 'near', deliverAt: '2026-07-06T13:00:00.000Z' }),
        page({ slug: 'due-now', deliverAt: '2026-07-06T00:00:00.000Z' }), // already due — excluded
        page({ slug: 'resolved', status: 'dismissed' }),
    ]
    expect(scheduledSorted(pages, NOW).map(p => p.slug)).toEqual([
        'near',
        'far',
    ])
})

const settledMix = () => [
    page({
        slug: 'old-done',
        status: 'done',
        completedAt: '2026-07-05T00:00:00.000Z',
    }),
    page({
        slug: 'new-failed',
        status: 'failed',
        completedAt: '2026-07-06T11:00:00.000Z',
    }),
    page({
        slug: 'old-failed',
        status: 'failed',
        completedAt: '2026-07-04T11:00:00.000Z',
    }),
    page({
        slug: 'dismissed-no-completedAt',
        status: 'dismissed',
        pressedAt: '2026-07-06T09:00:00.000Z',
    }),
    page({ slug: 'still-pending' }),
]

test('resolvedSorted: done/dismissed only, most-recently-settled first — never failed', () => {
    expect(resolvedSorted(settledMix()).map(p => p.slug)).toEqual([
        'dismissed-no-completedAt',
        'old-done',
    ])
})

test('failedSorted: failed pages only, newest first', () => {
    expect(failedSorted(settledMix()).map(p => p.slug)).toEqual([
        'new-failed',
        'old-failed',
    ])
})

test('workingSorted: only running pages, most recently pressed first', () => {
    const pages = [
        page({ slug: 'due' }),
        page({ slug: 'old', status: 'working', pressedAt: '2026-07-06T10:00:00.000Z' }),
        page({ slug: 'new', status: 'working', pressedAt: '2026-07-06T11:00:00.000Z' }),
        page({ slug: 'done', status: 'done' }),
    ]
    expect(workingSorted(pages).map(p => p.slug)).toEqual(['new', 'old'])
})

test('needsYouCount: due and failed pages, not scheduled, running or settled ones', () => {
    const pages = [
        page({ slug: 'due' }),
        page({ slug: 'failed', status: 'failed' }),
        page({ slug: 'later', deliverAt: '2026-07-06T17:00:00.000Z' }),
        page({ slug: 'working', status: 'working' }),
        page({ slug: 'done', status: 'done' }),
    ]
    expect(needsYouCount(pages, NOW)).toBe(2)
})

test('pageExcerpt: the first line of the body, in plain words', () => {
    const of = (body: string) => pageExcerpt({ title: 'Reply drafts', body })
    expect(of('\n\n**Jane** asked about the [budget](https://x.y).\n\nMore.')).toBe('Jane asked about the budget.')
    expect(of('# Reply drafts\n\nThree are ready.')).toBe('Three are ready.')
    expect(of('- first item\n- second item')).toBe('first item')
    expect(of('')).toBe('')
    expect(pageExcerpt({ title: 'x' } as DaemonPage)).toBe('')
})

test('pageArrivals: the first look calls nothing new and remembers what is due', () => {
    expect(pageArrivals([page({ slug: 'old' })], null, null)).toEqual({ fresh: [], seen: ['.daemon/pages/old.md'] })
})

test('pageArrivals: pages not due at the last look are new, newest first', () => {
    const old = page({ slug: 'old' })
    const a = page({ slug: 'a', createdAt: '2026-07-06T09:00:00.000Z' })
    const b = page({ slug: 'b', createdAt: '2026-07-05T09:00:00.000Z', deliverAt: '2026-07-06T11:00:00.000Z' })
    const { fresh, seen } = pageArrivals([old, a, b], [old.path], [old.path])
    expect(fresh.map(p => p.slug)).toEqual(['b', 'a'])
    expect(pageArrivals([old, a, b], seen, seen).fresh).toEqual([])
})

test('pageArrivals: a page that left the list and came back is new again', () => {
    const p = page({ slug: 'asked' })
    const gone = pageArrivals([], [p.path], [p.path])
    expect(pageArrivals([p], gone.seen, []).fresh).toEqual([p])
})

test('a page closed in the sidebar stays off it until it stops being due', () => {
    const [a, b] = [page({ slug: 'a' }), page({ slug: 'b' })]
    expect(pagesNotClosed([a, b], [a.path])).toEqual([b])
    expect(forgetLeft([a.path], [a, b], [a.path, b.path])).toEqual([a.path])
    // answered, then handed back with a question: it shows again
    expect(pagesNotClosed([a, b], forgetLeft([a.path], [b], [a.path, b.path]))).toEqual([a, b])
    // closing it there answers nothing
    expect(needsYouCount([a, b], NOW)).toBe(2)
})

test('a window that has not seen a page yet leaves it on the shared record', () => {
    const [old, fresh] = [page({ slug: 'old' }), page({ slug: 'new' })]
    const record = [old.path, fresh.path]
    expect(pageArrivals([old], record, [old.path]).seen).toEqual(record)
    // the first look of a window prunes what is gone
    expect(pageArrivals([old], record, null).seen).toEqual([old.path])
})

test('a page handed back with a question is new even when nobody saw it leave', () => {
    const p = page({ slug: 'a' })
    const asked = { ...p, thread: [{ from: 'you' as const, text: 'why?', at: p.createdAt, via: 'email' as const }] }
    expect(pagesNotClosed([asked], [pageKey(p)])).toEqual([asked])
    expect(pageArrivals([asked], [pageKey(p)], [pageKey(p)]).fresh).toEqual([asked])
})
