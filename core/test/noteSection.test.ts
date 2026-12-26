import { describe, expect, test } from 'bun:test'
import { writeColumns } from '../src/noteColumns'
import { allSections, findBlockLines, findSectionLines, noteSection, stripBlockIds } from '../src/noteSection'

const BODY = [
    '# Bread',
    '',
    'A plain loaf.',
    '',
    '## Dough',
    '',
    'Mix flour.',
    '',
    '### Resting',
    '',
    'Leave it.',
    '',
    '```md',
    '## Not a heading',
    'code ^not-an-id',
    '```',
    '',
    '## Baking',
    '',
    'Bake at 230',
    'for forty minutes. ^bake-time',
    '',
    '- score the top',
    '- steam the oven ^steam',
    '    - with a tray',
    '- cool on a rack',
    '',
    '| a | b |',
    '| - | - |',
    '| 1 | 2 |',
    '^table-id',
].join('\n')

describe('noteSection', () => {
    test('a heading runs to the next heading of the same or higher level', () => {
        const s = noteSection(BODY, 'Dough')!
        expect(s.startsWith('## Dough')).toBe(true)
        expect(s).toContain('### Resting')
        expect(s).toContain('Leave it.')
        expect(s).toContain('## Not a heading') // fenced, so it does not end the section
        expect(s).not.toContain('## Baking')
    })
    test('heading match ignores case and spacing', () => {
        expect(noteSection(BODY, '  resting ')).toBe(
            ['### Resting', '', 'Leave it.', '', '```md', '## Not a heading', 'code ^not-an-id', '```'].join('\n'),
        )
    })
    test('a paragraph block, all its lines, without the id', () => {
        expect(noteSection(BODY, '^bake-time')).toBe('Bake at 230\nfor forty minutes.')
    })
    test('a list item block takes its nested lines', () => {
        expect(noteSection(BODY, '^steam')).toBe('- steam the oven\n    - with a tray')
    })
    test('an id alone on its line names the block above it', () => {
        expect(noteSection(BODY, '^table-id')).toBe('| a | b |\n| - | - |\n| 1 | 2 |')
    })
    test('an id inside a code block is not a block', () => {
        expect(noteSection(BODY, '^not-an-id')).toBeNull()
    })
    test('a heading path finds the child inside the parent', () => {
        expect(noteSection(BODY, 'Dough#Resting')!.startsWith('### Resting')).toBe(true)
        expect(noteSection(BODY, 'Baking#Resting')).toBeNull()
    })
    test('an id straight after an embed names that line', () => {
        expect(noteSection('Text.\n\n![[shot.png]]^shot\n', '^shot')).toBe('![[shot.png]]')
    })
    test('nothing matching is null', () => {
        expect(noteSection(BODY, 'Nope')).toBeNull()
        expect(noteSection(BODY, '^nope')).toBeNull()
    })
})

describe('stripBlockIds', () => {
    test('drops trailing and standalone ids, leaves code alone', () => {
        const out = stripBlockIds(BODY)
        expect(out).not.toContain('^bake-time')
        expect(out).not.toContain('^steam')
        expect(out).not.toContain('^table-id')
        expect(out).toContain('code ^not-an-id')
        expect(out).toContain('- steam the oven\n')
    })
    test('a caret mid-line is not an id', () => {
        expect(stripBlockIds('2^10 is big')).toBe('2^10 is big')
    })
})

describe('findBlockLines', () => {
    const lines = BODY.split('\n')
    test('the line range of a block, with or without the caret', () => {
        expect(findBlockLines(lines, '^bake-time')).toEqual({ from: 19, to: 21 })
        expect(findBlockLines(lines, 'steam')).toEqual({ from: 23, to: 25 })
    })
    test('an unknown id is null', () => {
        expect(findBlockLines(lines, '^nope')).toBeNull()
    })
})

describe('noteSection and side by side columns', () => {
    const note = '# A\n\n<!-- columns -->\n\n## Plan\n\nx\n\n<!-- column -->\n\n## Pack\n\ny\n\n<!-- /columns -->\n\nafter\n\n# B'
    test('a section in a column ends with the column', () => {
        expect(noteSection(note, 'Plan')).toBe('## Plan\n\nx')
        expect(noteSection(note, 'Pack')).toBe('## Pack\n\ny')
    })
    test('a marker that belongs to no block is an ordinary comment', () => {
        expect(noteSection('# A\n\ntext\n\n<!-- columns -->\n\n# B\n\nother', 'A')).toBe('# A\n\ntext\n\n<!-- columns -->')
        expect(noteSection('# A\n\ntext\n\n<!-- column -->\n\nmore\n\n# B', 'A')).toBe('# A\n\ntext\n\n<!-- column -->\n\nmore')
    })
    test('a section in a nested column ends with that column', () => {
        const inner = '<!-- columns -->\n\n## In\n\nx\n\n<!-- column -->\n\ny\n\n<!-- /columns -->'
        const nested = `<!-- columns -->\n\n${inner}\n\n<!-- column -->\n\nz\n\n<!-- /columns -->`
        expect(noteSection(nested, 'In')).toBe('## In\n\nx')
    })
    test('a section that holds a block takes it whole', () => {
        expect(noteSection(note.replace('## Plan', '# Plan'), 'A')).toBe(note.replace('## Plan', '# Plan').split('\n\n# B')[0])
    })
})

describe('findSectionLines', () => {
    const lines = BODY.split('\n')
    const part = (note: string[], anchor: string) => {
        const r = findSectionLines(note, anchor)
        return r && note.slice(r.from, r.to)
    }

    test('a heading section without the blank lines at its end', () => {
        expect(findSectionLines(lines, 'Dough')).toEqual({ from: 4, to: 16 })
        expect(findSectionLines(lines, 'Dough#Resting')).toEqual({ from: 8, to: 16 })
        expect(findSectionLines(['## A', 'x', '', '  ', ''], 'A')).toEqual({ from: 0, to: 2 })
    })
    test('a block by its id', () => {
        expect(findSectionLines(lines, '^bake-time')).toEqual({ from: 19, to: 21 })
        expect(part(lines, '^table-id')).toEqual(['| a | b |', '| - | - |', '| 1 | 2 |'])
    })
    test('frontmatter counts in the numbering and is never matched', () => {
        const note = ['---', 'tags: [a] ^fm', '# Plan', '---', '', '# Plan', 'x']
        expect(findSectionLines(note, 'Plan')).toEqual({ from: 5, to: 7 })
        expect(findSectionLines(note, '^fm')).toBeNull()
        expect(findSectionLines(['---', '# Only', '---', 'x'], 'Only')).toBeNull()
    })
    test('a rule that nothing closes is not frontmatter', () => {
        expect(findSectionLines(['---', '', '# A', 'x'], 'A')).toEqual({ from: 2, to: 4 })
    })
    test('nothing matching is null', () => {
        expect(findSectionLines(lines, 'Nope')).toBeNull()
        expect(findSectionLines(lines, '')).toBeNull()
    })
})

test('every section of a note is where its name finds it, columns and code included', () => {
    const lines = `---\n# not one\n---\n# Top\nx\n\n${writeColumns(['## Left\na\n\n### Under\nb', '## Right\nc'], [1, 1])}\n\nafter\n\n${BODY}\n\n`.split('\n')
    const all = allSections(lines)
    expect(all.map(s => s.name)).toEqual(['top', 'left', 'under', 'right', 'bread', 'dough', 'resting', 'baking'])
    for (const { name, from, to } of all) expect(findSectionLines(lines, name)).toEqual({ from, to })
})
