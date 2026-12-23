import { describe, expect, test } from 'bun:test'
import {
    columnText,
    columnsOpener,
    findColumns,
    isColumnsMarker,
    writeColumns,
} from '../src/noteColumns'

const read = (text: string) => {
    const lines = text.split('\n')
    return findColumns(lines).map(b => ({ ...b, texts: b.columns.map(c => columnText(lines, c)) }))
}
const texts = (text: string) => read(text).map(b => b.texts)

describe('note columns', () => {
    test('reads the columns and their widths', () => {
        const [b] = read('intro\n\n<!-- columns 2:1 -->\n\nleft\n\nmore\n\n<!-- column -->\n\nright\n\n<!-- /columns -->\n\nend')
        expect(b).toMatchObject({ open: 2, close: 12, shares: [2, 1], breaks: [8], texts: ['left\n\nmore', 'right'] })
    })

    test('markers need no blank lines around them', () => {
        expect(texts('<!-- columns -->\na\n<!-- column -->\nb\n<!-- /columns -->')).toEqual([['a', 'b']])
    })

    test('what is written is read back exactly, blank lines and empty columns included', () => {
        for (const t of [['a', 'b'], ['', ''], ['\na\n', 'b\n\n'], ['a', '', '\n'], ['one']])
            expect(texts(writeColumns(t))).toEqual([t])
        const nested = writeColumns(['x', writeColumns(['y', 'z'])])
        expect(texts(nested)).toEqual([['x', writeColumns(['y', 'z'])]])
    })

    test('an opener nothing closes is a comment', () => {
        expect(texts('<!-- columns -->\n\na\n\n<!-- column -->\n\nb')).toEqual([])
        expect(texts('<!-- /columns -->\n<!-- column -->')).toEqual([])
    })

    test('a missing or unusable width is an equal one', () => {
        expect(read('<!-- columns 0:2 -->\na\n<!-- column -->\nb\n<!-- column -->\nc\n<!-- /columns -->')[0]!.shares).toEqual([2, 1, 1])
        expect(columnsOpener([1, 1])).toBe('<!-- columns -->')
        expect(columnsOpener([1.333333, 1])).toBe('<!-- columns 1.33:1 -->')
    })

    test('markers in a code fence are text, inside a column and out', () => {
        const example = '```\n' + writeColumns(['a', 'b']) + '\n```'
        expect(texts(example)).toEqual([])
        expect(texts(writeColumns([example, 'r']))).toEqual([[example, 'r']])
        expect(texts('```\n<!-- columns -->\nopen fence\n<!-- /columns -->')).toEqual([])
    })

    test('a fence being typed ends with its column', () => {
        expect(texts(writeColumns(['```js\ncode', 'right']))).toEqual([['```js\ncode', 'right']])
        expect(texts(writeColumns(['```', '```js\nx\n```']))).toEqual([['```', '```js\nx\n```']])
        const after = '\n\n```\n<!-- columns -->\n<!-- /columns -->\n```'
        expect(texts(writeColumns(['a', '```']) + after)).toEqual([['a', '```']])
    })

    test('markers are lines of their own', () => {
        expect(isColumnsMarker('  <!--columns 1:2-->')).toBe(true)
        expect(isColumnsMarker('see <!-- column -->')).toBe(false)
        expect(isColumnsMarker('<!-- columns of text -->')).toBe(false)
    })
})
