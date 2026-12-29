// Visual spec for <SearchResultRows> — the `.sresult` result rows shared by the Cmd+O switcher's
// keyword-content and Bismuth-AI result lists (palette/SwitcherBar.tsx). Pure props in
// (SearchResult[], app/src/searchOpts.ts) + callbacks out; no IO.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import { SearchResultRows } from './SearchResultRows'
import type { SearchResult } from './searchOpts'
import Text from './ui/Text'

const KEYWORD_RESULTS: SearchResult[] = [
    {
        path: 'reading/Weekly Review.md',
        matchCount: 2,
        snippets: [
            {
                line: 4,
                before: 'Finished the ',
                match: 'roadmap',
                after: ' draft and sent it for review.',
            },
            {
                line: 11,
                before: "Next week's ",
                match: 'roadmap',
                after: ' work starts with the API design.',
            },
        ],
    },
    {
        path: 'projects/Q3 Planning.md',
        matchCount: 1,
        snippets: [
            {
                line: 22,
                before: 'See the ',
                match: 'roadmap',
                after: ' note for the full timeline.',
            },
        ],
    },
]

/** The AI prompt-search path (/search-prompt) sets `reason` — a one-line rationale rendered
 *  as a faint caption; the literal keyword path never sets it. */
const AI_RESULTS: SearchResult[] = [
    {
        path: 'Housing.md',
        matchCount: 1,
        reason: 'Mentions the lease renewal deadline you asked about.',
        snippets: [
            {
                line: 3,
                before: 'The ',
                match: 'lease renewal',
                after: ' deadline is September 1st.',
            },
        ],
    },
]

/** A long paragraph match (the lead-in is shortened so the match lands on line one, the tail is
 *  clamped to two lines), a deep folder path that must ellipsize before the count, and a
 *  three-digit line number spilling into the inset rather than shoving the text. */
const LONG_RESULTS: SearchResult[] = [
    {
        path: 'dreams/2024-11-16 dream.md',
        matchCount: 1,
        snippets: [
            {
                line: 7,
                before:
                    'uff. Overall just very odd structure of the dorm. We also lived very close to a ',
                match: 'chicken',
                after: ' place for some reason and met some people that I have no idea who they are. I am still with Cole when this is happening.',
            },
        ],
    },
    {
        path: 'archive/school 2025/classes/CYPLAN 115/notes/2025-10-16 Reading Response.md',
        matchCount: 12,
        snippets: [
            {
                line: 124,
                before: 'factories → Japan bans Chinese ',
                match: 'chicken',
                after: ' → Buys from Thai CP factories → CP profits',
            },
        ],
    },
]

const meta = {
    title: 'App/SearchResultRows',
    component: SearchResultRows,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof SearchResultRows>

export default meta
type Story = StoryObj<typeof meta>

/** Plain keyword-match results — two files, each with its own snippet(s). */
export const Default: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <SearchResultRows results={KEYWORD_RESULTS} onOpen={() => {}} />
        </div>
    ),
    /* THE COMPUTED-VALUE CHECK for the CSS-order risk Task 6 left here. `ui/Label` composes `ui/Text`,
       whose `.text { margin: 0 }` has the same specificity as a bare `.sresult-count { margin-left }` on
       a Label — so which won was a stylesheet-order accident no screenshot shows. The count is no
       longer a Label with a margin of its own: it rides PaletteRow's shortcut slot, whose
       `.palette-sub + .palette-shortcut` rule is scoped under `.palette-row` (0,3,0) and outranks
       `.text` whatever the source order. This reads the COMPUTED values on every row to prove it: the
       count's margin-left is non-zero, the crumb keeps its padding-left, and the gap actually painted
       between crumb and count equals that margin plus the row's own gap. (The crumb's own `margin-left: auto` computes to 0
       here — the title's `flex: 1` takes the free space first — so its padding is the real gap.) */
    play: async ({ canvasElement }) => {
        const rows = within(canvasElement).getAllByRole('option')
        await expect(rows).toHaveLength(KEYWORD_RESULTS.length)
        for (const [i, row] of rows.entries()) {
            const count = row.lastElementChild as HTMLElement
            const crumb = count.previousElementSibling as HTMLElement
            await expect(count.textContent).toBe(
                String(KEYWORD_RESULTS[i].matchCount),
            )
            await expect(crumb.textContent).toMatch(/^\/\/ .+\/$/)
            const margin = parseFloat(getComputedStyle(count).marginLeft)
            await expect(margin).toBeGreaterThan(0)
            await expect(
                parseFloat(getComputedStyle(crumb).paddingLeft),
            ).toBeGreaterThan(0)
            await expect(
                count.getBoundingClientRect().left -
                    crumb.getBoundingClientRect().right,
            ).toBeCloseTo(margin + parseFloat(getComputedStyle(row).columnGap), 0)
        }
    },
}

/** An AI-prompt result: the rationale caption above the matched snippet. */
export const WithAiReason: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <SearchResultRows results={AI_RESULTS} onOpen={() => {}} />
        </div>
    ),
}

/** Keyboard-nav highlight: `selected` marks a row (the switcher walks these with Up/Down). */
export const SelectedRow: Story = {
    render: () => {
        const [selected, setSelected] = createSignal(1)
        return (
            <div style={{ width: '420px' }}>
                <SearchResultRows
                    results={KEYWORD_RESULTS}
                    selected={selected()}
                    onOpen={() => {}}
                    onRowPointerMove={i => setSelected(i)}
                />
            </div>
        )
    },
}

/** Long snippet + deep folder: the two-line clamp, the shortened lead-in and the path ellipsis. */
export const LongSnippetAndPath: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <SearchResultRows results={LONG_RESULTS} onOpen={() => {}} />
        </div>
    ),
}

/** No results — the switcher renders nothing (an empty <For>); shown here as the same empty
 *  container the real switcher list sits in, so the "nothing to see" state is explicit. */
export const Empty: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <SearchResultRows results={[]} onOpen={() => {}} />
            <Text as="div" size="body" tone="muted">
                (no rows render)
            </Text>
        </div>
    ),
}

/** A note whose count runs past its snippets ends in a `+N more` line; clicking it here swaps in
 *  the rest, as the switcher does after fetching them. */
export const MoreLine: Story = {
    render: () => {
        const all = [
            [6, 'pay the rent'],
            [7, 'renew the lease'],
            [9, 'file the quarterly taxes'],
            [12, 'book the dentist'],
        ].map(([line, task]) => ({
            line: line as number,
            before: `- [ ] ${task} [`,
            match: 'due 2026',
            after: '-01-15]',
        }))
        const [shown, setShown] = createSignal(3)
        return (
            <div style={{ width: '420px' }}>
                <SearchResultRows
                    results={[
                        {
                            path: 'Housing.md',
                            matchCount: all.length,
                            snippets: all.slice(0, shown()),
                        },
                    ]}
                    onOpen={() => {}}
                    onMore={() => setShown(all.length)}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const more = within(canvasElement).getByTestId('search-result-more')
        await expect(more.textContent).toBe('+1 more')
        more.click()
        await expect(
            within(canvasElement).queryByTestId('search-result-more'),
        ).toBeNull()
    },
}

/** Matches in handwriting: a pen stands where a typed match has its line number, and a page of a
 *  drawing or PDF is named before the words. Picking one hands on where it stands. */
const HANDWRITTEN_RESULTS: SearchResult[] = [
    {
        path: 'journal/2026-08-10.md',
        matchCount: 2,
        snippets: [
            { line: 4, before: 'talked through the ', match: 'offsite', after: ' agenda with the team' },
            { line: 9, before: 'ask about the ', match: 'offsite', after: ' budget', ink: true },
        ],
    },
    {
        path: 'sketches/floor plan.draw',
        matchCount: 1,
        snippets: [{ line: 1, before: 'desks by the window, ', match: 'offsite', after: ' room upstairs', ink: true, page: 2 }],
    },
    {
        path: 'papers/venue contract.pdf',
        matchCount: 1,
        snippets: [{ line: 1, before: 'check this against the ', match: 'offsite', after: ' dates before signing, and ask for the smaller room if they are taken', ink: true, page: 14 }],
    },
]
let opened: unknown[] = []
export const Handwriting: Story = {
    render: () => {
        opened = []
        return (
            <div style={{ width: '100%', 'max-width': '560px' }}>
                <SearchResultRows results={HANDWRITTEN_RESULTS} onOpen={(path, place) => opened.push([path, place])} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('p.2')).toBeInTheDocument()
        for (const words of [/talked through/, /ask about/, /desks by/]) await userEvent.click(canvas.getByRole('button', { name: words }))
        await expect(opened).toEqual([
            ['journal/2026-08-10.md', undefined],
            ['journal/2026-08-10.md', { line: 7 }],
            ['sketches/floor plan.draw', { page: 2 }],
        ])
    },
}
