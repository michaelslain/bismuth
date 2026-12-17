import { describe, expect, test } from 'bun:test'
import { EditorSelection } from '@codemirror/state'
import { selectionRevealsMath } from './math'

// "see $x^2$ here": the formula runs from 4 to 9.
const FROM = 4
const TO = 9
const reveals = (anchor: number, head = anchor) =>
    selectionRevealsMath(EditorSelection.single(anchor, head).ranges, FROM, TO)

describe('a selected formula shows its source', () => {
    test('a caret beside or on the edge keeps it typeset', () => {
        expect(reveals(FROM)).toBe(false)
        expect(reveals(TO)).toBe(false)
        expect(reveals(0)).toBe(false)
    })

    test('a caret inside shows its source', () => {
        expect(reveals(FROM + 2)).toBe(true)
    })

    test('a selection across the whole formula shows its source', () => {
        expect(reveals(0, 14)).toBe(true)
        expect(reveals(14, 0)).toBe(true)
    })

    test('a selection of exactly the formula shows its source', () => {
        expect(reveals(FROM, TO)).toBe(true)
    })

    test('a selection reaching into the formula shows its source', () => {
        expect(reveals(0, FROM + 1)).toBe(true)
        expect(reveals(TO - 1, 14)).toBe(true)
    })

    test('a selection that stops at its edge keeps it typeset', () => {
        expect(reveals(0, FROM)).toBe(false)
        expect(reveals(TO, 14)).toBe(false)
    })

    test('any range of a multi-range selection counts', () => {
        const ranges = EditorSelection.create([
            EditorSelection.cursor(0),
            EditorSelection.range(2, 6),
        ]).ranges
        expect(selectionRevealsMath(ranges, FROM, TO)).toBe(true)
    })
})
