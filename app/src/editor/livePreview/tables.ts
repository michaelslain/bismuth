// app/src/editor/livePreview/tables.ts
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'
import { type Range, StateField, type EditorState } from '@codemirror/state'
import { groupTableBlocks } from '../tableModel'
import { TableWidget } from '../tableWidget'
import {
    activeTableField,
    notePathFacet,
    setActiveTableEffect,
} from '../tableState'

export const tableLine = Decoration.line({ class: 'cm-table' })

// Block-level decorations (here: the editable <table> widget that replaces a whole
// table block) MUST be provided by a StateField — CodeMirror forbids block decorations
// from a ViewPlugin. We rebuild this set whenever the doc changes, the selection moves,
// or the active (raw) table changes (all of which can flip a block between rendered and
// raw). Each non-active table block is replaced by one TableWidget spanning its source.
function buildTableWidgets(state: EditorState): DecorationSet {
    const doc = state.doc
    const activeOpen = state.field(activeTableField, false) ?? null
    const notePath = state.facet(notePathFacet)
    const { blocks } = groupTableBlocks(doc)
    const deco: Range<Decoration>[] = []
    for (const b of blocks) {
        if (b.startLine === activeOpen) continue
        const from = doc.line(b.startLine).from
        const to = doc.line(b.endLine).to
        deco.push(
            Decoration.replace({
                widget: new TableWidget(b.cells, b.aligns, notePath),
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
        if (tr.docChanged || tr.selection || activeChanged)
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
        EditorView.atomicRanges.of(
            view => view.state.field(f, false) ?? Decoration.none,
        ),
    ],
})
