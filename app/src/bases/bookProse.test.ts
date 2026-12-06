import { describe, expect, test } from 'bun:test'
import { findInBook, plainText, proseBlocks, toggleMarkIn, type ProseBlock, type ProseRun } from './bookProse'

const SOURCE = [
    '**On** ***The Jewish Question*** **(1844)**',
    '',
    '### I',
    '',
    '![A pond](epub:OEBPS/images/pond.png)',
    '',
    'A ==a mark== here, a star \\*, an amp &amp; and $x^2$ inline.',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '- first item',
    '- second item',
    '',
    '> a quoted line',
    '> and another',
    '',
    '---',
    '',
    '| a | b |',
    '| - | - |',
    '| 1 | 2 |',
].join('\n')

const runsOf = (blocks: ProseBlock[]): ProseRun[] =>
    blocks.flatMap(b => (b.kind === 'para' || b.kind === 'heading' ? b.runs : []))

describe('proseBlocks', () => {
    const blocks = proseBlocks(SOURCE)

    test('every plain run is its source slice', () => {
        for (const r of runsOf(blocks)) {
            if (!r.atomic) expect(SOURCE.slice(r.from, r.to)).toBe(r.text)
            expect(r.to).toBeGreaterThan(r.from)
        }
    })

    test('block kinds', () => {
        expect(blocks.map(b => b.kind)).toEqual([
            'para',
            'heading',
            'figure',
            'para',
            'math',
            'para',
            'para',
            'para',
            'rule',
            'para',
        ])
        const heading = blocks[1]
        expect(heading.kind === 'heading' && heading.level).toBe(3)
        expect(heading.kind === 'heading' && heading.runs.map(r => r.text)).toEqual(['I'])
        const fig = blocks[2]
        expect(fig.kind === 'figure' && [fig.alt, fig.target]).toEqual(['A pond', 'epub:OEBPS/images/pond.png'])
        const math = blocks[4]
        expect(math.kind === 'math' && math.tex).toBe('E = mc^2')
    })

    test('emphasis flags', () => {
        const first = blocks[0]
        if (first.kind !== 'para') throw new Error('para')
        const by = (t: string) => first.runs.find(r => r.text === t)
        expect(by('On')?.strong).toBe(true)
        expect(by('The Jewish Question')?.strong && by('The Jewish Question')?.em).toBe(true)
        expect(by('(1844)')?.strong).toBe(true)
    })

    test('marks, escapes, entities and inline math', () => {
        const para = blocks[3]
        if (para.kind !== 'para') throw new Error('para')
        const marked = para.runs.filter(r => r.mark)
        expect(marked.map(r => r.text).join('')).toBe('a mark')
        expect(para.runs.some(r => r.text.includes('=='))).toBe(false)
        const star = para.runs.find(r => r.atomic && r.text === '*')
        expect(SOURCE.slice(star!.from, star!.to)).toBe('\\*')
        const amp = para.runs.find(r => r.atomic && r.text === '&')
        expect(SOURCE.slice(amp!.from, amp!.to)).toBe('&amp;')
        const math = para.runs.find(r => r.math)
        expect(math).toMatchObject({ text: 'x^2', atomic: true })
        expect(SOURCE.slice(math!.from, math!.to)).toBe('$x^2$')
    })

    test('lists, quotes, tables, indent', () => {
        const [a, b, quote, table] = [blocks[5], blocks[6], blocks[7], blocks[9]]
        expect(a.kind === 'para' && a.item).toBe('-')
        expect(b.kind === 'para' && b.item).toBe('-')
        expect(quote.kind === 'para' && quote.quote).toBe(true)
        expect(table.kind === 'para' && table.runs[0].text).toContain('| 1 | 2 |')
        const p = blocks[3]
        expect(p.kind === 'para' && p.indent).toBe(false) // after a figure
        const two = proseBlocks('one\n\ntwo\n\n# h\n\nthree')
        expect(two.map(b => b.kind === 'para' && b.indent)).toEqual([false, true, false, false])
    })
})

describe('toggleMarkIn', () => {
    test('wraps a range', () => expect(toggleMarkIn('a deliberately b', 2, 14)).toBe('a ==deliberately== b'))
    test('unwraps a range inside a mark', () => {
        const t = 'a ==deliberately== b'
        expect(toggleMarkIn(t, 6, 10)).toBe('a deliberately b')
        expect(toggleMarkIn(t, 2, 18)).toBe('a deliberately b')
    })
    test('wraps each paragraph part', () => {
        expect(toggleMarkIn('one two\n\nthree four', 4, 15)).toBe('one ==two==\n\n==three== four')
    })
    test('empty range unchanged', () => expect(toggleMarkIn('abc', 1, 1)).toBe('abc'))
})

describe('findInBook', () => {
    test('finds across emphasis', () => {
        const src = 'The *Christian* state is old.'
        const hits = findInBook(['no', src], 'christian state')
        expect(hits).toHaveLength(1)
        expect(hits[0].leaf).toBe(1)
        expect(src.slice(hits[0].from, hits[0].to)).toBe('Christian* state')
        expect(hits[0].from).toBeLessThanOrEqual(src.indexOf('Christian'))
        expect(hits[0].to).toBe(src.indexOf('state') + 5)
    })
    test('plainText maps back', () => {
        const blocks = proseBlocks('a *b*')
        const { text, at } = plainText(blocks)
        expect(text).toBe('a b')
        expect(at[2]).toBe(3)
    })
})
