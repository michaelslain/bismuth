import { expect, test } from 'bun:test'
import { Schema, type Node } from '@milkdown/prose/model'
import { proseOf } from './spelling'

const schema = new Schema({
    nodes: {
        doc: { content: 'block+' },
        paragraph: { group: 'block', content: 'inline*' },
        blockquote: { group: 'block', content: 'block+' },
        code_block: { group: 'block', content: 'text*', code: true },
        text: { group: 'inline' },
        chip: { group: 'inline', inline: true, atom: true },
    },
    marks: { inlineCode: {} },
})
const p = (...parts: Node[]) => schema.node('paragraph', null, parts)
const code = (s: string) => schema.text(s, [schema.mark('inlineCode')])

test('every letter of prose knows its place, and what is not prose has none', () => {
    const doc = schema.node('doc', null, [
        p(code('bismuth'), schema.text(' is '), schema.node('chip'), schema.text(' regen')),
        schema.node('code_block', null, [schema.text('let x')]),
        schema.node('blockquote', null, [p(schema.text('theirs'))]),
        p(schema.text('last')),
    ])
    const { text, at } = proseOf(doc)
    // never spaces or a bare letter, which would read as a code block or a word
    expect(text).toBe('`x` is `x` regen\n\nlast')
    expect(at).toHaveLength(text.length)
    for (const word of ['is', 'regen', 'last']) {
        const from = at[text.indexOf(word)]!
        expect(doc.textBetween(from, from + word.length)).toBe(word)
    }
    expect(at[0]).toBe(-1)
    expect(at[text.indexOf('x` regen')]).toBe(-1)
})
