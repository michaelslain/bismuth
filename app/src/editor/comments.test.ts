import { describe, expect, test } from 'bun:test'
import { EditorState, EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { commentDecorationSpecs, commentRevealed, wordEndFrom } from './commentSpecs'
import {
    commentsField,
    noteComments,
    sameCards,
    shownComments,
    type CommentLayerSnapshot,
} from './comments'
import { keepComments, keptNew } from './commentMemory'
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
        const specs = commentDecorationSpecs(comments, [{ from: 0, to: 0 }], stateWith().doc)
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
        for (const s of commentDecorationSpecs(comments, [], stateWith().doc))
            expect(s.to).toBeLessThanOrEqual(codeStart)
    })

    test('caret inside an inline comment reveals it; at its edges it stays drawn', () => {
        const c = stateWith().field(commentsField)[0]
        expect(commentRevealed(c, [{ from: c.from + 3, to: c.from + 3 }], stateWith().doc)).toBe(true)
        expect(commentRevealed(c, [{ from: c.from, to: c.from }], stateWith().doc)).toBe(false)
        expect(commentRevealed(c, [{ from: c.to, to: c.to }], stateWith().doc)).toBe(false)
        const specs = commentDecorationSpecs([c], [{ from: c.from + 3, to: c.from + 3 }], stateWith().doc)
        expect(specs).toEqual([])
    })

    test('attached: caret in the words keeps it drawn; caret in the body reveals it', () => {
        const c = stateWith().field(commentsField)[1]
        const inWords = c.anchor!.from + 2
        expect(commentRevealed(c, [{ from: inWords, to: inWords }], stateWith().doc)).toBe(false)
        expect(commentRevealed(c, [{ from: c.body.from + 1, to: c.body.from + 1 }], stateWith().doc)).toBe(
            true,
        )
        expect(commentRevealed(c, [{ from: c.from + 1, to: c.from + 1 }], stateWith().doc)).toBe(true)
    })

    test('a selection made inside the raw text leaves it raw', () => {
        const c = stateWith().field(commentsField)[1]
        expect(commentRevealed(c, [{ from: c.body.from + 1, to: c.body.to - 1 }], stateWith().doc)).toBe(true)
    })

    test('a selection never brings the marks up, whatever it covers', () => {
        for (const c of stateWith().field(commentsField))
            for (const to of [c.from + 1, c.body.from + 2, c.to, DOC.length])
                expect(commentRevealed(c, [{ from: 0, to }], stateWith().doc)).toBe(false)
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

describe('a comment being written, as the note changes', () => {
    const mountLayer = () => () => {}
    /** The words marked as being commented on, once `edit` has changed `doc`. */
    const wordsAfter = (doc: string, words: string, edit: { from: number; to: number; insert: string }) => {
        const from = doc.indexOf(words)
        const path = `${doc}.md`
        keepComments(path, { fresh: keptNew(doc, { from, to: from + words.length }, 'why?') })
        const start = EditorState.create({ doc, extensions: noteComments({ mountLayer, path }) })
        const { state } = start.update({ changes: edit })
        for (const set of state.facet(EditorView.decorations)) {
            if (typeof set === 'function') continue
            const at = set.iter()
            for (; at.value; at.next())
                if (at.value.spec.attributes?.['data-comment-draft'] === '') return state.sliceDoc(at.from, at.to)
        }
        return null
    }
    test('stays on its words when the text around them is replaced', () => {
        const doc = 'induction is used here.\n\nLast line.'
        const now = `A new first line.\n\n${doc.replace('Last', 'The last')}`
        expect(wordsAfter(doc, 'induction', { from: 0, to: doc.length, insert: now })).toBe('induction')
        expect(wordsAfter(`x ${doc}`, 'induction', { from: 0, to: doc.length + 2, insert: now })).toBe('induction')
    })
    test('ends with a word when its own end is reworded', () =>
        expect(wordsAfter('the induction step holds', 'induction step', { from: 11, to: 24, insert: 've argument holds' })).toBe(
            'inductive',
        ))
    test('follows an edit of its words', () =>
        expect(wordsAfter('the inducton step', 'inducton', { from: 10, to: 10, insert: 'i' })).toBe('induction'))
    test('is on no words once they are gone', () =>
        expect(wordsAfter('the induction step', 'induction', { from: 4, to: 14, insert: '' })).toBeNull())
})

describe('sameCards', () => {
    const entries = [{ author: 'user' as const, text: 'why?' }]
    const comment = { n: 1, from: 4, to: 12, anchor: null, body: { from: 6, to: 10 }, entries, line: 1, marks: [] }
    const snap: CommentLayerSnapshot = {
        comments: [comment], keys: ['c1'], wide: true, left: 600, tops: [40], draftTop: null, open: 1,
        anchor: { top: 40, left: 90, height: 18 }, tick: 1,
    }
    test('a comment further on in the text is drawn the same', () =>
        expect(sameCards(snap, { ...snap, comments: [{ ...comment, from: 5, to: 13 }], tops: [40], anchor: { ...snap.anchor! } })).toBe(true))
    test.each<[string, Partial<CommentLayerSnapshot>]>([
        ['other words', { comments: [{ ...comment, entries: [...entries] }] }],
        ['another number', { comments: [{ ...comment, n: 2 }] }],
        ['another comment', { keys: ['c2'] }],
        ['another place', { tops: [58] }],
        ['another column', { left: 610 }],
        ['a narrow pane', { wide: false }],
        ['another open card', { open: 'new' }],
        ['a new comment', { draftTop: 0 }],
        ['opened once more', { tick: 2 }],
        ['a popover elsewhere', { anchor: { top: 58, left: 90, height: 18 } }],
        ['no popover', { anchor: null }],
    ])('%s is not', (_, change) => expect(sameCards(snap, { ...snap, ...change })).toBe(false))
})
