import { expect, test } from 'bun:test'
import { ChangeSet, Text } from '@codemirror/state'
import { broughtBack, keepGone, linesOfAi, spansAfter, spansOutside, underlined } from './aiLineMarks'

const doc = (text: string) => Text.of(text.split('\n'))
const whole = (text: string, words: string) => ({ from: text.indexOf(words), to: text.indexOf(words) + words.length })

test('a line is the ai\'s with more than half of its letters', () => {
    const text = 'mine\n\nab  cd\nabcde'
    expect(linesOfAi(doc(text), [{ from: 6, to: 11 }], 0)).toEqual({ lines: [3], isWhole: false })
    expect(linesOfAi(doc(text), [{ from: 6, to: 8 }], 0).lines).toEqual([])
    expect(linesOfAi(doc(text), [{ from: 6, to: 18 }], 0).lines).toEqual([3, 4])
})

test('a note is the ai\'s whole when no line below its frontmatter says anything else', () => {
    const text = '---\na: 1\n---\nall of it\n\n'
    expect(linesOfAi(doc(text), [whole(text, 'all of it')], 3)).toEqual({ lines: [4], isWhole: true })
    expect(linesOfAi(doc(text), [], 3)).toEqual({ lines: [], isWhole: false })
})

test('what is typed in a line of the ai\'s is the person\'s, and half of it takes the line', () => {
    const typed = (insert: string) => {
        const changes = ChangeSet.of({ from: 4, insert }, 8)
        return linesOfAi(changes.apply(doc('from ai.')), spansAfter([{ from: 0, to: 8 }], changes), 0).lines
    }
    expect(spansAfter([{ from: 0, to: 8 }], ChangeSet.of({ from: 4, insert: 'xy' }, 8))).toEqual([{ from: 0, to: 4 }, { from: 6, to: 10 }])
    expect(typed('fives..')).toEqual([1])
    expect(typed('seven77')).toEqual([])
    expect(spansAfter([{ from: 0, to: 8 }], ChangeSet.of({ from: 0, to: 8, insert: 'new' }, 8))).toEqual([])
})

test('clearing takes whole lines out, and no other', () => {
    expect(spansOutside(doc('one\ntwo\nsix'), [{ from: 0, to: 11 }], [2, 9])).toEqual([{ from: 0, to: 4 }, { from: 7, to: 11 }])
})

test('the underline starts at the words', () => {
    const of = (text: string) => text.slice(underlined(text).from, underlined(text).to)
    expect(['- [ ] call Ana  ', '> 2. two', '## Head', 'plain', '- '].map(of)).toEqual(['call Ana', 'two', 'Head', 'plain', ''])
})

test('a line cut and pasted, or undone back, is the ai\'s again; one the person types like it is not', () => {
    const text = 'mine\nits own line here\n## Tasks'
    const spans = [{ from: 5, to: 31 }]
    const gone = new Map()
    const cut = ChangeSet.of({ from: 4, to: 31 }, 31)
    keepGone(gone, doc(text), spans, cut)
    const mine = cut.apply(doc(text))
    const paste = ChangeSet.of({ from: 4, insert: '\nits own line here\n## Tasks' }, 4)
    const pasted = paste.apply(mine)
    expect(broughtBack(gone, pasted, paste, true)).toEqual([{ from: 5, to: 22 }, { from: 23, to: 31 }])
    // a heading says too little to be known by, but for an undo
    expect(broughtBack(gone, pasted, paste, false)).toEqual([{ from: 5, to: 22 }])
    const last = ChangeSet.of({ from: 21, insert: 'e' }, 21)
    expect(broughtBack(gone, last.apply(doc('mine\nits own line her')), last, false)).toEqual([])
})

test('taking out all of a long note of ai\'s keeps the hand free', () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `the line ${i} of a note that ai wrote`)
    const text = lines.join('\n')
    let at = 0
    const spans = lines.map(l => ({ from: at, to: (at += l.length + 1) - 1 }))
    const start = performance.now()
    keepGone(new Map(), doc(text), spans, ChangeSet.of({ from: 0, to: text.length }, text.length))
    expect(linesOfAi(doc(text), spans, 0).isWhole).toBe(true)
    expect(performance.now() - start).toBeLessThan(1000)
})
