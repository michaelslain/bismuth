// app/src/editor/noteMenu.ts
// The rows of the editor's right-click menu that put a whole other note on the page, and what they
// and a dropped note write.
import { startCompletion } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import type { EditorMenuItem } from './contextMenu'
import { columnHostFacet, focusAtCaret, takesColumns, takesEdits } from './columnHost'
import { columnPlace } from './columnsMenu'
import { placeOnPage, type EmbedPlace } from './embedPlace'
import { addNote, columnWith, partFor, type NoteSide } from './noteParts'

/** Put `![[link]]` next to the part at a place, in one step to undo. With no `link` the list of notes
 *  opens at the caret, as it does for the `/` menu's Note. */
export function putNote({ view, pos }: EmbedPlace, link: string, side: NoteSide): void {
    const host = view.state.facet(columnHostFacet)
    // beside a part of a column is a column next to that one: columns are not put inside columns
    const column = side === 'beside' && host ? columnPlace(view, host.parent) : null
    const into = column && host ? host.parent : view
    const { changes, caret } = column
        ? columnWith(column.span, column.column + 1, link)
        : addNote(view.state.doc, Math.min(pos, view.state.doc.length), link, side, !!host)
    into.dispatch({ changes, userEvent: 'input' })
    if (link) return
    into.dispatch({ selection: { anchor: caret }, scrollIntoView: true })
    focusAtCaret(into)
    // The caret may have gone on into a column's own editor. Found from the editor's box: from its text,
    // `findFromDOM` would answer with the first note shown inside it.
    const box = document.activeElement?.closest<HTMLElement>('.cm-editor')
    const at = box ? EditorView.findFromDOM(box) : null
    if (at) startCompletion(at)
}

/** The rows for a right-click in `view`, after its caret is set. On a note shown inside a page they
 *  work on the page: the new note goes under or beside that note, not into it. */
export function noteMenuItems(view: EditorView): EditorMenuItem[] {
    const place = () => placeOnPage(view, view.state.selection.main.head)
    const on = place()
    if (!on.view.state.facet(takesColumns) || !takesEdits(on.view.state)) return []
    const put = (side: NoteSide) => () => putNote(place(), '', side)
    const rows: EditorMenuItem[] = [{ label: 'Note below', icon: 'ArrowDown', separatorBefore: true, onSelect: put('below') }]
    // in a column there is always a side: a new column next to it
    if (on.view.state.facet(columnHostFacet) || partFor(on.view.state.doc, on.pos))
        rows.push({ label: 'Note beside', icon: 'ArrowRight', onSelect: put('beside') })
    return rows
}
