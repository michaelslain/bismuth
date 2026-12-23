import { describe, expect, test } from 'bun:test'
import { ChangeSet, Text } from '@codemirror/state'
import { writeColumns } from '../../../core/src/noteColumns'
import { columnAt, columnEdit, columnsIn, dropColumn, markerBreaks, outsideColumns, textChange } from './columnsDoc'

const docOf = (s: string) => Text.of(s.split('\n'))

/** Type `insert` over [from, to) of column `i` and give the note afterwards. */
function edit(note: string, i: number, from: number, to: number, insert: string) {
    const doc = docOf(note)
    const span = columnsIn(doc)[0]!.columns[i]!
    const own = docOf(span.text)
    const set = ChangeSet.of({ from, to, insert }, own.length)
    const after = set.apply(own)
    const out = columnEdit(span, set, after)
    const next = ChangeSet.of(out.changes, doc.length).apply(doc)
    return { next, base: out.base, after: after.toString() }
}

describe('columns in a document', () => {
    test('an edit in a column changes that column alone, whatever it is', () => {
        const notes = [
            `top\n\n${writeColumns(['one\n\ntwo', 'right'])}\n\nend`,
            '<!-- columns -->\nleft\n<!-- column -->\nright\n<!-- /columns -->',
            '<!-- columns -->\n<!-- column -->\n\n<!-- /columns -->',
            writeColumns(['', '\n']),
        ]
        for (const note of notes)
            for (const i of [0, 1]) {
                const texts = columnsIn(docOf(note))[0]!.columns.map(c => c.text)
                const len = texts[i]!.length
                for (const [from, to, insert] of [
                    [0, 0, 'x'],
                    [0, 0, '\n'],
                    [len, len, '\n'],
                    [0, len, ''],
                    [0, len, 'a\n\nb'],
                    [len, len, '```'],
                ] as [number, number, string][]) {
                    const { next, base, after } = edit(note, i, from, to, insert)
                    const now = columnsIn(next)[0]!.columns
                    expect(now.map(c => c.text)).toEqual(texts.map((t, k) => (k === i ? after : t)))
                    if (after) expect(now[i]!.from).toBe(base)
                    // nothing outside the block moved
                    const cut = (s: string) => [s.split('<!-- columns')[0], s.split('/columns -->')[1]]
                    expect(cut(next.toString())).toEqual(cut(note))
                }
            }
    })

    test('the blanked document keeps every position', () => {
        const doc = docOf(`# a\n\n${writeColumns(['# b', '| c |'])}\n\nend`)
        const out = outsideColumns(doc)
        expect(out.length).toBe(doc.length)
        expect(out.lines).toBe(doc.lines)
        expect(out.toString().replace(/\s+/g, ' ')).toBe('# a end')
        const plain = docOf('no columns')
        expect(outsideColumns(plain)).toBe(plain)
    })

    test('a caret belongs to a column, and one on a marker goes to its neighbour', () => {
        const note = `ab\n${writeColumns(['left', 'right'])}\ncd`
        const spans = columnsIn(docOf(note))
        const at = (pos: number, forward = true) => {
            const s = columnAt(spans, { anchor: pos, head: pos }, forward)
            return s && [s.column, s.head]
        }
        expect(at(1)).toBeNull()
        expect(at(note.indexOf('cd'))).toBeNull()
        expect(at(note.indexOf('eft'))).toEqual([0, 1])
        expect(at(note.indexOf('ight'))).toEqual([1, 1])
        expect(at(spans[0]!.from)).toEqual([0, 0])
        expect(at(spans[0]!.to, false)).toEqual([1, 5])
        expect(at(note.indexOf('<!-- column -->'))).toEqual([1, 0])
        expect(at(note.indexOf('<!-- column -->'), false)).toEqual([0, 4])
        const across = { anchor: note.indexOf('left'), head: note.indexOf('right') }
        expect(columnAt(spans, across, true)).toBeNull()
    })

    test('a marker keeps its own line', () => {
        const block = writeColumns(['l', 'r'])
        const run = (note: string, from: number, to: number, insert = '') => {
            const doc = docOf(note)
            const set = ChangeSet.of({ from, to, insert }, doc.length)
            const breaks = markerBreaks(doc, set)
            const next = set.apply(doc)
            return ChangeSet.of(breaks, next.length).apply(next).toString()
        }
        const note = `a\n${block}\nb`
        expect(run(note, 1, 2)).toBe(note)
        const end = note.length - 1
        expect(run(note, end - 1, end)).toBe(note)
        expect(run(block, block.length, block.length, 'x')).toBe(`${block}\nx`)
        expect(run(block, 0, 0, 'x')).toBe(`x\n${block}`)
        expect(run(note, 0, note.length)).toBe('')
        expect(run(note, 2, end - 1)).toBe('a\n\nb')
    })

    test('typing between two markers keeps both', () => {
        const doc = docOf('<!-- columns -->\n<!-- column -->\nb\n<!-- /columns -->')
        const at = columnsIn(doc)[0]!.columns[0]!.from + 1
        const set = ChangeSet.of({ from: at, insert: 'x' }, doc.length)
        const next = set.apply(doc)
        const fixed = ChangeSet.of(markerBreaks(doc, set), next.length).apply(next)
        expect(columnsIn(fixed)[0]!.columns.map(c => c.text)).toEqual(['x', 'b'])
    })

    test('a column goes with its width, the others stay', () => {
        for (const i of [0, 1, 2]) {
            const doc = docOf(`t\n${writeColumns(['a', 'b', 'c'], [1, 2, 3])}\nz`)
            const next = ChangeSet.of(dropColumn(columnsIn(doc)[0]!, i), doc.length).apply(doc)
            const [span] = columnsIn(next)
            expect(span!.columns.map(c => c.text)).toEqual(['a', 'b', 'c'].filter((_, n) => n !== i))
            expect(span!.shares).toEqual([1, 2, 3].filter((_, n) => n !== i))
        }
    })

    test('the smallest replacement', () => {
        expect(textChange('abc', 'abc')).toBeNull()
        expect(textChange('aa', 'aaa')).toEqual({ from: 2, to: 2, insert: 'a' })
        expect(textChange('abcd', 'axd')).toEqual({ from: 1, to: 3, insert: 'x' })
    })
})
