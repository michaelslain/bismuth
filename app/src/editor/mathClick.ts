// app/src/editor/mathClick.ts
// A click on rendered inline math finds the symbol that was clicked, so its LaTeX opens with the
// caret there (mathEntry.ts), or the caret lands there in a read-only editor. KaTeX's output carries
// no source positions, so the clicked glyph is matched by counting: the third `x` drawn is the third
// `x` written. `sourceGlyphs` and `offsetOfGlyph` are pure.
import { EditorView } from '@codemirror/view'
import { tryRenderMath } from './katexLoader'
import { mathAt } from './mathAt'

export type SourceGlyph = { ch: string; from: number; to: number }

/** Characters KaTeX draws as another one. */
const DRAWN: Record<string, string> = { '-': '−', '*': '∗', "'": '′' }

/** Every character `tex` draws, with the source that draws it, in written order. `draws` says what a
 *  command makes on its own (`\alpha` → `α`), or '' when it only shapes its arguments. */
export function sourceGlyphs(tex: string, draws: (command: string) => string): SourceGlyph[] {
    const out: SourceGlyph[] = []
    for (let i = 0; i < tex.length; ) {
        const env = /^\\(?:begin|end)\{[^}]*\}/.exec(tex.slice(i))
        const command = env ?? /^\\(?:[A-Za-z]+|[^])/.exec(tex.slice(i))
        if (command) {
            const to = i + command[0].length
            if (!env) for (const ch of draws(command[0])) out.push({ ch, from: i, to })
            i = to
            continue
        }
        const ch = tex[i]!
        if (!/[\s{}^_&$]/.test(ch)) out.push({ ch: DRAWN[ch] ?? ch, from: i, to: i + 1 })
        i++
    }
    return out
}

/** Where in the source the `index`th drawn glyph was written: its start, or its end when the click
 *  fell on its `after` half. Null when the source writes no such glyph. */
export function offsetOfGlyph(
    drawn: readonly string[],
    index: number,
    source: readonly SourceGlyph[],
    after: boolean,
): number | null {
    const ch = drawn[index]
    const nth = drawn.slice(0, index).filter(c => c === ch).length
    const same = source.filter(g => g.ch === ch)
    const hit = same[Math.min(nth, same.length - 1)]
    return hit ? (after ? hit.to : hit.from) : null
}

const drawnBy = new Map<string, string>()
/** What a command draws with no arguments, by asking KaTeX once. */
function draws(command: string): string {
    const known = drawnBy.get(command)
    if (known !== undefined) return known
    const out = tryRenderMath(command, false)
    if (!out) return ''
    let text = ''
    if ('html' in out) {
        const el = document.createElement('div')
        el.innerHTML = out.html
        text = leavesOf(el).map(l => l.ch).join('')
    }
    drawnBy.set(command, text)
    return text
}

type Leaf = { ch: string; node: Text; at: number }

/** Every visible character of KaTeX's HTML, in the order it was written. KaTeX lists a fraction's
 *  rows bottom up, so those are read in reverse. */
function leavesOf(root: Element): Leaf[] {
    const out: Leaf[] = []
    const visit = (node: Node) => {
        if (node instanceof Text) {
            ;[...node.data].forEach((ch, at) => {
                if (!/[\s​]/.test(ch)) out.push({ ch, node, at })
            })
            return
        }
        if (!(node instanceof Element) || node.matches('.katex-mathml')) return
        const kids = [...node.childNodes]
        if (node.matches('.mfrac > .vlist-t > .vlist-r > .vlist')) kids.reverse()
        kids.forEach(visit)
    }
    visit(root)
    return out
}

/** The source offset under a click at `x`, `y` on rendered math. */
export function offsetAt(dom: Element, tex: string, x: number, y: number): number | null {
    const leaves = leavesOf(dom)
    const range = document.createRange()
    let best = -1
    let bestGap = Infinity
    let after = false
    leaves.forEach((leaf, i) => {
        range.setStart(leaf.node, leaf.at)
        range.setEnd(leaf.node, leaf.at + leaf.ch.length)
        const r = range.getBoundingClientRect()
        const gap = Math.hypot(
            Math.max(r.left - x, 0, x - r.right),
            Math.max(r.top - y, 0, y - r.bottom),
        )
        if (gap < bestGap) {
            best = i
            bestGap = gap
            after = x > (r.left + r.right) / 2
        }
    })
    if (best < 0) return null
    const source = sourceGlyphs(tex, draws)
    return offsetOfGlyph(leaves.map(l => l.ch), best, source, after)
}

/** Movement under this many px between press and release is a click, not a drag. */
const CLICK_SLOP_PX = 3

/** The press is measured while the math is still drawn, and the caret moves on release: by then
 *  CodeMirror has placed its own caret and shown the source, and a drag has become a selection. */
const pressed = new WeakMap<EditorView, { pos: number; x: number; y: number }>()

export const mathClick = EditorView.domEventHandlers({
    mousedown(event, view) {
        pressed.delete(view)
        if (event.button !== 0 || event.detail > 1) return false
        if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
        const dom = (event.target as Element | null)?.closest?.('[data-math-inline]')
        if (!dom || !view.contentDOM.contains(dom)) return false
        const math = mathAt(view.state, view.posAtDOM(dom) + 1)
        if (!math) return false
        const tex = view.state.sliceDoc(math.innerFrom, math.innerTo)
        const { clientX: x, clientY: y } = event
        const offset = offsetAt(dom, tex, x, y)
        if (offset !== null) pressed.set(view, { pos: math.innerFrom + offset, x, y })
        return false
    },
    mouseup(event, view) {
        const press = pressed.get(view)
        pressed.delete(view)
        if (!press || !view.state.selection.main.empty) return false
        const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y)
        if (moved > CLICK_SLOP_PX || press.pos > view.state.doc.length) return false
        view.dispatch({ selection: { anchor: press.pos }, userEvent: 'select.pointer' })
        return false
    },
})
