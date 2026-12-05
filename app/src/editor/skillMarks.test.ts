import { describe, expect, test } from 'bun:test'
import { skillRanges } from './skillMarks'

describe('skillRanges', () => {
    const names = new Set(['bust', 'code-review'])

    test('a known command at the start or after a space', () => {
        const text = '/bust fix this, then /code-review it'
        expect(
            skillRanges(text, names).map(([a, b]) => text.slice(a, b)),
        ).toEqual(['/bust', '/code-review'])
    })

    test('unknown commands, paths and mid-word slashes stay plain', () => {
        expect(skillRanges('/nope a/bust /Users/me/x', names)).toEqual([])
    })

    test('no names marks nothing', () => {
        expect(skillRanges('/bust', new Set())).toEqual([])
    })
})
