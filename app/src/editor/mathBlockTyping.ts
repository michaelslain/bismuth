// app/src/editor/mathBlockTyping.ts
// Typing a `$$` block. Enter after a `$$` on a line of its own adds the closing `$$` below, and a
// `$$` typed by hand right above that closer steps onto it instead of adding a third.
import { EditorView, type Command } from '@codemirror/view'
import { isInMathBlock, isUnpairedMathOpener } from './mathBlock'

const LONE = /^\s*\$\$\s*$/

export const closeMathBlock: Command = ({ state, dispatch }) => {
    const sel = state.selection.main
    if (state.selection.ranges.length > 1 || !sel.empty || state.readOnly) return false
    const line = state.doc.lineAt(sel.head)
    if (sel.head !== line.to || !isUnpairedMathOpener(state, line.number)) return false
    const br = state.lineBreak + /^\s*/.exec(line.text)![0]
    dispatch(
        state.update({
            changes: { from: sel.head, insert: `${br}${br}$$` },
            selection: { anchor: sel.head + br.length },
            scrollIntoView: true,
            userEvent: 'input',
        }),
    )
    return true
}

/** The second `$` of a hand-typed closer, with the block's own closer on the next line. */
export const stepOntoMathCloser = EditorView.inputHandler.of((view, from, to, text) => {
    const { state } = view
    if (text !== '$' || from !== to || state.selection.ranges.length > 1) return false
    const line = state.doc.lineAt(from)
    // `$|$`: the first one was paired. `$|`: it was not.
    if (!/^\s*\$\$?$/.test(line.text) || state.sliceDoc(line.from, from).trim() !== '$')
        return false
    if (line.number >= state.doc.lines) return false
    const closer = state.doc.line(line.number + 1)
    // Read with this line still `$`: the block around it must be a closed one.
    const inner = state.update({ changes: { from: line.from, to: line.to } }).state
    if (!LONE.test(closer.text) || !isInMathBlock(inner, line.from)) return false
    if (isUnpairedMathOpener(inner, line.number + 1)) return false
    const removed = closer.from - line.from
    view.dispatch({
        changes: { from: line.from, to: closer.from },
        selection: { anchor: closer.to - removed },
        scrollIntoView: true,
        userEvent: 'input.type',
    })
    return true
})
