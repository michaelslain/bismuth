// app/src/editor/scrollSpot.test.ts
import { test, expect } from 'bun:test'
import { Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
    anchorSpot,
    isNoteScrollSpot,
    resolveSpotPos,
    snapshotOfSpot,
    spotOfSnapshot,
} from './scrollSpot'

/** A document `len` characters long. */
const docOf = (len: number) => Text.of(['x'.repeat(len)])

test('a spot survives the round trip through a snapshot effect', () => {
    const effect = snapshotOfSpot({ pos: 120, yMargin: -37.5 }, docOf(500))
    expect(spotOfSnapshot(effect)).toEqual({ pos: 120, yMargin: -37.5 })
})

test('the sideways scroll survives the round trip too', () => {
    const effect = snapshotOfSpot({ pos: 40, yMargin: 0, xMargin: 320 }, docOf(500))
    expect(spotOfSnapshot(effect)).toEqual({ pos: 40, yMargin: 0, xMargin: 320 })
})

test('the rebuilt effect is a real CodeMirror snapshot (the internal shape this module reads)', () => {
    const effect = snapshotOfSpot({ pos: 3, yMargin: -10 }, docOf(10))
    const probe = EditorView.scrollIntoView(0)
    expect(effect.is((probe as unknown as { type: never }).type)).toBe(true)
    const t = effect.value as { isSnapshot: boolean; yMargin: number; range: { head: number } }
    expect(t.isSnapshot).toBe(true)
    expect(t.yMargin).toBe(-10)
    expect(t.range.head).toBe(3)
})

test('a spot past the end of a shorter document clamps to its end', () => {
    expect(spotOfSnapshot(snapshotOfSpot({ pos: 900, yMargin: 0 }, docOf(40)))).toEqual({
        pos: 40,
        yMargin: 0,
    })
})

test('a plain scrollIntoView effect is not a spot', () => {
    expect(spotOfSnapshot(EditorView.scrollIntoView(5))).toBeUndefined()
})

test('isNoteScrollSpot refuses malformed stored values', () => {
    expect(isNoteScrollSpot({ pos: 4, yMargin: -2 })).toBe(true)
    expect(isNoteScrollSpot({ pos: -1, yMargin: 0 })).toBe(false)
    expect(isNoteScrollSpot({ pos: 1.5, yMargin: 0 })).toBe(false)
    expect(isNoteScrollSpot({ pos: 1, yMargin: 'x' })).toBe(false)
    expect(isNoteScrollSpot(null)).toBe(false)
})

const lines = Array.from({ length: 50 }, (_, i) => `Paragraph ${i + 1}: some words`)

test('a spot lands on its own line again after text above it grew', () => {
    const before = Text.of(lines)
    const pos = before.line(30).from + 4
    const spot = anchorSpot({ pos, yMargin: -6 }, before)
    expect(spot).toMatchObject({ line: 30, text: 'Paragraph 30: some words', col: 4 })
    const after = Text.of(['A new intro line', 'and another', ...lines])
    expect(resolveSpotPos(spot, after)).toBe(after.line(32).from + 4)
})

test('a spot whose text is unchanged keeps its exact position', () => {
    const doc = Text.of(lines)
    const spot = anchorSpot({ pos: doc.line(12).from + 2, yMargin: 0 }, doc)
    expect(resolveSpotPos(spot, doc)).toBe(doc.line(12).from + 2)
})

test('of several lines that start the same way, the one nearest the old line wins', () => {
    const doc = Text.of(['---', 'a', '---', 'b', 'c', '---'])
    const spot = { pos: 0, yMargin: 0, line: 5, text: '---', col: 0 }
    const moved = Text.of(['x', ...doc.toJSON()])
    expect(moved.lineAt(resolveSpotPos(spot, moved)).number).toBe(4)
})

test('a line that is gone falls back to its line number', () => {
    const doc = Text.of(lines)
    const spot = anchorSpot({ pos: doc.line(20).from, yMargin: 0 }, doc)
    const edited = Text.of(lines.map(l => l.replace('Paragraph', 'Para')))
    expect(edited.lineAt(resolveSpotPos(spot, edited)).number).toBe(20)
})

test('isNoteScrollSpot accepts the anchor and refuses a malformed one', () => {
    expect(isNoteScrollSpot({ pos: 4, yMargin: 0, line: 2, text: 'ab', col: 1 })).toBe(true)
    expect(isNoteScrollSpot({ pos: 4, yMargin: 0, line: 0 })).toBe(false)
    expect(isNoteScrollSpot({ pos: 4, yMargin: 0, text: 5 })).toBe(false)
})
