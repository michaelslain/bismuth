// app/src/editor/livePreview/tables.ts
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'
import {
    EditorSelection,
    EditorState,
    type Range,
    StateField,
    type Transaction,
    type TransactionSpec,
} from '@codemirror/state'
import { groupTableBlocks } from '../tableModel'
import { tableEditFlush, TableWidget } from '../tableWidget'
import { takesEdits } from '../columnHost'
import {
    activeTableField,
    notePathFacet,
    setActiveTableEffect,
} from '../tableState'

export const tableLine = Decoration.line({ class: 'cm-table' })

/** True when a non-empty selection range takes in part of the table spanning `from`..`to`. A
 *  selected table shows its markdown source with the selection on it, the way selected lines of
 *  any other block show theirs; a caret alone keeps the grid. */
export function tableInSelection(
    state: EditorState,
    from: number,
    to: number,
): boolean {
    return state.selection.ranges.some(
        r => !r.empty && r.from < to && r.to > from,
    )
}

/** A pointer drag into a drawn table stops at its edge, since the table is one atomic block.
 *  A drag whose end lands on the edge it came toward takes in the whole table instead, so the
 *  table shows its source with all of it selected, and the drag goes on through the source
 *  lines from there. */
function dragIntoTable(tr: Transaction): Transaction | TransactionSpec[] {
    if (!tr.selection || !tr.isUserEvent('select.pointer')) return tr
    const tables = tr.startState.field(tableWidgetField, false)
    if (!tables) return tr
    const sel = tr.selection
    let changed = false
    const ranges = sel.ranges.map(r => {
        if (r.empty) return r
        let head = r.head
        tables.between(r.head, r.head, (from, to) => {
            if (r.head === from && r.anchor < from) head = to
            else if (r.head === to && r.anchor > to) head = from
        })
        if (head === r.head) return r
        changed = true
        return EditorSelection.range(r.anchor, head)
    })
    if (!changed) return tr
    return [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }]
}

// Block-level decorations (here: the editable <table> widget that replaces a whole
// table block) MUST be provided by a StateField — CodeMirror forbids block decorations
// from a ViewPlugin. We rebuild this set whenever the doc changes, the selection moves,
// or the active (raw) table changes (all of which can flip a block between rendered and
// raw), and when the view starts or stops taking edits. Each non-active table block is
// replaced by one TableWidget spanning its source.
function buildTableWidgets(state: EditorState): DecorationSet {
    const doc = state.doc
    const activeOpen = state.field(activeTableField, false) ?? null
    const notePath = state.facet(notePathFacet)
    const readOnly = !takesEdits(state)
    const { blocks } = groupTableBlocks(doc)
    const deco: Range<Decoration>[] = []
    for (const b of blocks) {
        if (b.startLine === activeOpen) continue
        const from = doc.line(b.startLine).from
        const to = doc.line(b.endLine).to
        if (tableInSelection(state, from, to)) continue
        deco.push(
            Decoration.replace({
                widget: new TableWidget(b.cells, b.aligns, notePath, readOnly),
                block: true,
            }).range(from, to),
        )
    }
    return Decoration.set(deco, true)
}

export const tableWidgetField = StateField.define<DecorationSet>({
    create: state => buildTableWidgets(state),
    update(value, tr) {
        const activeChanged = tr.effects.some(e => e.is(setActiveTableEffect))
        const editsChanged = takesEdits(tr.startState) !== takesEdits(tr.state)
        if (tr.docChanged || tr.selection || activeChanged || editsChanged)
            return buildTableWidgets(tr.state)
        return value.map(tr.changes)
    },
    // Provide the rendered-table block ranges as BOTH decorations and atomic ranges.
    // A block `Decoration.replace` is NOT atomic for cursor motion by default, so without
    // this an arrow-key press or selection drag from the paragraph below the table sinks the
    // caret INTO the table's hidden source lines (cursor jumps/disappears, typing lands in
    // the wrong place). Marking the range atomic makes CM step over the whole table as one
    // unit. The active (raw-source) table is excluded from this set, so it stays editable.
    provide: f => [
        EditorView.decorations.from(f),
        tableEditFlush,
        EditorState.transactionFilter.of(dragIntoTable),
        EditorView.atomicRanges.of(
            view => view.state.field(f, false) ?? Decoration.none,
        ),
    ],
})
