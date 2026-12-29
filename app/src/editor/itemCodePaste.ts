// app/src/editor/itemCodePaste.ts
//
// What is pasted or dropped into the code of a list item goes in under the item's text: a line left of
// it would end the item, and the code with it. The spaces join the paste's own transaction, so one undo
// takes both back.
import { ChangeSet, EditorState, type Extension, type Line } from '@codemirror/state'
import { columnOf, fenceAt } from './fences'

const EVENTS = ['input.paste', 'input.drop', 'move.drop']
/** The column a line's text starts at. */
const startOf = (text: string) => columnOf(/^[ \t]*/.exec(text)![0])

export const itemCodePaste: Extension = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !EVENTS.some(e => tr.isUserEvent(e))) return tr
    const changes: { from: number; insert: string }[] = []
    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        if (!inserted.length) return
        const before = tr.startState.doc
        const line = before.lineAt(fromA)
        const fence = fenceAt(before, line.number)
        if (!fence?.column || line.number === fence.close || before.lineAt(toA).number > fence.last) return
        // On the opening line, only what comes after the backticks is in the code.
        if (line.number === fence.open && !line.text.slice(0, fromA - line.from).includes(fence.marker)) return
        const { column } = fence
        const doc = tr.newDoc
        const first = doc.lineAt(fromB)
        const last = doc.lineAt(toB)
        // The first line counts when the paste starts it, short of the item's text.
        const head = first.text.slice(0, fromB - first.from)
        const starts = !head.trim() && columnOf(head) < column
        // After a paste that ends in a line break, the last line is what stood behind the caret.
        const old = last.number > first.number && toB === last.from ? last : null
        const pasted: Line[] = []
        for (let n = first.number + (starts ? 0 : 1); n <= last.number - (old ? 1 : 0); n++) {
            const l = doc.line(n)
            if (l.text.trim()) pasted.push(l)
        }
        const pad = (l: Line, spaces: number) => changes.push({ from: l.from, insert: ' '.repeat(spaces) })
        if (pasted.some(l => startOf(l.text) < column))
            for (const l of pasted) pad(l, l.number === first.number ? column - columnOf(head) : column)
        if (old && startOf(old.text) < column) pad(old, column - startOf(old.text))
    })
    if (!changes.length) return tr
    // A caret at a line's start stays after the spaces put there.
    const selection = tr.newSelection.map(ChangeSet.of(changes, tr.newDoc.length), 1)
    return [tr, { changes, selection, sequential: true }]
})
