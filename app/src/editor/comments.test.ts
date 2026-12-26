import { describe, expect, test } from 'bun:test'
import { EditorState, EditorSelection } from '@codemirror/state'
import {
    commentDecorationSpecs,
    commentRevealed,
    commentsField,
    wordEndFrom,
    noteComments,
    shownComments,
} from './comments'
import { showPart } from './showPart'

const DOC = [
    'An inline one %%check this%% here.',
    'Attached to ==these words==%%why this order? [ai] lemma 2 first%% ok.',
    '```bash',
    'echo %%not a comment%%',
    '```',
    'Math $a %%b%% c$ and `code %%x%%`.',
].join('\n')

const at = (s: string, from = 0) => DOC.indexOf(s, from)

function stateWith(selection?: EditorSelection) {
    return EditorState.create({ doc: DOC, selection, extensions: noteComments() })
}

describe('commentsField', () => {
    test('parses only the two prose comments, not code or math', () => {
        const comments = stateWith().field(commentsField)
        expect(comments.map(c => c.n)).toEqual([1, 2])
        expect(comments[1].anchor?.text).toBe('these words')
        expect(comments[1].entries.map(e => e.author)).toEqual(['user', 'ai'])
    })

    test('re-parses on a document change', () => {
        const s = stateWith()
        const tr = s.update({ changes: { from: 0, insert: '%%new%% ' } })
        expect(tr.state.field(commentsField).length).toBe(3)
    })
})

describe('commentDecorationSpecs', () => {
    test('caret elsewhere: inline is one glyph; attached hides ==, underlines words, glyph after', () => {
        const comments = stateWith().field(commentsField)
        const specs = commentDecorationSpecs(comments, [{ from: 0, to: 0 }])
        const inlineFrom = at('%%check')
        const inlineTo = at(' here.')
        const anchorOpen = at('==these')
        const wordsFrom = anchorOpen + 2
        const wordsTo = at('== %%why'.slice(0, 2), wordsFrom)
        const tailTo = at(' ok.')
        expect(specs).toEqual([
            { kind: 'glyph', from: inlineFrom, to: inlineTo, n: 1 },
            { kind: 'hide', from: anchorOpen, to: wordsFrom },
            { kind: 'anchor', from: wordsFrom, to: wordsTo, n: 2 },
            { kind: 'glyph', from: wordsTo, to: tailTo, n: 2 },
        ])
    })

    test('nothing is drawn inside code or math', () => {
        const comments = stateWith().field(commentsField)
        const codeStart = at('```bash')
        for (const s of commentDecorationSpecs(comments, []))
            expect(s.to).toBeLessThanOrEqual(codeStart)
    })

    test('caret inside an inline comment reveals it; at its edges it stays drawn', () => {
        const c = stateWith().field(commentsField)[0]
        expect(commentRevealed(c, [{ from: c.from + 3, to: c.from + 3 }])).toBe(true)
        expect(commentRevealed(c, [{ from: c.from, to: c.from }])).toBe(false)
        expect(commentRevealed(c, [{ from: c.to, to: c.to }])).toBe(false)
        const specs = commentDecorationSpecs([c], [{ from: c.from + 3, to: c.from + 3 }])
        expect(specs).toEqual([])
    })

    test('attached: caret in the words keeps it drawn; caret in the body reveals it', () => {
        const c = stateWith().field(commentsField)[1]
        const inWords = c.anchor!.from + 2
        expect(commentRevealed(c, [{ from: inWords, to: inWords }])).toBe(false)
        expect(commentRevealed(c, [{ from: c.body.from + 1, to: c.body.from + 1 }])).toBe(
            true,
        )
        expect(commentRevealed(c, [{ from: c.from + 1, to: c.from + 1 }])).toBe(true)
    })

    test('a selection spanning a comment reveals it', () => {
        const c = stateWith().field(commentsField)[0]
        expect(commentRevealed(c, [{ from: 0, to: DOC.length }])).toBe(true)
    })
})

describe('wordEndFrom', () => {
    const doc = 'Associativity holds, ok'
    test('mid-word goes to the word end', () => expect(wordEndFrom(doc, 5)).toBe(13))
    test('word start goes to the word end', () => expect(wordEndFrom(doc, 0)).toBe(13))
    test('word end and whitespace stay put', () => {
        expect(wordEndFrom(doc, 13)).toBe(13)
        expect(wordEndFrom(doc, 14)).toBe(14 + 5)
        expect(wordEndFrom('a  b', 2)).toBe(2)
        expect(wordEndFrom(doc, 19)).toBe(19)
    })
    test('unicode letters count as word characters', () =>
        expect(wordEndFrom('naïve café', 1)).toBe(5))
    test('a combining accent stays in its word', () =>
        expect(wordEndFrom('cafe\u0301 au lait', 1)).toBe(5))
    test('an astral letter stays in its word, stepped by code point', () =>
        expect(wordEndFrom('ab\u{1D49C}cd ef', 0)).toBe(6))
})

describe('comments in a note that shows one part', () => {
    const NOTE = '# A\nbefore %%one%%\n\n# B\nin ==here==%%two%%\n\n# C\nafter %%three%%'

    test('only those in the part have a card, under their number in the note', () => {
        const state = EditorState.create({ doc: NOTE, extensions: [noteComments(), showPart('B')] })
        expect(state.field(commentsField)).toHaveLength(3)
        expect(shownComments(state).map(c => c.n)).toEqual([2])
    })

    test('a note that shows whole has them all', () => {
        const state = EditorState.create({ doc: NOTE, extensions: noteComments() })
        expect(shownComments(state).map(c => c.n)).toEqual([1, 2, 3])
    })
})
