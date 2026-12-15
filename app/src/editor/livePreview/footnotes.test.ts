import { describe, expect, test } from 'bun:test'
import { Text, type Range } from '@codemirror/state'
import type { Decoration } from '@codemirror/view'
import { collectFootnotes, plainNote, pushFootnoteDef, pushFootnoteRefs } from './footnotes'

type Mark = { from: number; to: number; cls: string; tip?: string }

function marks(deco: Range<Decoration>[]): Mark[] {
    return deco.map(r => {
        const spec = r.value.spec as {
            class?: string
            attributes?: Record<string, string>
        }
        return {
            from: r.from,
            to: r.to,
            cls: spec.class ?? '',
            tip: spec.attributes?.['data-tooltip'],
        }
    })
}

const never = () => false

describe('collectFootnotes', () => {
    test('reads each definition outside code, first one wins', () => {
        const doc = Text.of([
            'Text with a note.[^1]',
            '```',
            '[^2]: in code',
            '```',
            '[^1]: The first note.',
            '[^1]: A second one.',
            '[^long-label]:   spaced',
        ])
        const notes = collectFootnotes(doc, n => n >= 2 && n <= 4)
        expect([...notes]).toEqual([
            ['1', 'The first note.'],
            ['long-label', 'spaced'],
        ])
    })
})

describe('pushFootnoteRefs', () => {
    const notes = new Map([['1', 'The note.']])

    test('hides the brackets and marks the label with its note', () => {
        const deco: Range<Decoration>[] = []
        pushFootnoteRefs(deco, 'See this.[^1] More.', 100, notes, never)
        expect(marks(deco)).toEqual([
            { from: 109, to: 111, cls: 'cm-hidden-syntax', tip: undefined },
            { from: 111, to: 112, cls: 'cm-footnote-ref', tip: 'The note.' },
            { from: 112, to: 113, cls: 'cm-hidden-syntax', tip: undefined },
        ])
    })

    test('leaves the source when the caret touches it', () => {
        const deco: Range<Decoration>[] = []
        pushFootnoteRefs(deco, 'a[^1]', 0, notes, () => true)
        expect(deco).toHaveLength(0)
    })

    test('skips a reference inside inline code and a definition marker', () => {
        const deco: Range<Decoration>[] = []
        pushFootnoteRefs(deco, '`a[^1]` and [^1]: x', 0, notes, never)
        expect(deco).toHaveLength(0)
    })

    test('a reference with no definition still draws, with no tooltip', () => {
        const deco: Range<Decoration>[] = []
        pushFootnoteRefs(deco, 'a[^9]', 0, notes, never)
        expect(marks(deco)[1]).toEqual({ from: 3, to: 4, cls: 'cm-footnote-ref', tip: undefined })
    })
})

describe('pushFootnoteDef', () => {
    test('a definition line is muted, its markers hidden, its label kept', () => {
        const deco: Range<Decoration>[] = []
        expect(pushFootnoteDef(deco, '[^12]: The note.', 50, false)).toBe(true)
        expect(marks(deco)).toEqual([
            { from: 50, to: 50, cls: 'cm-footnote-def', tip: undefined },
            { from: 50, to: 52, cls: 'cm-hidden-syntax', tip: undefined },
            { from: 52, to: 54, cls: 'cm-footnote-label', tip: undefined },
            { from: 54, to: 57, cls: 'cm-hidden-syntax', tip: undefined },
        ])
    })

    test('on the caret line only the muted line class is added', () => {
        const deco: Range<Decoration>[] = []
        pushFootnoteDef(deco, '[^1]: x', 0, true)
        expect(marks(deco).map(m => m.cls)).toEqual(['cm-footnote-def'])
    })

    test('an ordinary line is not a definition', () => {
        const deco: Range<Decoration>[] = []
        expect(pushFootnoteDef(deco, 'a [^1]: x', 0, false)).toBe(false)
        expect(deco).toHaveLength(0)
    })
})

describe('plainNote', () => {
    test('links read as their text, marks and escapes go', () => {
        expect(
            plainNote(
                'Moeller (1989) \\[1971\\]. ["Perception"](https://e.com/p). *Lit*. **37** `x` [[Note|alias]]',
            ),
        ).toBe('Moeller (1989) [1971]. "Perception". Lit. 37 x alias')
    })

    test('a long note ends in an ellipsis', () => {
        const out = plainNote('word '.repeat(200))
        expect(out.length).toBeLessThanOrEqual(401)
        expect(out.endsWith('…')).toBe(true)
    })
})
