// app/src/editor/columnHost.ts
//
// The note an editor belongs to when it is one column of a side by side block (columnsBlock.ts).
import { Facet, StateEffect, StateField, type EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { columnsIn, type ColumnSpan } from './columnsDoc'
import { extractFrontmatterBoundary } from './frontmatterUtils'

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

/** Sent to a column when an edit before it in the note may have moved it, with where it starts now. */
export const setColumnPlace = StateEffect.define<number>()

/** Where a column's text starts in the whole note. Only in a column's state. */
export const columnPlace = StateField.define<number>({
    create: () => 0,
    update: (at, tr) => tr.effects.reduce((v, e) => (e.is(setColumnPlace) ? e.value : v), at),
})

/** The range of the note's properties, or null when it has none. A column that starts with `---`
 *  has a rule there: properties are only ever at the top of the note itself. */
export const propertiesOf = (state: EditorState): { from: number; to: number } | null =>
    state.facet(columnHostFacet) ? null : extractFrontmatterBoundary(state.doc.toString())

export type DrawnColumn = {
    el: HTMLElement
    view: EditorView
    /** Its place in the text of the editor it is drawn in. */
    span: ColumnSpan
    /** Which block of that text it is in, and which column of the block. */
    block: number
    column: number
}

/** The columns drawn in `parent`'s own text, in order; not those inside another column. */
export function drawnColumns(parent: EditorView): DrawnColumn[] {
    const spans = columnsIn(parent.state.doc)
    if (!spans.length) return []
    const found: DrawnColumn[] = []
    for (const row of parent.contentDOM.querySelectorAll<HTMLElement>('[data-note-columns]')) {
        if (row.closest('.cm-content') !== parent.contentDOM) continue
        const at = parent.posAtDOM(row)
        const block = spans.findIndex(s => at >= s.from && at <= s.to)
        const els = [...row.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.noteColumn !== undefined)
        els.forEach((el, column) => {
            const view = EditorView.findFromDOM(el)
            const span = spans[block]?.columns[column]
            if (view && span) found.push({ el, view, span, block, column })
        })
    }
    return found
}

/** Every column editor of the note, those inside other columns too. */
export const columnEditors = (root: EditorView): EditorView[] =>
    drawnColumns(root).flatMap(c => [c.view, ...columnEditors(c.view)])

/** The editor that draws position `pos` of the note, and the position in it: a column's, or the
 *  note's own when no drawn column holds it. */
export function placeInNote(view: EditorView, pos: number): { view: EditorView; pos: number } {
    const inside = drawnColumns(view).find(c => !c.span.empty && pos >= c.span.from && pos <= c.span.to)
    return inside ? placeInNote(inside.view, pos - inside.span.from) : { view, pos }
}

const watchers = new WeakMap<EditorView, Set<() => void>>()

/** Call `fn` whenever a column of `root` lays out anew; returns the end of it. */
export function watchColumns(root: EditorView, fn: () => void): () => void {
    const all = watchers.get(root) ?? new Set()
    watchers.set(root, all.add(fn))
    return () => all.delete(fn)
}

/** A column laid out anew. */
export const columnLaidOut = (view: EditorView): void => watchers.get(noteViewOf(view))?.forEach(fn => fn())

/** Have an editor measure what changed in it before its line heights are read. */
export const measured = (view: EditorView): EditorView => {
    view.coordsAtPos(view.viewport.from)
    return view
}

/** The note's editor at a point of the screen: the column under it, `root` when there is none. */
export function noteEditorAt(root: EditorView, x: number, y: number): EditorView {
    // a note shown inside this one has columns of its own, which are not this note's
    let el = root.dom.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>('[data-note-column]')
    for (; el && root.contentDOM.contains(el); el = el.parentElement?.closest<HTMLElement>('[data-note-column]')) {
        const view = EditorView.findFromDOM(el)
        if (view && noteViewOf(view) === root) return view
    }
    return root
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

/** Whether this editor draws parts: query, live graph, plot and button blocks, and embeds. */
export const takesParts = Facet.define<boolean, boolean>({ combine: v => v.includes(true) })
