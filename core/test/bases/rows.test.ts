import { test, expect } from 'bun:test'
import { parseRows, serializeRows } from '../../src/bases/rows'
import { taskToRow } from '../../src/bases/taskRow'
import { parseTaskLine } from '../../src/tasks'

const META = { name: 'Library', path: 'Library.md' }

test('parseRows reads a YAML list body into Row.note', () => {
    const body = [
        '- title: Capital',
        '  author: Marx',
        '  rating: 4',
        '- title: Normal People',
        '  author: Rooney',
        '  rating: 5',
    ].join('\n')
    const rows = parseRows(body, META)
    expect(rows.length).toBe(2)
    expect(rows[0].note.title).toBe('Capital')
    expect(rows[0].note.rating).toBe(4) // numbers stay numbers
    expect(rows[1].note.author).toBe('Rooney')
    expect(rows[0].file.name).toBe('') // base rows aren't distinct notes
    expect(rows[0].file.path).toBe('Library.md')
})

test('parseRows preserves multi-line cell content', () => {
    const body = ['- front: q', '  back: |-', '    line 1', '    line 2'].join(
        '\n',
    )
    const rows = parseRows(body, META)
    expect(rows[0].note.back).toBe('line 1\nline 2')
})

test('serializeRows round-trips a YAML list', () => {
    const rows = parseRows('- a: 1\n  b: x', META)
    const out = serializeRows(rows)
    const back = parseRows(out, META)
    expect(back[0].note.a).toBe(1)
    expect(back[0].note.b).toBe('x')
})

test('parseRows falls back to a markdown table (back-compat)', () => {
    const body = [
        '| title | rating |',
        '| --- | --- |',
        '| Capital | 4 |',
    ].join('\n')
    const rows = parseRows(body, META)
    expect(rows.length).toBe(1)
    expect(rows[0].note.title).toBe('Capital')
    expect(rows[0].note.rating).toBe(4)
})

test('parseRows returns [] for an empty / prose-only body', () => {
    expect(parseRows('', META)).toEqual([])
    expect(parseRows('just some prose', META)).toEqual([])
})

test('parseRows stamps each row with its position in the file', () => {
    const rows = parseRows('- a: 1\n- a: 2\n- a: 3\n', META)
    expect(rows.map(r => r.index)).toEqual([0, 1, 2])
})

test('serializeRows does not write the index back out', () => {
    const rows = parseRows('- a: 1\n', META)
    expect(serializeRows(rows)).not.toContain('index')
})

test('a note row carries no index', () => {
    const row = taskToRow(parseTaskLine('- [ ] a', 'f.md', 0)!)
    expect(row.index).toBeUndefined()
})

test('a markdown-table body stamps indices the same way the YAML-list path does', () => {
    // A GFM-table base body IS "a row parsed out of an inline base body", so it must carry
    // the same write-back handle. Without it every row from a legacy table base has
    // index: undefined, which JSON.stringify drops from the request body entirely — and
    // the row write path then either appends a duplicate or deletes row 0.
    const body = [
        '| title | rating |',
        '| --- | --- |',
        '| Capital | 4 |',
        '| Normal People | 5 |',
    ].join('\n')
    const rows = parseRows(body, META)
    expect(rows.map(r => r.index)).toEqual([0, 1])
})

test('a table inside a YAML row value is that value\'s text, not the rows', () => {
    const TABLE = '| a | b |\n| - | - |\n| 1 | 2 |'
    const at = (n: number) => TABLE.replace(/^/gm, ' '.repeat(n))
    for (const body of [
        `- title: One\n  notes: |-\n${at(4)}\n- title: Two`,
        `- notes: |-\n${at(4)}\n  title: One\n- title: Two`,
        `# books\n- title: One\n  notes: |-\n${at(4)}\n- title: Two`,
        // the pipe of `notes: |` above a dashed line reads as a table header too
        `- title: One\n  notes: |-\n    ---\n    x\n- title: Two`,
    ]) {
        const rows = parseRows(body, META)
        expect(rows.map(r => r.note.title)).toEqual(['One', 'Two'])
        expect(rows[0].note.notes).toBe(body.includes('---') ? '---\nx' : TABLE)
        expect(parseRows(serializeRows(rows), META).map(r => r.note)).toEqual(rows.map(r => r.note))
    }
})

test('a pipe in a value above a bare dash is not a table header', () => {
    const rows = parseRows('- title: a | b\n-\n  title: Two', META)
    expect(rows.map(r => r.note.title)).toEqual(['a | b', 'Two'])
})

test('a table under bullet prose is still the rows', () => {
    const rows = parseRows('- my books\n\n| title |\n| --- |\n| One |', META)
    expect(rows.map(r => r.note.title)).toEqual(['One'])
})

test('a table in a value reads as text after a comment with Windows line endings', () => {
    const rows = parseRows('# books\r\n- title: One\r\n  notes: |-\r\n    | a | b |\r\n    | - | - |\r\n    | 1 | 2 |', META)
    expect(rows.map(r => r.note.title)).toEqual(['One'])
})

test('a table indented under a bullet, or whose first header is a dash, is still the rows', () => {
    expect(parseRows('- my books\n\n  | title | y |\n  | --- | --- |\n  | One | 1 |', META).map(r => r.note.title)).toEqual(['One'])
    expect(parseRows('- | name\n--- | ---\n1 | One', META).map(r => r.note.name)).toEqual(['One'])
})
