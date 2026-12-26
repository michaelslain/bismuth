// app/src/editor/plotMath.ts
//
// Math in a plot's text. An SVG cannot hold KaTeX (the sanitizer strips <foreignObject>), so each
// line of text with `$…$` in it is hidden once the SVG is on the page, and the set math is laid over
// the same spot: same anchor point, turn, scale, colour and size. The plot's own text only ever
// reaches the page as text nodes; the HTML put in is KaTeX's.
//
// Two ways to hold the set math there: `drawPlotMath` follows a live SVG with pixels and keeps
// watching it; `bakePlotMath` writes it once, in shares of the figure, for a document with no script.
import { sanitizeHtml } from '../sanitizeHtml'
import { onMathReady, tryRenderMath, whenMathReady } from './katexLoader'
import { splitPlotMath, type PlotMathPart } from './plotData'

/** Math beside the plot's mono face at one size reads small. */
const MATH_SIZE = '1.15em'

/** How far the box is pulled back from its anchor point, as a share of its own width. */
const ANCHOR_SHIFT: Record<string, string> = { middle: '-50%', end: '-100%' }

type Line = {
    /** The `<text>`, whose transform places every line in it. */
    text: SVGTextElement
    /** The element holding this line's words: the text itself, or one `<tspan>` of it. */
    line: SVGElement
    x: number
    y: number
    parts: PlotMathPart[]
    anchor?: HTMLElement
}

const num = (el: Element, name: string) => parseFloat(el.getAttribute(name) ?? '') || 0

/** The lines of the SVG's text with math in them. A line with only an escaped dollar is put right
 *  where it is. */
function mathLines(host: HTMLElement): Line[] {
    const lines: Line[] = []
    for (const text of host.querySelectorAll<SVGTextElement>('svg text')) {
        const spans = text.querySelectorAll<SVGElement>('tspan')
        let y = num(text, 'y')
        for (const line of spans.length ? spans : [text]) {
            if (line !== text) y += num(line, 'dy')
            const words = line.textContent ?? ''
            if (!words.includes('$')) continue
            const parts = splitPlotMath(words)
            if (parts.some(p => p.math)) lines.push({ text, line, x: num(text, 'x'), y, parts })
            else line.textContent = parts.map(p => p.value).join('')
        }
    }
    return lines
}

/** The line set as HTML, or null when some of its math does not parse. */
function typeset(parts: PlotMathPart[]): Node[] | null {
    const nodes: Node[] = []
    for (const part of parts) {
        if (!part.math) {
            nodes.push(document.createTextNode(part.value))
            continue
        }
        const set = tryRenderMath(part.value, false)
        if (!set || !('html' in set)) return null
        const math = document.createElement('span')
        math.innerHTML = sanitizeHtml(set.html)
        const root = math.firstElementChild as HTMLElement | null
        if (root) root.style.fontSize = MATH_SIZE
        nodes.push(math)
    }
    return nodes
}

/** The layer the set math lies in, over the plot. */
function buildLayer(host: HTMLElement, size: string): HTMLElement {
    const layer = document.createElement('div')
    layer.dataset.plotMath = ''
    layer.style.cssText = `position:absolute;left:0;top:0;${size};pointer-events:none`
    host.append(layer)
    return layer
}

/** An anchor at the line's own origin, holding a box whose baseline and anchored edge sit on it. */
function buildAnchor(layer: HTMLElement, line: Line, nodes: Node[]): HTMLElement {
    const read = getComputedStyle(line.text)
    const anchor = document.createElement('div')
    anchor.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0'
    const box = document.createElement('div')
    box.style.cssText = 'position:absolute;left:0;top:0;white-space:pre;line-height:normal'
    box.style.color = read.fill
    box.style.opacity = read.opacity
    box.style.fontFamily = read.fontFamily
    box.style.fontSize = read.fontSize
    box.style.fontWeight = read.fontWeight
    // An empty inline-block sits on the baseline, so its offset is the box's ascent.
    const baseline = document.createElement('span')
    baseline.style.display = 'inline-block'
    box.append(...nodes, baseline)
    anchor.append(box)
    layer.append(anchor)
    box.dataset.shift = ANCHOR_SHIFT[read.textAnchor] ?? '0px'
    fit(box)
    return anchor
}

/** Pull a box back to its anchor: the anchored edge across, the baseline down. `em` is the box's
 *  font size, for a pull that follows a size that changes. */
function fit(box: HTMLElement, em?: number): void {
    const down = (box.lastElementChild as HTMLElement).offsetTop
    const up = em ? `${-down / em}em` : `${-down}px`
    box.style.transform = `translate(${box.dataset.shift}, ${up})`
}

/** Where the line's anchor point is, in `host`'s own pixels, with the turn and scale of its text.
 *  `k` is how far a scaled ancestor scales the screen boxes, which `host`'s pixels are not. */
function locate(host: HTMLElement, line: Line, frame: DOMRect, k: number) {
    const to = line.text.getScreenCTM()
    if (!to) return null
    const at = new DOMPoint(line.x, line.y).matrixTransform(to)
    return {
        x: (at.x - frame.left) / k + host.scrollLeft,
        y: (at.y - frame.top) / k + host.scrollTop,
        turn: `matrix(${to.a / k}, ${to.b / k}, ${to.c / k}, ${to.d / k}, 0, 0)`,
    }
}

/** Set the math in every text of the plot SVG in `host` (a positioned element) over that text, and
 *  keep it there as the SVG is scaled. Returns a cleanup. */
export function drawPlotMath(host: HTMLElement): () => void {
    const lines = mathLines(host)
    if (!lines.length) return () => {}
    const layer = buildLayer(host, 'width:0;height:0')
    let done = false
    let waiting: (() => void) | undefined

    const place = () => {
        const frame = host.getBoundingClientRect()
        if (done || !frame.width) return
        // A scaled ancestor scales the screen boxes below, but not the host's own pixels.
        const k = frame.width / host.offsetWidth || 1
        for (const line of lines) {
            if (!line.anchor) continue
            const at = locate(host, line, frame, k)
            if (at) line.anchor.style.transform = `translate(${at.x}px, ${at.y}px) ${at.turn}`
        }
    }

    const set = () => {
        if (done) return
        // Null until KaTeX has loaded: the source stays readable until then.
        if (!tryRenderMath('x', false)) {
            waiting = onMathReady(set)
            return
        }
        for (const line of lines) {
            const nodes = line.anchor ? null : typeset(line.parts)
            if (!nodes) continue
            line.anchor = buildAnchor(layer, line, nodes)
            line.line.style.visibility = 'hidden'
        }
        place()
    }

    // Fires once the host first has a box, and each time the SVG is scaled or the column changes.
    const watch = new ResizeObserver(place)
    watch.observe(host)
    const svg = host.querySelector('svg')
    if (svg) watch.observe(svg)
    // The math faces load after the boxes are built and move their baselines.
    const refit = () => {
        for (const line of lines)
            if (line.anchor) fit(line.anchor.firstElementChild as HTMLElement)
    }
    document.fonts.addEventListener('loadingdone', refit)
    set()

    return () => {
        done = true
        waiting?.()
        watch.disconnect()
        document.fonts.removeEventListener('loadingdone', refit)
        layer.remove()
        for (const line of lines) line.line.style.visibility = ''
    }
}

/** Set the math of the plot in `fig` (the SVG's wrapper in an export) so that it stays on its text
 *  at any width, with no script: positions are percentages of the figure, sizes are shares of its
 *  width (`cqw`), and every style a box needs is written on it. The figure is measured off screen
 *  at the SVG's natural width, then put back where it was. A line whose math does not parse keeps
 *  its source. */
export async function bakePlotMath(fig: HTMLElement): Promise<void> {
    const svg = fig.querySelector('svg')
    const width = parseFloat(svg?.style.maxWidth ?? '') || (svg?.viewBox.baseVal?.width ?? 0)
    if (!svg || !width) return
    await whenMathReady()
    // The figure is as tall as its drawing alone, so a share of its height is one of the SVG's.
    svg.style.display = 'block'
    svg.style.height = 'auto'
    fig.style.cssText = `position:relative;container-type:inline-size;width:100%;max-width:${width}px`
    const host = document.createElement('div')
    host.style.cssText = `position:absolute;left:-100000px;top:0;width:${width}px;visibility:hidden;text-align:left`
    const place = document.createComment('')
    fig.replaceWith(place)
    try {
        host.append(fig)
        document.body.append(host)
        await bake(fig, width)
    } finally {
        if (place.parentNode) place.replaceWith(fig)
        else fig.remove()
        host.remove()
    }
}

async function bake(fig: HTMLElement, width: number): Promise<void> {
    const lines = mathLines(fig)
    const layer = buildLayer(fig, 'width:100%;height:100%')
    for (const line of lines) {
        const nodes = typeset(line.parts)
        if (!nodes) continue
        line.anchor = buildAnchor(layer, line, nodes)
        // The exported document's own `.katex` rule would move the math inside its box.
        for (const math of line.anchor.querySelectorAll<HTMLElement>('.katex')) {
            math.style.display = 'inline'
            math.style.margin = '0'
        }
    }
    if (!layer.childElementCount) return layer.remove()
    // Laying the boxes out asks for the math faces; their baselines are read once they are in.
    void layer.offsetHeight
    await document.fonts.ready
    const frame = fig.getBoundingClientRect()
    for (const line of lines) {
        if (!line.anchor) continue
        const box = line.anchor.firstElementChild as HTMLElement
        const size = parseFloat(box.style.fontSize)
        fit(box, size)
        delete box.dataset.shift
        box.style.fontSize = `${(size / width) * 100}cqw`
    }
    for (const line of lines) {
        const at = line.anchor && locate(fig, line, frame, 1)
        if (!at) continue
        line.anchor!.style.left = `${(at.x / frame.width) * 100}%`
        line.anchor!.style.top = `${(at.y / frame.height) * 100}%`
        line.anchor!.style.transform = at.turn
        line.line.style.visibility = 'hidden'
    }
}
