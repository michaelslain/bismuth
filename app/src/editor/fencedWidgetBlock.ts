// The frame every embedded block shares: each fence is replaced by a block widget, except those
// revealed as raw source (numbered body lines). A revealed block collapses once the caret leaves
// it or a click lands outside it.
import {
    Decoration,
    type DecorationSet,
    EditorView,
    type WidgetType,
} from '@codemirror/view'
import {
    StateEffect,
    StateField,
    type EditorState,
    type Extension,
} from '@codemirror/state'
import { codeLineNumberTheme, numberedLine } from './codeLineNumbers'

/** Shows the source of whichever block holds this place, as text just put there needs when there is
 *  still something to fill in: drawn, the block would push the caret out. */
export const openSource = StateEffect.define<number>()

export function fencedWidgetBlock<R extends { from: number; to: number }>(spec: {
    /** The blocks of the document, in order. */
    ranges: (state: EditorState) => R[]
    /** The class of a revealed block's source lines. */
    bodyClass: string
    /** Given when the caret moving strictly inside a collapsed fence reveals it, and says whether
     *  it may in this state. */
    caretReveals?: (state: EditorState) => boolean
}) {
    const { ranges, bodyClass, caretReveals } = spec

    /** Toggle a block (by document-order index) between rendered and raw-editable. */
    const toggle = StateEffect.define<number>()

    /** Indices of blocks currently revealed as raw source. A block is added by `toggle` (or the
     *  caret, see `caretReveals`) and removed once the caret leaves it. */
    const revealed = StateField.define<Set<number>>({
        create: () => new Set(),
        update(value, tr) {
            let next = value
            for (const e of tr.effects) {
                if (e.is(toggle)) {
                    next = new Set(next)
                    if (next.has(e.value)) next.delete(e.value)
                    else next.add(e.value)
                }
                if (e.is(openSource)) {
                    const i = ranges(tr.state).findIndex(r => e.value > r.from && e.value < r.to)
                    if (i >= 0) next = new Set(next).add(i)
                }
            }
            if ((tr.selection || tr.docChanged) && (next.size || caretReveals)) {
                const found = ranges(tr.state)
                const head = tr.state.selection.main.head
                const kept = new Set<number>()
                next.forEach(i => {
                    const r = found[i]
                    if (r && head >= r.from && head <= r.to) kept.add(i)
                })
                // The caret moved strictly inside a collapsed fence (arrow keys, a click on its
                // source): reveal it.
                if (tr.selection && !tr.docChanged && caretReveals?.(tr.state)) {
                    found.forEach((r, i) => {
                        if (head > r.from && head < r.to) kept.add(i)
                    })
                }
                if (kept.size !== next.size || [...kept].some(i => !next.has(i)))
                    next = kept
            }
            return next
        },
    })

    // A revealed fence line: monospace, no number.
    const fenceLine = Decoration.line({ class: bodyClass })

    // Monospace the revealed source, matching the editor's code font.
    const sourceTheme = EditorView.theme({
        [`.${bodyClass}`]: {
            fontFamily: 'var(--ui-font-stack)',
            fontSize: 'var(--code-font-size)',
        },
    })

    // Clicks outside a revealed block collapse it: a click into a rendered widget moves no caret,
    // so the selection check above cannot see it.
    const collapseOnClickOutside = EditorView.domEventHandlers({
        mousedown(e, view) {
            const open = view.state.field(revealed)
            if (!open.size) return false
            const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
            const found = ranges(view.state)
            const toClose: number[] = []
            open.forEach(i => {
                const r = found[i]
                if (!r || pos == null || pos < r.from || pos > r.to) toClose.push(i)
            })
            if (toClose.length)
                view.dispatch({ effects: toClose.map(i => toggle.of(i)) })
            return false // never prevent the click itself
        },
    })

    function decorate(
        state: EditorState,
        widget: (range: R, state: EditorState) => WidgetType,
    ): DecorationSet {
        const open = state.field(revealed)
        const doc = state.doc
        const deco: ReturnType<Decoration['range']>[] = []
        ranges(state).forEach((r, i) => {
            if (open.has(i)) {
                const openLine = doc.lineAt(r.from).number
                const closeLine = doc.lineAt(r.to).number
                for (let ln = openLine; ln <= closeLine; ln++) {
                    const isBody = ln > openLine && ln < closeLine
                    deco.push(
                        (isBody
                            ? numberedLine(bodyClass, ln - openLine)
                            : fenceLine
                        ).range(doc.line(ln).from),
                    )
                }
            } else {
                deco.push(
                    Decoration.replace({
                        widget: widget(r, state),
                        block: true,
                    }).range(r.from, r.to),
                )
            }
        })
        return Decoration.set(deco, true)
    }

    /** The extension, drawing each collapsed block as `widget`. Rebuilds when the doc changes or a
     *  block's revealed state flips. */
    function extension(
        widget: (range: R, state: EditorState) => WidgetType,
    ): Extension {
        const decoField = StateField.define<DecorationSet>({
            create: state => decorate(state, widget),
            update(value, tr) {
                const revChanged =
                    tr.startState.field(revealed) !== tr.state.field(revealed)
                if (tr.docChanged || revChanged) return decorate(tr.state, widget)
                return value.map(tr.changes)
            },
            provide: f => EditorView.decorations.from(f),
        })
        return [
            revealed,
            collapseOnClickOutside,
            sourceTheme,
            codeLineNumberTheme,
            decoField,
        ]
    }

    return { toggle, revealed, extension }
}
