// Visual spec for <SwitcherBar> — the in-window Cmd+O switcher: the app's ONE search surface,
// unifying fuzzy file-name matches, keyword content matches (POST /search), and a one-shot
// Bismuth AI escalation (POST /search-prompt) in a single navigable list. See the component's
// own file-level comment for the full shape; this file exercises each of its phases for real.
//
// FIXTURE SEAM #1 — the file list. SwitcherBar reads from the module-level `vaultTree()` cache
// (treeStore.ts), refreshing it itself on every mount via `refreshVaultTree()` (`GET /tree`).
// Each story below layers `setTransport(fakeTransport({ tree: TREE }))` BEFORE rendering, same
// pattern as FileTree.stories.tsx, so the mount-time refresh populates the shared cache with
// fixture data instead of the global default (SAMPLE_ROWS-derived, which is fine too but this
// gives a richer set of names to fuzzy-match against).
//
// FIXTURE SEAM #2 — content search + AI. `fakeTransport`'s `postJson` only understands `/rows`
// and throws "unhandled POST(json) ..." on anything else (see ui/_fakeTransport.ts) — which
// SwitcherBar's content search silently swallows (best-effort) but which would reject the AI
// promise. Stories that need `/search` or `/search-prompt` to actually resolve wrap the fake
// with a small postJson override rather than fabricating a bespoke transport.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
import { SwitcherBar } from './SwitcherBar'
import { setTransport, type Transport } from '../api'
import { settings, setSettings } from '../settings'
import { fakeTransport } from '../ui/_fakeTransport'
import { assertListboxStructure } from '../ui/_listboxAssertions'
import type { TreeEntry } from '../../../core/src/graph'
import type { SearchResult } from '../searchOpts'

const meta = {
    title: 'Palette/SwitcherBar',
    component: SwitcherBar,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SwitcherBar>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}

const TREE: TreeEntry[] = [
    { path: 'projects', kind: 'dir' },
    { path: 'projects/Internship.md', kind: 'file' },
    { path: 'projects/Project Roadmap.md', kind: 'file' },
    { path: 'reading', kind: 'dir' },
    { path: 'reading/Essay.md', kind: 'file' },
    { path: 'reading/Reading List.md', kind: 'file' },
    { path: 'Housing.md', kind: 'file' },
    { path: 'Budget.sheet', kind: 'file' },
]

/** Layers `/search` and/or `/search-prompt` responses onto the shared fakeTransport (which
 *  otherwise throws on both) — same "wrap the shared fake" approach TemplatePalette's
 *  `/templates` story uses. `search`/`searchPrompt` may each be a fixed result, an Error to
 *  reject with, or omitted to keep the fake's default throw (best-effort content search still
 *  degrades fine; an omitted `searchPrompt` only matters for stories that trigger it). */
function withSearch(opts: {
    search?: SearchResult[] | ((body: { snippetLimit?: number }) => SearchResult[])
    searchPrompt?: SearchResult[] | Error | 'pending'
}): Transport {
    const base = fakeTransport({ tree: TREE })
    return {
        ...base,
        postJson: async <T,>(path: string, body: unknown): Promise<T> => {
            if (path === '/search' && opts.search)
                return (
                    typeof opts.search === 'function'
                        ? opts.search(body as { snippetLimit?: number })
                        : opts.search
                ) as unknown as T
            if (path === '/search-prompt') {
                if (opts.searchPrompt === 'pending')
                    return new Promise<T>(() => {}) // never resolves — the loading phase
                if (opts.searchPrompt instanceof Error) throw opts.searchPrompt
                if (opts.searchPrompt) return opts.searchPrompt as unknown as T
            }
            return base.postJson<T>(path, body)
        },
    }
}

function typeQuery(canvasElement: HTMLElement, text: string) {
    const canvas = within(canvasElement)
    const input = canvas.getByPlaceholderText(
        'files and notes',
    )
    return userEvent.type(input, text)
}

/** Open, empty query — the pre-warmed file list at rest, unfiltered (frecency order; a fresh
 *  Storybook session has no history, so incoming tree order). This is what the switcher shows
 *  the instant it opens, before any keystroke. */
export const Default: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => assertListboxStructure(canvasElement))
    },
}

/** A fuzzy filename query narrows the list and highlights the matched characters — the same
 *  Highlight component PaletteModal uses. Unreachable declaratively (query is an internal
 *  signal), so `play` types it the way a person would. */
export const FilteredFileMatches: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'road')
        // The matched row's label is fuzzy-highlighted (Highlight in PaletteModal.tsx wraps each
        // matched run in its own <span>), so "Roadmap" is never one contiguous text node — a
        // getByText copy query can't see across the split. The row carries a stable testid keyed
        // by the file path; assert on ITS textContent, which does concatenate every descendant.
        await waitFor(() => {
            const row = within(canvasElement).getByTestId(
                'palette-row-projects/Project Roadmap.md',
            )
            expect(row.textContent).toContain('Roadmap')
        })
        assertListboxStructure(canvasElement)
    },
}

/** Keyword content matches under the "in note text // 1 note" divider — a note whose BODY
 *  matches but whose NAME doesn't. Debounced (150ms), so `play` waits for the section to
 *  actually appear. */
export const ContentMatches: Story = {
    render: () => {
        setTransport(
            withSearch({
                search: [
                    {
                        path: 'journal/2026-08-10.md',
                        matchCount: 2,
                        snippets: [
                            {
                                line: 4,
                                before: 'Talked through the ',
                                match: 'offsite',
                                after: ' agenda with the team.',
                            },
                        ],
                    },
                ],
            }),
        )
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'offsite')
        await waitFor(
            () =>
                expect(
                    within(canvasElement).getByText('in note text // 1 note'),
                ).toBeInTheDocument(),
            { timeout: 2000 },
        )
        // The section header sits BETWEEN two listboxes, never inside one.
        assertListboxStructure(canvasElement)
    },
}

/** A note with four matching lines: the switcher asks for three snippets per note, so the row
 *  counts 4, shows three lines and ends in `+1 more`; clicking it fetches the rest in place. The
 *  fake honours the request's snippet limit the way POST /search does. */
const DUE_LINES = [
    { line: 6, before: '- [ ] send the rent check [', after: '-01-02]' },
    { line: 7, before: '- [ ] renew the lease [', after: '-01-15] [high]' },
    { line: 9, before: '- [ ] file the quarterly taxes [', after: '-01-15]' },
    { line: 12, before: '- [ ] book the dentist [', after: '-02-03]' },
]
const renderMoreMatches = () => {
        setTransport(
            withSearch({
                search: body => [
                    {
                        path: 'Housing.md',
                        matchCount: DUE_LINES.length,
                        snippets: DUE_LINES.slice(0, body.snippetLimit ?? 20).map(
                            l => ({ ...l, match: 'due 2026' }),
                        ),
                    },
                ],
            }),
        )
        return <SwitcherBar onClose={noop} openFile={noop} />
}
const showMoreLine = async (canvasElement: HTMLElement) => {
    await typeQuery(canvasElement, 'due 2026')
    const more = await waitFor(
        () => within(canvasElement).getByTestId('search-result-more'),
        { timeout: 2000 },
    )
    expect(more.textContent).toBe('+1 more')
    return more
}
export const MoreMatchesInANote: Story = {
    render: renderMoreMatches,
    play: async ({ canvasElement }) => {
        await showMoreLine(canvasElement)
    },
}

/** The same note after its `+1 more` line is clicked: all four lines, and no more line. */
export const MoreMatchesExpanded: Story = {
    render: renderMoreMatches,
    play: async ({ canvasElement }) => {
        await userEvent.click(await showMoreLine(canvasElement))
        await waitFor(() => {
            const group = within(canvasElement).getByTestId('search-result')
            expect(group.textContent).toContain('book the dentist')
            expect(
                within(canvasElement).queryByTestId('search-result-more'),
            ).toBeNull()
        })
    },
}

/** 120 matching notes — every one is reachable, not just the first 50 (the old `RESULT_LIMIT`
 *  cap this fix removes). The header counts all 120; only 50 cards render at first (a page,
 *  see `CONTENT_PAGE` in switcherModel.ts). Walking the keyboard highlight down to the 50th
 *  (last-rendered) row grows the page to 100 — asserted via `waitFor` on the card count, never
 *  a sleep, since the growth is a synchronous effect off the nav index. */
export const ManyContentMatches: Story = {
    render: () => {
        setTransport(
            withSearch({
                search: Array.from({ length: 120 }, (_, i) => ({
                    path: `notes/note-${i}.md`,
                    matchCount: 7,
                    snippets: [
                        {
                            line: 1,
                            before: 'This note mentions the ',
                            match: 'roadmap',
                            after: ' three separate times.',
                        },
                        {
                            line: 5,
                            before: 'Another ',
                            match: 'roadmap',
                            after: ' reference further down.',
                        },
                        {
                            line: 9,
                            before: 'And a third ',
                            match: 'roadmap',
                            after: ' mention here.',
                        },
                    ],
                })),
            }),
        )
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        // A query built from letters absent from every TREE path/label (no z/q/x/w/k/v in the
        // fixture above) so it fuzzy-matches ZERO file rows — every ArrowDown below lands
        // directly on a content row, with no file-row section to walk through first.
        await typeQuery(canvasElement, 'zqxwkv')
        await waitFor(
            () =>
                expect(
                    within(canvasElement).getByText(
                        'in note text // 120 notes',
                    ),
                ).toBeInTheDocument(),
            { timeout: 2000 },
        )
        const cardCount = () =>
            canvasElement.querySelectorAll('[data-testid="search-result"]')
                .length
        await waitFor(() => expect(cardCount()).toBe(50), { timeout: 2000 })
        // Walk the keyboard highlight down to the 50th (last-rendered) row.
        for (let i = 0; i < 49; i++)
            await userEvent.keyboard('{ArrowDown}')
        await waitFor(() => expect(cardCount()).toBe(100), { timeout: 2000 })
    },
}

/** Mid-word matching: a note containing only "research" surfaces for the query "earch", with
 *  just the matched substring highlighted inside the word — proving the switcher renders a
 *  backend snippet whose `match` isn't a whole word without assuming anything about word
 *  boundaries. */
export const MidWordMatch: Story = {
    render: () => {
        setTransport(
            withSearch({
                search: [
                    {
                        path: 'reading/Essay.md',
                        matchCount: 1,
                        snippets: [
                            {
                                line: 2,
                                before: 'Still deep in res',
                                match: 'earch',
                                after: ' for the essay.',
                            },
                        ],
                    },
                ],
            }),
        )
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'earch')
        await waitFor(() => {
            const mark = within(canvasElement).getByText('earch')
            expect(mark).toBeInTheDocument()
        })
    },
}

/** A question-shaped query (3+ words) with zero rows — the empty-state CTA offering "Press
 *  Enter to ask Bismuth AI", replacing the plain "No matching files" message. */
export const NoMatchesAskAiCta: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: [] }))
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'what did I decide about the lease')
        // The hint text is split by an inline <Kbd combo="Enter" /> (it renders ↵), so it is never one contiguous
        // text node — a getByText copy query can't see across the split (RTL's own node-text
        // extraction only looks at an element's direct text-node children). The button carries
        // a stable testid; assert on ITS textContent, which does concatenate every descendant,
        // so this still proves the real copy renders.
        await waitFor(() => {
            const cta = within(canvasElement).getByTestId('switcher-ask-ai-cta')
            expect(cta.textContent).toContain(
                'Press ↵ to ask Bismuth AI about your vault',
            )
        })
    },
}

/** A ONE-WORD zero-result search. This used to show a plain "No matching files" with no AI option
 *  at all — the gap the user reported ("if theres no search results, im not seeing the search with
 *  ai option anymore"). The CTA must appear here exactly as it does for a long question. */
export const NoMatchesShortQueryAskAiCta: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: [] }))
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'meetign')
        // The hint text is split by an inline <Kbd combo="Enter" /> (it renders ↵), so a getByText copy query cannot
        // see across the split — assert on the button's textContent, which concatenates every
        // descendant. Same reasoning as NoMatchesAskAiCta above.
        await waitFor(() => {
            const cta = within(canvasElement).getByTestId('switcher-ask-ai-cta')
            expect(cta.textContent).toContain(
                'Press ↵ to ask Bismuth AI about your vault',
            )
        })
        // And the plain empty state it replaced is genuinely gone, not merely also present.
        expect(
            within(canvasElement).queryByText('No matching files', {
                selector: 'div:not([data-search-empty-title])',
            }),
        ).toBeNull()
    },
}

/** The AI turn in flight (`/search-prompt` never resolves) — the loading panel, reached by
 *  actually clicking the CTA from `NoMatchesAskAiCta`'s state. */
export const AskAiLoading: Story = {
    render: () => {
        setTransport(withSearch({ search: [], searchPrompt: 'pending' }))
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'what did I decide about the lease')
        const cta = await within(canvasElement).findByTestId(
            'switcher-ask-ai-cta',
        )
        await userEvent.click(cta)
        await waitFor(() =>
            expect(
                within(canvasElement).getByText(
                    'Searching your vault with Bismuth AI…',
                ),
            ).toBeInTheDocument(),
        )
    },
}

/** The AI turn resolved with results — rendered as the same `.sresult` snippet cards keyword
 *  content matches use (SearchResultRows.tsx), each carrying the AI's one-line `reason`. */
export const AskAiResults: Story = {
    render: () => {
        setTransport(
            withSearch({
                search: [],
                searchPrompt: [
                    {
                        path: 'Housing.md',
                        matchCount: 1,
                        reason: 'Mentions signing the new lease and the move-in date.',
                        snippets: [
                            {
                                line: 12,
                                before: 'We decided to ',
                                match: 'sign the 12-month lease',
                                after: ' starting September 1st.',
                            },
                        ],
                    },
                ],
            }),
        )
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'what did I decide about the lease')
        const cta = await within(canvasElement).findByTestId(
            'switcher-ask-ai-cta',
        )
        await userEvent.click(cta)
        // SearchResultRows renders the result title via splitPath, which strips the extension
        // (SearchResultRows.tsx) — the card shows "Housing", never "Housing.md".
        await waitFor(() =>
            expect(
                within(canvasElement).getByText('Housing', {
                    exact: false,
                }),
            ).toBeInTheDocument(),
        )
        assertListboxStructure(canvasElement)
    },
}

/** The AI turn rejected — the error panel, with the backend's own message surfaced verbatim
 *  (400 when Claude Code isn't installed, 500 on a model failure). */
export const AskAiError: Story = {
    render: () => {
        setTransport(
            withSearch({
                search: [],
                searchPrompt: new Error(
                    'Claude Code is not installed on this machine',
                ),
            }),
        )
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'what did I decide about the lease')
        const cta = await within(canvasElement).findByTestId(
            'switcher-ask-ai-cta',
        )
        await userEvent.click(cta)
        await waitFor(() =>
            expect(
                within(canvasElement).getByText(
                    'Claude Code is not installed on this machine',
                ),
            ).toBeInTheDocument(),
        )
    },
}

// Fresh spies per render, read back by the play below (a render fn takes no args here).
let pickOpenFile = fn()
let pickOnClose = fn()

/** Clicking a file row with the POINTER opens that file and closes the switcher. The other
 *  stories only render rows — which is how a dropped `onClick` (PaletteRow's prop is `onPick`)
 *  shipped: every row painted, none responded. This one presses a row the way a mouse user does
 *  and asserts the commit, so a dead click fails it. */
export const ClickFileRowOpensIt: Story = {
    render: () => {
        setTransport(fakeTransport({ tree: TREE }))
        pickOpenFile = fn()
        pickOnClose = fn()
        return <SwitcherBar onClose={pickOnClose} openFile={pickOpenFile} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'road')
        const row = await within(canvasElement).findByTestId(
            'palette-row-projects/Project Roadmap.md',
        )
        await userEvent.click(row)
        await waitFor(() =>
            expect(pickOpenFile).toHaveBeenCalledWith(
                'projects/Project Roadmap.md',
                undefined,
            ),
        )
        expect(pickOnClose).toHaveBeenCalledTimes(1)
    },
}

/** A rebound `ui-confirm` replaces Enter: Enter does nothing, the bound chord asks the AI. */
export const ReboundConfirmKey: Story = {
    render: () => {
        setTransport(withSearch({ search: [], searchPrompt: 'pending' }))
        return <SwitcherBar onClose={noop} openFile={noop} />
    },
    play: async ({ canvasElement }) => {
        const original = settings.keybindings['ui-confirm']
        setSettings('keybindings', 'ui-confirm', 'Alt+Enter')
        try {
            const canvas = within(canvasElement)
            const asking = () => canvas.queryByText('Searching your vault with Bismuth AI…')
            await typeQuery(canvasElement, 'zzzz qqqq')
            await canvas.findByTestId('switcher-ask-ai-cta')
            await userEvent.keyboard('{Enter}')
            await expect(asking()).toBeNull()
            await userEvent.keyboard('{Alt>}{Enter}{/Alt}')
            await waitFor(() => expect(asking()).not.toBeNull())
        } finally {
            setSettings('keybindings', 'ui-confirm', original)
        }
    },
}

/** Words written by hand are found beside typed ones, in a note, a drawing and a PDF. Enter on the first
 *  opens the page they are on. */
let openedAt: unknown[] = []
export const HandwritingMatches: Story = {
    render: () => {
        openedAt = []
        setTransport(
            withSearch({
                search: [
                    { path: 'sketches/floor plan.draw', matchCount: 1, snippets: [{ line: 1, before: 'desks by the window, ', match: 'offsite', after: ' room upstairs', ink: true, page: 2 }] },
                    { path: 'papers/venue contract.pdf', matchCount: 1, snippets: [{ line: 1, before: 'check against the ', match: 'offsite', after: ' dates', ink: true, page: 14 }] },
                    { path: 'journal/2026-08-10.md', matchCount: 1, snippets: [{ line: 4, before: 'talked through the ', match: 'offsite', after: ' agenda with the team' }] },
                ],
            }),
        )
        return <SwitcherBar onClose={noop} openFile={(path, place) => openedAt.push([path, place])} />
    },
    play: async ({ canvasElement }) => {
        await typeQuery(canvasElement, 'offsite')
        await waitFor(
            () => expect(within(canvasElement).getByText('in note text and handwriting // 3 files')).toBeInTheDocument(),
            { timeout: 2000 },
        )
        assertListboxStructure(canvasElement)
        await userEvent.keyboard('{Enter}')
        await expect(openedAt).toEqual([['sketches/floor plan.draw', { page: 2 }]])
    },
}
