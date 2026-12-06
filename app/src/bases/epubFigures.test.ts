import { describe, expect, test } from 'bun:test'
import { EditorState, type StateEffect } from '@codemirror/state'
import { EditorView, type DecorationSet } from '@codemirror/view'
import epubFigures from './epubFigures'

const COVER = '![Cover: a book](epub:OEBPS/images/cover.jpg)'

const figureCount = (state: EditorState): number => {
    let n = 0
    for (const d of state.facet(EditorView.decorations)) {
        if (typeof d === 'function') continue
        const it = (d as DecorationSet).iter()
        for (; it.value; it.next()) n++
    }
    return n
}

// The focus change an EditorView would dispatch, built from the facet as the view does.
const focus = (state: EditorState, focusing: boolean): EditorState => {
    const effects = state
        .facet(EditorView.focusChangeEffect)
        .map(f => f(state, focusing))
        .filter((e): e is StateEffect<unknown> => !!e)
    return state.update({ effects }).state
}

describe('epubFigures', () => {
    test('a cover alone on line 1 draws as a figure while the section is unfocused', () => {
        const state = EditorState.create({ doc: COVER, extensions: epubFigures(t => `/res/${t}`) })
        expect(state.selection.main.head).toBe(0)
        expect(figureCount(state)).toBe(1)
    })

    test('focusing the section with the caret on the figure line reveals its source', () => {
        const state = EditorState.create({ doc: COVER, extensions: epubFigures(t => `/res/${t}`) })
        const focused = focus(state, true)
        expect(figureCount(focused)).toBe(0)
        expect(figureCount(focus(focused, false))).toBe(1)
    })

    test('a figure off the caret line draws whether focused or not', () => {
        const state = EditorState.create({ doc: `text\n\n${COVER}`, extensions: epubFigures(t => `/res/${t}`) })
        expect(figureCount(state)).toBe(1)
        expect(figureCount(focus(state, true))).toBe(1)
    })
})
