// app/src/editor/mathFields.ts
// Tab inside a formula walks the places you fill in: each `{…}`, each matrix or aligned cell, then
// out past the closing `$`. Shift+Tab walks back. `fieldStops` is pure.
import type { EditorView } from '@codemirror/view'
import { acceptCompletion, completionStatus } from '@codemirror/autocomplete'
import { mathInside } from './mathAt'
import type { SettingsBinding } from './settingsKeymap'

/** Offsets in `tex` Tab stops at, in order. The way out of the formula is the caller's. */
export function fieldStops(tex: string): number[] {
    const stops: number[] = []
    for (let i = 0; i < tex.length; i++) {
        const ch = tex[i]
        if (ch === '\\') {
            // `\begin{env}` opens a cell after it; `\end{env}` is passed over whole. Neither name
            // is a place to type.
            const env = /^\\(begin|end)\{[^}]*\}/.exec(tex.slice(i))
            if (env) {
                i += env[0].length - 1
                if (env[1] === 'begin') stops.push(cellStart(tex, i + 1))
                continue
            }
            if (tex[i + 1] === '\\') stops.push(cellStart(tex, i + 2))
            i++
        } else if (ch === '&') {
            stops.push(cellStart(tex, i + 1))
        } else if (ch === '{') {
            stops.push(i + 1)
        } else if (ch === '}') {
            // `}{`, `}_{` and `}^{` lead straight into the next group, which has its own stop.
            if (!/^\s*[_^]?\{/.test(tex.slice(i + 1))) stops.push(i + 1)
        }
    }
    return [...new Set(stops)].sort((a, b) => a - b)
}

/** A cell starts after the one space that separates it from its `&` or `\\`. */
const cellStart = (tex: string, at: number) => (tex[at] === ' ' ? at + 1 : at)

function move(view: EditorView, dir: 1 | -1): boolean {
    const { state } = view
    const sel = state.selection.main
    if (!sel.empty || state.selection.ranges.length > 1 || state.readOnly) return false
    const math = mathInside(state, sel.head)
    if (!math) return false
    // Every editor with `\` suggestions takes the offered one on Tab, whether or not it binds
    // `accept-completion`.
    if (dir > 0 && completionStatus(state) === 'active') return acceptCompletion(view)
    const at = sel.head - math.innerFrom
    const stops = fieldStops(state.sliceDoc(math.innerFrom, math.innerTo))
    const next =
        dir > 0 ? stops.find(s => s > at) : stops.filter(s => s < at).pop()
    let anchor =
        next === undefined ? (dir > 0 ? math.to : math.from) : math.innerFrom + next
    if (math.block) {
        // A `$$` block is laid out in lines, which Tab also indents: the key walks the fields of
        // the caret's own line, ending at its edge, and indents from either edge.
        const line = state.doc.lineAt(sel.head)
        const start = line.from + /^\s*/.exec(line.text)![0].length
        if (sel.head <= start || (dir > 0 && sel.head === line.to)) return false
        anchor = Math.min(Math.max(anchor, start), line.to)
    }
    view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: 'select' })
    return true
}

export const nextMathField = (view: EditorView) => move(view, 1)
export const previousMathField = (view: EditorView) => move(view, -1)

/** Listed after `accept-completion` and before `indent`, which share Tab by default. */
export const MATH_FIELD_KEYBINDINGS: SettingsBinding[] = [
    { id: 'math-next-field', run: nextMathField },
    { id: 'math-previous-field', run: previousMathField },
]
