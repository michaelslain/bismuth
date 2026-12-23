// app/src/editor/columnHost.ts
//
// The note an editor belongs to when it is one column of a side by side block (columnsBlock.ts).
import { Facet, type EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

export type ColumnHost = {
    /** The editor that holds the whole note. */
    root: EditorView
    /** The editor the block is drawn in: `root`, or a column when blocks nest. */
    parent: EditorView
    /** Take one of the block's columns away, with what is in it. */
    deleteColumn: (column: number) => boolean
}

export const columnHostFacet = Facet.define<ColumnHost, ColumnHost | null>({ combine: v => v[0] ?? null })

/** The editor that holds the whole note `view` is a column of; `view` itself outside a column. */
export const noteViewOf = (view: EditorView): EditorView => view.state.facet(columnHostFacet)?.root ?? view

/** The note's editor at a point of the screen: the column under it, `root` when there is none. */
export function noteEditorAt(root: EditorView, x: number, y: number): EditorView {
    const el = root.dom.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>('[data-note-column]')
    const view = el && root.contentDOM.contains(el) ? EditorView.findFromDOM(el) : null
    return view && noteViewOf(view) === root ? view : root
}

/** Give a note the focus with its caret where it is. The caret of a side by side column is inside a
 *  widget to the note's own editor, which a focus alone would move beside the block. */
export function focusAtCaret(view: EditorView): void {
    const { selection } = view.state
    view.focus()
    if (!view.state.selection.eq(selection)) view.dispatch({ selection })
}

/** `view`, or the whole note when `view` was a column that is gone by now. */
export const stillThere = (view: EditorView): EditorView => (view.dom.isConnected ? view : noteViewOf(view))

/** Whether the person can change the text: a page only shown and draw mode turn `editable` off. */
export const takesEdits = (state: EditorState): boolean => !state.readOnly && state.facet(EditorView.editable)

/** Whether columns blocks are drawn in this editor's text, so it offers ways to make one. */
export const takesColumns = Facet.define<boolean, boolean>({ combine: v => v.includes(true) })
