// app/src/editor/noteTitleField.test.ts
// The title widget steps aside while the body's first heading repeats the title.
import { test, expect } from 'bun:test'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { foldedLines, noteTitleField, titleChanged, wholeText } from './noteTitleField'

class Stub extends WidgetType {
    toDOM(): HTMLElement {
        throw new Error('not rendered in a state test')
    }
}

/** The title widget, and the text left out of the view. */
function drawn(state: EditorState) {
    let title: WidgetType | null = null
    const hidden: string[] = []
    for (const d of state.facet(EditorView.decorations)) {
        if (typeof d === 'function') continue
        ;(d as DecorationSet).between(0, state.doc.length, (from, to, deco) => {
            if (deco.spec.widget) title = deco.spec.widget
            else hidden.push(state.doc.sliceString(from, to))
        })
    }
    return { title, hidden }
}
const titleShown = (state: EditorState) => drawn(state).title !== null

const make = (doc: string, more: Extension = []) =>
    EditorState.create({
        doc,
        extensions: [
            more,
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

const PROPS = '---\ntags: [food]\n---\n'
const NOTE = `${PROPS}# Groceries\n- milk`

test('under properties the title stays on top and the heading is left out, its text untouched', () => {
    const state = make(NOTE)
    expect(titleShown(state)).toBe(true)
    expect(drawn(state).hidden).toEqual(['# Groceries'])
    expect(state.doc.toString()).toBe(NOTE)
})

test('the heading shows while the selection touches it, also from end to end', () => {
    let state = make(NOTE)
    const at = (anchor: number, head = anchor) => {
        const { title } = drawn(state)
        state = state.update({ selection: { anchor, head } }).state
        // the same widget: a rename under way in it is not lost
        expect(drawn(state).title).toBe(title)
        return drawn(state).hidden.length
    }
    expect(at(PROPS.length)).toBe(0)
    expect(at(PROPS.length + '# Groceries'.length)).toBe(0)
    expect(at(PROPS.length - 1)).toBe(1)
    expect(at(0, NOTE.length)).toBe(0)
})

test('a heading that stops repeating the title shows, and so does one that is folded', () => {
    const state = make(NOTE)
    const from = PROPS.length + 2
    const edited = state.update({ changes: { from, to: from + 9, insert: 'Shop' } }).state
    expect(drawn(edited).hidden).toEqual([])
    expect(titleShown(edited)).toBe(true)
    expect(drawn(make(NOTE, foldedLines.of(new Set([PROPS.length])))).hidden).toEqual([])
})

test('typing above and below keeps the heading left out', () => {
    let state = make(NOTE)
    state = state.update({ changes: { from: 4, insert: 'icon: x\n' }, selection: { anchor: 5 } }).state
    state = state.update({ changes: { from: state.doc.length, insert: ' and eggs' } }).state
    expect(drawn(state).hidden).toEqual(['# Groceries'])
})

test('blank lines before the heading go with it, so no gap is left where it was', () => {
    const doc = `${PROPS}\n${NOTE.slice(PROPS.length)}`
    const state = make(doc)
    expect(drawn(state).hidden).toEqual(['\n# Groceries'])
    expect(drawn(state.update({ selection: { anchor: PROPS.length } }).state).hidden).toEqual([])
})

test('ink placed from the heading keeps it shown, and so does drawing', () => {
    const ink = '```draw\nx\n```\n'
    expect(drawn(make(`${PROPS}# Groceries\n${ink}`)).hidden).toEqual([])
    expect(drawn(make(`${PROPS}# Groceries\n- milk\n\n${ink}`)).hidden).toEqual([])
    expect(drawn(make(`${PROPS}# Groceries\n\n- milk\n\n${ink}`)).hidden).toEqual(['# Groceries'])
    expect(drawn(make(`${PROPS}# Groceries\n\n\`\`\`draw block\nx\n\`\`\`\n`)).hidden).toEqual(['# Groceries'])
    expect(drawn(make(NOTE, wholeText.of(true))).hidden).toEqual([])
})

test('plain source shows every line under the title', () => {
    const state = EditorState.create({ doc: NOTE, extensions: [noteTitleField(() => 'Groceries', () => new Stub(), false)] })
    expect(titleShown(state)).toBe(true)
    expect(drawn(state).hidden).toEqual([])
})
