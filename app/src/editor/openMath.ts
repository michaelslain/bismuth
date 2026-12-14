// app/src/editor/openMath.ts
// The inline formula being edited. It stays typeset in its sentence while its LaTeX is typed in the
// box under it (MathBox.tsx); every change is written back here, so the document only ever holds
// LaTeX. mathEntry.ts opens one, mathBoxHost.tsx shows the box.
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { MathResult } from './mathResult'

export type OpenMath = {
    /** Tells one opening from the next, so a late event from a closed box is dropped. */
    id: number
    /** The whole formula, delimiters included. */
    from: number
    to: number
    /** `$` is 1, a one-line `$$…$$` is 2. */
    delim: 1 | 2
    /** Where the box's caret starts, as an offset in the LaTeX. */
    at: number
    /** The character that opened an empty formula, for the box to type. */
    typed?: string
}

export const setOpenMath = StateEffect.define<OpenMath | null>()

/** What an emptied formula holds while its box is open: a bare `$$` would open a display block. */
const EMPTY = ' '

export const openTex = (state: EditorState, o: OpenMath) => {
    const tex = state.sliceDoc(o.from + o.delim, o.to - o.delim)
    return tex === EMPTY ? '' : tex
}

class OpenMathWidget extends WidgetType {
    constructor(
        private readonly id: number,
        private readonly tex: string,
        private readonly display: boolean,
    ) {
        super()
    }
    eq(o: OpenMathWidget) {
        return o.id === this.id && o.tex === this.tex
    }
    toDOM(view: EditorView) {
        const result = new MathResult(this.display, () => view.requestMeasure())
        result.dom.classList.add('cm-math-open')
        result.dom.dataset.openMath = String(this.id)
        result.dom.toggleAttribute('data-empty', !this.tex)
        result.show(this.tex)
        results.set(result.dom, result)
        return result.dom
    }
    /** Keeps the element, and with it the last render that parsed and the box's anchor. */
    updateDOM(dom: HTMLElement) {
        if (dom.dataset.openMath !== String(this.id)) return false
        dom.toggleAttribute('data-empty', !this.tex)
        results.get(dom)?.show(this.tex)
        return true
    }
    destroy(dom: HTMLElement) {
        results.get(dom)?.destroy()
    }
}
const results = new WeakMap<HTMLElement, MathResult>()

export const openMathField = StateField.define<OpenMath | null>({
    create: () => null,
    update(value, tr) {
        for (const e of tr.effects) if (e.is(setOpenMath)) return e.value
        if (!value || !tr.docChanged) return value
        const from = tr.changes.mapPos(value.from, 1)
        const to = tr.changes.mapPos(value.to, -1)
        const mark = '$'.repeat(value.delim)
        // Something else rewrote the formula (an undo, a reload) and took a delimiter with it.
        const intact =
            to - from >= 2 * value.delim &&
            tr.newDoc.sliceString(from, from + value.delim) === mark &&
            tr.newDoc.sliceString(to - value.delim, to) === mark
        return intact ? { ...value, from, to } : null
    },
    provide: f =>
        EditorView.decorations.compute([f, 'doc'], state => {
            const o = state.field(f)
            if (!o) return Decoration.none
            const widget = new OpenMathWidget(o.id, openTex(state, o), o.delim === 2)
            return Decoration.set(Decoration.replace({ widget }).range(o.from, o.to))
        }),
})

export const openMath = (state: EditorState) => state.field(openMathField, false) ?? null

/** The box changed the LaTeX of formula `id`. */
export function writeOpenMath(view: EditorView, id: number, tex: string): void {
    const o = openMath(view.state)
    if (o?.id !== id || openTex(view.state, o) === tex) return
    view.dispatch({
        changes: { from: o.from + o.delim, to: o.to - o.delim, insert: tex || EMPTY },
        userEvent: 'input.type',
    })
}

/** Closes formula `id` with the caret `before` or `after` it, or `away` when focus has gone
 *  elsewhere. An empty formula is taken out; the edge spaces a `$` cannot have inside it go too. */
export function closeOpenMath(view: EditorView, id: number, side: 'before' | 'after' | 'away'): void {
    const o = openMath(view.state)
    if (o?.id !== id) return
    const raw = view.state.sliceDoc(o.from + o.delim, o.to - o.delim)
    const tex = raw.trim()
    const mark = '$'.repeat(o.delim)
    const insert = tex ? mark + tex + mark : ''
    view.dispatch({
        changes: tex && tex === raw ? undefined : { from: o.from, to: o.to, insert },
        selection:
            side === 'away'
                ? undefined
                : { anchor: side === 'before' ? o.from : o.from + insert.length },
        effects: setOpenMath.of(null),
        userEvent: 'input.type',
    })
    if (side !== 'away') view.focus()
}
