import { describe, expect, test } from 'bun:test'
import { Text, EditorState, type ChangeSpec } from '@codemirror/state'
import { writeColumns } from '../../../core/src/noteColumns'
import { columnsIn } from './columnsDoc'
import { addColumn, movePart, partAt, pulledShares, putInColumn, wholeLines, withoutColumns, withShares } from './columnsEdit'

const doc = (s: string) => Text.of(s.split('\n'))
const apply = (s: string, changes: ChangeSpec) => EditorState.create({ doc: s }).update({ changes }).state.doc
const texts = (d: Text) => columnsIn(d).map(s => s.columns.map(c => c.text))
const part = (s: string, at: string) => {
    const r = partAt(doc(s), s.indexOf(at))
    return r && s.slice(r.from, r.to)
}

describe('partAt', () => {
    const note = '---\na: 1\n---\n# Trip\n\nintro one\nintro two\n\n## Plan\n\n- a\n\n### More\n\ntext\n\n## Eat\n\nfish\n'
    test('a heading takes everything under it, its smaller headings too', () => {
        expect(part(note, '- a')).toBe('## Plan\n\n- a\n\n### More\n\ntext')
        expect(part(note, 'text')).toBe('## Plan\n\n- a\n\n### More\n\ntext')
        expect(part(note, 'fish')).toBe('## Eat\n\nfish')
    })
    test('the page title takes in nothing, and text under it goes by paragraph', () => {
        expect(part(note, '# Trip')).toBe('# Trip')
        expect(part(note, 'intro two')).toBe('intro one\nintro two')
        expect(part(note, 'a: 1')).toBeNull()
    })
    test('a # line in code is no heading, and code is never cut', () => {
        expect(part('one\n\n```sh\n# not\n\nx\n```\n\ntwo', '# not')).toBe('```sh\n# not\n\nx\n```')
    })
    test('a list with blank lines between its items is one part', () => {
        expect(part('p\n\n- a\n\n- b\n  more\n\n- c\n\nq', '- b')).toBe('- a\n\n- b\n  more\n\n- c')
    })
    test('a part ends at a columns block, and there is none inside one', () => {
        const s = `## A\n\ntext\n\n${writeColumns(['x', 'y'])}\n\nlast`
        expect(part(s, 'text')).toBe('## A\n\ntext')
        expect(part(s, 'last')).toBe('last')
        expect(part(s, 'y\n')).toBeNull()
    })
})

test('a selection is taken as whole lines and never cuts a table, code or columns', () => {
    const cols = writeColumns(['x', 'y'])
    const s = `one two\nthree\n\n| a |\n| - |\n| b |\n\n\`\`\`\ncode\n\`\`\`\n\n${cols}`
    const pick = (from: string, to: string) => {
        const r = wholeLines(doc(s), { from: s.indexOf(from), to: s.indexOf(to) + to.length })!
        return s.slice(r.from, r.to)
    }
    expect(pick('two', 'thr')).toBe('one two\nthree')
    expect(pick('three', '| a')).toBe('three\n\n| a |\n| - |\n| b |')
    expect(pick('| b', 'code')).toBe('| a |\n| - |\n| b |\n\n```\ncode\n```')
    expect(pick('code', 'x')).toBe(`\`\`\`\ncode\n\`\`\`\n\n${cols}`)
})

test('the text goes to the side asked for, and the caret to the empty one', () => {
    for (const s of ['above\nkeep me\nbelow', 'above\n\nkeep me\n\nbelow', 'keep me'])
        for (const side of ['left', 'right'] as const) {
            const from = s.indexOf('keep')
            const { changes, caret } = putInColumn(doc(s), { from, to: from + 7 }, side)
            const out = apply(s, changes)
            expect(texts(out)).toEqual([side === 'left' ? ['keep me', ''] : ['', 'keep me']])
            const empty = columnsIn(out)[0]!.columns[side === 'left' ? 1 : 0]!
            expect([empty.from, empty.to]).toEqual([caret, caret])
            expect(out.toString().replace(/<!--.*?-->|\s+/g, ' ').replace(/ +/g, ' ').trim()).toBe(s.replace(/\s+/g, ' '))
        }
})

test('a column is added at any place, with its share of the width', () => {
    const s = writeColumns(['a', 'b'], [3, 1])
    const span = columnsIn(doc(s))[0]!
    const mid = apply(s, addColumn(span, 1))
    expect(texts(mid)).toEqual([['a', '', 'b']])
    expect(columnsIn(mid)[0]!.shares).toEqual([3, 2, 1])
    expect(texts(apply(s, addColumn(span, 2)))).toEqual([['a', 'b', '']])
    const tight = '<!-- columns -->\na\n<!-- column -->\nb\n<!-- /columns -->'
    expect(texts(apply(tight, addColumn(columnsIn(doc(tight))[0]!, 1)))).toEqual([['a', '', 'b']])
})

test('a part moves to the column beside it, and the rest stays', () => {
    const s = `top\n\n${writeColumns(['a\n\n## B\n\nb\n\nc', 'z', 'y'], [2, 1, 1])}\n\nend`
    const span = columnsIn(doc(s))[0]!
    const { changes, caret } = movePart(span, 0, { from: 3, to: 10 }, 1)
    const out = apply(s, changes)
    expect(texts(out)).toEqual([['a\n\nc', 'z\n\n## B\n\nb', 'y']])
    expect(columnsIn(out)[0]!.shares).toEqual([2, 1, 1])
    expect(caret).toBe(columnsIn(out)[0]!.columns[1]!.to)
    expect(texts(apply(s, movePart(span, 1, { from: 0, to: 1 }, -1).changes))[0]![1]).toBe('')
})

test('removing the columns keeps their text', () => {
    const s = `top\n\n${writeColumns(['a', '', 'b'])}\n\nend`
    expect(apply(s, withoutColumns(columnsIn(doc(s))[0]!).changes).toString()).toBe('top\n\na\n\nb\n\nend')
})

test('pulling a line changes the two columns beside it', () => {
    expect(pulledShares([1, 1], 0, 0.12, 0.2)).toEqual([62, 38])
    expect(pulledShares([1, 1], 0, 0.9, 0.2)).toEqual([80, 20])
    expect(pulledShares([62, 38], 0, -0.11, 0.2)).toEqual([1, 1])
    expect(pulledShares([2, 1, 1], 1, 0.1, 0.1)).toEqual([50, 35, 15])
    const s = writeColumns(['a', 'b'])
    expect(columnsIn(apply(s, withShares(columnsIn(doc(s))[0]!, [62, 38])))[0]!.shares).toEqual([62, 38])
})

test('a code block left open in a column does not take the text after it', () => {
    const s = `top\n\n${writeColumns(['````\ncode', 'b'])}\n\nend`
    const span = columnsIn(doc(s))[0]!
    expect(apply(s, withoutColumns(span).changes).toString()).toBe('top\n\n````\ncode\n````\n\nb\n\nend')
    expect(texts(apply(s, movePart(span, 1, { from: 0, to: 1 }, -1).changes))).toEqual([['````\ncode\n````\n\nb', '']])
})

test('a code block that ends with its quote, list item or column gets no closing line', () => {
    for (const left of ['> ```\n> code\n\nafter', '> ```\n> code', '- item\n  ```\n  code\n\nafter', '- item\n  ```\n  code']) {
        const span = columnsIn(doc(writeColumns([left, 'b'])))[0]!
        expect(apply(writeColumns([left, 'b']), withoutColumns(span).changes).toString()).toBe(`${left}\n\nb`)
    }
    const inner = writeColumns(['```\nx', 'y'])
    const s = writeColumns([inner, 'b'])
    expect(apply(s, withoutColumns(columnsIn(doc(s))[0]!).changes).toString()).toBe(`${inner}\n\nb`)
})

test('a code block that shows a marker by itself has no place in a column', () => {
    const alone = '```md\na\n<!-- column -->\nb\n```'
    expect(partAt(doc(alone), 8)).toBeNull()
    expect(wholeLines(doc(alone), { from: 0, to: 9 })).toBeNull()
    const whole = `\`\`\`md\n${writeColumns(['a', 'b'])}\n\`\`\``
    expect(partAt(doc(whole), 8)).toEqual({ from: 0, to: whole.length })
})

test('in a column a leading `---` is text like any other, not properties', () => {
    const t = doc('---\nwords\n---\nmore')
    expect(partAt(t, 5)).toBeNull()
    expect(partAt(t, 5, true)).not.toBeNull()
    expect(wholeLines(t, { from: 0, to: 3 })).toBeNull()
    expect(wholeLines(t, { from: 0, to: 3 }, true)).toEqual({ from: 0, to: 3 })
})
