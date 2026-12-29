// app/src/editor/fences.test.ts
// A code fence in a list item, on its marker's line or under its text, belongs to that item: the block
// runs to its closing fence, or to the first line left of the item's text.
import { describe, expect, test } from 'bun:test'
import { Text } from '@codemirror/state'
import { codeFenceMask } from '../../../core/src/codeFences'
import { fencesOf } from '../../../core/src/noteFences'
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

    test('inline code after a marker opens nothing', () => {
        expect(spans(doc('- ```a``` b', '- c'))).toEqual([])
    })
})

describe('a fence under the text of an item', () => {
    test('closes there', () => {
        expect(spans(doc('- a', '  ```', '  b', '  ```', 'c'))).toEqual([[2, 4, 4, '']])
    })

    test('nothing closes it: the item ends it, not the note', () => {
        const t = doc('- a', '', '  ```js', '  x', '', '# b', '- [ ] c')
        expect(spans(t)).toEqual([[3, 8, 4, '']])
        expect([...computeBlockRegions(t).codeBlockByLine.keys()]).toEqual([3, 4])
        expect(fenceAt(t, 6)).toBeUndefined()
    })

    test('a closer left of the item text opens a block of its own', () => {
        expect(spans(doc('- a', '  ```', '  b', '```', 'c'))).toEqual([
            [2, 6, 3, ''],
            [4, 6, 5, ''],
        ])
    })

    test('the innermost item it reaches is the one it is in', () => {
        expect(scanFences(doc('- a', '    1. b', '  ```', '  x', 'c')).map(f => [f.column, f.last])).toEqual([[2, 4]])
        expect(scanFences(doc('- a', '    1. b', '       ```', '    x')).map(f => [f.column, f.last])).toEqual([[7, 3]])
        expect(scanFences(doc('-\ta', '\t```', '\tx', 'c')).map(f => [f.column, f.last])).toEqual([[4, 3]])
    })

    test('indented text that is in no item runs on to its closer', () => {
        expect(spans(doc('- a', '', 'text', '  ```', 'b', '```'))).toEqual([[4, 6, 6, '']])
        expect(spans(doc('* * *', '  ```', 'b', '```'))).toEqual([[2, 4, 4, '']])
    })

    test('its copied text loses the item indent', () => {
        const regions = computeBlockRegions(doc('- a', '  ```js', '  if (a)', '      b()', '  ```'))
        expect(regions.codeBlockByLine.get(2)?.body).toBe('if (a)\n    b()')
    })
})

test('the editor, the tasks and the links read the same lines as code', () => {
    const parts = ['- a', '1. a', '10. a', '-\ta', '- 1. a', '    - b', '  -', '* * *', 'text', '', '  ', '  x', '\tx', '```', '~~~', '- ```', '  ```js', '   ```', '    ```', '\t```']
    let seed = 5
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 5000; round++) {
        const lines = Array.from({ length: 1 + next(8) }, () => parts[next(parts.length)]!)
        const read = (code: (line: number) => boolean) => lines.map((l, i) => (l.trim() ? code(i) : null))
        const note = Text.of(lines)
        const fences = fencesOf(lines.join('\n'))
        const mask = codeFenceMask(lines)
        const want = { lines, code: read(i => mask[i]!) }
        expect({ lines, code: read(i => !!fenceAt(note, i + 1)) }).toEqual(want)
        const at = (i: number) => note.line(i + 1).from
        expect({ lines, code: read(i => fences.some(f => at(i) >= f.from && at(i) <= f.to)) }).toEqual(want)
    }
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
    expect(scanDrawBlocks(['- a', '  ```', '- b', '```draw', '```'].join('\n')).map(b => b.fromLine)).toEqual([4])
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
