import { describe, expect, test } from 'bun:test'
import { codeFenceMask } from '../src/codeFences'
import { archiveResolvedTasks, extractTasks } from '../src/tasks'
import { reorderTaskBlocks } from '../src/taskReorder'
import { extractTags } from '../src/tags'
import { extractWikilinks } from '../src/wikilinks'

const NOTE = [
    '- [ ] real one #real [[Real]]',
    '```md',
    '- [x] example #example [[Example]]',
    '- [ ] example two',
    '```',
    '~~~',
    '- [ ] tilde example',
    '~~~',
    '- item',
    '  ```',
    '  - [ ] nested example',
    '  ```',
    '- [x] real done',
].join('\n')

describe('codeFenceMask', () => {
    test('marks delimiters and bodies, nothing else', () => {
        expect(codeFenceMask(NOTE.split('\n'))).toEqual([
            false, true, true, true, true, true, true, true, false, true, true, true, false,
        ])
    })

    test('a tab in code that opened on a marker line reaches the item text', () => {
        expect(codeFenceMask(['- ```js', '\tcode', '\t```', 'after'])).toEqual([true, true, true, false])
    })

    test('an unclosed fence runs to the end', () => {
        expect(codeFenceMask(['a', '```', '- [ ] b'])).toEqual([false, true, true])
    })

    test('a backtick run with a backtick after it is inline code', () => {
        expect(codeFenceMask(['```js` inline', '- [ ] t'])).toEqual([false, false])
    })

    test('a fence may open after a list marker or a quote, and ends with the item or quote', () => {
        // Opened after a list marker and closed inside the item: the next task is no code.
        expect(codeFenceMask(['- ```bash', '  npm i', '  ```', '- [ ] ship it'])).toEqual([
            true, true, true, false,
        ])
        // Left open inside a list item: the item ends at the next line written further left.
        expect(codeFenceMask(['- ```', '  x', '- [ ] after'])).toEqual([true, true, false])
        expect(codeFenceMask(['1. ```', '   x', '', '   y', 'out'])).toEqual([
            true, true, true, true, false,
        ])
        // Left open inside a quote: the quote ends at the first line without its `>`.
        expect(codeFenceMask(['> ```', '> x', 'after'])).toEqual([true, true, false])
        expect(codeFenceMask(['> ```', '> x', '> ```', '> y'])).toEqual([true, true, true, false])
    })

    test('a fence under an item ends with the innermost item it reaches', () => {
        expect(codeFenceMask(['- a', '    1. b', '  ```', '  x', '- c'])).toEqual([false, false, true, true, false])
        expect(codeFenceMask(['-\ta', '\t```', '\tx', 'c'])).toEqual([false, true, true, false])
        expect(codeFenceMask(['> - a', '>   ```', '>   x', '> - c'])).toEqual([false, true, true, false])
        expect(codeFenceMask(['>  - ```', '>    x', '> c'])).toEqual([true, true, false])
    })

    test('a line left of the item text ends its code, whether tabs or spaces indent it', () => {
        // Under it, a fence four columns in is text; one two columns in opens code of its own.
        for (const [pad, opens] of [['\t', false], ['    ', false], ['  ', true]] as const)
            expect(codeFenceMask(['- [ ] a', `${pad}\`\`\``, `${pad}x`, 'left', `${pad}\`\`\``, '- [ ] b'])).toEqual([
                false, true, true, false, opens, opens,
            ])
    })

    test('a fence four columns right of the words around it opens nothing', () => {
        const opens = (...lines: string[]) => codeFenceMask(lines).at(-1)
        const F = '```'
        expect([`   ${F}`, `    ${F}`, `\t${F}`, `    ~~~`].map(l => opens('text', l))).toEqual([true, false, false, false])
        expect([5, 6].map(n => opens('- a', ' '.repeat(n) + F))).toEqual([true, false])
        // A task's words start after its box.
        expect([6, 9, 10].map(n => opens('- [ ] a', ' '.repeat(n) + F))).toEqual([true, true, false])
        expect(opens('- a', '\t- b', `\t\t${F}`)).toBe(true)
        expect([`>    ${F}`, `>     ${F}`].map(l => opens(l))).toEqual([true, false])
    })

    test('a closer with text after it does not close', () => {
        expect(codeFenceMask(['```', '``` not a closer', '- [ ] in code'])).toEqual([true, true, true])
    })

    test('a longer closer closes, a shorter one does not', () => {
        expect(codeFenceMask(['````', '```', 'x', '`````', 'y'])).toEqual([
            true, true, true, true, false,
        ])
    })
})

describe('a checkbox inside a code block is not a task', () => {
    test('extractTasks skips code and keeps real line numbers', () => {
        const tasks = extractTasks(NOTE, 'n.md')
        expect(tasks.map(t => [t.description, t.line])).toEqual([
            ['real one #real [[Real]]', 0],
            ['real done', 12],
        ])
    })

    test('tasks, tags and links agree on what is code', () => {
        expect(extractTags({}, NOTE)).toEqual(['real'])
        expect(extractWikilinks(NOTE)).toEqual(['Real'])
    })

    test('archiving leaves a done checkbox in code alone', () => {
        const { content, removed } = archiveResolvedTasks(NOTE)
        expect(removed).toBe(1)
        expect(content).toContain('- [x] example #example [[Example]]')
        expect(content).not.toContain('real done')
    })

    test('archiving a done task takes a code block its child opened whole', () => {
        const note = ['- [x] deploy', '  ```sh', '  make', '', '  - [ ] step', '  ```', '- [ ] next'].join('\n')
        const { content, removed } = archiveResolvedTasks(note)
        expect(removed).toBe(1)
        expect(content).toBe('- [ ] next')
        expect(extractTasks(content, 'n.md').map(t => t.description)).toEqual(['next'])
    })

    test('a closer written left of the list item is a new fence, as the editor draws it', () => {
        // The item ends at the column-0 line, so it opens a block of its own; archive takes only
        // the item and the editor and every reader agree on what is code.
        const note = ['- [x] deploy', '  ```sh', '  make', '```', '- [ ] next'].join('\n')
        expect(codeFenceMask(note.split('\n'))).toEqual([false, true, true, true, true])
        expect(archiveResolvedTasks(note).content).toBe(['```', '- [ ] next'].join('\n'))
    })

    test('sinking a done task moves the code block its child opened with it', () => {
        const note = ['- [x] deploy', '  ```sh', '', '  - [ ] not a task', '  ```', '- [ ] next'].join('\n')
        expect(reorderTaskBlocks(note)).toBe(
            ['- [ ] next', '- [x] deploy', '  ```sh', '', '  - [ ] not a task', '  ```'].join('\n'),
        )
    })

    test('a fence nothing closes never takes the rest of the note into a done task', () => {
        const stray = ['- [x] a', '  ```', '  oops', '', '- [ ] b', '- [x] c', '', 'prose'].join('\n')
        expect(archiveResolvedTasks(stray).content).toBe(['', '- [ ] b', '', 'prose'].join('\n'))
        const open = ['- [ ] a', '- [x] b', '  ```', '- [ ] c', '- [x] d'].join('\n')
        expect(archiveResolvedTasks(open).content).toBe(['- [ ] a', '- [ ] c'].join('\n'))
        expect(extractTasks(open, 'n.md').map(t => t.description)).toEqual(['a', 'b', 'c', 'd'])
    })

    test('a done task takes its own code block and not the one after it', () => {
        const note = ['- [x] a', '  ```', '  x', '  ```', '```', 'keep me', '```', '- [ ] z'].join('\n')
        expect(archiveResolvedTasks(note).content).toBe(['```', 'keep me', '```', '- [ ] z'].join('\n'))
    })

    test('sinking done tasks never reorders lines inside code', () => {
        const note = ['```', '- [x] a', '- [ ] b', '```', '- [x] c', '- [ ] d'].join('\n')
        expect(reorderTaskBlocks(note)).toBe(
            ['```', '- [x] a', '- [ ] b', '```', '- [ ] d', '- [x] c'].join('\n'),
        )
    })
})
