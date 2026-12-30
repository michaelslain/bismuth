import { describe, expect, test } from 'bun:test'
import { advance, aiLinesOf, aiSpansOf, clearLines, matchInOrder, parseLedger, type AiSource, type Ledger } from '../src/aiLines/spans'

const AI: AiSource = { by: 'ai', at: '2026-12-28T10:00:00.000Z' }
const RUN: AiSource = { by: 'daemon', name: 'tidy', at: '2026-12-28T11:00:00.000Z' }
const lines = (l: Ledger | null, text: string) => aiLinesOf(l, text).map(a => a.line)

describe('matchInOrder', () => {
    const longest = (a: string, b: string) => {
        const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
        for (let i = 1; i <= a.length; i++)
            for (let j = 1; j <= b.length; j++) t[i]![j] = a[i - 1] === b[j - 1] ? t[i - 1]![j - 1]! + 1 : Math.max(t[i - 1]![j]!, t[i]![j - 1]!)
        return t[a.length]![b.length]!
    }
    test('pairs are equal, in order and as many as can be, for many small texts', () => {
        let seed = 7
        const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
        for (let run = 0; run < 2000; run++) {
            const [a, b] = [0, 0].map(() => Array.from({ length: next(12) }, () => 'abc'[next(3)]).join('')) as [string, string]
            const pairs = matchInOrder([...a], [...b])
            expect(pairs.length).toBe(longest(a, b))
            pairs.forEach(([i, j], n) => {
                expect(a[i]).toBe(b[j]!)
                if (n > 0) expect(i > pairs[n - 1]![0] && j > pairs[n - 1]![1]).toBe(true)
            })
        }
    })
    test('two long unlike texts are matched in order too, and soon', () => {
        const a = Array.from({ length: 6000 }, (_, i) => `a${i % 3000}`)
        const b = Array.from({ length: 6000 }, (_, i) => (i % 5 ? `b${i}` : `a${i % 3000}`))
        const pairs = matchInOrder(a, b)
        expect(pairs.length).toBeGreaterThan(300)
        for (const [i, j] of pairs) expect(a[i]).toBe(b[j]!)
    })
})

describe('advance', () => {
    test('what the ai adds is its own, the rest stays the person s', () => {
        const l = advance(null, 'mine\nmine too\n', 'mine\nfrom the ai\nmine too\n', AI)
        expect(lines(l, 'mine\nfrom the ai\nmine too\n')).toEqual([2])
    })
    test('a new note the ai writes is all its own', () => {
        expect(lines(advance(null, '', '# a\n\nb c\n', AI), '# a\n\nb c\n')).toEqual([1, 3])
    })
    test('a word the ai fixes in the person s line leaves the line theirs', () => {
        const [a, b] = ['I recieve three letters a week\n', 'I receive three letters a week\n']
        expect(lines(advance(null, a, b, AI), b)).toEqual([])
    })
    test('a word the person fixes in the ai s line leaves the line its', () => {
        const [a, b] = ['The room opens on January 12\n', 'The room opens on January 14\n']
        const l = advance(advance(null, '', a, AI), a, b, null)
        expect(lines(l, b)).toEqual([1])
        expect(aiSpansOf(l, b)).toEqual([{ from: 0, to: 26, source: AI }])
    })
    test('a line the person rewrites is theirs', () => {
        const [a, b] = ['The room opens on January 12\n', 'No idea when we can have it, ask Tom\n']
        const l = advance(advance(null, '', a, AI), a, b, null)
        expect(lines(l, b)).toEqual([])
        // an undo brings it back as it was
        expect(aiSpansOf(advance(l, b, a, null), a)).toEqual([{ from: 0, to: 28, source: AI }])
    })
    test('a line cut in one save and pasted in a later one stays the ai s, and a cleared one does not', () => {
        const [whole, cut, pasted] = ['mine\nits own line\nmine too\n', 'mine\nmine too\n', 'mine\nmine too\nits own line\n']
        const l = advance(null, cut, whole, AI)
        const without = advance(l, whole, cut, null)
        expect([lines(without, cut), lines(without, pasted)]).toEqual([[], [3]])
        const back = advance(without, cut, pasted, null)
        expect([lines(back, pasted), back?.gone]).toEqual([[3], undefined])
        expect(clearLines(back, pasted, [3])).toBeNull()
        // one line of two cleared, then cut and pasted
        const two = advance(null, '', 'its first\nits second\n', AI)
        const one = advance(clearLines(two, 'its first\nits second\n', [1]), 'its first\nits second\n', '\n', null)
        expect(lines(one, 'its second\nits first\n')).toEqual([1])
    })
    test('small ai edits leave a line the person s', () => {
        const pairs: [string, string][] = [
            ['- [ ] Buy milk', '- [x] Buy milk [done 2026-12-29]'],
            ['- [ ] call Ana', '- [ ] call Ana [due 2027-01-04] [high]'],
            ['Read Kant', 'Read [[Immanuel Kant|Kant]]'],
            ['see the site', 'see [the site](https://example.com/a/long/address)'],
            ['a line of mine', '    - a line of mine'],
        ]
        for (const [a, b] of pairs) expect([b, lines(advance(null, a, b, AI), b)]).toEqual([b, []])
        // two lines swapped and made a list
        const [a, b] = ['one of mine here\nanother one of mine', '- another one of mine\n- one of mine here']
        expect(lines(advance(null, a, b, AI), b)).toEqual([])
    })
    test('small edits of the person leave a line the ai s, and new words in its markup take it', () => {
        const by = (a: string, b: string) => lines(advance(advance(null, '', a, AI), a, b, null), b)
        expect(by('- [ ] book the room', '- [x] book the room [done 2026-12-29]')).toEqual([1])
        expect(by('its line in full', '> - its line in full')).toEqual([1])
        expect(by('- [ ] buy milk', '- [ ] egg')).toEqual([])
        expect(by('- [[Plan]]', '- [[Trip]]')).toEqual([])
    })
    test('a heading of the person s that reads as one of the ai s did is theirs, and a line taken out long ago is nobody s', () => {
        const l = advance(null, 'mine', '## Tasks\nits own line here\nmine', AI)!
        const cut = advance(l, '## Tasks\nits own line here\nmine', 'mine', null)!
        expect(lines(cut, '## Tasks\nmine\nits own line here')).toEqual([3])
        const old = { ...cut, gone: cut.gone!.map(([print, own]): [string, typeof own, number] => [print, own, Date.now() - 2 * 3_600_000]) }
        expect(lines(old, 'mine\nits own line here')).toEqual([])
    })
    test('a large note changed on every line is carried soon', () => {
        const text = Array.from({ length: 10_000 }, (_, i) => `the line ${i} of a note with a few words in it`)
        const l = advance(null, text.join('\n'), [...text, 'its line at the end'].join('\n'), AI)
        const start = performance.now()
        const all = [...text, 'its line at the end']
        const bullets = all.map(t => `- ${t}`).join('\n')
        expect(lines(advance(l, all.join('\n'), bullets, null), bullets)).toEqual([10_001])
        const reworded = all.map(t => t.replace('a few', 'many more')).join('\n')
        expect(lines(advance(l, all.join('\n'), reworded, null), reworded)).toEqual([10_001])
        expect(performance.now() - start).toBeLessThan(5_000)
    })
    test('a ledger with spans that overlap is none', () => {
        const l = advance(null, '', 'its line here', AI)!
        expect(parseLedger(JSON.stringify({ ...l, spans: { 0: [[0, 9, 0], [0, 9, 0]] } }))).toBeNull()
    })
    test('the lines taken out are kept to a number, the newest ones', () => {
        const text = Array.from({ length: 300 }, (_, i) => `the line of the ai ${i}`).join('\n')
        const l = advance(advance(null, '', text, AI), text, 'mine', null)
        expect(l?.gone).toHaveLength(200)
        expect(lines(l, 'the line of the ai 299\nthe line of the ai 0')).toEqual([1])
        expect(parseLedger(JSON.stringify(l))).toEqual(l!)
        expect(parseLedger(JSON.stringify({ ...l, gone: [['x', [[0, 1, 9]], 1]] }))).toBeNull()
    })
    test('an edit nobody told of makes the line the person s, never another one the ai s', () => {
        const l = advance(null, 'mine\n', 'mine\nits line here\nits other line\n', AI)
        expect(lines(l, 'new of mine\nmine\nits line hers\nits other line\n')).toEqual([4])
    })
    test('a line that is moved keeps who wrote it, whoever moves it', () => {
        const a = 'my own words\nits words\nend\n'
        const l = advance(null, 'my own words\nend\n', a, AI)
        const b = 'end\nits words\nmy own words\n'
        expect(lines(l, b)).toEqual([2])
        expect(lines(advance(l, a, b, RUN), b)).toEqual([2])
    })
    test('of two equal lines the right one is the ai s', () => {
        const a = '- [ ] call\n\nx\n'
        const b = '- [ ] call\n\nx\n- [ ] call\n'
        expect(lines(advance(null, a, b, AI), b)).toEqual([4])
    })
    test('the same write told twice is told once, and a run names itself', () => {
        const [a, b] = ['x\n', 'x\nby a command\n']
        const once = advance(null, a, b, AI)
        const twice = advance(once, a, b, RUN)
        expect(aiLinesOf(twice, b)).toEqual([{ line: 2, source: RUN }])
        expect(advance(twice, a, b, AI)).toEqual(twice)
    })
    test('a write told late is found in the text of now', () => {
        const now = 'typed since\nx\nfrom the run\n'
        expect(lines(advance(null, 'x\n', 'x\nfrom the run\n', RUN, now), now)).toEqual([3])
    })
    test('windows line ends', () => {
        const [a, b] = ['x\r\n', 'x\r\nof the ai\r\n']
        const l = advance(null, a, b, AI)
        expect(lines(l, b)).toEqual([2])
        expect(aiSpansOf(l, b)).toEqual([{ from: 3, to: 12, source: AI }])
    })
    test('no words of the note are kept', () => {
        expect(JSON.stringify(advance(null, 'secret\n', 'secret\nplan\n', AI))).not.toMatch(/secret|plan/)
    })
})

test('parseLedger takes only a ledger', () => {
    const l = advance(null, '', 'a\n', RUN)
    expect(parseLedger(JSON.stringify(l))).toEqual(l)
    for (const bad of ['', '{}', 'null', '{"v":1,"lines":[],"spans":{"0":[[0,1,3]]},"sources":[]}']) expect(parseLedger(bad)).toBeNull()
})
