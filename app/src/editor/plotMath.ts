// app/src/editor/plotMath.ts
//
// Math in a plot's text. An SVG cannot hold KaTeX (the sanitizer strips <foreignObject>), so each
// line of text with `$…$` in it is hidden once the SVG is on the page, and the set math is laid over
// the same spot: same anchor point, turn, scale, colour and size. The plot's own text only ever
// reaches the page as text nodes; the HTML put in is KaTeX's.
import { sanitizeHtml } from '../sanitizeHtml'
import { onMathReady, tryRenderMath } from './katexLoader'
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

/** Pull a box back to its anchor: the anchored edge across, the baseline down. */
function fit(box: HTMLElement): void {
    const baseline = box.lastElementChild as HTMLElement
    box.style.transform = `translate(${box.dataset.shift}, ${-baseline.offsetTop}px)`
}

/** Set the math in every text of the plot SVG in `host` (a positioned element) over that text, and
 *  keep it there as the SVG is scaled. Returns a cleanup. */
export function drawPlotMath(host: HTMLElement): () => void {
    const lines = mathLines(host)
    if (!lines.length) return () => {}
    const layer = document.createElement('div')
    layer.dataset.plotMath = ''
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none'
    host.append(layer)
    let done = false
    let waiting: (() => void) | undefined

    const place = () => {
        const frame = host.getBoundingClientRect()
        if (done || !frame.width) return
        // A scaled ancestor scales the screen boxes below, but not the host's own pixels.
        const k = frame.width / host.offsetWidth || 1
        for (const line of lines) {
            const to = line.text.getScreenCTM()
            if (!line.anchor || !to) continue
            const at = new DOMPoint(line.x, line.y).matrixTransform(to)
            const x = (at.x - frame.left) / k + host.scrollLeft
            const y = (at.y - frame.top) / k + host.scrollTop
            line.anchor.style.transform = `translate(${x}px, ${y}px) matrix(${to.a / k}, ${to.b / k}, ${to.c / k}, ${to.d / k}, 0, 0)`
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
