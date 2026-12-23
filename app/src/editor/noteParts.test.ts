import { expect, test } from 'bun:test'
import { EditorState, Text } from '@codemirror/state'
import { codeFenceMask } from '../../../core/src/codeFences'
import { findColumns, writeColumns } from '../../../core/src/noteColumns'
import { addNote, type NoteSide } from './noteParts'

/** `|` in `src` is the place; returns the new text with `|` at the caret. */
function put(src: string, side: NoteSide, link = ''): string {
    const pos = src.indexOf('|')
    const text = src.replace('|', '')
    const state = EditorState.create({ doc: text })
    const { changes, caret } = addNote(Text.of(text.split('\n')), pos, link, side)
    const out = state.update({ changes }).state.doc.toString()
    return `${out.slice(0, caret)}|${out.slice(caret)}`
}

test('below a paragraph, above the next one', () => {
    expect(put('one|\n\ntwo\n', 'below')).toBe('one\n\n![[|]]\n\ntwo\n')
})
test('above a paragraph', () => {
    expect(put('one\n\ntw|o\n', 'above', 'A')).toBe('one\n\n![[A|]]\n\ntwo\n')
})
test('at the end of the note, with and without a last newline', () => {
    expect(put('one|', 'below', 'A')).toBe('one\n\n![[A|]]\n')
    expect(put('one|\n', 'below', 'A')).toBe('one\n\n![[A|]]\n')
})
test('an empty note', () => {
    expect(put('|', 'below', 'A')).toBe('![[A|]]\n')
    expect(put('|', 'beside', 'A')).toBe('![[A|]]\n')
})
test('a blank line between two parts is taken', () => {
    expect(put('one\n|\ntwo', 'below', 'A')).toBe('one\n\n![[A|]]\n\ntwo')
})
test('never inside the properties', () => {
    expect(put('---\nta|gs: [a]\n---\none\n', 'below', 'A')).toBe('---\ntags: [a]\n---\n\n![[A|]]\n\none\n')
})
test('below a heading goes under everything the heading holds', () => {
    expect(put('## He|ad\n\ntext\n\n## Next\n', 'below', 'A')).toBe('## Head\n\ntext\n\n![[A|]]\n\n## Next\n')
})
test('beside a part puts both in columns', () => {
    expect(put('one|\n', 'beside', 'A').replace('|', '')).toBe(`${writeColumns(['one', '![[A]]'])}\n`)
    expect(put('one|\n', 'beside')).toContain('![[|]]')
})
test('beside a columns block adds a column, under it goes after the block', () => {
    const block = writeColumns(['one', 'two'])
    const at = block.replace('one', 'on|e')
    expect(put(`${at}\n`, 'beside', 'A').replace('|', '')).toBe(`${writeColumns(['one', 'two', '![[A]]'])}\n`)
    expect(put(`${at}\n`, 'beside', 'A')).toContain('![[A|]]')
    expect(put(`${at}\n`, 'below', 'A').replace('|', '')).toBe(`${block}\n\n![[A]]\n`)
})

test('never into a code block', () => {
    const one = '```\n<!-- column -->\ncode\n```'
    for (const side of ['above', 'below', 'beside'] as const) {
        const out = put(`a\n\n${one.replace('co', 'c|o')}\n\nb\n`, side, 'A').replace('|', '')
        expect(out).toContain(one)
        expect(out).toContain('![[A]]')
    }
    // a block with no closing line runs to the end, so the note goes over it
    expect(put('a\n\n```\nco|de\n', 'below', 'A')).toBe('a\n\n![[A|]]\n\n```\ncode\n')
})

test('a code block with no closing line ends with its list item, quote or column', () => {
    const end = (src: string) => expect(put(src, 'below', 'A').replace('|', '')).toBe(`${src.replace('|', '').trimEnd()}\n\n![[A]]\n`)
    end('- step one\n  ```\n  npm i\n\nSome prose.\n\nLast para|.\n')
    end('> ```\n> quoted code\n\nSome prose.\n\nLast para|.\n')
    end(`${writeColumns(['```\nleft code', 'right'])}\n\nAfter|.\n`)
    const after = '```\nreal code\nmore\n```\n'
    expect(put(`${writeColumns(['```\nleft code', 'right'])}\n\nAf|ter.\n\n${after}`, 'below', 'A')).toEndWith(`After.\n\n![[A|]]\n\n${after}`)
})
test('beside a list that a code block follows takes the block in whole', () => {
    expect(put('|- a\n- b\n\n- c\n- d\n```\none\n\ntwo\n```\n', 'beside', 'A')).toContain('```\none\n\ntwo\n```\n\n<!-- column -->')
})

/** Which lines are code, each column read by itself as the editor draws it. */
function codeLines(lines: string[]): boolean[] {
    const mask = lines.map(() => false)
    const read = (a: number, b: number) => codeFenceMask(lines.slice(a, b)).forEach((c, i) => (mask[a + i] = c))
    let at = 0
    for (const b of findColumns(lines)) {
        read(at, b.open)
        for (const c of b.columns) read(c.from, c.to)
        at = b.close + 1
    }
    read(at, lines.length)
    return mask
}
test('in any note: no word lost or moved, none turned into code or out of it, no columns broken', () => {
    let seed = 7
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const pick = <T>(all: T[]): T => all[rnd(all.length)]!
    let n = 0
    const w = () => `w${n++}`
    const parts = [
        () => `${w()}\n${w()}`,
        () => `## ${w()}`,
        () => `# ${w()}`,
        () => `- ${w()}\n- ${w()}`,
        () => `> ${w()}`,
        () => `\`\`\`\n${w()}\n\n${w()}\n\`\`\``,
        () => `\`\`\`\n${w()}`,
        () => `- ${w()}\n  \`\`\`\n  ${w()}`,
        () => `> \`\`\`\n> ${w()}`,
        () => writeColumns([w(), w()]),
        () => writeColumns([`\`\`\`\n${w()}`, w()]),
    ]
    const words = (s: string): string[] => s.match(/w\d+/g) ?? []
    for (let i = 0; i < 4000; i++) {
        n = 0
        let doc = pick(parts)()
        for (let k = rnd(5); k > 0; k--) doc += pick(['\n\n', '\n']) + pick(parts)()
        const pos = rnd(doc.length + 1)
        const side = pick<NoteSide>(['above', 'below', 'beside'])
        const out = put(`${doc.slice(0, pos)}|${doc.slice(pos)}`, side, 'A').replace('|', '')
        const [was, is] = [doc.split('\n'), out.split('\n')]
        const [wasCode, isCode] = [codeLines(was), codeLines(is)]
        const line = (all: string[], word: string) => all.findIndex(l => words(l).includes(word))
        const bad =
            words(out).join() !== words(doc).join() ||
            isCode[is.findIndex(l => l.includes('![[A]]'))] ||
            findColumns(is).length < findColumns(was).length ||
            words(doc).some(x => wasCode[line(was, x)] !== isCode[line(is, x)])
        if (bad) throw new Error(`${side} at ${pos} of ${JSON.stringify(doc)} gives ${JSON.stringify(out)}`)
    }
})
