import { describe, expect, test } from 'bun:test'
import { spaced } from './dictationSpot'

describe('spaced', () => {
    const cases: [before: string, after: string, out: string][] = [
        ['', '', 'Hi.'],
        ['.', '', ' Hi.'],
        ['a', 'b', ' Hi. '],
        [' ', ' ', 'Hi.'],
        ['\n', '\n', 'Hi.'],
        ['(', ')', 'Hi.'],
        ['a', '.', ' Hi.'],
        ['é', 'ß', ' Hi. '],
        ['*', '[', ' Hi. '],
    ]
    for (const [before, after, out] of cases)
        test(JSON.stringify([before, after]), () => expect(spaced('Hi.', before, after)).toBe(out))
})
