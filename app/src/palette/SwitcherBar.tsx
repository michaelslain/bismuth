// app/src/palette/SwitcherBar.tsx
// The in-window Cmd+O switcher — the app's ONE search surface (#8, 7th round: "the search tab
// and the cmd+o should be the same thing. all of it should be how cmd+o works."). App enters
// "switcher mode": the knowledge graph expands to fill the window and THIS panel sits on the
// left. It unifies what used to be split across the Cmd+O switcher and the (now removed)
// ::search tab, in one list:
//
//   1. Fuzzy FILE-NAME matches (rankItems — same matching + frecency blend as the Cmd+P
//      palette). Enter/click switches to the file.
//   2. Keyword CONTENT matches (POST /search, debounced live) for notes whose BODY matches —
//      rendered as the same `.sresult` snippet cards the AI results use (SearchResultRows.tsx),
//      deduped against the file-name rows (switcherModel.ts). Enter/click opens the note.
//   3. Bismuth AI escalation (POST /search-prompt, one Haiku turn) on zero results: ANY
//      non-empty query with no rows offers "Press ↵ to ask Bismuth AI", naming the `ui-confirm` key (switcherAi.ts);
//      Cmd+Enter forces the AI from anywhere (the always-reachable path folded in from the old
//      Search tab). Loading/error/results render in this same panel.
//
// Up/Down walk the WHOLE list (file rows + content rows, or AI result rows), Enter commits the
// highlighted row (planSwitcherEnter), Esc leaves switcher mode. Every keystroke supersedes any
// in-flight AI turn (switcherAiReducer's generation guard). The visible result set is reported
// up (onResultsChange) so App lights up EVERY matching note in the backdrop graph.
import {
    createSignal,
    createMemo,
    createEffect,
    For,
    Show,
    onMount,
    onCleanup,
} from 'solid-js'
import { Icon } from '../icons/Icon'
import SearchBar from '../ui/SearchBar'
import Kbd from '../ui/ascii/Kbd'
import PlainButton from '../ui/PlainButton'
import IconTextButton from '../ui/IconTextButton'
import Text from '../ui/Text'
import Caret from '../ui/Caret'
import EmptyState, { Loading } from '../ui/EmptyState'
import { createMenuNav } from '../ui/popover/createMenuNav'
import { confirmModCombo, isConfirmKey, isConfirmModKey } from '../ui/widgetKeys'
import { comboText } from '../ui/ascii/parseCombo'
import { settings } from '../settings'
import { createPointerGuard } from './paletteNav'
import PaletteRow, { Highlight } from '../ui/PaletteRow'
import { rankItems, type Match } from './rankItems'
import { vaultFileItems } from './vaultFileItems'
import { refreshVaultTree, vaultTree } from '../treeStore'
import { loadFrecency, recordUse, scoreOf, fileKey } from '../frecency'
import { api } from '../api'
import { SearchResultRows } from '../SearchResultRows'
import {
    isNaturalLanguageQuery,
    shouldOfferAiEscalation,
    switcherAiReducer,
    initialSwitcherAiState,
    type SwitcherAiState,
} from './switcherAi'
import {
    visibleContent,
    planSwitcherEnter,
    contentRenderLimit,
    CONTENT_PAGE,
    MORE_SNIPPETS,
    withMoreSnippets,
    type ContentHits,
} from './switcherModel'
import type { SearchResult } from '../searchOpts'
import { placeOf, type SearchPlace } from '../searchPlace'
import { plural } from '../plural'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import switcherStyles from './SwitcherBar.module.css'

type Props = {
    onClose: () => void
    /** `place` is where a match in handwriting stands. */
    openFile: (path: string, place?: SearchPlace) => void
    // The visible result set's file paths — App maps them to graph node ids and lights up every
    // matching note in the backdrop graph. Fires on every change and on close (empty). Empty
    // while the query is blank (don't flood the graph with all frecent files before the user
    // has typed).
    onResultsChange?: (paths: string[]) => void
}

// How long a keystroke waits before firing the live content (keyword) search — same debounce
// the old Search tab used; the fuzzy file matching above it stays synchronous/instant.
const CONTENT_DEBOUNCE_MS = 150

export function SwitcherBar(props: Props) {
    const [query, setQuery] = createSignal('')
    let inputRef: HTMLInputElement | undefined
    let listRef: HTMLDivElement | undefined

    // Derive items reactively from the pre-warmed cache: the list paints immediately off the
    // last-known tree (no per-open fetch). Still kick a refresh so a missed SSE corrects fast.
    const items = createMemo(() => vaultFileItems(vaultTree()))
    // refreshVaultTree() rejects on a failed fetch (Task 5) — this is a fire-and-forget kick
    // (the switcher already painted off the pre-warmed cache above), so a failure here just
    // means the cache stays stale until the next successful refresh; it must not become an
    // unhandled rejection.
    void refreshVaultTree().catch(() => {})

    // Snapshot the frecency store once per open (fixed `now` — decay over the seconds the
    // switcher is visible is negligible): an empty query lists most-recently/frequently-opened
    // files first, and frecent files get boosted in fuzzy results (see rankItems blend).
    const store = loadFrecency()
    const now = Date.now()
    const frecency = (path: string) => scoreOf(store[fileKey(path)], now)

    // 1. Fuzzy file-name matches (instant, client-side).
    const fileRows = createMemo<Match[]>(() =>
        rankItems(items(), query(), frecency),
    )

    // 2. Keyword content matches: debounced POST /search, stored WITH the query they ran for so
    //    stale rows never render under a newer query (visibleContent — see switcherModel.ts).
    //    A generation counter drops late responses for superseded queries.
    const [contentHits, setContentHits] = createSignal<ContentHits | null>(null)
    let contentGen = 0
    let contentTimer: ReturnType<typeof setTimeout> | undefined
    const runContentSearch = (q: string) => {
        const gen = ++contentGen
        // 3 snippets per card is plenty to place a hit — the badge shows the note's TRUE total
        // occurrence count, which can exceed that.
        api.search(
            q,
            { caseSensitive: false, wholeWord: false, regex: false },
            3,
        )
            .then(r => {
                if (gen === contentGen) setContentHits({ query: q, results: r })
            })
            .catch(() => {
                /* content search is best-effort; the file rows + AI path still work */
            })
    }
    onCleanup(() => clearTimeout(contentTimer))

    // A note's `+N more` line: the same search with room for every snippet, swapped into that
    // note's row in place (withMoreSnippets drops it if the query has moved on).
    const loadMoreSnippets = (r: SearchResult) => {
        const q = contentHits()?.query
        if (q === undefined) return
        api.search(
            q,
            { caseSensitive: false, wholeWord: false, regex: false },
            Math.min(r.matchCount, MORE_SNIPPETS),
            r.path,
        )
            .then(fuller =>
                setContentHits(h => withMoreSnippets(h, q, fuller, r.path)),
            )
            .catch(() => {
                /* best-effort, like the search itself: the three lines stay */
            })
    }

    // Every deduped content match for the current query, uncapped — the count for the section
    // header and the full set `onResultsChange` reports so the backdrop graph lights up every
    // matching note, not just the rendered page.
    const hasInk = () => contentAll().some(r => r.snippets.some(s => s.ink))
    const contentHeading = () => (hasInk() ? 'in note text and handwriting' : 'in note text')
    const contentAll = createMemo<SearchResult[]>(() =>
        visibleContent(
            contentHits(),
            query(),
            fileRows().map(r => r.item.id),
        ),
    )

    // How many of those rows are actually RENDERED — grows a page at a time as the keyboard
    // highlight reaches the end, or the sentinel scrolls into view (see contentLimit below).
    // Reset to CONTENT_PAGE on every new query (onQueryInput).
    const [contentLimit, setContentLimit] = createSignal(CONTENT_PAGE)
    const contentRows = createMemo<SearchResult[]>(() =>
        contentAll().slice(0, contentLimit()),
    )

    // 3. Bismuth AI escalation state (idle / loading / results / error) — see switcherAi.ts.
    const [aiState, setAiState] = createSignal<SwitcherAiState>(
        initialSwitcherAiState,
    )
    const aiPhase = () => aiState().phase

    const shaped = createMemo(() => isNaturalLanguageQuery(query()))

    // Rows the menu nav walks, per phase: the unified file+content list while idle, the AI
    // result cards after a turn. Loading/error panels have no navigable rows.
    const navCount = createMemo(() => {
        if (aiPhase() === 'idle')
            return fileRows().length + contentRows().length
        if (aiPhase() === 'results') return aiState().results.length
        return 0
    })

    // The zero-result "ask Bismuth AI" offer. Delegates to the unit-tested predicate rather than
    // re-deriving it inline — the two used to drift (the component checked `shaped()`, which the
    // predicate no longer requires).
    const offerAi = createMemo(() => shouldOfferAiEscalation(query(), navCount()))

    const openPath = (path: string, place?: SearchPlace) => {
        props.openFile(path, place)
        props.onClose()
    }

    const commitFile = (item: Match['item']) => {
        recordUse(fileKey(item.id)) // learn: opening a file boosts it next time
        openPath(item.id)
    }

    // Open the keyboard-highlighted row, whichever section it falls in. Click paths record
    // frecency themselves (SearchResultRows records before onOpen; commitFile above records).
    const commitRow = (i: number) => {
        if (aiPhase() === 'results') {
            const r = aiState().results[i]
            if (r) {
                recordUse(fileKey(r.path))
                openPath(r.path, placeOf(r.snippets[0]))
            }
            return
        }
        const files = fileRows()
        if (i < files.length) {
            const f = files[i]
            if (f) commitFile(f.item)
            return
        }
        const c = contentRows()[i - files.length]
        if (c) {
            recordUse(fileKey(c.path))
            openPath(c.path, placeOf(c.snippets[0]))
        }
    }

    // Run the one-shot AI prompt search for the current query (Enter, Cmd+Enter, or a CTA).
    // Generation-guarded via the reducer so a superseded request (a keystroke fired "reset", or
    // a second ask fired before the first resolved) can't clobber fresher state when it lands.
    const askAi = () => {
        clearTimeout(contentTimer) // a pending live content search is pointless under the AI panel
        let gen = 0
        setAiState(s => {
            const next = switcherAiReducer(s, { type: 'ask' })
            gen = next.gen
            return next
        })
        const q = query()
        api.searchPrompt(q)
            .then(r =>
                setAiState(s =>
                    switcherAiReducer(s, { type: 'resolved', gen, results: r }),
                ),
            )
            .catch(e =>
                setAiState(s =>
                    switcherAiReducer(s, {
                        type: 'rejected',
                        gen,
                        message: (e as Error).message || 'AI search failed',
                    }),
                ),
            )
    }

    // Up/Down and dismiss from the shared menu-nav hook — same behaviour as the palette
    // (clamped, not wrapped). Dismiss leaves switcher mode. Confirm is routed in onKeyDown below.
    const nav = createMenuNav({
        count: navCount,
        wrap: false,
        onSelect: commitRow,
        onEscape: () => props.onClose(),
    })
    const selected = nav.active

    // Grow the rendered content page as the keyboard highlight reaches its last rendered row
    // (contentRenderLimit — switcherModel.ts). The active index is relative to the content
    // section; a highlight still in the file rows (or nowhere) is negative and never grows.
    createEffect(() => {
        const activeContentIndex = selected() - fileRows().length
        setContentLimit(l =>
            contentRenderLimit(l, activeContentIndex, contentAll().length),
        )
    })

    // Every keystroke: reset the AI lifecycle (cancels/ignores any in-flight or shown AI turn —
    // the query changed, so a stale answer must not linger) and re-arm the content-search
    // debounce, dropping any late response for the superseded query.
    const onQueryInput = (v: string) => {
        setQuery(v)
        setAiState(s => switcherAiReducer(s, { type: 'reset' }))
        clearTimeout(contentTimer)
        contentGen++ // a late response for the previous query must not render
        setContentLimit(CONTENT_PAGE) // new query — start the paging over
        if (v.trim())
            contentTimer = setTimeout(
                () => runContentSearch(v),
                CONTENT_DEBOUNCE_MS,
            )
        else setContentHits(null)
    }

    // Reset the highlighted row to the top when the query changes or the AI phase flips
    // (AI results arriving / clearing restart the walk from the first row).
    createEffect(() => {
        query()
        aiPhase()
        nav.setActive(0)
    })

    // Keep the highlighted row scrolled into view (file rows and result cards both mark
    // themselves with a `data-selected` runtime hook — see PaletteRow.module.css's header).
    createEffect(() => {
        selected()
        navCount()
        listRef
            ?.querySelector<HTMLElement>('[data-selected]')
            ?.scrollIntoView({ block: 'nearest' })
    })

    // Report the visible result set up so the backdrop graph lights up EVERY matching note:
    // file + content rows while idle, the AI's picks after a turn. Blank query → nothing (don't
    // flood the graph with all frecent files before the user has typed).
    createEffect(() => {
        if (!query().trim()) {
            props.onResultsChange?.([])
            return
        }
        const paths =
            aiPhase() === 'results'
                ? aiState().results.map(r => r.path)
                : aiPhase() === 'idle'
                  ? [
                        ...fileRows().map(r => r.item.id),
                        ...contentAll().map(r => r.path),
                    ]
                  : []
        props.onResultsChange?.(paths)
    })
    onCleanup(() => props.onResultsChange?.([]))

    // Confirm routing (see planSwitcherEnter): commit opens the highlighted row; ask-ai runs the
    // prompt search; none swallows the keypress. Mod + the confirm key forces the AI path. Every
    // other key is the menu nav's.
    const onKeyDown = (e: KeyboardEvent) => {
        const forceAi = isConfirmModKey(e)
        if (!forceAi && !isConfirmKey(e)) return nav.onKeyDown(e)
        e.preventDefault()
        const plan = planSwitcherEnter({
            hasQuery: !!query().trim(),
            rowCount: navCount(),
            aiPhase: aiPhase(),
            forceAi,
        })
        if (plan === 'ask-ai') askAi()
        else if (plan === 'commit' && nav.active() >= 0) commitRow(nav.active())
    }

    // Same stationary-pointer guard as the palette — see createPointerGuard.
    const onRowPointerMove = createPointerGuard(nav.setActive)

    // Grow the rendered content page when the trailing sentinel scrolls into the list's own
    // viewport (root = listRef) — the mouse-scroll counterpart to the keyboard-driven growth
    // effect above. Observes the sentinel while it exists; it stays mounted while rows remain
    // unrendered, so the observer fires again each time it re-enters the list viewport.
    let contentObserver: IntersectionObserver | undefined
    const observeMore = (el: HTMLDivElement) => {
        contentObserver?.disconnect()
        contentObserver = new IntersectionObserver(
            entries => {
                if (entries[0]?.isIntersecting)
                    setContentLimit(l =>
                        contentRenderLimit(l, l - 1, contentAll().length),
                    )
            },
            { root: listRef },
        )
        contentObserver.observe(el)
    }
    onCleanup(() => contentObserver?.disconnect())

    onMount(() => inputRef?.focus())

    return (
        <div class={switcherStyles['switcher-bar']} onPointerDown={e => e.stopPropagation()}>
            <SearchBar
                size="large"
                inputRef={el => (inputRef = el)}
                placeholder="files and notes"
                value={query()}
                onInput={onQueryInput}
                onKeyDown={onKeyDown}
            >
                {/* A real binding (Escape closes the switcher — see nav.onEscape above), not a
            fabricated hint. */}
                <Text
                    as="span"
                    inherit
                    class={switcherStyles['switcher-esc']}
                >
                    <Kbd combo="Escape" />
                </Text>
            </SearchBar>
            <div
                class={switcherStyles['switcher-list']}
                data-switcher-list
                ref={listRef}
            >
                <Show when={aiPhase() === 'idle'}>
                    {/* A listbox holds ONLY options (PaletteRow is role=option) — the section header, the
              sentinel and the AI button below are not options, so they stay outside it. */}
                    <Show when={fileRows().length > 0}>
                        <div role="listbox" aria-label="files and notes">
                        <For each={fileRows()}>
                            {(r, i) => (
                                <PaletteRow
                                    icon={r.item.icon}
                                    selected={selected() === i()}
                                    testid={`palette-row-${r.item.id}`}
                                    onMouseMove={e => onRowPointerMove(i(), e)}
                                    onPick={() => commitFile(r.item)}
                                    label={
                                        <Highlight
                                            text={r.item.label}
                                            indices={r.indices}
                                        />
                                    }
                                    sublabel={r.item.sublabel}
                                />
                            )}
                        </For>
                        </div>
                    </Show>
                    {/* Keyword content matches, under the file-name rows — the old Search tab's
              full-text results folded into this one list. Selection indices continue from
              the file rows (the nav walks the whole list). */}
                    <Show when={contentAll().length > 0}>
                        <Text
                            as="div"
                            inherit
                            class={switcherStyles['switcher-section']}
                        >
                            {`${contentHeading()} // ${plural(contentAll().length, hasInk() ? 'file' : 'note')}`}
                        </Text>
                        <div role="listbox" aria-label={contentHeading()}>
                            <SearchResultRows
                                results={contentRows()}
                                onOpen={openPath}
                                onMore={loadMoreSnippets}
                                moreLimit={MORE_SNIPPETS}
                                selected={selected() - fileRows().length}
                                onRowPointerMove={(i, e) =>
                                    onRowPointerMove(fileRows().length + i, e)
                                }
                            />
                        </div>
                        {/* Sentinel: scrolling this into view (root = the list element) grows the
                        rendered page just like reaching it via the keyboard (see the
                        contentRenderLimit effect above) — a mouse-scrolling user reaches rows
                        the keyboard hasn't visited yet. */}
                        <Show when={contentRows().length < contentAll().length}>
                            <div
                                data-switcher-more
                                ref={el => observeMore(el)}
                            />
                        </Show>
                    </Show>
                    {/* Persistent AI affordance for question-shaped queries that DO have rows — plain
              Enter commits the highlighted row, so the AI needs its own visible path. */}
                    <Show when={navCount() > 0 && shaped()}>
                        <IconTextButton
                            icon="Sparkles"
                            class={switcherStyles['switcher-ask-ai']}
                            onClick={askAi}
                            title={`Search your vault with Bismuth AI (${['natural-language', comboText(confirmModCombo())].filter(Boolean).join(', ')})`}
                        >
                            ask bismuth ai about your vault
                        </IconTextButton>
                    </Show>
                    <Show when={navCount() === 0}>
                        <Show when={!query().trim()}>
                            <Loading>Loading files…</Loading>
                        </Show>
                        {/* Any zero-result search — the Enter-to-AI empty state. Inside
                        navCount() === 0, offerAi() reduces to !!query().trim() (see
                        shouldOfferAiEscalation), so a plain "No matches" branch gated on
                        !offerAi() here would be X && !X — permanently unreachable. There is no
                        third state: empty query -> Loading files…, non-empty -> this CTA. */}
                        <Show when={offerAi()}>
                            <PlainButton
                                class={`${switcherStyles['search-empty']} ${switcherStyles['search-empty-cta']}`}
                                data-testid="switcher-ask-ai-cta"
                                onClick={askAi}
                            >
                                <Icon
                                    value="Sparkles"
                                    /* icon-size-exempt: the empty-results illustration mark, not chrome */
                                    size={24}
                                    class={switcherStyles['search-empty-icon']}
                                />
                                <Text
                                    as="div"
                                    inherit
                                    data-search-empty-title=""
                                    class={switcherStyles['search-empty-title']}
                                >
                                    No matches in file names or note text
                                </Text>
                                <Text
                                    as="div"
                                    inherit
                                    class={switcherStyles['search-empty-hint']}
                                >
                                    <Show
                                        when={settings.keybindings['ui-confirm']}
                                        fallback="Ask Bismuth AI about your vault"
                                    >
                                        {combo => (
                                            <>
                                                Press <Kbd combo={combo().split(',')[0]} /> to
                                                ask Bismuth AI about your vault
                                            </>
                                        )}
                                    </Show>
                                </Text>
                                <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
                            </PlainButton>
                        </Show>
                    </Show>
                </Show>
                {/* aiPhase 'loading'/'error'/empty-'results' are readonly informational panels —
            the canonical EmptyState/Loading primitives (ui/EmptyState.tsx) replace the former
            bespoke `.search-state`/`.search-empty` panels here. The loading/error panels' original
            icons + the loading panel's hint line are RESTORED (Finding 2, ds-conformance Task 8
            follow-up) via EmptyState's `icon` prop — see ui/EmptyState.tsx and
            SwitcherBar.module.css's `.switcher-loading-spinner`/`.switcher-error-icon`. The
            zero-results fallback just below (aiPhase 'results', empty) still drops its Sparkles
            icon — out of this fix's scope, unchanged intentional drift from the task report. */}
                <Show when={aiPhase() === 'loading'}>
                    <EmptyState
                        class={switcherStyles['switcher-ai-panel']}
                        bodyClass={switcherStyles['switcher-ai-body']}
                        icon={
                            <Caret
                                class={switcherStyles['switcher-loading-spinner']}
                            />
                        }
                        title="Searching your vault with Bismuth AI…"
                    >
                        Reading your notes to find what answers your question
                    </EmptyState>
                </Show>
                <Show when={aiPhase() === 'error'}>
                    <EmptyState
                        class={switcherStyles['switcher-ai-panel']}
                        bodyClass={`${switcherStyles['switcher-ai-body']} ${switcherStyles['switcher-error-body']}`}
                        icon={
                            <Icon
                                value="TriangleAlert"
                                /* icon-size-exempt: the error empty-state illustration mark, not chrome */
                                size={24}
                                class={switcherStyles['switcher-error-icon']}
                            />
                        }
                        title="Bismuth AI couldn’t complete the search"
                    >
                        {aiState().error}
                    </EmptyState>
                </Show>
                <Show when={aiPhase() === 'results'}>
                    <Show
                        when={aiState().results.length > 0}
                        fallback={
                            <EmptyState title="Bismuth AI found nothing relevant" />
                        }
                    >
                        <div role="listbox" aria-label="ai results">
                            <SearchResultRows
                                results={aiState().results}
                                onOpen={openPath}
                                selected={selected()}
                                onRowPointerMove={onRowPointerMove}
                            />
                        </div>
                    </Show>
                </Show>
            </div>
        </div>
    )
}
