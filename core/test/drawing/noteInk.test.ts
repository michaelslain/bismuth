import { describe, expect, test } from 'bun:test'
import { columnEdges, columnsClosingAt, editColumn, inkBlockFirstLine, scanNoteInk } from '../../src/drawing/noteInk'
import { scanDrawBlocks } from '../../src/drawing/drawBlocks'
import { encodeStrokes } from '../../src/drawing/inkCodec'
import { writeColumns } from '../../src/noteColumns'

const ink = '```draw\n' + encodeStrokes([{ t: 'pen', c: 'fg', w: 4, pts: [1, 2, 200, 3, 4, 200] }]) + '\n```'
const lineOf = (text: string, s: string) => text.split('\n').indexOf(s) + 1

describe('scanNoteInk', () => {
    test('is the plain scan in a note with no columns', () => {
        const text = `one\n${ink}\n\ntwo`
        expect(scanNoteInk(text)).toEqual(scanDrawBlocks(text))
    })

    test('finds ink before, in and after the columns, each on its own block', () => {
        const text = `above\n${ink}\n\n${writeColumns([`left\n${ink}`, `right\n${ink}`])}\n${ink}\n\nend`
        const found = scanNoteInk(text)
        const lines = text.split('\n')
        expect(found.map(b => lines[b.attachedToLine! - 1])).toEqual(['above', 'left', 'right', '<!-- /columns -->'])
        for (const b of found) expect(lines[b.fromLine - 1]).toBe('```draw')
    })

    test('counts lines in the note for a block inside a column', () => {
        const text = writeColumns([writeColumns(['a', `deep\n${ink}`]), 'b'])
        expect(scanNoteInk(text).map(b => b.attachedToLine)).toEqual([lineOf(text, 'deep')])
    })
})

describe('inkBlockFirstLine', () => {
    const text = `above\n\n${writeColumns(['left', 'right one\nright two'])}`
    const lines = text.split('\n')
    const first = (n: number) => inkBlockFirstLine(n, lines.length, i => lines[i - 1]!, new Set(), 0, columnEdges(lines))
    test('a closing marker reaches back to its opening one', () => {
        expect(first(lineOf(text, '<!-- /columns -->'))).toBe(lineOf(text, '<!-- columns -->'))
    })
    test('a block in a column stays in it', () => {
        expect(first(lineOf(text, 'right two'))).toBe(lineOf(text, 'right one'))
    })
})

describe('editColumn', () => {
    test('rewrites one column and nothing else', () => {
        const text = `above\n\n${writeColumns(['left', 'right'])}\n\nend`
        const block = columnsClosingAt(text, lineOf(text, '<!-- /columns -->'))!
        expect(editColumn(text, block, 1, t => t + '!')).toBe(text.replace('right', 'right!'))
    })
    test('fills an empty column between its markers', () => {
        const text = writeColumns(['', 'right'])
        const block = columnsClosingAt(text, lineOf(text, '<!-- /columns -->'))!
        const next = editColumn(text, block, 0, () => 'new')
        const again = columnsClosingAt(next, lineOf(next, '<!-- /columns -->'))!
        expect(again.columns.map(c => next.split('\n').slice(c.from, c.to).join('\n'))).toEqual(['new', 'right'])
    })
})
