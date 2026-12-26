import { describe, expect, test } from 'bun:test'
import { syntheticBaseFile, type Row, type ViewConfig } from '../../../core/src/bases/types'
import { treeDiagram, treeRows } from './treeRows'

const row = (note: Record<string, unknown>, index = 0): Row => ({
    file: syntheticBaseFile('Team.base.jsonl'),
    note,
    formula: {},
    index,
})
const cols = ['note.name', 'note.under', 'note.doing']
const view: ViewConfig = { type: 'tree', parent: 'under' }
const shape = (rows: Row[], v = view) => treeRows(rows, v, cols).map(r => `${'>'.repeat(r.depth)}${r.label}${r.last ? '.' : ''}`)

describe('treeRows', () => {
    test('children follow their parent, in row order, the last one flagged', () => {
        expect(shape([
            row({ name: 'b1', under: 't' }),
            row({ name: 'c' }),
            row({ name: 'r', under: 'c' }),
            row({ name: 't', under: 'c' }),
            row({ name: 'b2', under: 't' }),
        ])).toEqual(['c.', '>r', '>t.', '>>b1', '>>b2.'])
    })
    test('a parent is named by label, link or alias, in any case', () => {
        expect(shape([
            row({ name: 'Top' }),
            row({ name: 'a', under: '[[top]]' }),
            row({ name: 'b', under: '[[x/Top|the top]]' }),
        ])).toEqual(['Top.', '>a', '>b.'])
    })
    test('a missing parent, a row under itself and a loop lose no row', () => {
        expect(shape([row({ name: 'a', under: 'gone' }), row({ name: 'b', under: 'b' })])).toEqual(['a', 'b.'])
        expect(shape([
            row({ name: 'a', under: 'c' }),
            row({ name: 'b', under: 'a' }),
            row({ name: 'c', under: 'b' }),
            row({ name: 'tail', under: 'c' }),
        ])).toEqual(['a.', '>b.', '>>c.', '>>>tail.'])
    })
    test('every row of a random forest with loops comes out once', () => {
        let seed = 7
        const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)
        const rows = Array.from({ length: 300 }, (_, i) => row({ name: `n${i}`, under: `n${next() % 300}` }))
        const ids = treeRows(rows, view, cols).map(r => r.id)
        expect(ids.length).toBe(300)
        expect(new Set(ids).size).toBe(300)
    })
    test('two rows with one label both stay; children go under the first', () => {
        expect(shape([row({ name: 'x' }), row({ name: 'x' }), row({ name: 'k', under: 'x' })])).toEqual(['x', '>k.', 'x.'])
    })
    test('the parent and dot columns are not repeated in the text', () => {
        const [r] = treeRows([row({ name: 'a', doing: 'merging', live: false, under: '' })], { ...view, dot: 'live' }, [...cols, 'note.live'])
        expect(r).toMatchObject({ meta: 'merging', on: false })
    })
})

test('a diagram never carries a label\'s own markup', () => {
    const src = treeDiagram(treeRows([row({ name: 'a"]<img src=x>; `b` #1' })], view, cols))
    expect(src.split('\n')[1]).not.toMatch(/<img|`|"\]<|=/)
    expect(src.split('\n')[1]).toEndWith('"]')
})

test('only a box whose row is a note is linked, dashed or not', () => {
    const stored = row({ name: 'stored' })
    const note = (name: string, live: boolean): Row => ({
        file: { ...syntheticBaseFile(`${name}.md`), basename: name },
        note: { live },
        formula: {},
    })
    const lines = treeDiagram(
        treeRows([stored, note('on', true), note('off', false)], { type: 'tree', dot: 'note.live' }, ['file.name']),
    ).split('\n')
    expect(lines.filter(l => l.startsWith('class '))).toEqual(['class n1,n2 linked'])
    expect(lines.find(l => l.startsWith('n2['))).toEndWith(':::off')
    expect(treeDiagram(treeRows([stored], view, cols))).not.toContain('linked')
})

test('of two notes with one name, a path or a link\'s own target picks the parent', () => {
    const note = (path: string, parent?: string): Row => ({
        file: { ...syntheticBaseFile(path), basename: path.split('/').pop()!.replace('.md', '') },
        note: { parent },
        formula: {},
    })
    const under = (parent: string) =>
        treeRows([note('a/Index.md'), note('b/Index.md'), note('Child.md', parent)], { type: 'tree' }, ['file.path'])
            .map(r => `${'>'.repeat(r.depth)}${r.row.file.path}`)
    expect(under('[[b/Index]]')).toEqual(['a/Index.md', 'b/Index.md', '>Child.md'])
    expect(under('[[b/Index|a/Index.md]]')).toEqual(['a/Index.md', 'b/Index.md', '>Child.md'])
    expect(under('[[Index]]')).toEqual(['a/Index.md', '>Child.md', 'b/Index.md'])
    expect(under('[[c/Index]]')).toEqual(['a/Index.md', 'b/Index.md', 'Child.md'])
    const top = treeRows([note('a/Index.md'), note('Index.md'), note('Child.md', '[[Index]]')], { type: 'tree' }, ['file.name'])
    expect(top.map(r => `${'>'.repeat(r.depth)}${r.row.file.path}`)).toEqual(['a/Index.md', 'Index.md', '>Child.md'])
})

test('plain text names a parent whose label holds a slash and a mark links use', () => {
    for (const name of ['Track A/B #1', 'Input/Output | notes'])
        expect(shape([row({ name }), row({ name: 'k', under: name })])).toEqual([`${name}.`, '>k.'])
})
