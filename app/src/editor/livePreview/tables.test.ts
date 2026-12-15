import { describe, expect, test } from 'bun:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { activeTableField } from '../tableState'
import { tableInSelection, tableWidgetField } from './tables'

const DOC = 'before\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nafter'
const TABLE_FROM = DOC.indexOf('| a')
const TABLE_TO = DOC.indexOf('| 2 |') + '| 2 |'.length

function widgets(selection: EditorSelection): number {
    const state = EditorState.create({
        doc: DOC,
        selection,
        extensions: [activeTableField, tableWidgetField],
    })
    return state.field(tableWidgetField).size
}

describe('a selected table shows its source', () => {
    test('a caret keeps the table drawn as a grid', () => {
        expect(widgets(EditorSelection.single(0))).toBe(1)
    })

    test('a selection across the table shows its source', () => {
        expect(widgets(EditorSelection.single(0, DOC.length))).toBe(0)
    })

    test('a selection reaching into the table shows its source', () => {
        expect(widgets(EditorSelection.single(0, TABLE_FROM + 3))).toBe(0)
    })

    test('a selection that stops at the line before keeps the grid', () => {
        expect(widgets(EditorSelection.single(0, TABLE_FROM))).toBe(1)
        expect(widgets(EditorSelection.single(TABLE_TO, DOC.length))).toBe(1)
    })

    test('selecting again after the source showed draws the grid back once cleared', () => {
        const state = EditorState.create({
            doc: DOC,
            selection: EditorSelection.single(0, DOC.length),
            extensions: [activeTableField, tableWidgetField],
        })
        expect(state.field(tableWidgetField).size).toBe(0)
        const cleared = state.update({ selection: { anchor: 0 } }).state
        expect(cleared.field(tableWidgetField).size).toBe(1)
        expect(tableInSelection(cleared, TABLE_FROM, TABLE_TO)).toBe(false)
    })
})

describe('a drag into a drawn table takes in all of it', () => {
    const start = (anchor: number) =>
        EditorState.create({
            doc: DOC,
            selection: EditorSelection.single(anchor),
            extensions: [activeTableField, tableWidgetField],
        })

    test('a drag down that stops at the table edge selects its whole source', () => {
        const s = start(0).update({ selection: EditorSelection.single(0, TABLE_FROM), userEvent: 'select.pointer' }).state
        expect(s.selection.main.from).toBe(0)
        expect(s.selection.main.to).toBe(TABLE_TO)
        expect(s.field(tableWidgetField).size).toBe(0)
    })

    test('a drag up that stops at the table edge selects its whole source', () => {
        const s = start(DOC.length).update({
            selection: EditorSelection.single(DOC.length, TABLE_TO),
            userEvent: 'select.pointer',
        }).state
        expect(s.selection.main.head).toBe(TABLE_FROM)
        expect(s.field(tableWidgetField).size).toBe(0)
    })

    test('a selection made by keys or code is left as it is', () => {
        const s = start(0).update({ selection: EditorSelection.single(0, TABLE_FROM) }).state
        expect(s.selection.main.to).toBe(TABLE_FROM)
        expect(s.field(tableWidgetField).size).toBe(1)
    })
})
