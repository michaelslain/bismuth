// app/src/editor/moveText.ts
//
// Dragging selected text to another place of the note, into, out of or between its side by side
// columns. One edit of the whole note, so one undo puts it back.
import { ChangeSet, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { columnHostFacet, noteViewOf } from './columnHost'
import { columnEdit, columnsIn } from './columnsDoc'

/** Changes of a column's own text as changes of the whole note; null when the column is gone. */
function inNote(view: EditorView, changes: ChangeSet): ChangeSet | null {
    const host = view.state.facet(columnHostFacet)
    if (!host) return changes
    const el = view.dom.parentElement
    if (!view.dom.isConnected || !el?.parentElement) return null
    const { parent } = host
    const pos = parent.posAtDOM(el.parentElement)
    const at = [...el.parentElement.querySelectorAll(':scope > [data-note-column]')].indexOf(el)
    const span = columnsIn(parent.state.doc).find(s => pos >= s.from && pos <= s.to)?.columns[at]
    if (!span || span.text !== view.state.doc.toString()) return null
    const own = columnEdit(span, changes, changes.apply(view.state.doc)).changes
    return inNote(parent, ChangeSet.of(own, parent.state.doc.length))
}

/** Move the text of `drag` to `pos` in `to`, an editor of the same note. */
export function moveText(drag: { view: EditorView; from: number; to: number }, to: EditorView, pos: number): void {
    const { view, from, to: end } = drag
    const root = noteViewOf(to)
    if (from === end || noteViewOf(view) !== root || end > view.state.doc.length) return
    if (view === to) {
        if (pos >= from && pos <= end) return
        const text = view.state.doc.slice(from, end)
        view.dispatch({ changes: [{ from, to: end }, { from: pos, insert: text }], userEvent: 'move.drop' })
        return
    }
    const text: Text = view.state.doc.slice(from, end)
    const cut = inNote(view, ChangeSet.of({ from, to: end }, view.state.doc.length))
    const put = inNote(to, ChangeSet.of({ from: pos, insert: text }, to.state.doc.length))
    if (!cut || !put) return
    // the text would land inside what is being moved
    let inside = false
    put.iterChangedRanges(a => {
        if (cut.touchesRange(a, a) === 'cover') inside = true
    })
    if (inside) return
    root.dispatch({ changes: cut.compose(put.map(cut)), userEvent: 'move.drop' })
}
