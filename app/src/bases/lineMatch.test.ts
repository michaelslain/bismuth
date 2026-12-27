import { describe, expect, test } from 'bun:test'
import { matchLines } from './lineMatch'

const match = (a: string, b: string) => matchLines([...a], [...b])

describe('matchLines', () => {
    test('a line added, changed or removed leaves every other one matched', () => {
        expect(match('abc', 'xabc')).toEqual([1, 2, 3])
        expect(match('abc', 'axc')).toEqual([0, undefined, 2])
        expect(match('abc', 'ac')).toEqual([0, undefined, 1])
        expect(match('', 'abc')).toEqual([])
    })
    test('a line that reads the same as another is told by the lines beside it', () => {
        expect(match('ant', 'n.ant')).toEqual([2, 3, 4])
        expect(match('tna', 'tna.n')).toEqual([0, 1, 2])
        expect(match('a-b-', 'a-xb-')).toEqual([0, 1, 3, 4])
    })
    test('a line that could be either of two is matched to neither', () => {
        expect(match('--', '-')).toEqual([undefined, undefined])
        expect(match('-', '--')).toEqual([undefined])
        expect(match('BAB', 'AA')).toEqual([undefined, undefined, undefined])
        expect(match('h-x-', 'h-')).toEqual([0, undefined, undefined, undefined])
    })
    test('a line is matched only where every best match of the two texts has it', () => {
        // Every way to pair the lines in order, scored as the module says it scores them.
        const all = (a: string, b: string): { score: number; to: (number | undefined)[] }[] => {
            const out: { score: number; to: (number | undefined)[] }[] = []
            const walk = (i: number, j: number, to: (number | undefined)[], score: number, beside: boolean) => {
                if (i === a.length) {
                    out.push({ score: score + (beside && j === b.length ? 1 : 0), to })
                    return
                }
                walk(i + 1, j, [...to, undefined], score, false)
                for (let k = j; k < b.length; k++)
                    if (a[i] === b[k])
                        walk(i + 1, k + 1, [...to, k], score + (a[i] === ' ' ? 2 : 4) + (beside && k === j ? 1 : 0), true)
            }
            walk(0, 0, [], 0, true)
            return out
        }
        const words = (n: number): string[] => (n === 0 ? [''] : words(n - 1).flatMap(w => ['A', 'B', ' '].map(c => w + c)))
        for (const a of [...words(3), ...words(4)])
            for (const b of words(3)) {
                // A line that stands once in both is held on to first, which this list does not model.
                if ([...a].some(c => c !== ' ' && a.split(c).length === 2 && b.split(c).length === 2)) continue
                const ways = all(a, b)
                const top = Math.max(...ways.map(w => w.score))
                const best = ways.filter(w => w.score === top)
                const sure = [...a].map((_, i) => (best.every(w => w.to[i] === best[0].to[i]) ? best[0].to[i] : undefined))
                expect([a, b, match(a, b)]).toEqual([a, b, sure])
            }
    })
    test('two long texts with nothing in common to hold on to are left unmatched', () => {
        const many = Array.from({ length: 2000 }, () => 'same')
        expect(matchLines(many, [...many, 'x']).every(i => i === undefined)).toBe(true)
    })
})
