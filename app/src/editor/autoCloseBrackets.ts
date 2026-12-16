// app/src/editor/autoCloseBrackets.ts
// Auto-closing brackets for every editor that writes markdown: typing an opener inserts its closer
// past the caret, typing the closer skips over it, and `$` pairs with itself so a fresh `$` is
// `$|$`, ready for inline math. A `$` or a quote right after a letter stays alone. A digit, a space
// or a `.`/`,` typed into that fresh `$|$` is a price, so the paired `$` goes: `$5 for lunch` never
// sits inside a `$…$` span.
import { closeBrackets } from '@codemirror/autocomplete'
import { EditorState, type Extension, type TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { mathInside } from './mathAt'

const PROSE = { brackets: ['(', '[', '{', "'", '"', '$'] }
// Inside math a bracket also pairs right before the closing `$`, where CodeMirror's default list of
// following characters (its first six here) would leave it open. A quote is a prime mark there.
const MATH = { brackets: ['(', '[', '{', '$'], before: ')]}:;>$' }
// After a backslash (`\{`, `\$`) the character is the command's, not an opener.
const ESCAPED = { brackets: [] }

// What a price starts with after its `$`; mathEntry's `startsMath` leaves these as text too.
const PRICE = /^[\s\d.,]$/

/** Typing `ch` at the caret, inside an empty `$|$`, when `ch` starts a price: the change that
 *  types it and drops the closing `$`. Null when the typing is anything else. */
export function typePrice(state: EditorState, ch: string): TransactionSpec | null {
    if (!PRICE.test(ch) || state.selection.ranges.length > 1) return null
    const { empty, head } = state.selection.main
    if (!empty || state.sliceDoc(head - 1, head + 1) !== '$$') return null
    // `$$|$` or `\$|$` is not a fresh pair; nor is `$|$$`.
    if (/[$\\]/.test(state.sliceDoc(head - 2, head - 1))) return null
    if (state.sliceDoc(head + 1, head + 2) === '$') return null
    const math = mathInside(state, head)
    if (!math || math.block || math.innerFrom !== head || math.innerTo !== head) return null
    return {
        changes: { from: head, to: head + 1, insert: ch },
        selection: { anchor: head + 1 },
        scrollIntoView: true,
        userEvent: 'input.type',
    }
}

const dropPricePair = EditorView.inputHandler.of((view, from, to, text) => {
    if (from !== to || view.composing || from !== view.state.selection.main.head) return false
    const spec = typePrice(view.state, text)
    if (!spec) return false
    view.dispatch(spec)
    return true
})

export const autoCloseBrackets: Extension = [
    EditorState.languageData.of((state, pos) => {
        if (!mathInside(state, pos)) return [{ closeBrackets: PROSE }]
        const before = /\\*$/.exec(state.sliceDoc(Math.max(0, pos - 8), pos))![0]
        return [{ closeBrackets: before.length % 2 ? ESCAPED : MATH }]
    }),
    closeBrackets(),
    dropPricePair,
]
