// app/src/editor/openMath.ts
// The formula being edited in the LaTeX box: an inline `$…$` or a `$$…$$` display formula. It stays
// typeset where it sits while its LaTeX is typed in the box under it (MathBox.tsx); every change is
// written back here, so the document only ever holds LaTeX. A display formula that takes a second
// line becomes a `$$` block on lines of its own while it is still open. mathEntry.ts opens one,
// mathBoxHost.tsx shows the box.
import { StateEffect, StateField, type EditorState, type TransactionSpec } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { MathResult } from './mathResult'

export type OpenMath = {
    /** Tells one opening from the next, so a late event from a closed box is dropped. */
    id: number
    /** The whole formula, delimiters included. */
    from: number
    to: number
    /** `$` is 1, `$$` is 2: a one-line `$$…$$`, or a `$$` block once the box gave it a second line. */
    delim: 1 | 2
    /** Where the box's caret starts, as an offset in the LaTeX. */
    at: number
    /** The character that opened an empty formula, for the box to type. */
    typed?: string
}

export const setOpenMath = StateEffect.define<OpenMath | null>()

/** What an emptied formula holds while its box is open: a bare `$$` would open a display block. */
const EMPTY = ' '

/** A display formula over several lines is a `$$` block: its fences sit on lines of their own. */
const fenced = (state: EditorState, o: OpenMath) =>
    o.delim === 2 && state.doc.lineAt(o.from).number !== state.doc.lineAt(o.to).number

/** A list, quote, callout or table row around the formula: a `$$` block written there would fall out
 *  of it, so such a display formula keeps to one line. */
const CONTAINER = /^(\s+|\s*(>|[-*+](\s|$)|\d+[.)](\s|$)|\|))/

/** Whether formula `o`'s box may add lines: a display formula outside any list, quote or table. */
export const takesLines = (state: EditorState, o: OpenMath) =>
    o.delim === 2 &&
    (fenced(state, o) || !CONTAINER.test(state.sliceDoc(state.doc.lineAt(o.from).from, o.from)))

/** The whole formula as the document holds `tex`: a display formula with more than one line, or one
 *  already written as a block, keeps its `$$` on lines of their own. */
const written = (tex: string, delim: 1 | 2, block: boolean) => {
    const mark = '$'.repeat(delim)
    return delim === 2 && (block || tex.includes('\n')) ? `${mark}\n${tex}\n${mark}` : mark + tex + mark
}

export const openTex = (state: EditorState, o: OpenMath) => {
    let tex = state.sliceDoc(o.from + o.delim, o.to - o.delim)
    if (fenced(state, o)) tex = tex.replace(/^\n/, '').replace(/\n$/, '')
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
        result.dom.classList.toggle('cm-math-open-display', this.display)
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

/** The change that writes the box's LaTeX into formula `id`, or null when there is none to make.
 *  A display formula that takes a second line becomes a `$$` block, on lines of its own. */
export function writeOpenMathSpec(state: EditorState, id: number, tex: string): TransactionSpec | null {
    const o = openMath(state)
    if (o?.id !== id || openTex(state, o) === tex) return null
    const block = fenced(state, o)
    if (!block && !(takesLines(state, o) && tex.includes('\n')))
        return {
            changes: { from: o.from + o.delim, to: o.to - o.delim, insert: tex || EMPTY },
            userEvent: 'input.type',
        }
    const changes = [{ from: o.from + 2, to: o.to - 2, insert: `\n${tex || EMPTY}\n` }]
    if (!block) {
        const first = state.doc.lineAt(o.from)
        const last = state.doc.lineAt(o.to)
        if (state.sliceDoc(first.from, o.from).trim()) changes.push({ from: o.from, to: o.from, insert: '\n' })
        if (state.sliceDoc(o.to, last.to).trim()) changes.push({ from: o.to, to: o.to, insert: '\n' })
    }
    return { changes, userEvent: 'input.type' }
}

/** The box changed the LaTeX of formula `id`. */
export function writeOpenMath(view: EditorView, id: number, tex: string): void {
    const spec = writeOpenMathSpec(view.state, id, tex)
    if (spec) view.dispatch(spec)
}

/** The change that closes formula `id`, or null when it is not the open one. An empty formula is
 *  taken out; the edge spaces a `$` cannot have inside it go too, and a block's blank end lines. */
export function closeOpenMathSpec(
    state: EditorState,
    id: number,
    side: 'before' | 'after' | 'away',
): TransactionSpec | null {
    const o = openMath(state)
    if (o?.id !== id) return null
    const whole = state.sliceDoc(o.from, o.to)
    const tex = openTex(state, o).replace(/^\s+|\s+$/g, '')
    const done = { effects: setOpenMath.of(null), userEvent: 'input.type' }
    if (fenced(state, o)) return { ...closeBlock(state, o, tex, side), ...done }
    const insert = tex ? written(tex, o.delim, false) : ''
    return {
        changes: insert === whole ? undefined : { from: o.from, to: o.to, insert },
        selection:
            side === 'away'
                ? undefined
                : { anchor: side === 'before' ? o.from : o.from + insert.length },
        ...done,
    }
}

/** Closing a `$$` block. The caret goes to the line beside it, since a caret on its fences would open
 *  its source; one is added at either end of the note. An emptied block takes its lines with it, and
 *  prose it split apart is joined again. */
function closeBlock(
    state: EditorState,
    o: OpenMath,
    tex: string,
    side: 'before' | 'after' | 'away',
): TransactionSpec {
    const { doc } = state
    const atEnd = o.to === doc.length
    const at = (anchor: number) => (side === 'away' ? undefined : { anchor })
    if (!tex) {
        const prev = o.from > 0 ? doc.lineAt(o.from - 1) : null
        const next = !atEnd ? doc.lineAt(o.to + 1) : null
        if (prev?.text.trim() && next?.text.trim())
            return { changes: { from: o.from - 1, to: o.to + 1 }, selection: at(o.from - 1) }
        if (!atEnd) return { changes: { from: o.from, to: o.to + 1 }, selection: at(o.from) }
        if (prev) return { changes: { from: o.from - 1, to: o.to }, selection: at(o.from - 1) }
        return { changes: { from: o.from, to: o.to }, selection: at(0) }
    }
    const insert = written(tex, 2, true)
    const changes = insert === state.sliceDoc(o.from, o.to) ? [] : [{ from: o.from, to: o.to, insert }]
    if (side === 'before') {
        if (o.from > 0) return { changes, selection: at(o.from - 1) }
        return { changes: [{ from: 0, insert: '\n' }, ...changes], selection: at(0) }
    }
    const after = o.from + insert.length + 1
    if (atEnd) changes.push({ from: o.to, to: o.to, insert: '\n' })
    return { changes, selection: at(after) }
}

/** Closes formula `id` with the caret `before` or `after` it, or `away` when focus has gone
 *  elsewhere. */
export function closeOpenMath(view: EditorView, id: number, side: 'before' | 'after' | 'away'): void {
    const spec = closeOpenMathSpec(view.state, id, side)
    if (!spec) return
    view.dispatch(spec)
    if (side !== 'away') view.focus()
}
