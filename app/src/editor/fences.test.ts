// app/src/editor/fences.test.ts
// A code fence that opens on a list marker's own line belongs to that item: the block runs to its
// closing fence, or to the first line left of the item's text.
import { describe, expect, test } from 'bun:test'
import { Text } from '@codemirror/state'
import { computeBlockRegions } from './blockRegions'
import { scanDrawBlocks } from '../../../core/src/drawing/drawBlocks'
import { chatTurnPreview } from '../chat/chatTurnPreview'
import { scanCallouts } from './callout'
import { scanHtmlBlocks } from './htmlPreview'
import { findHeadingLineIndex, parseHeadings } from './wikilink'
import { fenceAt, outdented, scanFences } from './fences'

const doc = (...lines: string[]) => Text.of(lines)
const spans = (t: Text) => scanFences(t).map(f => [f.open, f.close, f.last, f.marks])

describe('a fence behind list markers', () => {
    test('opens on the item line and closes under its text', () => {
        const t = doc('1. ```js', '   [[a]]', '   ```', '2. [[b]]')
        expect(spans(t)).toEqual([[1, 3, 3, '1. ']])
        expect(fenceAt(t, 4)).toBeUndefined()
    })

    test('nothing closes it: the item ends it, not the note', () => {
        const t = doc('- ```js', '  a', '', '- [[b]]', '- c')
        expect(spans(t)).toEqual([[1, 6, 2, '- ']])
    })

    test('a line left of the item text ends it, and can open a fence of its own', () => {
        expect(spans(doc('- ```js', '```', 'a'))).toEqual([
            [1, 4, 1, '- '],
            [2, 4, 3, ''],
        ])
    })

    test('empty lines inside the code belong to it', () => {
        expect(spans(doc('- ```', '  a', '', '  b', '  ```'))).toEqual([[1, 5, 5, '- ']])
    })

    test('two markers on one line', () => {
        expect(spans(doc('- 1. ~~~', '     a', '     ~~~', '- b'))).toEqual([[1, 3, 3, '- 1. ']])
    })

    test('a fence on its own line runs to its closer at any indent', () => {
        expect(spans(doc('- a', '  ```', 'b', '```'))).toEqual([[2, 4, 4, '']])
    })

    test('inline code after a marker opens nothing', () => {
        expect(spans(doc('- ```a``` b', '- c'))).toEqual([])
    })
})

describe('the code block of such a fence', () => {
    test('its copied text loses the item indent and keeps the code indent', () => {
        const regions = computeBlockRegions(doc('1. ```js', '   if (a) {', '       b()', '', '   }', '   ```'))
        expect(regions.codeBlockByLine.get(1)?.body).toBe('if (a) {\n    b()\n\n}')
        expect(regions.codeBlockByLine.get(1)?.marks).toBe('1. ')
    })

    test('a query or a drawing behind a marker is code, as no widget draws it there', () => {
        for (const lang of ['query', 'graph', 'mermaid', 'draw']) {
            const regions = computeBlockRegions(doc('- ```' + lang, '  a', '  ```'))
            expect(regions.codeBlockByLine.get(2)?.lang).toBe(lang)
        }
    })
})

test('what follows such code is read as the note', () => {
    const code = ['- ```html', '  <div>x</div>', '  # no', '  ```', '']
    expect(parseHeadings([...code, '# Yes'].join('\n')).map(h => h.text)).toEqual(['Yes'])
    expect(findHeadingLineIndex([...code, '# Yes'], 'yes')).toBe(5)
    expect(scanCallouts([...code, '> [!note] hi']).map(c => c.fromLine)).toEqual([5])
    expect(scanHtmlBlocks(doc(...code, '<div>y</div>')).map(b => b.fromLine)).toEqual([6])
    expect(chatTurnPreview([...code, 'then'].join('\n'))).toBe('then')
    expect(scanDrawBlocks([...code, '```draw', '```'].join('\n')).map(b => b.fromLine)).toEqual([6])
    expect(scanDrawBlocks(['- ```draw', '- b', '```draw', '```'].join('\n')).map(b => b.fromLine)).toEqual([3])
})

test('a fence right under an HTML block ends it', () => {
    const t = doc('<p>Run:</p>', '~~~', 'foo', '', 'bar', '~~~', '', '<div>y</div>')
    expect(scanHtmlBlocks(t).map(b => [b.fromLine, b.toLine])).toEqual([[1, 1], [8, 8]])
})

test('outdented takes off no more than the column, tabs by their width', () => {
    expect(outdented('      a', 3)).toBe('   a')
    expect(outdented(' a', 3)).toBe('a')
    expect(outdented('\ta', 4)).toBe('a')
})
