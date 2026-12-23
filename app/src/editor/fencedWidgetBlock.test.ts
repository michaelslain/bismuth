import { describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { fencedWidgetBlock } from './fencedWidgetBlock'
import { queryRanges } from './queryRanges'

const DOC = 'intro\n```query\nview: list\n```\nafter'
const make = (caretReveals?: (state: EditorState) => boolean) =>
    fencedWidgetBlock({ ranges: queryRanges, bodyClass: 'cm-x', caretReveals })
const openOn = (block: ReturnType<typeof make>) =>
    EditorState.create({ doc: DOC, extensions: block.revealed })
const inside = DOC.indexOf('view')

describe('fencedWidgetBlock revealed blocks', () => {
    test('a toggled block stays revealed while the caret is in it, and closes when it leaves', () => {
        const block = make()
        let state = openOn(block).update({
            effects: block.toggle.of(0),
            selection: { anchor: inside },
        }).state
        expect([...state.field(block.revealed)]).toEqual([0])
        state = state.update({ selection: { anchor: 0 } }).state
        expect([...state.field(block.revealed)]).toEqual([])
    })

    test('the caret entering a fence reveals it only where caretReveals allows', () => {
        for (const [caretReveals, want] of [
            [undefined, []],
            [() => false, []],
            [() => true, [0]],
        ] as const) {
            const block = make(caretReveals)
            const state = openOn(block).update({ selection: { anchor: inside } }).state
            expect([...state.field(block.revealed)]).toEqual([...want])
        }
    })
})
