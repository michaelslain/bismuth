// app/src/editor/tableWidget/cellComments.ts
// What a table offers for the comments in its cells: a press on one, a menu row, and what a cell's editor
// needs to take part. The comments are the note's (comments.ts), which a cell reaches by its place in the
// table, since writing one draws the table anew.
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { parseComments } from '../../../../core/src/noteComments'
import type { CommentCell } from '../comments'
import { wordEndFrom } from '../commentSpecs'
import { cellTextAt, commentHost, selectedInCell, spotInCell, type Span } from '../drawnComments'

type Table = {
    view: EditorView
    /** Where the table is in the text, or null once it is off the page. */
    range: () => Span | null
    /** Write what is typed in an open cell. */
    commit: () => void
}

export type CellComments = {
    /** A press on a comment of a drawn cell opens its card; true when the press is spent on that. */
    press: (cell: HTMLElement, e: MouseEvent) => boolean
    /** Starts a comment where the cell was right-clicked: on what is selected in it, on all the cells
     *  when more than one is, or at the click. */
    menu: (cell: HTMLElement, r: number, c: number, e: MouseEvent, several: boolean) => () => void
    editor: (r: number, c: number) => CommentCell
}

/** Null in a view that draws no comments. */
export function cellComments({ view, range, commit }: Table): CellComments | null {
    const host = view.state.facet(commentHost)
    if (!host) return null
    let start = 0
    /** Start a comment on `at`, a range of the cell's text once what is typed in it is written. */
    const add = (r: number, c: number, at: Span) => {
        const text = cellTextAt(view.state, start, r, c)
        if (!text) return
        // undo brings the caret back to the table, as it does after an edit of a cell
        view.dispatch({ selection: { anchor: start } })
        host.start(view, { from: text.from + at.from, to: text.from + at.to })
    }
    const settle = () => {
        start = range()?.from ?? start
        commit()
    }
    /** What is selected in a cell's editor, or the end of the word its caret is in. */
    const picked = (state: EditorState, caret = state.selection.main.head) => {
        const spot = wordEndFrom(state.doc.toString(), caret)
        return selectedInCell(state, state.selection.main.empty ? { from: spot, to: spot } : state.selection.main)
    }
    return {
        press(cell, e) {
            const at = (e.target as Element | null)?.closest<HTMLElement>('[data-comment-glyph], [data-comment-anchor]')
            if (e.button !== 0 || !at || !cell.contains(at)) return false
            const glyph = at.dataset.commentGlyph
            host.open(view, Number(glyph ?? at.dataset.commentAnchor), glyph === undefined)
            return glyph !== undefined
        },
        menu(cell, r, c, e, several) {
            start = range()?.from ?? start
            const editor = cell.dataset.editing === '1' ? EditorView.findFromDOM(cell) : null
            const at = editor
                ? picked(editor.state, editor.posAtCoords({ x: e.clientX, y: e.clientY }) ?? undefined)
                : null
            const spot = editor ? 0 : spotInCell(cell, { x: e.clientX, y: e.clientY, target: e.target })
            return () => {
                settle()
                const all = several && range()
                if (all) host.start(view, all)
                else add(r, c, at ?? { from: spot, to: spot })
            }
        },
        editor(r, c) {
            start = range()?.from ?? start
            const text = cellTextAt(view.state, start, r, c)
            const earlier = host.comments(view.state).filter(x => text && x.from < text.from)
            return {
                before: host.before(view.state) + earlier.length,
                open(cell, n, quiet) {
                    // a press on the words leaves the caret where it went, unless a comment typed there counts
                    const typed = parseComments(cell.doc.toString()).length !== (text ? parseComments(view.state.sliceDoc(text.from, text.to)).length : 0)
                    if (!quiet || typed) settle()
                    host.open(view, n, quiet)
                },
                add(state) {
                    const at = picked(state)
                    settle()
                    add(r, c, at)
                },
            }
        },
    }
}
