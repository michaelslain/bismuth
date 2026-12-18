// app/src/editor/mathEntry.ts
// The ways into a formula: a click on it, an arrow key or Backspace beside it, or typing after a
// fresh `$`. Each opens the LaTeX box (openMath.ts). A `$$` block opens it only from a click on its
// result; the caret walking onto it edits its source in place.
import { Prec, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { mathAt, mathInside, type MathAt } from './mathAt'
import { offsetAt } from './mathClick'
import { setOpenMath } from './openMath'

let lastId = 0

function open(view: EditorView, math: MathAt, at: number, typed?: string, block = false): boolean {
    if (view.state.readOnly || (math.block && !(block && math.display))) return false
    const delim = math.display ? 2 : 1
    // An empty `$$` pair reads as a display block's fence, so it holds a space until the box types.
    const pad = math.innerFrom === math.innerTo ? 1 : 0
    const to = math.to + pad
    view.dispatch({
        changes: pad ? { from: math.innerFrom, insert: ' ' } : undefined,
        selection: { anchor: to },
        effects: setOpenMath.of({ id: ++lastId, from: math.from, to, delim, at, typed }),
        userEvent: pad ? 'input.type' : 'select',
    })
    return true
}

/** The formula that starts (`dir` 1) or ends (-1) exactly at the caret. */
export function mathBeside(state: EditorState, dir: 1 | -1): MathAt | null {
    const { empty, head } = state.selection.main
    if (!empty || state.selection.ranges.length > 1) return null
    const math = mathAt(state, head)
    return math && (dir > 0 ? math.from : math.to) === head ? math : null
}

const step = (dir: 1 | -1) => (view: EditorView) => {
    const math = mathBeside(view.state, dir)
    return !!math && open(view, math, dir > 0 ? 0 : math.innerTo - math.innerFrom)
}

/** Whether typing `ch` at the caret starts a formula: after the `$|$` a typed `$` leaves, or after a
 *  number there (`$2|$`). A digit or a space is still a price (`$5 off`), and so is `$5k` or `$5-10`. */
export function startsMath(state: EditorState, pos: number, ch: string): MathAt | null {
    if (ch.length !== 1 || /[\s\d$.,]/.test(ch)) return null
    const math = mathInside(state, pos)
    if (!math || math.block || pos !== math.innerTo) return null
    const tex = state.sliceDoc(math.innerFrom, math.innerTo)
    if (!tex) return math
    return /^[\d.,]+$/.test(tex) && !/[kKmMbB\-/)%]/.test(ch) ? math : null
}

export const mathEntry: Extension = Prec.highest([
    keymap.of([
        { key: 'ArrowRight', run: step(1) },
        { key: 'ArrowLeft', run: step(-1) },
        { key: 'Backspace', run: step(-1) },
        { key: 'Delete', run: step(1) },
    ]),
    EditorView.inputHandler.of((view, from, to, text) => {
        const math = from === to && !view.composing ? startsMath(view.state, from, text) : null
        return !!math && open(view, math, math.innerTo - math.innerFrom, text)
    }),
    EditorView.domEventHandlers({
        mousedown(event, view) {
            if (event.button !== 0 || event.detail > 1) return false
            if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
            const target = event.target as Element | null
            const dom = target?.closest?.('[data-math-inline]')
            const block = !dom ? target?.closest?.('[data-math-block]') : null
            const hit = dom ?? block
            if (!hit || !view.contentDOM.contains(hit)) return false
            const math = mathAt(view.state, view.posAtDOM(hit) + (block ? 0 : 1))
            if (!math) return false
            const tex = view.state.sliceDoc(math.innerFrom, math.innerTo)
            const at = offsetAt(hit, tex, event.clientX, event.clientY) ?? tex.length
            if (!open(view, math, at, undefined, !!block)) return false
            event.preventDefault()
            return true
        },
    }),
])
