import { describe, expect, test } from 'bun:test'
import { Text } from '@codemirror/state'
import { longRunRanges } from './longRunMarks'

const marked = (lines: string[]) => {
    const doc = Text.of(lines)
    return longRunRanges(doc).map(r => doc.sliceString(r.from, r.to))
}

describe('longRunRanges', () => {
    test('ordinary words are kept whole', () => {
        expect(marked(['read **twenty** [[Pool]] pages', '', 'home'])).toEqual(
            [],
        )
    })
    test('a run too long for a column is marked, on any line', () => {
        expect(
            marked([
                'see [it](https://example.com/park) now',
                'x https://example.com/a/b/c',
            ]),
        ).toEqual(['[it](https://example.com/park)', 'https://example.com/a/b/c'])
    })
    test('a code path may break, a plain code word may not', () => {
        expect(marked(['run `core/src/a.ts` or `park`'])).toEqual([
            '`core/src/a.ts`',
        ])
    })
    test('a long code path is one range, not two overlapping ones', () => {
        expect(marked(['x `app/src/editor/livePreview.ts`, y'])).toEqual([
            '`app/src/editor/livePreview.ts`,',
        ])
    })
})
