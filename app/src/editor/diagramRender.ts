// app/src/editor/diagramRender.ts
//
// Draws a diagram fence's source (```mermaid, ```vega-lite) to SVG. Each language's library is
// large, so its drawer (mermaidDraw.ts, vegaDraw.ts) is a dynamic import that loads on the first
// fence of that language, like KaTeX in katexLoader.ts, and never at boot. Renders run one at a
// time: mermaid keeps one global config and draws through a scratch element in the document, so two
// overlapping renders with different inks would trade configs mid-draw.
//
// Results are cached by language + source + inks. Each returned SVG carries fresh element ids
// (`scope`), since two drawings on a page that share an id resolve `url(#id)` to whichever came first.
import { sanitizeHtml } from '../sanitizeHtml'
import { inksFromStyle, inksKey, type DiagramInks, type DiagramLang } from './diagramInks'
import { errorLine as mermaidErrorLine } from './mermaidError'
import { plotErrorLine } from './vegaSpec'

export type DiagramResult = { svg: string } | { error: string }

type Drawer = {
    draw: (source: string, inks: DiagramInks) => Promise<string>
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

async function draw(lang: DiagramLang, source: string, inks: DiagramInks): Promise<Cached> {
    // Outside the try: a library that failed to load says nothing about the source, so it is not
    // cached (renderDiagram's rejection path) and the next draw tries again.
    const drawer = await DRAWERS[lang].load()
    try {
        return { svg: sanitizeHtml(await drawer.draw(source, inks)), scope: drawer.scope }
    } catch (err) {
        return { error: DRAWERS[lang].errorLine(err) }
    }
}

const handOut = (r: Cached): DiagramResult =>
    'svg' in r ? { svg: r.scope(r.svg, ++serial) } : r

/** Draw `source` in `inks` (the live theme's when omitted). Never rejects: a source the library
 *  cannot read resolves to `{ error }` with one line saying why. */
export function renderDiagram(
    lang: DiagramLang,
    source: string,
    inks: DiagramInks = currentInks(),
): Promise<DiagramResult> {
    const key = `${lang}\n${inksKey(inks)}\n${source}`
    const hit = cache.get(key)
    if (hit) return Promise.resolve(handOut(hit))
    const run = queue.then(() => draw(lang, source, inks))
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

/** The live theme's inks, read off `:root`. */
export function currentInks(): DiagramInks {
    const style = getComputedStyle(document.documentElement)
    return inksFromStyle(name => style.getPropertyValue(name))
}
