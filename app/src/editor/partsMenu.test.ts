import { columnHostFacet, takesColumns, takesParts, type ColumnHost } from './columnHost'
import { describe, expect, test } from 'bun:test'
import { EditorState, type Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { looksLikeBaseConfig } from '../bases/queryGen'
import { parseQueryBlock } from '../../../core/src/bases/queryBlock'
import { readLiveGraph } from './liveGraphSpec'
import { insertBlock, partMenuItems } from './partsMenu'
import { parseSnippet, SLASH_ITEMS } from './slashMenu'

const add = (doc: string, pos: number) => {
    const state = EditorState.create({ doc })
    const tr = state.update(insertBlock(state, pos, '[$0]'))
    return [tr.state.doc.toString(), tr.state.selection.main.head - tr.state.doc.toString().indexOf('[]')]
}

describe('insertBlock puts a block on its own', () => {
    test('in an empty note, on a blank line and at the end', () => {
        expect(add('', 0)).toEqual(['[]\n', 1])
        expect(add('a\n\n', 3)).toEqual(['a\n\n[]\n', 1])
        expect(add('a\n', 2)).toEqual(['a\n\n[]\n', 1])
    })
    test('after a paragraph, never inside it', () => {
        expect(add('one\ntwo\n\nnext', 1)[0]).toBe('one\ntwo\n\n[]\n\nnext')
    })
    test('between two lines of text it keeps a blank line either side', () => {
        expect(add('a\n\nb', 2)[0]).toBe('a\n\n[]\n\nb')
    })
    test('after a code block, a columns block or the properties the click was in', () => {
        expect(add('```js\nx\n\ny\n```\nafter', 7)[0]).toBe('```js\nx\n\ny\n```\n\n[]\n\nafter')
        expect(add('---\ntags: a\n---\ntext', 5)[0]).toBe('---\ntags: a\n---\n\n[]\n\ntext')
        expect(add('---\n---\n', 1)[0]).toBe('---\n---\n\n[]\n')
    })
})

test('a formula is not cut, and an unclosed code block does not swallow the part', () => {
    expect(add('$$\na\n\nb\n$$\nafter', 3)[0]).toBe('$$\na\n\nb\n$$\n\n[]\n\nafter')
    expect(add('one\n```js\nx', 9)).toEqual(['one\n\n[]\n\n```js\nx', 1])
    expect(add('```js\nx', 7)[0]).toBe('[]\n\n```js\nx')
    expect(add('- a\n  ```js\n  x\n\ntext', 8)[0]).toBe('- a\n  ```js\n  x\n\n[]\n\ntext')
    expect(add('- a\n  ```js\n  x', 8)[0]).toBe('- a\n  ```js\n  x\n\n[]\n')
    expect(add('> ```\n> x\n\ntext', 8)[0]).toBe('> ```\n> x\n\n[]\n\ntext')
})

test('text right above a block ends where the block starts', () => {
    expect(add('one\n$$\na\n\nb\n$$', 1)[0]).toBe('one\n\n[]\n\n$$\na\n\nb\n$$')
    expect(add('one\ntwo\n```js\nx\n\ny\n```', 1)[0]).toBe('one\ntwo\n\n[]\n\n```js\nx\n\ny\n```')
    expect(add('one\n```js\nx', 1)[0]).toBe('one\n\n[]\n\n```js\nx')
    const cols = '<!-- columns -->\n\na\n\n<!-- column -->\n\nb\n\n<!-- /columns -->'
    expect(add(`one\n${cols}`, 1)[0]).toBe(`one\n\n[]\n\n${cols}`)
})

test('code left open in a column holds nothing under the columns', () => {
    const cols = '<!-- columns -->\n\n```js\nx\n\n<!-- column -->\n\nb\n\n<!-- /columns -->'
    expect(add(`${cols}\n\nunder`, cols.length + 4)[0]).toBe(`${cols}\n\nunder\n\n[]\n`)
    expect(add(cols, cols.indexOf('x'))[0]).toBe(`${cols}\n\n[]\n`)
})

test('below, the caret is on an empty line under the block', () => {
    for (const doc of ['', 'a', 'a\n\nb', 'a\nb\n\n\nc', '```\nx'])
        for (let pos = 0; pos <= doc.length; pos++) {
            const state = EditorState.create({ doc })
            const { state: after } = state.update(insertBlock(state, pos, '[$0]', true))
            const line = after.doc.lineAt(after.selection.main.head)
            expect([line.text, after.doc.line(line.number - 1).text]).toEqual(['', '[]'])
        }
})

test('every part inserts a closed fence its own block can read', () => {
    const parts = SLASH_ITEMS.filter(i => i.part)
    expect(parts.length).toBeGreaterThan(0)
    for (const item of parts) {
        // Not in a table cell or the chat box, where a block of lines has no place.
        expect(item.columns, item.id).toBe(true)
        const { text } = parseSnippet(item.snippet)
        const m = /^```([\w-]+)\n([\s\S]*)\n```$/.exec(text)
        expect(m, item.id).not.toBeNull()
        const [, lang, body] = m!
        if (lang === 'live-graph') expect(readLiveGraph(body!, null).error).toBeUndefined()
        if (lang === 'vega-lite') expect(() => JSON.parse(body!)).not.toThrow()
        if (lang === 'query') {
            expect(looksLikeBaseConfig(body!)).toBe(false)
            // These two draw a base in its own layout.
            expect(!!parseQueryBlock(body!).layoutGiven).toBe(!['base', 'calendar-days'].includes(item.id))
        }
    }
})

test('in a column the lines between two `---` are not properties to skip', () => {
    const state = EditorState.create({ doc: '---\n\none\n\n---', extensions: columnHostFacet.of({} as ColumnHost) })
    const next = state.update(insertBlock(state, 0, '[$0]')).state.doc.toString()
    expect(next.indexOf('[]')).toBeLessThan(next.indexOf('one'))
})

test('Add a part is offered only where parts are drawn', () => {
    const rows = (extensions: Extension) =>
        partMenuItems({ state: EditorState.create({ extensions }) } as unknown as EditorView).map(r => r.label)
    expect(rows(takesColumns.of(true))).toEqual([])
    expect(rows([takesColumns.of(true), takesParts.of(true)])).toEqual(['Add a part'])
})
