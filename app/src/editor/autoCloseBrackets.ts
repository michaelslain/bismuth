// app/src/editor/autoCloseBrackets.ts
// Auto-closing brackets for every editor that writes markdown: typing an opener inserts its closer
// past the caret, typing the closer skips over it, and `$` pairs with itself so a fresh `$` is
// `$|$`, ready for inline math. A `$` or a quote right after a letter stays alone.
import { closeBrackets } from '@codemirror/autocomplete'
import { EditorState, type Extension } from '@codemirror/state'
import { mathInside } from './mathAt'

const PROSE = { brackets: ['(', '[', '{', "'", '"', '$'] }
// Inside math a bracket also pairs right before the closing `$`, where CodeMirror's default list of
// following characters (its first six here) would leave it open. A quote is a prime mark there.
const MATH = { brackets: ['(', '[', '{', '$'], before: ')]}:;>$' }
// After a backslash (`\{`, `\$`) the character is the command's, not an opener.
const ESCAPED = { brackets: [] }

export const autoCloseBrackets: Extension = [
    EditorState.languageData.of((state, pos) => {
        if (!mathInside(state, pos)) return [{ closeBrackets: PROSE }]
        const before = /\\*$/.exec(state.sliceDoc(Math.max(0, pos - 8), pos))![0]
        return [{ closeBrackets: before.length % 2 ? ESCAPED : MATH }]
    }),
    closeBrackets(),
]
