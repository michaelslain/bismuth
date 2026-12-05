// app/src/editor/mermaidRender.ts
//
// Draws a ```mermaid fence's source to SVG. Mermaid is large, so it loads on the first diagram
// (a dynamic import, like KaTeX in katexLoader.ts) and never at boot. Renders run one at a time:
// mermaid keeps one global config and draws through a scratch element in the document, so two
// overlapping renders with different inks would trade configs mid-draw.
//
// Results are cached by source + inks. Each returned SVG carries a fresh element id: mermaid
// scopes its stylesheet and arrowhead markers by the SVG's id, and two copies of one diagram on a
// page sharing an id would point their arrows at whichever copy came first (a hidden one draws
// none).
import { sanitizeHtml } from '../sanitizeHtml'
import {
    inksFromStyle,
    inksKey,
    mermaidConfig,
    type DiagramInks,
} from './mermaidTheme'

export type DiagramResult = { svg: string } | { error: string }

type Mermaid = typeof import('mermaid').default

let mermaid: Promise<Mermaid> | null = null
const load = (): Promise<Mermaid> =>
    (mermaid ??= import('mermaid').then(m => m.default))

// The id a cached SVG was drawn under; swapped for a fresh one on every hand-out.
const CACHE_ID = 'bismuth-mermaid-src'
const MAX_CACHED = 200
const cache = new Map<string, DiagramResult>()
let configured = ''
let queue: Promise<unknown> = Promise.resolve()
let serial = 0

/** One short line saying why mermaid could not draw a source. A parse error drops mermaid's list
 *  of the grammar tokens it expected (`'AMP', 'COLON', …`), which names nothing a writer typed, and
 *  keeps the line and what it found there. */
export function errorLine(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err)
    const lines = raw
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
    if (!lines.length) return 'could not draw this diagram'
    const at = /^Parse error on line (\d+):?$/.exec(lines[0]!)
    if (at) {
        const got = /got '([^']+)'/.exec(raw)?.[1]
        if (got === 'EOF') return 'the diagram ends too early'
        return `parse error on line ${at[1]}${got ? `, unexpected ${got.toLowerCase()}` : ''}`
    }
    const unknown = /^No diagram type detected.*?text:\s*(\S+)/.exec(lines[0]!)
    if (unknown) return `unknown diagram type: ${unknown[1]}`
    return lines[0]!
}

async function draw(source: string, inks: DiagramInks, key: string): Promise<DiagramResult> {
    const m = await load()
    if (configured !== key) {
        m.initialize(mermaidConfig(inks) as Parameters<Mermaid['initialize']>[0])
        configured = key
    }
    try {
        await m.parse(source)
        const { svg } = await m.render(CACHE_ID, source)
        return { svg: sanitizeHtml(svg) }
    } catch (err) {
        // A failed render can leave mermaid's scratch element behind.
        document.getElementById(`d${CACHE_ID}`)?.remove()
        return { error: errorLine(err) }
    }
}

function handOut(r: DiagramResult): DiagramResult {
    if (!('svg' in r)) return r
    return { svg: r.svg.split(CACHE_ID).join(`bismuth-mermaid-${++serial}`) }
}

/** Draw `source` in `inks` (the live theme's when omitted). Never rejects: a diagram mermaid
 *  cannot read resolves to `{ error }` with one line saying why. */
export function renderDiagram(
    source: string,
    inks: DiagramInks = currentInks(),
): Promise<DiagramResult> {
    const ik = inksKey(inks)
    const key = `${ik}\n${source}`
    const hit = cache.get(key)
    if (hit) return Promise.resolve(handOut(hit))
    const run = queue.then(() => draw(source, inks, ik))
    queue = run.catch(() => undefined)
    return run.then(r => {
        cache.set(key, r)
        if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
        return handOut(r)
    }, err => ({ error: errorLine(err) }))
}

/** The live theme's inks, read off `:root`. */
export function currentInks(): DiagramInks {
    const style = getComputedStyle(document.documentElement)
    return inksFromStyle(name => style.getPropertyValue(name))
}
