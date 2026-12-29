import {
    createSignal,
    createResource,
    createMemo,
    createEffect,
    onCleanup,
    on,
    useTransition,
    Show,
    Switch,
    Match,
} from 'solid-js'
import { flatPartLine } from '../../../core/src/bases/partOptions'
import { api, cacheScope } from '../api'
import { isProblemRow, storedNote } from './taskWrite'
import { loadPreviewView, persistPreviewViewFor, savePreviewView } from '../preview/previewViewMemory'
import { serverVersion, lastChange } from '../serverVersion'
import { changeAffectsView, type ViewDeps } from './changeRelevance'
import rowsOnDoc from './rowsOnDoc'
import { storedRowsPath, withDeckColumns } from './deckSource'
import { reconcileViewResult } from './reconcileRows'
import { RowCache } from './rowCache'
import { BaseSkeleton } from './BaseSkeleton'
import { configLayoutGiven, parseBase, parseBaseFile } from '../../../core/src/bases/parse'
import { runView } from '../../../core/src/bases/query'
import { resolveQueryBasePath } from './queryBasePath'
import { combineFilters, filterProblem } from '../../../core/src/bases/filters'
import { mergeQueryConfig, mergeQueryView } from '../../../core/src/bases/queryView'
import { refreshVaultTree, vaultTree } from '../treeStore'
import { fileBasename as noteLabel } from '../../../core/src/pathUtils'
import type {
    BaseConfig,
    Row,
    ViewResult,
    ViewConfig,
    SourceSpec,
    QueryBlock,
    FileMeta,
} from '../../../core/src/bases/types'
import { viewMode } from '../../../core/src/bases/types'
import { normalizeStoredTaskRow } from '../../../core/src/bases/taskRow'
import { buildChartData } from '../../../core/src/bases/chart'
import { todayISO } from '../../../core/src/dates'
import { appendTaskLine } from './taskCreate'
import { writeLost } from '../writesUnderWay'
import { createTaskWrites } from './baseTaskWrites'
import { cancelTaskUndoable, setNoteTaskStatus } from './taskCancel'
import { runOps, writeConfig } from './baseSettingsIO'
import type { WriteOp } from './baseSettingsPlan'
import { openTaskStatusMenu } from '../taskStatusMenu'
import { pushToast } from '../ui/toastStore'
import { pushUndoToast } from '../undoToast'
import {
    dayRow,
    planSetValue,
    planToggle,
    rowsOnDay,
    type HeatmapOrigin,
    type HeatmapWriteSeam,
    type WriteRow,
} from './heatmapWrites'
import ChartConfigBar from './ChartConfigBar'
import { CalendarView } from './CalendarView'
import CalendarPick from '../calendar/components/slice/CalendarPick'
import CalendarSlice from '../calendar/components/slice/CalendarSlice'
import calendarSliceSlots from './calendarSliceSlots'
import { sliceAreas, type SliceCalendar } from '../calendar/slice'
import { parseLocalDate } from '../calendar/dates'
import { openNote } from '../ui/openNote'
import { calendarSlots } from '../calendar/components/Toolbar'
import {
    calendarNavFor,
    createCalendarNav,
    createCalendarState,
} from '../calendar/state'
import { FlashcardsView } from './FlashcardsView'
import BookView from './BookView'
import { BaseSettings } from './BaseSettings'
import AddRowAction from './AddRowAction'
import SuggestFixes from './SuggestFixes'
import BaseSourceEditor from './BaseSourceEditor'
import BaseViewActions from './BaseViewActions'
import ViewRenderer from './ViewRenderer'
import ViewBar, { Crumb, type ViewBarSlots } from '../ui/ViewBar'
import Badge from '../ui/Badge'
import BlockFrame from '../ui/BlockFrame'
import EmptyState from '../ui/EmptyState'
import styles from './BaseView.module.css'
import { recordError } from '../recordError'

/** A minimal FileMeta for the host note, exposed to an embedded base as `this.file`
 *  so filters like `file.hasLink(this.file)` (match notes linking back to the host)
 *  and `this.file.name` resolve. tags/links are left empty — `this.file` is used to
 *  identify the host by name/path, not to read its own tags. */
function hostFileMeta(path: string): FileMeta {
    const name = noteLabel(path)
    const slash = path.lastIndexOf('/')
    const folder = slash >= 0 ? path.slice(0, slash) : ''
    const dot = path.lastIndexOf('.')
    const ext = dot > slash ? path.slice(dot + 1) : ''
    return {
        name,
        basename: name,
        path,
        folder,
        ext,
        size: 0,
        ctime: 0,
        mtime: 0,
        tags: [],
        links: [],
    }
}

/** The base's parsed document: its config plus whatever rows are intrinsic to the file
 *  itself. Reading + parsing the file is the one HTTP round-trip in resolving a base, so
 *  this stays keyed on the base's identity (path/source/view) alone. */
interface Doc {
    config: BaseConfig
    // The base's OWN inline rows — a `.base.jsonl` base's row lines, or a `type: base` md
    // file's own table body, parsed client-side. Empty for a flat ```query block or an inline ```query YAML fence,
    // neither of which has a table of its own to fall back to.
    rows: Row[]
    basePath?: string
    /** A ```query block's `of:` base file declares no `source:`, so it owns the rows the block
     *  draws: a heatmap write goes into that base's rows rather than a note's property. */
    refOwnsRows?: boolean
    /** A calendar slice's calendars after the first. `config` is absent where the block names
     *  something that is not a calendar. */
    others?: { ref: string; basePath?: string; config?: BaseConfig }[]
}

/** A fully resolved base: the document plus the source spec it resolves to
 *  (`config.source`, see `activeSpec` below) and the rows that spec produced — the
 *  document's own rows for an own-rows base, else a server-resolved `/rows` fetch. */
interface LoadedRows {
    config: BaseConfig
    spec?: SourceSpec // undefined for a view block with no of:/tasks: → empty state
    basePath?: string
    refOwnsRows?: boolean
    rows: Row[]
    /** A flashcards view over another base: the base file that stores its cards, and that base's
     *  own view config. Read with the rows, so no card is graded before its columns are known. */
    deck?: { path: string; view: ViewConfig }
    /** The rows of the document's `others`, by their `ref`. */
    otherRows?: Record<string, Row[]>
}

/** Module-level SWR cache of parsed base documents (config + own rows), shared across
 *  every BaseView instance (and across tabs/splits) so reopening a base paints instantly.
 *  Keyed by the view signature (path/source/view) alone — see `Doc`. */
const docCache = new RowCache<Doc>()

/** Module-level SWR cache of resolved bases, keyed by (view signature, source), so
 *  reopening a base paints instantly from the last resolution while it revalidates. Invalidated by the SSE server version — see
 *  `rowCache.ts`. */
const rowCache = new RowCache<LoadedRows>()

/** The four view kinds ChartConfigBar's pickers apply to. */
const CHART_VIEW_TYPES = new Set(['bar', 'line', 'stat', 'heatmap'])

/** The page a book base was left on, remembered across restarts with the other reading positions. */
function bookStartOf(basePath: string | undefined) {
    if (!basePath) return undefined
    persistPreviewViewFor(cacheScope())
    return loadPreviewView(basePath)?.bookAt
}

/**
 * Unified view host. Renders any source (base / notes / tasks) as any view type.
 * Inputs (priority order): `view` (a flat ```query block spec), `path` (a `.base.jsonl` file or a `type: base` md file),
 * or `source` (inline ```query YAML).
 */
export function BaseView(props: {
    path?: string
    source?: string
    view?: QueryBlock
    hostPath?: string
    onOpen?: (path: string) => void
    // The `path` file body, already read by FileView to branch base-vs-editor. Seeds at most
    // the FIRST resolve of this instance — dropped unused if that resolve is a fresh docCache
    // hit — and every later refetch (e.g. after a source-edit save) re-reads from disk. MUST
    // be the text of `path` — FileView proves that via `bases/prefetchedBody.ts`, and any
    // other caller passing `body` owns the same guarantee.
    body?: string
    // For an embedded ```query block: reveal the raw fence inline in the editor. When set,
    // the SOURCE icon appears even without a base file and triggers inline editing.
    // `onEditQuery` (optional) opens the no-code query builder seeded from this block's body —
    // absent when the block isn't builder-representable (queryBlock.ts gates it there).
    // `onSetKey` rewrites one flat key of the block's body (undefined removes it),
    // `onSetKeys` several in one edit.
    // `named`: the host shows the base's name over it (`![[Base]]`), so the bar leaves its own out.
    embeddedSource?: {
        onReveal: () => void
        onEditQuery?: () => void
        onSetKey?: (key: string, value: string | undefined) => void
        onSetKeys?: (keys: Record<string, string | undefined>) => void
        named?: boolean
    }
}) {
    // Consume the prefetched body on at most the first resolve of this instance: it seeds
    // that resolve if the cache is stale, is dropped unused if the cache is fresh, and every
    // later refetch reads fresh from disk.
    let pendingBody = props.body
    // Set on disposal. The doc/row fetchers below are async and outlive a torn-down instance;
    // without this, a mount disposed mid-load still writes docCache/rowCache under its key, and
    // the next mount of the same path trusts that entry as fresh — rendering whatever the dead
    // instance parsed.
    let disposed = false
    onCleanup(() => {
        disposed = true
    })
    const [hostMeta] = createResource(
        () => props.hostPath,
        async p => {
            if (!p) return undefined
            const fm = (await api.meta(p)) as Record<string, unknown>
            // Attach the host note's file identity so an embedded base can reference it as
            // `this.file` (e.g. `file.hasLink(this.file)` for back-link filters).
            return { ...fm, file: hostFileMeta(p) }
        },
    )

    // The base a ```query block points at (`of: [[Base]]`, or `source: base` + `ref:` in the
    // config form), with its parsed config. `config` is undefined when the file is unreadable or
    // not a base: the block then keeps its own config.
    async function loadReferencedBase(
        source: SourceSpec | undefined,
    ): Promise<{ basePath: string; config?: BaseConfig } | undefined> {
        if (source?.kind !== 'base' || !source.ref) return undefined
        // A note on screen at launch draws its blocks before the file list has loaded.
        const tree = vaultTree().length ? vaultTree() : await refreshVaultTree().catch(() => [])
        const basePath = resolveQueryBasePath(
            source.ref,
            tree.map(e => e.path),
        )
        if (!basePath) return undefined
        try {
            const { config } = parseBaseFile(await api.read(basePath), {
                name: noteLabel(basePath),
                path: basePath,
            })
            return { basePath, config }
        } catch {
            return { basePath }
        }
    }

    // The base that stores the cards of a flashcards view over another base (`LoadedRows.deck`).
    // Found from the rows rather than the `ref`, which may name a view of yet another base.
    async function loadDeck(rows: Row[]): Promise<LoadedRows['deck']> {
        const path = storedRowsPath(rows)
        if (!path) return undefined
        try {
            const { config } = parseBaseFile(await api.read(path), { name: noteLabel(path), path })
            return { path, view: config.view }
        } catch {
            // Its columns are unknown, so nothing may be written: the deck only practises.
            return undefined
        }
    }

    // Reads the file (or parses the inline/query-block config) into the DOCUMENT — the part
    // of resolving a base that's an HTTP round-trip. The source is carried on `config.source`
    // rather than resolved here; see `activeSpec` below for where it is actually consulted.
    async function loadDocument(): Promise<Doc> {
        if (props.view) {
            const v = props.view
            // An `of:` block draws the referenced base with that base's own view config (axes,
            // aggregate, columns); the block's keys are laid over it by `mergeQueryView`.
            // The referenced base's filters, formulas and properties stay; the block's `where`
            // narrows them and its own `source` replaces the base's.
            const under = (base: BaseConfig | undefined, source: SourceSpec | undefined): BaseConfig => ({
                ...base,
                view: mergeQueryView(base?.view ?? { type: v.as }, v),
                filters: combineFilters(base?.filters, v.where),
                source,
            })
            const [ref, ...rest] = await Promise.all([
                loadReferencedBase(v.source),
                ...(v.with ?? []).map(r => loadReferencedBase({ kind: 'base', ref: r })),
            ])
            const others = v.with?.map((r, i) => {
                const base = rest[i]
                const isCalendar = base?.config?.view.type === 'calendar'
                return {
                    ref: r,
                    basePath: base?.basePath,
                    config: isCalendar ? under(base!.config, { kind: 'base', ref: r }) : undefined,
                }
            })
            return {
                config: under(ref?.config, v.source),
                rows: [],
                basePath: ref?.basePath,
                refOwnsRows: !!ref?.config && !ref.config.source,
                others,
            }
        }
        if (props.path) {
            // A base file is a `.base.jsonl` file or a `type: base` md note. Reuse the body
            // FileView already read on the first load; re-read on any subsequent refetch.
            const text = pendingBody ?? (await api.read(props.path))
            pendingBody = undefined
            const name = noteLabel(props.path)
            const { config, rows } = parseBaseFile(text, {
                name,
                path: props.path,
            })
            return { config, rows, basePath: props.path }
        }
        const text = props.source ?? ''
        const block = parseBase(text)
        // A config-form ```query block over another base (`source: base` + `ref:`) draws that
        // base the way an `of:` block does: its axes, aggregate and filters, under the block's keys.
        const ref = await loadReferencedBase(block.source)
        if (!ref?.config) return { config: block, rows: [] }
        return {
            config: mergeQueryConfig(ref.config, block, configLayoutGiven(text)),
            rows: [],
            basePath: ref.basePath,
            refOwnsRows: !ref.config.source,
        }
    }

    // A slice's `days`, `only` and `look` choose among the rows and fetch nothing, so they stay out.
    const sig = createMemo(() =>
        JSON.stringify({
            p: props.path,
            s: props.source,
            v: props.view && { ...props.view, days: undefined, only: undefined, look: undefined },
        }),
    )

    // Mark cached docs/rows stale whenever the backend version advances (a vault change) so
    // the next resolve revalidates. The cached values stay around for an instant paint.
    createEffect(() => {
        const version = serverVersion()
        docCache.invalidate(version)
        rowCache.invalidate(version)
    })

    // The document resource's source is the *identity* key only (path/source/view) — NOT the
    // server version. A key change is a genuinely different
    // base, so it's fine to suspend (show a skeleton). See `fetchedRows` below for the part
    // that DOES vary per view, and the revalidation effect further down for version bumps.
    const [fetchedDoc, { refetch: refetchDoc }] = createResource(
        sig,
        async key => {
            const version = serverVersion()
            if (docCache.isFresh(key, version)) {
                pendingBody = undefined
                return docCache.peek(key)!
            }
            // Claimed BEFORE the async read, so a slower resolve that started earlier can be
            // told, once it settles, that a newer one has already landed for this key.
            const token = docCache.begin(key)
            const doc = await loadDocument()
            if (!disposed) docCache.set(key, doc, version, token)
            return doc
        },
    )
    // Effective document: the freshly fetched one when available, else the last cached parse
    // for this base (stale-while-revalidate) so a reopen/split paints instantly instead of
    // blanking while the file is re-read.
    const doc = createMemo<Doc | undefined>(
        () =>
            (fetchedDoc.state === 'errored' ? undefined : fetchedDoc()) ??
            docCache.peek(sig()),
    )

    // The base's one view config. Reads the DOCUMENT, not the resolved rows: `config.view`
    // never depends on which source resolved, so this stays valid even while `fetchedRows`
    // is still in flight.
    const activeViewConfig = createMemo<ViewConfig | undefined>(
        () => doc()?.config.view,
    )

    // The base's resolved source: its `source:`, falling back to "use this base's own rows"
    // when it has any, else plain vault notes.
    const activeSpec = createMemo<SourceSpec | undefined>(() => {
        const d = doc()
        if (!d) return undefined
        if (d.config.source) return d.config.source
        // A flat ```query block with neither of:/tasks: declared is a deliberate empty state
        // (undefined spec → no rows) — it must not silently fall back to "all vault notes".
        if (props.view) return undefined
        return d.rows.length ? { kind: 'base' } : { kind: 'notes' }
    })
    // A flashcards view over another base also needs the base that stores its cards
    // (`LoadedRows.deck`). Part of the rows key: a view switched to flashcards must not reuse rows
    // resolved for a table, which carry no deck.
    const drawsDeck = () => {
        const spec = activeSpec()
        return spec?.kind === 'base' && !!spec.ref && activeViewConfig()?.type === 'flashcards'
    }
    // Rows are keyed on the document's identity AND the active spec (JSON-compared, since
    // two loads can carry equal-but-distinct SourceSpec objects) — so a source edit refetches
    // and an unchanged source does not.
    const rowsKey = createMemo<string | undefined>(() => {
        const d = doc()
        if (!d) return undefined
        // The document can still be the last one when `sig` changes, so the key says which of a
        // slice's other calendars it found.
        const others = d.others?.length ? JSON.stringify(d.others.map(o => [o.ref, o.config?.source])) : ''
        return `${sig()}::${drawsDeck() ? 'deck::' : ''}${JSON.stringify(activeSpec())}${others}`
    })

    // A version bump is a background revalidation of the SAME base: we drive it through a
    // transition (below) so the current tree keeps rendering while the new rows load, instead
    // of suspending to the <Suspense> fallback. That fallback swap would unmount + remount
    // full-pane views like the calendar on their own writes — resetting scroll, flickering,
    // and re-running their onMount (which re-reads the file from disk and could race a
    // not-yet-landed write). The cache + in-flight dedup keep resolves cheap.
    const [, startRevalidate] = useTransition()
    // Set by `revalidateAfterWrite`, taken by the next rows fetch: that one must not join a
    // request sent before the write.
    let rowsWritten = false
    // The latest rows fetch: the resource drops the result of any earlier one.
    let latestRows: Promise<LoadedRows> | undefined
    const [fetchedRows, { refetch: refetchRows }] = createResource(
        rowsKey,
        key => (latestRows = loadRows(key)),
    )
    async function loadRows(key: string): Promise<LoadedRows> {
        const version = serverVersion()
        const d = doc()!
        const spec = activeSpec()
        const needsDeck = drawsDeck()
        const afterWrite = rowsWritten
        rowsWritten = false
        const ownRows = spec?.kind === 'base' && !spec.ref
        // Fresh cache hit (same version, not invalidated): skip the /rows round-trip. A base's
        // OWN rows are read off the document, so their entry is only fresh if it was built from
        // the document on screen now: two overlapping revalidations (a write's own refetch and
        // the SSE one) let the first build rows from the PRE-write document while the second's
        // file read is still in flight, and the second would otherwise trust that entry and
        // keep the old rows on screen for good.
        if (!afterWrite && rowCache.isFresh(key, version)) {
            const cached = rowCache.peek(key)!
            if (!ownRows || cached.rows === d.rows) return cached
        }
        // Claimed BEFORE the resolve so a slower fetch that started earlier — at an older
        // version — can be told, once it settles, that a newer one already landed for this
        // key (see rowCache.ts's `begin`/`set(..., token)`).
        const token = rowCache.begin(key)
        // Own-rows case: `{ kind: 'base' }` with no `ref` is the sentinel this base's
        // OWN table already parsed client-side — resolveSource would just return [] for
        // it server-side (no ref to follow), so it's read straight off the document
        // instead. A `ref` present means real composition (an embedded ```query block's
        // `of: [[Other]]`, or a base's own `source: base ref: …`) and resolves server-side
        // via /rows like notes/tasks, which follows base composition + scoped tasks. The
        // resolve is stamped with `version` so a call issued after a write can't dedupe
        // onto an in-flight request `api.resolveRows` issued before it (api.ts).
        const others = (d.others ?? []).filter(o => o.config)
        const [rows, ...rest] = await Promise.all([
            ownRows ? d.rows : spec ? api.resolveRows(spec, version, afterWrite) : [],
            ...others.map(o => api.resolveRows(o.config!.source!, version, afterWrite)),
        ])
        const deck = needsDeck ? await loadDeck(rows) : undefined
        const result: LoadedRows = {
            config: d.config,
            basePath: d.basePath,
            refOwnsRows: d.refOwnsRows,
            spec,
            rows,
            deck,
            ...(others.length
                ? { otherRows: Object.fromEntries(others.map((o, i) => [o.ref, rest[i]])) }
                : {}),
        }
        if (!disposed) rowCache.set(key, result, version, token)
        return result
    }

    // A combined refetch for callers that force a full re-resolution after a mutation
    // (source edit, row reorder/move, settings save, …) — same shape as the single `refetch`
    // this replaced, now split across the document and the active view's rows.
    const refetchAll = async () => {
        await refetchDoc()
        await refetchRows()
    }

    // The transitioned form of `refetchAll`, for callers that must NOT suspend (see
    // `revalidateAll` below for why a single outer `startRevalidate(refetchAll)` is not enough
    // on its own). Untransitioned callers (settings save, "+ task", a base-file write) keep
    // calling the plain `refetchAll` above unchanged — showing the Suspense fallback there is
    // fine, sometimes even expected (e.g. right after a modal closes).
    //
    // A SINGLE `startRevalidate(fn)` only protects whatever resource `fn` reads while Solid's
    // transition is still synchronously "running" — and Solid closes a transition the instant
    // its last tracked pending resource resolves, not when `fn`'s own promise resolves. Here
    // `fn` starts by calling `refetchDoc()` (tracked, since the transition is running at that
    // point) then `await`s it; nothing else is pending, so the moment that doc resolves, Solid
    // considers the transition DONE and tears it down — before this function's own continuation
    // ever reaches `refetchRows()`. That second refetch then runs with no transition active at
    // all, so it suspends exactly like an unwrapped call would (verified against BOTH the SSE
    // revalidation effect above and the calendar/flashcards `onChange`/`onReviewed` sites below,
    // via BaseView.stories.tsx's `CalendarTasksToggleKeepsPane`: neither avoided the remount
    // until this nested transition was added). Re-entering `startRevalidate` for the rows half,
    // in the continuation, opens a fresh transition (or joins one still pending on other
    // promises) exactly when it's needed — Solid's `startTransition` only reuses the CURRENT
    // transition when called synchronously while one is still running; called after the doc's
    // transition has already been torn down (the case here), it starts over.
    const revalidateAll = () =>
        void startRevalidate(async () => {
            await refetchDoc()
            await startRevalidate(refetchRows)
        })

    // `revalidateAll` for a write this view's child just made to the base file. The write's
    // version bump arrives over SSE, which can land AFTER the write's own response; until it does,
    // both caches still count as fresh at the pre-write version, so a plain `revalidateAll` would
    // repaint the pre-write rows — a deleted flashcard staying on screen, an edited one showing its
    // old text, and the next action on that stale card addressing the wrong row index. Staling this
    // base's two entries first makes the refetch re-read the file. Resolves once the rows landed,
    // so a caller can hold its own write lock until the new rows are on screen; to false when they could
    // not be fetched, and the rows on screen are still the old ones.
    const revalidateAfterWrite = async (): Promise<boolean> => {
        docCache.markStale(sig())
        const rk = rowsKey()
        if (rk) rowCache.markStale(rk)
        // The outer transition resolves once the document lands, before the rows refetch is even
        // sent, and rows from another base arrive later still: wait for the inner one.
        return new Promise<boolean>(landed => {
            void startRevalidate(async () => {
                let fresh = false
                try {
                    await refetchDoc()
                    rowsWritten = true
                    await startRevalidate(refetchRows)
                    // A refetch started meanwhile (the write's own SSE bump) replaces this one's
                    // result, so the rows on screen are the last one's.
                    let seen: typeof latestRows
                    while (seen !== latestRows) {
                        seen = latestRows
                        fresh = await Promise.resolve(seen).then(() => true, () => false)
                    }
                    // a base's own rows are read off its document
                    if (fetchedDoc.state === 'errored') fresh = false
                    // Joins a transition still holding those rows back, if there is one.
                    await startRevalidate(() => undefined)
                } finally {
                    landed(fresh)
                }
            })
        })
    }

    // Revalidate on a server version bump, but ONLY when the change can actually affect this
    // view's rows. Otherwise a busy vault re-resolves + re-renders every open base continuously
    // and pegs CPU — e.g. the daemon rewrites DAEMON.md every ~2s, which bumps the
    // version with { paths:[DAEMON.md], dirty:{graph:false,tree:false} } even though no base
    // cares about it. Safe-by-default: anything we can't rule out triggers a refetch. Accepted
    // revalidations run in a transition (stale-while-revalidate: prior rows stay painted, no
    // Suspense flash / full-pane remount) until the fresh resolve lands. Refetches BOTH the
    // document and the rows (in that order) since a relevant change may be to the base's own
    // file — mirroring the single combined refetch this replaced.
    //   - no dirty (poll catch-up, unknown extent) → refetch
    //   - dirty.tree (new/renamed/removed/icon note may newly match the filter) → refetch
    //   - paths empty + !tree → memory-only (3rd brain); never affects vault rows → skip
    //   - dirty.graph (a vault tag/link edit may change filter membership) → refetch
    //   - else content-only vault edit → refetch only if it touched our own rows / base / host note
    createEffect(
        on(
            serverVersion,
            () => {
                const d = data()
                const deps: ViewDeps | null = d
                    ? {
                          baseFilters: d.config.filters,
                          spec: d.spec,
                          relevantPaths: new Set(
                              [
                                  ...d.rows.map(r => r.file.path),
                                  d.basePath,
                                  props.path,
                                  props.hostPath,
                              ].filter(Boolean) as string[],
                          ),
                      }
                    : null
                if (changeAffectsView(lastChange(), deps)) revalidateAll()
            },
            { defer: true },
        ),
    )

    // Effective data: the freshly fetched result when available, else the last cached
    // resolution for this base (stale-while-revalidate) so a reopen/split paints instantly
    // from cache instead of blanking to a spinner while /rows runs.
    // The config, base path and own rows come from the document on screen now, not the copy the
    // rows resolve started from (see rowsOnDoc.ts): a mount that painted from a stale cached
    // document would otherwise keep drawing the old config once the fresh one lands.
    const data = createMemo<LoadedRows | undefined>(() => {
        const key = rowsKey()
        const fresh = fetchedRows.state === 'errored' ? undefined : fetchedRows()
        return rowsOnDoc(fresh ?? (key ? rowCache.peek(key) : undefined), doc())
    })

    // A failed read/resolve with nothing cached to paint: say so instead of leaving the
    // skeleton up forever (a rejected resource read would otherwise throw out of the render).
    const loadError = createMemo<string | undefined>(() => {
        if (data()) return undefined
        const err = fetchedDoc.error ?? fetchedRows.error
        if (!err) return undefined
        recordError(`base: load ${props.path}`, err)
        return err instanceof Error ? err.message : String(err)
    })

    const [sourceMode, setSourceMode] = createSignal(false)
    const [settingsMode, setSettingsMode] = createSignal(false)

    const activeType = createMemo(() => activeViewConfig()?.type ?? 'table')
    // A view's mode with the legacy calendarContent spelling folded in, or "normal" when
    // there is no active view config yet.
    const activeMode = createMemo<'normal' | 'tasks'>(() => {
        const vc = activeViewConfig()
        return vc ? viewMode(vc) : 'normal'
    })

    // Calendar is "full pane" (skips the runView/result pipeline below) ONLY in the
    // events register — that register renders through BaseBackend/EventStore instead of
    // resolved rows. The tasks register (mode: tasks, or the legacy calendarContent: tasks
    // spelling) renders resolved rows exactly like every other row-based view, so it needs
    // `result()` computed same as table/cards/list/etc.
    const fullPane = () =>
        activeType() === 'flashcards' ||
        (activeType() === 'calendar' && activeMode() !== 'tasks' && !slice())

    /** A ```query block with `days:` over a calendar: the next few days as a part of the note. */
    const slice = createMemo(() => {
        const days = props.view?.days
        return days && activeType() === 'calendar'
            ? { days, only: props.view?.only, look: props.view?.look }
            : undefined
    })
    const isSlice = createMemo(() => !!slice())

    // A filter of the wrong shape (`and: "a == 1"`, where a list belongs) cannot be run, so the pane
    // says which part is wrong. A full-pane layout runs no filter.
    const viewProblem = createMemo<string | null>(() => {
        const d = data()
        if (!d || fullPane()) return null
        for (const config of [d.config, ...(isSlice() ? (doc()?.others ?? []).map(o => o.config) : [])]) {
            const problem = filterProblem(config?.filters)
            if (problem) return problem
        }
        return null
    })

    // Reconcile each freshly-computed result against the PREVIOUS one (createMemo hands us its
    // prior return value) so groups/rows that didn't change keep their object identity. Solid's
    // `<For>` keys by identity, so this is what stops a revalidation (e.g. the SSE bump after a
    // task status toggle) from unmounting+remounting every card and flickering the whole grid —
    // only the row that actually changed repaints. See reconcileRows.ts.
    const result = createMemo<ViewResult | null>(prev => {
        const d = data()
        if (!d || fullPane() || viewProblem()) return null
        // In tasks mode every row IS a task by declaration, so a row STORED in the base's own
        // body is given the fields a SCANNED row gets free from the parser (statusChar,
        // resolved, placed, recurring, plus the shape defaults) BEFORE anything sorts, groups
        // or renders it. Without this a stored-rows kanban with `groupBy: status` buckets every
        // untouched task under "". (Not the calendar: `placedDate` already falls back to
        // `note.scheduled` then `note.due`, so a stored task carrying a date was placed either
        // way — what it gains here is `resolved`, hence the done/cancelled register.) It only
        // fills keys that are ABSENT, so a row that already came from `taskToRow` passes through
        // untouched and a user's own column of the same name always wins — and `Row.derived`
        // records exactly what it added, which is what keeps those seven out of the column set
        // (deriveColumns) and out of the write (storedNote). See normalizeStoredTaskRow.
        const rows =
            activeMode() === 'tasks'
                ? d.rows.map(normalizeStoredTaskRow)
                : d.rows
        const next = runView(d.config, rows, hostMeta())
        return reconcileViewResult(prev ?? undefined, next)
    }, null)

    /** A slice's calendars, the first one and the block's others, each with its rows. */
    const sliceCalendars = createMemo((): SliceCalendar[] => {
        const d = data()
        const first = isSlice() ? result() : null
        if (!d || !first) return []
        const others = (doc()?.others ?? []).flatMap(o => {
            const rows = d.otherRows?.[o.ref]
            if (!o.config || !o.basePath || !rows) return []
            const tasks = viewMode(o.config.view) === 'tasks'
            const shown = runView(o.config, tasks ? rows.map(normalizeStoredTaskRow) : rows, hostMeta())
            return [
                {
                    path: o.basePath,
                    tasks,
                    view: shown.view,
                    rows: shown.groups.flatMap(g => g.rows),
                    categories: o.config.categories,
                },
            ]
        })
        return [
            {
                path: d.basePath ?? '',
                tasks: activeMode() === 'tasks',
                view: first.view,
                rows: first.groups.flatMap(g => g.rows),
                categories: d.config.categories,
            },
            ...others,
        ]
    })

    // A base of problem rows (broken and lonely notes): its source says so, and so does any row
    // carrying a `linkFix`, so the bar's controls follow the rows they act on.
    const linksBase = createMemo(
        () =>
            data()?.config.source?.kind === 'links' ||
            (result()?.groups.some(g => g.rows.some(r => r.linkFix)) ?? false),
    )
    // A flashcards view's config, with the card columns it leaves out taken from its deck.
    const deckConfig = createMemo(() => {
        const d = data()
        return d && withDeckColumns(d.config, d.deck?.view)
    })
    const editPath = () => data()?.basePath
    /** True when the base declares NO `source:`, which is `source.ts`'s own test for "this
     *  base owns its rows in its own inline table". Hoisted out of `viewSlots()` because the
     *  "+ task" action needs the same answer for every view KIND, not only the calendar. */
    const ownsRows = () => !data()?.config.source
    const baseName = createMemo(() => {
        const p = editPath()
        if (!p) return undefined
        // A slice of several calendars counts the rest, so its days still fit on a narrow bar.
        const more = isSlice() ? (doc()?.others?.filter(o => o.config).length ?? 0) : 0
        return more ? `${noteLabel(p)} +${more}` : noteLabel(p)
    })

    /** Opens the generic BaseSettings panel. A calendar's bar gear opens the calendar's own
     *  settings modal instead, which hands off here for kind, filters and source. */
    const openBaseSettings = () => {
        setSettingsMode(true)
        setSourceMode(false)
    }

    /** A view KIND that contributes controls to the base's bar returns ViewBarSlots rather than
     *  rendering a bar of its own — so the base owns the one bar and the kind only says WHICH
     *  REGION each of its controls belongs in. Replaces the old spacer/`<CalendarToolbar inline/>`
     *  fallback pair, where the calendar had to bring its own `flex: 1` region and BaseView had to
     *  remember not to render a second one beside it.
     *
     *  THE TWO ARMS REACH THEIR SLOTS DIFFERENTLY, and that asymmetry is real rather than sloppy.
     *  `calendarSlots()` is PULLED — BaseView holds the calendar's nav (`calendarNav` below),
     *  so it can hand the same nav to the slots and to the grid. A deck's queue, tally and cram flag are per-instance and
     *  restored per basePath, so `<FlashcardsView>` PUSHES its slots up through `onBarSlots` once
     *  it mounts, and clears them on unmount. Lifting a deck's session to a module store just to
     *  make the two arms symmetric would be a far larger change than deleting a header bar.
     *
     *  A MEMO, NOT A PLAIN FUNCTION, and this is not a micro-optimisation. It is read from four
     *  separate prop getters below (`locus`, `readouts`, `config`, `actions`), and JSX in Solid
     *  BUILDS DOM eagerly — so a plain function constructed the calendar's whole control set four
     *  times per bar and threw three away, each with its own live reactive subscriptions to
     *  currentView/currentDate/showCategoryPanel. That was survivable only while the calendar
     *  returned one effect-free block; splitting it across four regions is what makes it wrong. */
    /** The calendar's period and date, one per base path, so each calendar keeps its own pick
     *  across tab switches. A query block with no base file gets one for this pane alone. */
    const ownCalendarNav = createCalendarNav()
    const calendarNav = createMemo(() => {
        const path = data()?.basePath
        return path ? calendarNavFor(path) : ownCalendarNav
    })
    /** The calendar's rows and open dialogs, this pane's own: the bar and the grid share them. */
    const calendarState = createCalendarState()

    const [flashcardsSlots, setFlashcardsSlots] = createSignal<
        ViewBarSlots | undefined
    >()
    // The book pushes its bar slots up like the deck does: its page, layout and panel state are
    // per-instance.
    const [bookSlots, setBookSlots] = createSignal<ViewBarSlots | undefined>()
    const [bookRest, setBookRest] = createSignal({ quiet: false, awake: false })

    /** A chart kind's ViewBar contribution is just the `config` region — its x/y/aggregate/bin
     *  pickers, writing to the base file, or to the query block for a key the block holds. Only shown when there's a file to write
     *  (`basePath` — Review Focus #5: a ```query block with no base behind it gets no pickers at all). Columns
     *  offered are the result's resolved columns plus the view's own current x/y, so a picker
     *  never drops the value it currently shows even when that property isn't in the row set. */
    const chartConfigSlot = createMemo<ViewBarSlots | undefined>(() => {
        if (!CHART_VIEW_TYPES.has(activeType())) return undefined
        const basePath = data()?.basePath
        const view = activeViewConfig()
        const res = result()
        if (!basePath || !view || !res) return undefined
        const columns = new Set(res.columns)
        if (view.x) columns.add(view.x)
        if (view.y) columns.add(view.y)
        const resolved = buildChartData(
            res.groups.flatMap(g => g.rows),
            view.type === 'heatmap' ? { ...view, bin: 'day' } : view,
        )
        const onSet = (
            changes: Partial<Record<'x' | 'y' | 'aggregate' | 'bin', string | undefined>>,
        ) => {
            const path = data()?.basePath
            if (!path) return
            // A key the block holds itself is laid over the base's, so it is the one that changes.
            const setOwn = props.embeddedSource?.onSetKeys
            const own = (key: string) => !!setOwn && !!props.view?.part && key in props.view.part
            const all = Object.entries(changes)
            const mine = all.filter(([key]) => own(key))
            // in one go: the write draws the block anew, and this one is gone
            if (mine.length)
                setOwn!(
                    Object.fromEntries(
                        mine.map(([key, value]) => [
                            key,
                            value === undefined ? undefined : flatPartLine(key, value).slice(key.length + 2),
                        ]),
                    ),
                )
            const shared = all.filter(([key]) => !own(key))
            if (!shared.length) return
            const ops = shared.map(([key, value]): WriteOp =>
                value === undefined
                    ? { op: 'delete', key }
                    : { op: 'set', key, value },
            )
            void runOps(path, ops)
                .then(refetchAll)
                .catch(writeFailed('update the chart axes'))
        }
        return {
            config: (
                <ChartConfigBar
                    view={view}
                    columns={[...columns]}
                    resolved={{
                        x: resolved.x,
                        y: resolved.y,
                        aggregate: resolved.aggregate,
                        bin: resolved.bin,
                    }}
                    onSet={onSet}
                />
            ),
        }
    })

    const viewSlots = createMemo<ViewBarSlots | undefined>(() => {
        // Read as a yes or no: a change of days, look or areas must not rebuild the bar, which would close
        // its open panel.
        if (isSlice())
            return calendarSliceSlots({
                days: () => slice()?.days ?? 1,
                only: () => slice()?.only ?? [],
                areas: () => sliceAreas(sliceCalendars()),
                look: () => slice()?.look ?? 'list',
                calendars: () => {
                    const from = props.view?.source
                    return [...(from?.kind === 'base' && from.ref ? [from.ref] : []), ...(props.view?.with ?? [])]
                },
                onSetKey: props.embeddedSource?.onSetKey,
            })
        if (activeType() === 'calendar') {
            // The tasks register's bar contributes no `actions` control any more — task
            // creation lives in the grid's own cells (see CalendarView.tsx's TasksCalendar) —
            // so `calendarSlots()` only needs to know which register is showing.
            return calendarSlots({
                isTasks: activeMode() === 'tasks',
                nav: calendarNav(),
                state: calendarState,
            })
        }
        if (activeType() === 'flashcards') return flashcardsSlots()
        if (activeType() === 'book') return bookSlots()
        return chartConfigSlot()
    })

    // ── The task write seam ───────────────────────────────────────────────────────────────
    // Toggle / status-menu / "+ task" writes live in baseTaskWrites.ts (pure, dependencies
    // injected); this only wires them to the resolved data and the refetches.
    const { toggleTaskRow, setTaskRowStatus, addTask, writeFailed } =
        createTaskWrites({
            api,
            setNoteTask: setNoteTaskStatus,
            appendTaskLine,
            openStatusMenu: openTaskStatusMenu,
            toast: pushToast,
            // A slice shows no cancelled task; every other layout here keeps its row in view.
            get cancel() {
                return isSlice() ? cancelTaskUndoable : undefined
            },
            undoToast: pushUndoToast,
            refetchAll,
            refetchRows,
            today: todayISO,
            editPath,
            config: () => data()?.config,
            view: activeViewConfig,
            ownsRows,
            rowCount: () => data()?.rows.length ?? 0,
        })

    // ── The heatmap write seam ────────────────────────────────────────────────
    /**
     * HeatmapView never calls `api` directly — it is handed a `HeatmapWriteSeam` (heatmapWrites.
     * ts) built here from the SAME resolved x/y/aggregate `buildChartData` produces for the
     * chart-axis pickers above, plus whichever origin `ownsRows()` says this view has. `undefined`
     * (no `basePath`, no resolved date x, or the view isn't a heatmap) means the view is
     * read-only — an inline ```query block with no base file has nowhere to write, same as the
     * chart config bar's own `basePath` gate above.
     *
     * `chart.points[].rows` are indices into THIS memo's own `rowsAll` flat array (buildChartData
     * bucketed exactly those rows), so resolving "what's on this day" never needs a second lookup
     * against `resolveProperty` — the bucketing HeatmapView itself does for rendering already
     * answered it.
     */
    const heatmapWrites = createMemo<HeatmapWriteSeam | undefined>(() => {
        if (activeType() !== 'heatmap') return undefined
        const path = data()?.basePath
        const view = activeViewConfig()
        const res = result()
        if (!path || !view || !res) return undefined
        const rowsAll = res.groups.flatMap(g => g.rows)
        if (rowsAll.some(isProblemRow)) return undefined
        const chart = buildChartData(rowsAll, { ...view, bin: 'day' })
        if (!chart.isDate || !chart.x) return undefined
        const xKey = chart.x
        const yKey = chart.y
        const isCount = chart.aggregate === 'count' || !yKey
        const origin: HeatmapOrigin =
            ownsRows() || data()?.refOwnsRows ? 'base' : 'query'

        const toWrite = (r: Row): WriteRow => ({
            index: r.index,
            path: r.file.path,
            note: storedNote(r),
        })
        const rowsFor = (date: string): WriteRow[] =>
            rowsOnDay(chart.points, rowsAll, date, toWrite)
        // Every stored row of the base, before the block's `where:`/`limit:`: a day whose row the
        // block hides still writes to that row.
        const storedFor = (date: string): WriteRow[] => {
            const stored = data()?.rows ?? []
            const all = buildChartData(stored, { ...view, x: xKey, bin: 'day' })
            return rowsOnDay(all.points, stored, date, toWrite)
        }

        const onSetDay = async (date: string, entered: number | undefined) => {
            if (!yKey) return false
            const row = dayRow(origin, rowsFor(date), () => storedFor(date))
            const intent = planSetValue({
                origin,
                xKey,
                yKey,
                date,
                row,
                entered,
                basePath: path,
            })
            try {
                switch (intent.kind) {
                    case 'none':
                        return false
                    case 'create':
                        await api.rowCreate(path, intent.note)
                        break
                    case 'update':
                        await api.rowUpdate(path, intent.index, intent.note, intent.was)
                        break
                    case 'delete':
                        await api.rowDelete(path, intent.index, intent.was)
                        break
                    case 'set-property':
                        await api.setProperty(intent.path, intent.key, intent.value)
                        break
                }
                await refetchAll()
                return true
            } catch (err) {
                writeLost()
                writeFailed('log the day')(err)
                return false
            }
        }

        const onToggleDay = async (date: string) => {
            const intent = planToggle({ xKey, date, rows: rowsFor(date) })
            try {
                switch (intent.kind) {
                    case 'none':
                        return false
                    case 'create':
                        await api.rowCreate(path, intent.note)
                        break
                    case 'delete-many':
                        for (const { index, was } of intent.rows) await api.rowDelete(path, index, was)
                        break
                }
                await refetchAll()
                return true
            } catch (err) {
                writeFailed('toggle the day')(err)
                // Some of a day's rows may be gone already, which moves the indices after them.
                await refetchAll()
                return false
            }
        }

        return { origin, isCount, onSetDay, onToggleDay }
    })

    // What the block itself says is known before its base loads, so a bar it turns off never shows.
    const look = () => activeViewConfig() ?? props.view?.part
    const host = (
        <div class={styles.host}>
            <Show when={props.embeddedSource ? look()?.toolbar !== false : editPath()}>
                <ViewBar
                    flush={!!props.embeddedSource}
                    titleYields={activeType() === 'book'}
                    quiet={activeType() === 'book' && bookRest().quiet}
                    awake={bookRest().awake}
                    identity={
                        <Show when={!props.embeddedSource?.named}>
                            <Show when={(props.embeddedSource && look()?.title) || baseName()}>
                                {n => (
                                    <Crumb
                                        icon={
                                            activeType() === 'calendar'
                                                ? 'Calendar'
                                                : activeType() === 'book'
                                                  ? 'BookOpen'
                                                  : 'Table'
                                        }
                                    >
                                        {n()}
                                    </Crumb>
                                )}
                            </Show>
                            <Show when={props.embeddedSource}>
                                <Badge inline tone="muted">query</Badge>
                            </Show>
                        </Show>
                    }
                    locus={viewSlots()?.locus}
                    readouts={viewSlots()?.readouts}
                    config={viewSlots()?.config}
                    actions={
                        <>
                            {viewSlots()?.actions}
                            <BaseViewActions
                                action="add-task"
                                when={
                                    activeMode() === 'tasks' &&
                                    activeType() !== 'calendar' &&
                                    activeType() !== 'flashcards' &&
                                    (ownsRows()
                                        ? !!editPath()
                                        : !!activeViewConfig()?.taskFile)
                                }
                                onAct={() =>
                                    void addTask().catch(
                                        writeFailed('create the task'),
                                    )
                                }
                            />
                            {/* A problem row is not a note to add: a `links` base has no [+]. */}
                            <Show when={result() && linksBase()}>
                                <SuggestFixes
                                    rows={result()!.groups.flatMap(g => g.rows)}
                                    onTurn={revalidateAfterWrite}
                                />
                            </Show>
                            <Show when={!linksBase() && data()}>
                                {d => (
                                    <AddRowAction
                                        basePath={d().basePath}
                                        config={d().config}
                                        view={activeViewConfig()!}
                                        ownsRows={ownsRows()}
                                        mode={activeMode()}
                                        onAdded={refetchAll}
                                    />
                                )}
                            </Show>
                            <BaseViewActions
                                action="settings"
                                when={!!editPath() && !slice()}
                                active={
                                    activeType() === 'calendar'
                                        ? calendarState.showCalendarSettings.value
                                        : settingsMode()
                                }
                                onAct={() => {
                                    // A calendar routes to its own settings modal.
                                    if (activeType() === 'calendar')
                                        calendarState.showCalendarSettings.value =
                                            !calendarState.showCalendarSettings.value
                                    else openBaseSettings()
                                }}
                            />
                            <BaseViewActions
                                action="edit-query"
                                when={!!props.embeddedSource?.onEditQuery}
                                onAct={() => props.embeddedSource?.onEditQuery?.()}
                            />
                            <BaseViewActions
                                action="source"
                                toggle={!props.embeddedSource}
                                when={!!(editPath() || props.embeddedSource)}
                                active={!!editPath() && sourceMode()}
                                onAct={() => {
                                    // Embedded query: reveal the fence inline in the editor.
                                    // Base file: toggle the textarea source panel.
                                    if (props.embeddedSource)
                                        props.embeddedSource.onReveal()
                                    else {
                                        setSourceMode(!sourceMode())
                                        setSettingsMode(false)
                                    }
                                }}
                            />
                        </>
                    }
                />
            </Show>

            <div class={styles.body}>
                <Show when={sourceMode() && editPath()}>
                    <BaseSourceEditor
                        path={editPath()!}
                        onClose={() => {
                            setSourceMode(false)
                            refetchAll()
                        }}
                    />
                </Show>
                <Show when={!sourceMode()}>
                    {/* No cached/fetched data yet: show a shaped skeleton (default table outline —
              the view kind isn't known until the config parses) so the pane shows
              structure immediately instead of a bare spinner. */}
                    <Show
                        when={data() && !viewProblem()}
                        fallback={
                            <Show
                                when={viewProblem() ?? loadError()}
                                fallback={<BaseSkeleton type="table" />}
                            >
                                {message => (
                                    <EmptyState fill title="couldn't load this base">
                                        {message()}
                                    </EmptyState>
                                )}
                            </Show>
                        }
                    >
                        <Switch
                            fallback={
                                <div
                                    class={styles.base}
                                    classList={{
                                        [styles.baseKanban]:
                                            activeType() === 'kanban',
                                    }}
                                >
                                    <Show
                                        when={result()}
                                        fallback={
                                            <BaseSkeleton type={activeType()} />
                                        }
                                    >
                                        {res => (
                                            <ViewRenderer
                                                result={res()}
                                                config={data()!.config}
                                                basePath={data()!.basePath}
                                                mode={activeMode()}
                                                ownsRows={ownsRows()}
                                                // A cell's own write: refetch in a transition so the
                                                // view stays painted. `refetchAll` suspends the pane,
                                                // which detaches the table and resets its scroll.
                                                onChange={revalidateAfterWrite}
                                                onToggle={toggleTaskRow}
                                                onSetStatus={setTaskRowStatus}
                                                onOpen={props.onOpen}
                                                heatmapWrites={heatmapWrites()}
                                                onReorder={
                                                    data()!.basePath
                                                        ? c =>
                                                              void writeConfig(
                                                                  data()!.basePath!,
                                                                  'order',
                                                                  c,
                                                                  refetchAll,
                                                              )
                                                        : undefined
                                                }
                                                onWidthsChange={
                                                    data()!.basePath
                                                        ? cw =>
                                                              void writeConfig(
                                                                  data()!.basePath!,
                                                                  'columnWidths',
                                                                  cw,
                                                              )
                                                        : undefined
                                                }
                                            />
                                        )}
                                    </Show>
                                </div>
                            }
                        >
                            <Match when={activeType() === 'flashcards'}>
                                <FlashcardsView
                                    rows={data()!.rows}
                                    config={deckConfig()!}
                                    basePath={data()!.basePath}
                                    // A card's write names a row by position in the base file that
                                    // stores it: this one, or the base this view draws. Cards from
                                    // notes have no such file and are only practised.
                                    deckPath={data()!.deck?.path}
                                    // A failed rows fetch leaves the last rows on screen, whose places in
                                    // the deck may be out of date.
                                    readOnly={
                                        !ownsRows() &&
                                        (!data()!.deck || fetchedRows.state === 'errored')
                                    }
                                    // Deliberately the combined refetch: this callback fires for a
                                    // reviewed markdown card (a write to another note) AND for a
                                    // reviewed row card (a write to the base file's stored row),
                                    // and the callback does not say which. Narrowing it means
                                    // threading that discriminator up from the child. Stales this
                                    // base's cache first (see `revalidateAfterWrite`), then runs the
                                    // same nested-transition revalidation as the SSE path so the
                                    // pane does not suspend and remount.
                                    onReviewed={revalidateAfterWrite}
                                    onBarSlots={setFlashcardsSlots}
                                />
                            </Match>
                            <Match when={activeType() === 'book'}>
                                <Show when={result()}>
                                    {res => (
                                        <BookView
                                            rows={res().groups.flatMap(g => g.rows)}
                                            view={res().view}
                                            basePath={data()!.basePath}
                                            ownsRows={ownsRows()}
                                            onChange={revalidateAll}
                                            onBarSlots={setBookSlots}
                                            onBarRest={setBookRest}
                                            start={bookStartOf(data()!.basePath)}
                                            onPosition={at => data()!.basePath && savePreviewView(data()!.basePath!, { bookAt: at })}
                                        />
                                    )}
                                </Show>
                            </Match>
                            <Match when={props.view?.days && !props.view.source && props.embeddedSource?.onSetKey}>
                                <CalendarPick
                                    onPick={refs => props.embeddedSource?.onSetKey?.('of', refs.join(', '))}
                                />
                            </Match>
                            <Match when={isSlice() && result()}>
                                <CalendarSlice
                                    calendars={sliceCalendars()}
                                    missing={doc()?.others?.filter(o => !o.config).map(o => o.ref)}
                                    days={slice()?.days ?? 1}
                                    only={slice()?.only}
                                    look={slice()?.look}
                                    actions={{
                                        openDay: (date, path = data()?.basePath) => {
                                            if (!path) return
                                            calendarNavFor(path).date.value = parseLocalDate(date)
                                            openNote(path)
                                        },
                                        toggle: toggleTaskRow,
                                        setStatus: setTaskRowStatus,
                                        changed: revalidateAfterWrite,
                                    }}
                                />
                            </Match>
                            <Match when={activeType() === 'calendar'}>
                                {/* Keyed on the nav so another base's calendar remounts under its
                                    own nav rather than inheriting this one's. */}
                                <Show when={calendarNav()} keyed>
                                    {nav => (
                                <CalendarView
                                    nav={nav}
                                    state={calendarState}
                                    basePath={data()!.basePath}
                                    result={result() ?? undefined}
                                    config={data()!.config}
                                    ownsRows={ownsRows()}
                                    onOpenBaseSettings={openBaseSettings}
                                    // Deliberately the combined refetch: this callback fires for a
                                    // task-line write (another note) AND for a stored-row write
                                    // (the base file itself), and the callback does not say which.
                                    // Narrowing it means threading that discriminator up from the
                                    // child. Runs the same nested-transition revalidation as the
                                    // SSE path (above, `revalidateAll`) so the pane does not
                                    // suspend and remount on its own write.
                                    onChange={revalidateAll}
                                />
                                    )}
                                </Show>
                            </Match>
                        </Switch>
                    </Show>
                </Show>
            </div>

            {/* Settings float over the live view as a modal (same chrome as the calendar's). */}
            <Show when={settingsMode() && !!data()}>
                <BaseSettings
                    type={activeType()}
                    config={data()!.config}
                    basePath={data()!.basePath}
                    rows={data()!.rows}
                    onClose={() => setSettingsMode(false)}
                    onSaved={() => {
                        setSettingsMode(false)
                        refetchAll()
                    }}
                />
            </Show>
        </div>
    )
    return props.embeddedSource ? (
        <BlockFrame
            title={look()?.toolbar === false ? look()?.title : undefined}
            frame={look()?.frame}
            onEdit={look()?.toolbar === false ? props.embeddedSource.onReveal : undefined}
        >
            {host}
        </BlockFrame>
    ) : (
        host
    )
}
