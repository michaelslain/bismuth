// app/src/editor/columnsMenu.ts
// The columns rows of the editor's right-click menu: put text in a column from the note, move it
// between columns, delete one or merge them all from inside one.
import type { EditorView } from '@codemirror/view'
import type { EditorMenuItem } from './contextMenu'
import { columnHostFacet, focusAtCaret, takesColumns, takesEdits } from './columnHost'
import { columnsIn, type ColumnsSpan } from './columnsDoc'
import { movePart, partAt, putInColumn, wholeLines, withoutColumns, type Edit, type Range } from './columnsEdit'

/** The lines the menu acts on: the selection's, else the part the caret is in. */
function chosen(view: EditorView): Range | null {
    const { from, to, empty } = view.state.selection.main
    const inColumn = !!view.state.facet(columnHostFacet)
    return empty ? partAt(view.state.doc, from, inColumn) : wholeLines(view.state.doc, { from, to }, inColumn)
}

function write(view: EditorView, { changes, caret }: Edit) {
    view.dispatch({ changes, selection: { anchor: caret }, userEvent: 'input', scrollIntoView: true })
    // a caret in a column goes on to that column's own editor
    focusAtCaret(view)
}

/** Where a column's editor sits: the block, as its note holds it, and the column's place in it. */
export function columnPlace(view: EditorView, parent: EditorView): { span: ColumnsSpan; column: number } | null {
    if (!view.dom.isConnected) return null
    const el = view.dom.parentElement
    const row = el?.parentElement
    if (!el || !row) return null
    const pos = parent.posAtDOM(row)
    const span = columnsIn(parent.state.doc).find(s => pos >= s.from && pos <= s.to)
    const column = [...row.querySelectorAll(':scope > [data-note-column]')].indexOf(el)
    return span && span.columns[column] ? { span, column } : null
}

/** The rows for a right-click in `view`, after its caret or selection is set. A row reads the note
 *  again when it is picked: the text may have changed under the open menu. */
export function columnMenuItems(view: EditorView): EditorMenuItem[] {
    if (!view.state.facet(takesColumns) || !takesEdits(view.state)) return []
    const host = view.state.facet(columnHostFacet)
    if (!host) {
        if (!chosen(view)) return []
        const put = (side: 'left' | 'right') => () => {
            const range = chosen(view)
            if (range) write(view, putInColumn(view.state.doc, range, side))
        }
        return [
            { label: 'Column left', icon: 'ArrowLeft', separatorBefore: true, onSelect: put('left') },
            { label: 'Column right', icon: 'ArrowRight', onSelect: put('right') },
        ]
    }
    const { parent } = host
    const place = columnPlace(view, parent)
    if (!place) return []
    const last = place.span.columns.length - 1
    const move = (by: 1 | -1) => () => {
        const range = chosen(view)
        const now = columnPlace(view, parent)
        if (range && now?.span.columns[now.column + by]) write(parent, movePart(now.span, now.column, range, by))
    }
    const rows: EditorMenuItem[] = []
    if (chosen(view)) {
        if (place.column > 0) rows.push({ label: 'Move left', icon: 'ArrowLeft', onSelect: move(-1) })
        if (place.column < last) rows.push({ label: 'Move right', icon: 'ArrowRight', onSelect: move(1) })
    }
    rows.push({
        label: 'Delete column',
        icon: 'Trash2',
        onSelect: () => {
            const now = columnPlace(view, parent)
            if (now) host.deleteColumn(now.column)
        },
    })
    rows.push({
        label: 'Merge columns',
        icon: 'FileText',
        onSelect: () => {
            const now = columnPlace(view, parent)
            if (now) write(parent, withoutColumns(now.span))
        },
    })
    return rows.map((r, i) => ({ ...r, separatorBefore: i === 0 }))
}
