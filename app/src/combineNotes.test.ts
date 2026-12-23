import { expect, test } from 'bun:test'
import { combinable, combineNotes } from './combineNotes'
import { findColumns } from '../../core/src/noteColumns'

test('two notes one under the other, beside the first one', () => {
    expect(combineNotes(['Work/Plan.md', 'Today.md'], ['Work/Plan', 'Today'], false)).toEqual({
        dir: 'Work',
        name: 'Plan and Today.md',
        text: '![[Plan]]\n\n![[Today]]\n',
    })
})

test('side by side is a columns block with one note in each', () => {
    const { text } = combineNotes(['A.md', 'B.md', 'C.md'], ['A', 'B', 'C'], true)
    const [block] = findColumns(text.split('\n'))
    expect(block!.columns.length).toBe(3)
    expect(text).toContain('![[C]]')
})

test('a name two notes share is written with its folder', () => {
    expect(combineNotes(['x/Plan.md', 'y/Plan.md'], ['x/Plan', 'y/Plan'], false).text).toBe('![[x/Plan]]\n\n![[y/Plan]]\n')
})

test('names: three are listed, more are counted, a long one is cut', () => {
    const name = (n: string[]) => combineNotes(n.map(x => `${x}.md`), n, false).name
    expect(name(['A', 'B', 'C'])).toBe('A, B and C.md')
    expect(name(['A', 'B', 'C', 'D', 'E'])).toBe('A, B and 3 more.md')
    expect(name(['x'.repeat(200), 'B']).length).toBeLessThan(90)
})

test('only notes a person wrote can be combined', () => {
    expect(combinable(['A.md', 'folder', 'pic.png', 'Rows.base.jsonl', '.daemon/x.md', 'B.md'])).toEqual(['A.md', 'B.md'])
})
