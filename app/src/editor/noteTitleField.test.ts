// app/src/editor/noteTitleField.test.ts
// The title widget steps aside while the body's first heading repeats the title.
import { test, expect } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { noteTitleField, titleChanged } from './noteTitleField'

class Stub extends WidgetType {
    toDOM(): HTMLElement {
        throw new Error('not rendered in a state test')
    }
}

function titleShown(state: EditorState): boolean {
    let n = 0
    for (const d of state.facet(EditorView.decorations)) {
        if (typeof d === 'function') continue
        n += (d as DecorationSet).size
    }
    return n > 0
}

const make = (doc: string) =>
    EditorState.create({
        doc,
        extensions: [
            noteTitleField(
                () => 'Groceries',
                () => new Stub(),
            ),
        ],
    })

test('a note opening with `# <its name>` shows no second title', () => {
    expect(titleShown(make('# Groceries\n- milk'))).toBe(false)
})

test('any other note keeps the title', () => {
    expect(titleShown(make('- milk'))).toBe(true)
    expect(titleShown(make('# Shopping\n- milk'))).toBe(true)
})

test('editing the heading brings the title back and takes it away again', () => {
    let state = make('# Groceries\n- milk')
    state = state.update({ changes: { from: 2, to: 11, insert: 'Shop' } }).state
    expect(state.doc.line(1).text).toBe('# Shop')
    expect(titleShown(state)).toBe(true)
    state = state.update({
        changes: { from: 2, to: 6, insert: 'groceries' },
    }).state
    expect(titleShown(state)).toBe(false)
})

test('a title that settles later is checked again on titleChanged', () => {
    let title = 'run-2026-12-19'
    let state = EditorState.create({
        doc: '# Weekly review\nbody',
        extensions: [noteTitleField(() => title, () => new Stub())],
    })
    expect(titleShown(state)).toBe(true)
    title = 'Weekly review'
    state = state.update({ effects: titleChanged.of(null) }).state
    expect(titleShown(state)).toBe(false)
})
