// app/src/editor/diagramRender.ts
//
// Draws a diagram fence's source (```mermaid, ```vega-lite) to SVG. Each language's library is
// large, so its drawer (mermaidDraw.ts, vegaDraw.ts) is a dynamic import that loads on the first
// fence of that language, like KaTeX in katexLoader.ts, and never at boot. Renders run one at a
// time: mermaid keeps one global config and draws through a scratch element in the document, so two
// overlapping renders with different inks would trade configs mid-draw.
//
// Results are cached by language + source + inks, and for a plot drawn from a base by the rows too,
// so it never shows rows from before a change. Each returned SVG carries fresh element ids
// (`scope`), since two drawings on a page that share an id resolve `url(#id)` to whichever came first.
import { isBasePath, isBaseText } from '../../../core/src/bases/baseFile'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { fileBasename } from '../../../core/src/pathUtils'
import { api } from '../api'
import type { ViewDeps } from '../bases/changeRelevance'
import { resolveQueryBasePath } from '../bases/queryBasePath'
import { sanitizeHtml } from '../sanitizeHtml'
import { refreshVaultTree } from '../treeStore'
import { inksFromStyle, inksKey, type DiagramInks, type DiagramLang } from './diagramInks'
import { errorLine as mermaidErrorLine } from './mermaidError'
import { noBase, plotBases, plotRows, type PlotRows } from './plotData'
import type { DrawnChart } from './vegaDraw'
import { plotErrorLine, readPlotSpec, type PlotSpec } from './vegaSpec'

export type DiagramResult = { svg: string } | { error: string }

/** What a plot reads from the vault: each base's rows, with what a later change is judged against,
 *  or why they could not be read. */
export type PlotData = { rows: PlotRows; deps: ViewDeps[] } | { error: string }

/** The bases a fence draws from. A source that cannot be read names none: drawing it says why. */
export function sourceBases(lang: DiagramLang, source: string): string[] {
    if (lang !== 'vega-lite' || !source.includes('base')) return []
    try {
        return plotBases(readPlotSpec(source))
    } catch {
        return []
    }
}

/** The vault path of the base `ref` names, or null. The tree is fetched, not read from its cache: a
 *  plot redraws on the very change that added or removed the base, before the cache has it. */
async function basePath(ref: string): Promise<string | null> {
    const paths = (await refreshVaultTree()).map(e => e.path)
    const path = resolveQueryBasePath(ref, paths)
    return paths.includes(path) ? path : null
}

/** The rows of every base in `refs`, resolved as a ```query block over it resolves them. */
export async function loadPlotData(refs: string[], version?: number): Promise<PlotData> {
    const rows: PlotRows = {}
    const deps: ViewDeps[] = []
    for (const ref of refs) {
        try {
            const path = await basePath(ref)
            const text = path === null ? '' : await api.read(path)
            if (path === null || !(isBasePath(path) || isBaseText(text)))
                return { error: noBase(ref) }
            const { config } = parseBaseFile(text, { name: fileBasename(path), path })
            const read = await api.resolveRows({ kind: 'base', ref }, version)
            rows[ref] = plotRows(config, read)
            deps.push({
                baseFilters: config.filters,
                spec: config.source,
                relevantPaths: new Set([path, ...read.map(r => r.file.path)]),
            })
        } catch {
            return { error: `could not read the base for ${ref}` }
        }
    }
    return { rows, deps }
}

type Drawer = {
    draw: (source: string, inks: DiagramInks, rows?: PlotRows) => Promise<string>
    /** Give the SVG's element ids a serial of their own. */
    scope: (svg: string, serial: number) => string
}

const DRAWERS: Record<
    DiagramLang,
    { load: () => Promise<Drawer>; errorLine: (err: unknown) => string }
> = {
    mermaid: {
        load: () =>
            import('./mermaidDraw').then(m => ({ draw: m.drawMermaid, scope: m.scopeMermaid })),
        errorLine: mermaidErrorLine,
    },
    'vega-lite': {
        load: () => import('./vegaDraw').then(m => ({ draw: m.drawPlot, scope: m.scopePlot })),
        errorLine: plotErrorLine,
    },
}

type Cached = { svg: string; scope: Drawer['scope'] } | { error: string }

const MAX_CACHED = 200
const cache = new Map<string, Cached>()
let queue: Promise<unknown> = Promise.resolve()
let serial = 0

async function draw(
    lang: DiagramLang,
    source: string,
    inks: DiagramInks,
    rows?: PlotRows,
): Promise<Cached> {
    // Outside the try: a library that failed to load says nothing about the source, so it is not
    // cached (renderDiagram's rejection path) and the next draw tries again.
    const drawer = await DRAWERS[lang].load()
    try {
        return { svg: sanitizeHtml(await drawer.draw(source, inks, rows)), scope: drawer.scope }
    } catch (err) {
        return { error: DRAWERS[lang].errorLine(err) }
    }
}

const handOut = (r: Cached): DiagramResult =>
    'svg' in r ? { svg: r.scope(r.svg, ++serial) } : r

/** Draw `source` in `inks` (the live theme's when omitted). `data` is what a plot's bases yield,
 *  for a caller that already read them; otherwise they are read here. Never rejects: a source the
 *  library cannot read resolves to `{ error }` with one line saying why. */
export function renderDiagram(
    lang: DiagramLang,
    source: string,
    inks: DiagramInks = currentInks(),
    data?: PlotData,
): Promise<DiagramResult> {
    const refs = data ? [] : sourceBases(lang, source)
    if (refs.length)
        return loadPlotData(refs).then(read => renderDiagram(lang, source, inks, read))
    if (data && 'error' in data) return Promise.resolve({ error: data.error })
    const rows = data?.rows
    const key = `${lang}\n${inksKey(inks)}\n${source}${rows ? `\n${JSON.stringify(rows)}` : ''}`
    const hit = cache.get(key)
    if (hit) return Promise.resolve(handOut(hit))
    const run = queue.then(() => draw(lang, source, inks, rows))
    queue = run.catch(() => undefined)
    return run.then(
        r => {
            cache.set(key, r)
            if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
            return handOut(r)
        },
        err => ({ error: DRAWERS[lang].errorLine(err) }),
    )
}

/** Draw a base's chart in the inks of the theme `at` is drawn in, at the size chrome is set in. `name` is the layer
 *  whose marks are placed. Never rejects, like renderDiagram; not cached, since a chart is drawn anew
 *  for each width its pane takes. */
export async function renderChart(
    spec: PlotSpec,
    name: string,
    at?: Element,
): Promise<DrawnChart | { error: string }> {
    try {
        const { drawChart, scopePlot } = await import('./vegaDraw')
        const inks = currentInks(at, '--fs-ui')
        // vega keeps each width it has measured, so one taken before the font landed would stay.
        await document.fonts.load(`${inks.fontSize} ${inks.font}`).catch(() => {})
        const drawn = await drawChart(spec, name, inks)
        return { ...drawn, svg: scopePlot(sanitizeHtml(drawn.svg), ++serial) }
    } catch (err) {
        return { error: plotErrorLine(err) }
    }
}

/** The inks of the theme `at` is drawn in, or the app's, with text at the size of the token `size`. */
export function currentInks(at?: Element, size = '--code-font-size'): DiagramInks {
    const style = getComputedStyle(at?.isConnected ? at : document.documentElement)
    return inksFromStyle(name =>
        style.getPropertyValue(name === '--code-font-size' ? size : name),
    )
}
