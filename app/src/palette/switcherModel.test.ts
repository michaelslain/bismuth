import { describe, expect, it, test } from 'bun:test'
import {
    visibleContent,
    planSwitcherEnter,
    contentRenderLimit,
    CONTENT_PAGE,
    withMoreSnippets,
    type ContentHits,
    type SwitcherEnterState,
} from './switcherModel'
import type { SearchResult } from '../searchOpts'

const result = (path: string): SearchResult => ({
    path,
    matchCount: 1,
    snippets: [],
})
const hits = (query: string, ...paths: string[]): ContentHits => ({
    query,
    results: paths.map(result),
})

describe('visibleContent — freshness + dedupe for the unified list', () => {
    test('a file whose name matches keeps its row for a match in handwriting', () => {
        const ink = { path: 'plan.pdf', matchCount: 1, snippets: [{ line: 1, before: '', match: 'plan', after: '', ink: true as const, page: 14 }] }
        expect(visibleContent({ query: 'plan', results: [ink] }, 'plan', ['plan.pdf'])).toEqual([ink])
    })

    it('returns nothing when no content search has run yet', () => {
        expect(visibleContent(null, 'apples', [])).toEqual([])
    })

    it('returns the stored results when they were computed for exactly the current query', () => {
        expect(
            visibleContent(hits('apples', 'a.md', 'b.md'), 'apples', []),
        ).toEqual([result('a.md'), result('b.md')])
    })

    it('hides STALE results — stored rows belong to a prior query (the reopened-#8 bug family)', () => {
        // The user refined "apples" -> "apples pie"; the debounced search for the new text hasn't
        // resolved. The old rows must not render (or be Enter-openable) under the new query.
        expect(
            visibleContent(hits('apples', 'a.md'), 'apples pie', []),
        ).toEqual([])
    })

    it('dedupes: a note already shown as a file-name match is dropped from the content rows', () => {
        expect(
            visibleContent(hits('q', 'a.md', 'b.md', 'c.md'), 'q', ['b.md']),
        ).toEqual([result('a.md'), result('c.md')])
    })

    it("preserves the backend's ranked order of the surviving rows", () => {
        expect(
            visibleContent(hits('q', 'z.md', 'a.md', 'm.md'), 'q', []).map(
                r => r.path,
            ),
        ).toEqual(['z.md', 'a.md', 'm.md'])
    })

    it('query comparison is exact (whitespace differences count as a different query)', () => {
        expect(visibleContent(hits('q ', 'a.md'), 'q', [])).toEqual([])
    })
})

describe('contentRenderLimit — incremental paging over every content row', () => {
    it('grows by CONTENT_PAGE when the active index reaches the last rendered row', () => {
        expect(contentRenderLimit(CONTENT_PAGE, CONTENT_PAGE - 1, 120)).toBe(
            CONTENT_PAGE * 2,
        )
    })

    it('does not grow while the active index is mid-page', () => {
        expect(contentRenderLimit(CONTENT_PAGE, 10, 120)).toBe(CONTENT_PAGE)
        expect(contentRenderLimit(CONTENT_PAGE, 0, 120)).toBe(CONTENT_PAGE)
        // Nothing active in the content section at all (e.g. a file row is highlighted).
        expect(contentRenderLimit(CONTENT_PAGE, -1, 120)).toBe(CONTENT_PAGE)
    })

    it('clamps the grown limit to the total row count', () => {
        expect(contentRenderLimit(CONTENT_PAGE, CONTENT_PAGE - 1, 60)).toBe(60)
    })

    it('does not shrink when the total drops', () => {
        expect(contentRenderLimit(CONTENT_PAGE, 5, 20)).toBe(CONTENT_PAGE)
    })

    it('handles no active content index with a zero total (fresh query, no results yet)', () => {
        expect(contentRenderLimit(CONTENT_PAGE, -3, 0)).toBe(CONTENT_PAGE)
    })

    it('never exceeds total across repeated boundary hits', () => {
        let limit = CONTENT_PAGE
        limit = contentRenderLimit(limit, limit - 1, 120)
        expect(limit).toBe(100)
        limit = contentRenderLimit(limit, limit - 1, 120)
        expect(limit).toBe(120)
        // A further boundary hit at the true end must not overshoot.
        limit = contentRenderLimit(limit, limit - 1, 120)
        expect(limit).toBe(120)
    })
})

describe('planSwitcherEnter — the unified Enter matrix', () => {
    const state = (
        s: Partial<SwitcherEnterState> = {},
    ): SwitcherEnterState => ({
        hasQuery: true,
        rowCount: 0,
        aiPhase: 'idle',
        ...s,
    })

    it('commits the highlighted row when any rows are showing (file, content, or AI results)', () => {
        expect(planSwitcherEnter(state({ rowCount: 3 }))).toBe('commit')
        expect(planSwitcherEnter(state({ rowCount: 1 }))).toBe(
            'commit',
        )
        expect(
            planSwitcherEnter(state({ rowCount: 2, aiPhase: 'results' })),
        ).toBe('commit')
    })

    it('commits the frecent-list row even with an empty query (Cmd+O then Enter)', () => {
        expect(planSwitcherEnter(state({ hasQuery: false, rowCount: 5 }))).toBe(
            'commit',
        )
    })

    // planSwitcherEnter never sees the query TEXT, only hasQuery: boolean — so word-count
    // coverage (a one-word zero-result search still offers AI) lives in switcherAi.test.ts
    // (shouldOfferAiEscalation('meetign', 0) -> true), not here. Do not re-add it here.
    it('escalates a zero-row query to Bismuth AI', () => {
        expect(planSwitcherEnter(state({ rowCount: 0 }))).toBe(
            'ask-ai',
        )
    })

    it('does nothing for an empty query with zero rows', () => {
        expect(
            planSwitcherEnter(
                state({ hasQuery: false, rowCount: 0 }),
            ),
        ).toBe('none')
    })

    it('swallows Enter while an AI turn is in flight (no double-fire)', () => {
        expect(
            planSwitcherEnter(state({ aiPhase: 'loading' })),
        ).toBe('none')
        expect(
            planSwitcherEnter(state({ aiPhase: 'loading', rowCount: 4 })),
        ).toBe('none')
        expect(
            planSwitcherEnter(state({ aiPhase: 'loading', forceAi: true })),
        ).toBe('none')
    })

    it('retries the AI on Enter from the error panel', () => {
        expect(
            planSwitcherEnter(
                state({ aiPhase: 'error', rowCount: 0 }),
            ),
        ).toBe('ask-ai')
    })

    it('does nothing on Enter from the AI empty-results panel (zero AI rows)', () => {
        expect(
            planSwitcherEnter(
                state({ aiPhase: 'results', rowCount: 0 }),
            ),
        ).toBe('none')
    })

    describe('forceAi (Cmd/Ctrl+Enter) — the always-reachable AI path folded in from the Search tab', () => {
        it('reaches the AI even when rows are showing (the previously-unreachable case)', () => {
            expect(
                planSwitcherEnter(state({ rowCount: 7, forceAi: true })),
            ).toBe('ask-ai')
        })

        it('reaches the AI via forceAi at zero rows, regardless of query length (no word-count gate applies)', () => {
            expect(
                planSwitcherEnter(
                    state({ rowCount: 0, forceAi: true }),
                ),
            ).toBe('ask-ai')
        })

        it('re-asks from the results/error phases', () => {
            expect(
                planSwitcherEnter(
                    state({ aiPhase: 'results', rowCount: 2, forceAi: true }),
                ),
            ).toBe('ask-ai')
            expect(
                planSwitcherEnter(state({ aiPhase: 'error', forceAi: true })),
            ).toBe('ask-ai')
        })

        it('still does nothing on an empty query', () => {
            expect(
                planSwitcherEnter(
                    state({ hasQuery: false, rowCount: 0, forceAi: true }),
                ),
            ).toBe('none')
        })
    })
})

// ── withMoreSnippets ────────────────────────────────────────────────────────
const snip = (line: number) => ({ line, before: '', match: 'due 2026', after: '' })

test('withMoreSnippets swaps in the fuller set for that note only', () => {
    const stored = {
        query: 'due 2026',
        results: [
            { path: 'a.md', matchCount: 4, snippets: [snip(1), snip(2), snip(3)] },
            { path: 'b.md', matchCount: 5, snippets: [snip(1), snip(2), snip(3)] },
        ],
    }
    const fuller = [
        { path: 'b.md', matchCount: 5, snippets: [1, 2, 3, 4, 5].map(snip) },
        { path: 'a.md', matchCount: 4, snippets: [1, 2, 3, 4].map(snip) },
    ]
    const next = withMoreSnippets(stored, 'due 2026', fuller, 'a.md')
    expect(next?.results[0]?.snippets.map(s => s.line)).toEqual([1, 2, 3, 4])
    expect(next?.results[1]?.snippets).toHaveLength(3)
})

test('withMoreSnippets leaves hits from another query alone', () => {
    const stored = { query: 'due', results: [] }
    expect(withMoreSnippets(stored, 'due 2026', [], 'a.md')).toBe(stored)
    expect(withMoreSnippets(null, 'due', [], 'a.md')).toBeNull()
})
