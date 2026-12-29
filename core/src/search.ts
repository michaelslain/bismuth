// core/src/search.ts
// Vault full-text search: a pure line matcher (findMatches) for snippets/replace,
// plus MiniSearch-backed ranking (searchVault) modeled on the Omnisearch plugin.
import MiniSearch from 'minisearch'
import { escapeRegExp } from './escapeRegExp'
import { getFileAccess } from './fileAccess'
import { mapWithConcurrency } from './concurrency'
import { fileBasename } from './pathUtils'
import { INLINE_TAG_REGEX } from './tags'
import { stripCode } from './wikilinks'
import { readAllNotes } from './readAllNotes'
import { binaryForCompanion, companionPathFor } from './fileKinds'
import type { StoreSpan } from './inkText'
import { inkDocumentOf, isInkedByPage } from './drawing/inkPages'

export interface SearchOpts {
    caseSensitive: boolean
    wholeWord: boolean
    regex: boolean
}

/** Extra, optional controls over a `searchVault` call. */
export interface SearchVaultOptions {
    /** Max snippets returned PER note. `matchCount` is unaffected — it is always the
     *  true total occurrence count, never `snippets.length`. Default 20. */
    snippetLimit?: number
    /** Only this vault-relative note is matched, so a caller asking one note for more snippets
     *  does not pay for building every other note's. */
    path?: string
}

const DEFAULT_SNIPPET_LIMIT = 20

export interface MatchSnippet {
    /** 1-based line number of the match. */
    line: number
    /** Text on the line before the match. */
    before: string
    /** The matched text. */
    match: string
    /** Text on the line after the match. */
    after: string
    /** The match is handwriting. */
    ink?: true
    /** 1-based page the handwriting is on, in a drawing or on a PDF or image. */
    page?: number
}

export interface SearchResult {
    path: string
    matchCount: number
    snippets: MatchSnippet[]
    /** Optional one-line rationale — only set by the AI prompt-search path (searchPrompt.ts);
     *  the literal /search path never populates it. Rendered as a faint caption on the switcher's result card. */
    reason?: string
}

/** Escape a string for literal use inside a RegExp. */

/**
 * Build a global RegExp for `query` honoring the toggles. Throws on an invalid
 * pattern when regex mode is on. Always global so callers can iterate matches.
 */
export function buildMatcher(query: string, opts: SearchOpts): RegExp {
    let source = opts.regex ? query : escapeRegExp(query)
    if (opts.wholeWord) source = `\\b(?:${source})\\b`
    const flags = 'g' + (opts.caseSensitive ? '' : 'i')
    return new RegExp(source, flags)
}

/** Find every match of `query` in `body`, with 1-based line numbers and split context. */
export function findMatches(
    body: string,
    query: string,
    opts: SearchOpts,
): MatchSnippet[] {
    return findMatchesLimited(body, query, opts, Infinity).snippets
}

/**
 * Same walk as `findMatches`, but stops allocating snippets past `limit` — `total` still counts
 * EVERY occurrence (so callers get a true matchCount without paying to materialize a snippet for
 * each one). Used by searchVault's per-keystroke path, where a note can have thousands of hits
 * and only the first `snippetLimit` are ever shown.
 */
export function findMatchesLimited(
    body: string,
    query: string,
    opts: SearchOpts,
    limit: number,
): { total: number; snippets: MatchSnippet[] } {
    if (!query) return { total: 0, snippets: [] }
    const re = buildMatcher(query, opts)
    const snippets: MatchSnippet[] = []
    let total = 0
    const lines = body.split('\n')
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(line)) !== null) {
            total++
            if (snippets.length < limit)
                snippets.push({
                    line: i + 1,
                    before: line.slice(0, m.index),
                    match: m[0],
                    after: line.slice(m.index + m[0].length),
                })
            if (m[0].length === 0) re.lastIndex++ // avoid zero-width infinite loop
        }
    }
    return { total, snippets }
}

/**
 * Optimal-string-alignment (OSA / restricted Damerau-Levenshtein) distance: Levenshtein plus
 * adjacent-transposition as a single edit. Plain Levenshtein counts `serach`→`search` as 2 edits
 * (delete+insert), so any fuzzy fraction loose enough to accept that typo also accepts two
 * unrelated deletions — this is what lets tier 3's post-filter tell a transposition apart from
 * genuinely-different words of the same edit distance.
 */
function osaDistance(a: string, b: string): number {
    const la = a.length
    const lb = b.length
    const d: number[][] = Array.from({ length: la + 1 }, () =>
        new Array(lb + 1).fill(0),
    )
    for (let i = 0; i <= la; i++) d[i][0] = i
    for (let j = 0; j <= lb; j++) d[0][j] = j
    for (let i = 1; i <= la; i++) {
        for (let j = 1; j <= lb; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1
            d[i][j] = Math.min(
                d[i - 1][j] + 1,
                d[i][j - 1] + 1,
                d[i - 1][j - 1] + cost,
            )
            if (
                i > 1 &&
                j > 1 &&
                a[i - 1] === b[j - 2] &&
                a[i - 2] === b[j - 1]
            )
                d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + cost)
        }
    }
    return d[la][lb]
}

/** Clip an over-long line's context so one giant line can't dominate a snippet payload. */
function clipSnippet(s: MatchSnippet): MatchSnippet {
    return {
        ...s,
        before: s.before.length > 80 ? s.before.slice(-80) : s.before,
        after: s.after.length > 160 ? s.after.slice(0, 160) : s.after,
    }
}

/** Extract markdown heading text (lines starting with #) for index weighting. */
function extractHeadings(body: string): string {
    return body
        .split('\n')
        .filter(l => /^#{1,6}\s/.test(l))
        .map(l => l.replace(/^#{1,6}\s/, ''))
        .join(' ')
}

/** Extract #tags from the body for index weighting. */
function extractBodyTags(body: string): string {
    // Strip fenced/inline code first (exactly like tags.ts extractTags) so tags inside
    // code blocks don't get indexed — keeping search's tag set in sync with the graph's.
    return [...stripCode(body).matchAll(INLINE_TAG_REGEX)]
        .map(m => m[1])
        .join(' ')
}

interface IndexDoc {
    id: string // path
    basename: string
    headings: string
    tags: string
    body: string
}

// Per-vault cached search index: the built MiniSearch index plus the per-path body map.
// listMarkdown + readNote over the whole vault on every keystroke-driven search is the
// hot cost; this builds once and reuses until a file-watch change invalidates it (see
// invalidateSearchIndex, wired into the server's applyDirty path). Results are identical
// to the uncached path for a given vault state because the index/bodies are rebuilt from
// the same listMarkdown + readNote inputs.
interface SearchIndex {
    mini: MiniSearch<IndexDoc>
    bodies: Map<string, string>
    // Lowercased mirror of `bodies`, kept in sync alongside it. Lets the case-insensitive
    // non-regex path in searchVault screen every note with a plain indexOf before paying for
    // a findMatches scan (buildMatcher + a RegExp per line) — the "cost control for every
    // note" this uncapped search relies on.
    lowerBodies: Map<string, string>
    paths: string[]
    /** The lines of each note that are ink. */
    inkLines: Map<string, ReadonlySet<number>>
    /** The stored readings of ink this was built from (`readingsStamp`). */
    inkStamp: string
}

/** What the index holds of one document. A note's drawings stand in it as their words, line for line. A
 *  drawing, or a PDF or image drawn on, is a document of its ink alone, one line per page. */
type Indexed = { id: string; body: string; inkLines?: ReadonlySet<number> }

/** Ink's store needs the desktop: where it cannot load there is no ink to find. */
const loadInk = () => import('./inkText').catch(() => null)

async function noteDocument(root: string, path: string, content: string): Promise<Indexed> {
    if (!content.includes('```draw')) return { id: path, body: content }
    const ink = await loadInk()
    if (!ink) return { id: path, body: content }
    const { text, inkLines } = await ink.noteWithInk(root, content, path)
    return { id: path, body: text, ...(inkLines.length ? { inkLines: new Set(inkLines) } : {}) }
}

async function inkDocument(root: string, path: string): Promise<Indexed | null> {
    const pages = (await (await loadInk())?.inkPageTexts(root, path)) ?? []
    return pages.length ? { id: path, body: pages.map(t => t.replace(/\s+/g, ' ')).join('\n') } : null
}

const toIndexDoc = ({ id, body }: Indexed): IndexDoc => ({
    id,
    basename: fileBasename(id),
    headings: extractHeadings(body),
    tags: extractBodyTags(body),
    body,
})
const indexCache = new Map<string, SearchIndex>()
// Dedupe concurrent cold builds for the same vault (mirrors AsyncCache's in-flight guard).
const indexInFlight = new Map<string, Promise<SearchIndex>>()
// Per-root generation counter (mirrors AsyncCache's generation guard): captured when a
// build starts and re-checked when it settles, so an invalidateSearchIndex() during the
// build drops the now-stale result instead of repopulating the cache with it.
const indexGeneration = new Map<string, number>()

/** Drop the cached search index for a vault (or all vaults). Called on file-watch invalidation. */
export function invalidateSearchIndex(root?: string): void {
    if (root === undefined) {
        indexCache.clear()
        indexInFlight.clear()
        indexGeneration.clear()
    } else {
        indexCache.delete(root)
        indexInFlight.delete(root)
        indexGeneration.set(root, (indexGeneration.get(root) ?? 0) + 1)
    }
}

/**
 * Incrementally patch the cached search index for the changed `paths` — re-reading just those notes
 * instead of dropping the whole index and re-walking the vault on the next /search (which was the cold
 * cost paid after every edit). No-op when nothing it holds changed. When nothing is cached yet, fall back to a
 * full invalidation (which also drops any in-flight build, so the next search rebuilds from current
 * files). Per path: gone-from-disk → discard; already-indexed → replace; new → add. `bodies` is the
 * authority for "is this path indexed". Mutates the cached index in place.
 */
export async function updateSearchIndex(
    root: string,
    paths: string[],
): Promise<void> {
    const idx = indexCache.get(root)
    if (!idx) {
        invalidateSearchIndex(root)
        return
    }
    // a `.draw` counts as the PDF or image it is drawn on, whose own coming and going counts too
    const docs = new Set(
        paths.flatMap(p => (p.endsWith('.md') ? [p] : isInkedByPage(p) ? [inkDocumentOf(p) ?? p] : [])),
    )
    if (docs.size === 0) return
    const { readNote } = await getFileAccess()
    for (const p of docs) {
        let now: Indexed | null
        try {
            now = p.endsWith('.md') ? await noteDocument(root, p, await readNote(root, p)) : await inkDocument(root, p)
        } catch {
            now = null // unreadable / removed
        }
        const indexed = idx.bodies.has(p)
        if (now === null) {
            if (indexed) {
                idx.mini.discard(p)
                idx.bodies.delete(p)
                idx.lowerBodies.delete(p)
                idx.inkLines.delete(p)
                const i = idx.paths.indexOf(p)
                if (i >= 0) idx.paths.splice(i, 1)
            }
            continue
        }
        const doc = toIndexDoc(now)
        if (indexed) {
            idx.mini.replace(doc)
        } else {
            idx.mini.add(doc)
            idx.paths.push(p)
        }
        keep(idx, now)
    }
}

function keep(idx: Pick<SearchIndex, 'bodies' | 'lowerBodies' | 'inkLines'>, d: Indexed): void {
    idx.bodies.set(d.id, d.body)
    idx.lowerBodies.set(d.id, d.body.toLowerCase())
    if (d.inkLines) idx.inkLines.set(d.id, d.inkLines)
    else idx.inkLines.delete(d.id)
}

/** The ink of every drawing, PDF and image that has some read. */
async function allInkDocuments(root: string): Promise<Indexed[]> {
    const ink = await loadInk()
    if (!ink) return []
    try {
        const docs = ink.inkedDocuments(await (await getFileAccess()).listFiles(root))
        const read = await mapWithConcurrency(docs, 16, d => inkDocument(root, d).catch(() => null))
        return read.filter(d => d !== null)
    } catch {
        return []
    }
}

async function buildSearchIndex(root: string): Promise<SearchIndex> {
    const { listMarkdown } = await getFileAccess()
    const listed = await listMarkdown(root)
    // A note that vanished between the listing and the read is skipped, not fatal.
    const notes = await readAllNotes(root, listed)
    const inkStamp = (await (await loadInk())?.readingsStamp(root)) ?? ''
    const found: Indexed[] = []
    for (const n of notes) found.push(await noteDocument(root, n.rel, n.content))
    found.push(...(await allInkDocuments(root)))
    const held = {
        paths: found.map(d => d.id),
        bodies: new Map<string, string>(),
        lowerBodies: new Map<string, string>(),
        inkLines: new Map<string, ReadonlySet<number>>(),
    }
    for (const d of found) keep(held, d)
    const docs = found.map(toIndexDoc)
    const mini = new MiniSearch<IndexDoc>({
        fields: ['basename', 'headings', 'tags', 'body'],
        storeFields: ['id'],
        searchOptions: {
            boost: { basename: 6, headings: 3, tags: 2, body: 1 },
            prefix: true,
            fuzzy: term => (term.length > 3 ? 0.2 : false),
        },
    })
    // Index in chunks with a REAL macrotask yield between them (addAllAsync uses setTimeout 0),
    // instead of one synchronous addAll: a cold build after a broad invalidation tokenizes the
    // whole vault, and doing that in one shot inside the POST /search handler blocked Bun's
    // single thread — starving the PTY WS and every other request for its duration. Identical
    // final index; race-safe because getSearchIndex's generation guard already discards a build
    // that an invalidation overtook. (A microtask yield would NOT release the I/O poll phase.)
    await mini.addAllAsync(docs, { chunkSize: 200 })
    return { mini, ...held, inkStamp }
}

/** Take in the documents whose ink this process has just read. `span` is what storing it did to the store, so
 *  the next search does not take the whole store in again. An index still being built is left alone: it knows
 *  the store as it was when it began, and follows from there. */
export async function indexInkReading(root: string, docs: string[], span?: StoreSpan): Promise<void> {
    const idx = indexCache.get(root)
    if (!idx) return
    const upToDate = span !== undefined && idx.inkStamp === span.from
    await updateSearchIndex(root, docs)
    if (upToDate && idx.inkStamp === span.from) idx.inkStamp = span.to
}

/** `bismuth ink` stores its readings from a process of its own, which changes no vault file: a search that
 *  finds the store changed takes the ink in again, and has the vectors do the same. */
async function followReadings(root: string, idx: SearchIndex): Promise<void> {
    const ink = await loadInk()
    for (;;) {
        const stamp = await ink?.readingsStamp(root)
        if (stamp === undefined || stamp === idx.inkStamp) return
        const running = refreshing.get(idx)
        if (!running) {
            const refresh = takeReadings(root, idx, stamp).finally(() => refreshing.delete(idx))
            refreshing.set(idx, refresh)
            return refresh
        }
        // it may have begun before the reading this search is after was stored: look again once it is over
        await running
    }
}

const refreshing = new WeakMap<SearchIndex, Promise<void>>()

async function takeReadings(root: string, idx: SearchIndex, stamp: string): Promise<void> {
    const notes = [...idx.bodies].filter(([p, body]) => p.endsWith('.md') && body.includes('```draw')).map(([p]) => p)
    // what the index holds counts too: ink read again as nothing has to leave it
    const held = [...idx.bodies.keys()].filter(isInkedByPage)
    const docs = [...new Set([...notes, ...held, ...(await allInkDocuments(root)).map(d => d.id)])]
    await updateSearchIndex(root, docs)
    idx.inkStamp = stamp
    await import('./vaultEmbed').then(m => m.syncVaultEmbeddings(root, docs)).catch(() => {})
}

async function getSearchIndex(root: string): Promise<SearchIndex> {
    const cached = indexCache.get(root)
    if (cached) {
        await followReadings(root, cached)
        return cached
    }
    const pending = indexInFlight.get(root)
    if (pending) return pending
    const gen = indexGeneration.get(root) ?? 0
    const build = buildSearchIndex(root).then(
        idx => {
            indexInFlight.delete(root)
            // Adopt the result only if no invalidation bumped the generation mid-build.
            if ((indexGeneration.get(root) ?? 0) === gen)
                indexCache.set(root, idx)
            return idx
        },
        err => {
            indexInFlight.delete(root)
            throw err
        },
    )
    indexInFlight.set(root, build)
    return build
}

/**
 * Rank vault notes for `query` and attach per-note match snippets. No cap on the number of
 * notes returned — every matching note comes back, and `matchCount` is always the note's TRUE
 * total occurrence count (never `snippets.length`, which is bounded by `extra?.snippetLimit`).
 *
 * Regex mode: MiniSearch can't parse an arbitrary pattern, so every note is scanned and the
 * results are ranked by match count, descending.
 *
 * Non-regex mode ranks in three tiers, each ordered internally, concatenated in this order:
 *   1. Literal hits MiniSearch also ranked — every note MiniSearch returned (BM25/fuzzy/prefix)
 *      that also contains a verbatim occurrence of `query` (honoring caseSensitive/wholeWord),
 *      in MiniSearch's own order.
 *   2. Literal hits MiniSearch missed — every OTHER note with a verbatim occurrence (typically
 *      mid-word, so no MiniSearch token/prefix match), sorted by total match count descending.
 *   3. Typo hits — only when `caseSensitive` is false. Notes with no verbatim occurrence that
 *      match a second, `combineWith: 'AND'` MiniSearch query (so a multi-word query requires
 *      every word to fuzzily match — no single-word OR noise), in that query's order. Snippets
 *      are built from each hit's matched document terms (the real words, not the mistyped
 *      query), merged by line then column. A hit whose matched terms occur only in its
 *      basename/headings/tags and never in the body is dropped — the switcher's file-name rows
 *      already cover names.
 *
 * Cost control: tiers 1 and 2 scan every candidate note's body for a literal match. For the
 * case-insensitive path (the common per-keystroke case) each note is first screened with a
 * plain `indexOf` against a cached lowercased body, so only notes that can possibly match pay
 * for a `findMatches` scan (a RegExp built + walked line by line).
 */
export async function searchVault(
    root: string,
    query: string,
    opts: SearchOpts,
    extra?: SearchVaultOptions,
): Promise<SearchResult[]> {
    if (!query) return []
    const s = extra?.snippetLimit
    const snippetLimit =
        Number.isInteger(s) && s! >= 0 ? s! : DEFAULT_SNIPPET_LIMIT
    const { mini, bodies, lowerBodies, paths, inkLines } = await getSearchIndex(root)
    const only = extra?.path
    // a PDF's or image's ink and its companion note are one result, so asking for one asks for both
    const inScope = (p: string) => only === undefined || p === only || (isInkedByPage(only) && p === companionPathFor(only))
    const finish = (found: SearchResult[]): SearchResult[] =>
        foldCompanions(
            found.map(r => ({ ...r, snippets: r.snippets.map(s => markInk(s, r.path, inkLines.get(r.path))) })),
            snippetLimit,
        )

    if (opts.regex) {
        const results: SearchResult[] = []
        for (const p of paths) {
            if (!inScope(p)) continue
            const snippets = findMatches(bodies.get(p) ?? '', query, opts)
            if (snippets.length === 0) continue
            results.push({
                path: p,
                matchCount: snippets.length,
                snippets: snippets.slice(0, snippetLimit),
            })
        }
        results.sort((a, b) => b.matchCount - a.matchCount)
        return finish(results)
    }

    // Cheap pre-filter shared by tiers 1 and 2: a literal (non-regex) match implies the raw
    // query substring occurs in the body, regardless of wholeWord — so indexOf is always a
    // valid, cheaper necessary condition to check before paying for findMatches.
    const lowerQuery = query.toLowerCase()
    function literalSnippets(p: string): { total: number; snippets: MatchSnippet[] } {
        if (opts.caseSensitive) {
            const body = bodies.get(p) ?? ''
            if (body.indexOf(query) === -1) return { total: 0, snippets: [] }
            return findMatchesLimited(body, query, opts, snippetLimit)
        }
        const lower = lowerBodies.get(p) ?? ''
        if (lower.indexOf(lowerQuery) === -1) return { total: 0, snippets: [] }
        return findMatchesLimited(bodies.get(p) ?? '', query, opts, snippetLimit)
    }

    const seen = new Set<string>()
    const results: SearchResult[] = []

    // Tier 1: literal hits MiniSearch also ranked, in MiniSearch's own order.
    const miniHits = mini.search(query)
    for (const hit of miniHits) {
        const p = hit.id as string
        if (seen.has(p) || !inScope(p)) continue
        const r = literalSnippets(p)
        if (r.total === 0) continue
        seen.add(p)
        results.push({ path: p, matchCount: r.total, snippets: r.snippets })
    }

    // Tier 2: literal hits MiniSearch missed (typically mid-word), sorted by match count desc.
    const tier2: { path: string; total: number; snippets: MatchSnippet[] }[] = []
    for (const p of paths) {
        if (seen.has(p) || !inScope(p)) continue
        const r = literalSnippets(p)
        if (r.total === 0) continue
        seen.add(p)
        tier2.push({ path: p, total: r.total, snippets: r.snippets })
    }
    tier2.sort((a, b) => b.total - a.total)
    for (const t of tier2)
        results.push({ path: t.path, matchCount: t.total, snippets: t.snippets })

    // Tier 3: typo hits — only for case-insensitive search. AND-combined so a multi-word query
    // requires every word to fuzzily match.
    if (!opts.caseSensitive) {
        // A looser fuzzy fraction than the index's default (0.2) for CANDIDATE GENERATION only —
        // tier 3 exists specifically to catch typos, so MiniSearch is deliberately over-loose
        // here. MiniSearch rounds this fraction to 2-3 edits for typical-length terms, which
        // would otherwise flood results with unrelated words of the same edit distance (`serach`
        // matching `each`/`reach`/`teach`/…). The post-filter below is what actually enforces a
        // typo-shaped distance, using transposition-aware osaDistance so `serach`→`search`
        // (1 transposition, 2 plain-Levenshtein edits) still passes while unrelated words don't.
        const typoHits = mini.search(query, {
            combineWith: 'AND',
            fuzzy: term => (term.length > 3 ? 0.34 : false),
        })
        const qTerms = query.toLowerCase().split(/\s+/).filter(Boolean)
        const uniqueQTerms = new Set(qTerms)
        const allowed = (len: number) => (len <= 3 ? 0 : len <= 7 ? 1 : 2)
        const isTypoOf = (q: string, t: string) =>
            t.startsWith(q) || osaDistance(q, t) <= allowed(q.length)
        for (const hit of typoHits) {
            const p = hit.id as string
            if (seen.has(p) || !inScope(p)) continue
            const filteredTerms = hit.terms.filter(t =>
                qTerms.some(q => isTypoOf(q, t)),
            )
            // AND semantics: every query word must be covered by a surviving term, or the note
            // only real-matched some of a multi-word query (e.g. `serach roadmap` with no
            // `roadmap`-shaped word in the note) and must be dropped like tiers 1/2 already do.
            const coveredQTerms = new Set(
                qTerms.filter(q => filteredTerms.some(t => isTypoOf(q, t))),
            )
            if (coveredQTerms.size < uniqueQTerms.size) continue
            const body = bodies.get(p) ?? ''
            let total = 0
            let merged: MatchSnippet[] = []
            for (const term of filteredTerms) {
                const r = findMatchesLimited(
                    body,
                    term,
                    { caseSensitive: false, wholeWord: true, regex: false },
                    snippetLimit,
                )
                total += r.total
                merged.push(...r.snippets)
            }
            if (total === 0) continue // matched only in basename/headings/tags
            merged.sort(
                (a, b) => a.line - b.line || a.before.length - b.before.length,
            )
            merged = merged.slice(0, snippetLimit)
            seen.add(p)
            results.push({ path: p, matchCount: total, snippets: merged })
        }
    }

    if (extra?.snippetLimit !== undefined)
        for (const r of results) r.snippets = r.snippets.map(clipSnippet)

    return finish(results)
}

/** Says where ink stands: the page, in a document of pages, or that the line is a drawing's. */
export function markInk<S extends MatchSnippet>(s: S, path: string, inkLines?: ReadonlySet<number>): S {
    if (isInkedByPage(path)) return { ...s, ink: true, page: s.line }
    return inkLines?.has(s.line) ? { ...s, ink: true } : s
}

/** One result for a PDF or image found both by its ink and by its companion note, named by the file,
 *  in the place of the better of the two. */
function foldCompanions(results: SearchResult[], snippetLimit: number): SearchResult[] {
    const byPath = new Map(results.map(r => [r.path, r]))
    const done = new Set<string>()
    return results.flatMap(r => {
        const file = binaryForCompanion(r.path) ?? r.path
        const ink = byPath.get(file)
        const note = byPath.get(companionPathFor(file))
        if (!ink || !note || !isInkedByPage(file)) return [r]
        if (done.has(file)) return []
        done.add(file)
        return [
            {
                path: file,
                matchCount: ink.matchCount + note.matchCount,
                snippets: [...ink.snippets, ...note.snippets].slice(0, snippetLimit),
            },
        ]
    })
}

/**
 * Rank vault notes for `query` and return the top `limit` as `{ path, body }` pairs — the SAME
 * MiniSearch ranking searchVault uses (BM25, fuzzy for longer terms, prefix, filename/heading/tag
 * boosts), but deliberately WITHOUT searchVault's post-ranking literal-snippet filter.
 *
 * searchVault drops every ranked hit whose body has no verbatim occurrence of the WHOLE query
 * string (`findMatches(...).length === 0 → continue`). For a natural-language question — "where did
 * I write about the Japan trip" — that sentence never appears literally in any note, so searchVault
 * returns [] for exactly the inputs the AI prompt-search feature targets. This accessor keeps the
 * useful tokenized/fuzzy ranking and hands the raw bodies to searchPrompt.ts, which re-derives a
 * byte-exact snippet from the indexed body around a model-chosen verbatim quote. Used ONLY by AI
 * prompt search; the literal /search path is unchanged.
 */
export async function rankCandidates(
    root: string,
    query: string,
    limit = 30,
): Promise<{ path: string; body: string; inkLines?: ReadonlySet<number> }[]> {
    if (!query.trim()) return []
    const { mini, bodies, inkLines } = await getSearchIndex(root)
    return mini
        .search(query)
        .slice(0, limit)
        .map(h => ({
            path: h.id as string,
            body: bodies.get(h.id as string) ?? '',
            inkLines: inkLines.get(h.id as string),
        }))
}
