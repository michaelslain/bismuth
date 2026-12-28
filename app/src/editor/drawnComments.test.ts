import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalWindow } from 'happy-dom'
import { EditorState, Text } from '@codemirror/state'
import { addCommentChange, applyChange, parseComments } from '../../../core/src/noteComments'
import { commentDecorationSpecs, commentRevealed, smallEdits, washedWords } from './commentSpecs'
import { cellTextAt, commentHost, drawComments, markCallout, markComments, selectedInCell, sourcePlace } from './drawnComments'
import { noteComments } from './comments'
import { scanCalloutLineBlocks } from './blockRegions'

const had = 'NodeFilter' in globalThis
let win: InstanceType<typeof GlobalWindow>
beforeAll(() => {
    win = new GlobalWindow()
    if (!had) (globalThis as Record<string, unknown>).NodeFilter = win.NodeFilter
})
afterAll(() => {
    if (!had) delete (globalThis as Record<string, unknown>).NodeFilter
})

const drawn = (html: string) => {
    const el = win.document.createElement('div') as unknown as HTMLElement
    el.innerHTML = html
    drawComments(el)
    return el
}
/** Where `words` are in `text`. */
const spot = (text: string, words: string) => ({ from: text.indexOf(words), to: text.indexOf(words) + words.length })
const state = (doc: string) => EditorState.create({ doc, extensions: noteComments() })

describe('the comments of a drawn cell or callout', () => {
    test('the marks come out, the words are washed and a number follows them', () => {
        const src = 'a ==b c==%%why%% d %%spot%%'
        const el = drawn(markComments(src, parseComments(src)))
        expect(el.querySelector('.cm-comment-anchor')!.textContent).toBe('b c')
        expect([...el.querySelectorAll<HTMLElement>('.cm-comment-glyph')].map(g => g.dataset.commentOf)).toEqual(['0', '1'])
        expect(el.textContent).not.toMatch(/[%=\uE100-\uECFF\u2E4B]/)
    })
    test('words over several elements are washed in each', () => {
        const [open, close] = markComments('==x==%%c%%', parseComments('==x==%%c%%')).split('x')
        const el = drawn(`one ${open}two <b>three</b> four${close} five`)
        expect([...el.querySelectorAll('.cm-comment-anchor')].map(a => a.textContent)).toEqual(['two ', 'three', ' four'])
    })
    test('text without a comment is left as it is', () => {
        expect(drawn('a <b>b</b> 50%').innerHTML).toBe('a <b>b</b> 50%')
    })
    test('the words of a comment being written are marked, with no number', () => {
        const el = drawn(markComments('a b c', [], { from: 2, to: 3 }))
        expect(el.querySelector<HTMLElement>('[data-comment-draft]')!.textContent).toBe('b')
        expect(el.querySelector('.cm-comment-glyph')).toBeNull()
    })
    test('a callout is read with its comments marked, its lines as they were', () => {
        const s = state('x\n\n> [!note] A ==title==%%c%%\n> words\n')
        const [block] = scanCalloutLineBlocks(s.doc)
        const marked = markCallout(s, block)
        expect([marked.fromLine, marked.toLine]).toEqual([block.fromLine, block.toLine])
        expect(JSON.stringify(marked)).not.toContain('%%')
        expect(s.facet(commentHost)).not.toBeNull()
    })
})

describe('from what is drawn to the source', () => {
    test('words are found behind their markup, wherever they repeat', () => {
        const source = '> [!note] A title\n> the **bold** word and the [link](https://the.x) word'
        const rendered = 'A title the bold word and the link word'
        const place = (from: number, to: number) => {
            const at = sourcePlace(source, rendered, { from, to })
            return at && source.slice(at.from, at.to)
        }
        expect(place(...(Object.values(spot(rendered, 'bold word')) as [number, number]))).toBe('bold** word')
        expect(place(rendered.lastIndexOf('word'), rendered.length)).toBe('word')
    })
    test("a link's address and a callout's type are no words of the text", () => {
        const link = 'see [a](http://b.c/the/end) the end'
        const at = 'see a the end'
        expect(sourcePlace(link, at, spot(at, 'the end'))).toEqual({ from: link.length - 7, to: link.length })
        const callout = '> [!warning] Warning about x'
        expect(sourcePlace(callout, 'Warning about x', { from: 0, to: 7 })).toEqual({ from: 13, to: 20 })
    })
    test('words that are not in the source are no place, rather than part of one', () => {
        expect(sourcePlace('one two', 'one drawn two', { from: 0, to: 13 })).toBeNull()
    })
    test("a selection in a cell's editor is one of its text in the note, pipes and breaks as written there", () => {
        const s = EditorState.create({ doc: 'a | b\nc d' })
        const inNote = 'a \\| b<br>c d'
        const at = selectedInCell(s, { from: 4, to: 7 })
        expect(inNote.slice(at.from, at.to)).toBe('b<br>c')
    })
    test('an empty cell has a place between its pipes', () => {
        const doc = '| a | b |\n|---|---|\n| c |  |'
        const at = cellTextAt(state(doc), 0, 1, 1)!
        expect(at.from).toBe(at.to)
        const out = applyChange(doc, addCommentChange(doc, at, 'x | y', 'user'))
        expect(out).toBe('| a | b |\n|---|---|\n| c | %%x \\| y%% |')
    })
})

describe('comments over lines', () => {
    const add = (md: string, words: string) => applyChange(md, addCommentChange(md, spot(md, words), 'c', 'user'))
    const CODE = 'a\n\n```js\nlet x\n```\n\nb'

    test('a mark on its own line takes the whole line, and a caret on it shows it', () => {
        const md = add(CODE, '```js\nlet x\n```')
        const doc = Text.of(md.split('\n'))
        const comments = parseComments(md)
        const specs = commentDecorationSpecs(comments, [{ from: 0, to: 0 }], doc)
        expect(specs.map(s => [s.kind, 'lines' in s && !!s.lines])).toEqual([
            ['hide', true],
            ['anchor', false],
            ['glyph', false],
        ])
        for (const s of specs.filter(s => s.kind !== 'anchor')) {
            expect(doc.lineAt(s.from).from).toBe(s.from)
            expect(doc.lineAt(s.to).to).toBe(s.to)
        }
        const mark = md.indexOf('%%[%%')
        expect(commentRevealed(comments[0], [{ from: mark, to: mark }], doc)).toBe(true)
    })
    test('the wash is on words, not on list markers, quote signs or a whole code block', () => {
        const md = '- one\n- [ ] two\n> three\n```\ncode\n```\nfour'
        const doc = Text.of(md.split('\n'))
        expect(washedWords(doc, { from: 2, to: md.length }).map(w => md.slice(w.from, w.to))).toEqual([
            'one',
            'two',
            'three',
            'four',
        ])
    })
    test('a write leaves the words themselves alone', () => {
        const md = 'one\n\ntwo'
        const change = addCommentChange(md, { from: 0, to: md.length }, 'c', 'user')
        const edits = smallEdits(md, change)
        expect(edits.every(e => e.from === e.to)).toBe(true)
        const written = EditorState.create({ doc: md }).update({ changes: edits }).state.doc.toString()
        expect(written).toBe(applyChange(md, change))
    })
})
