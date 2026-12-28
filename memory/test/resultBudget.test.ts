import { expect, test } from 'bun:test'
import { budgetNotes, orderMatches, POINTER_BUDGET_CHARS, MAX_POINTERS } from '../src/resultBudget'
import type { MemoryNote } from '../src/graph'

const note = (name: string, content: string, extra: Partial<MemoryNote['frontmatter']> = {}): MemoryNote => ({
    name,
    content,
    backlinks: [],
    frontmatter: {
        type: 'fact',
        tags: [],
        created: '2026-09-01',
        updated: '2026-09-01',
        description: `about ${name}`,
        ...extra,
    } as MemoryNote['frontmatter'],
})

test('budgetNotes returns notes whole until the budget, then pointers up to the pointer cap', () => {
    const notes = [note('a', 'x'.repeat(600)), note('b', 'y'.repeat(600)), note('c', 'z')]
    const r = budgetNotes(notes, 1000)
    expect(r.notes.map(n => n.name)).toEqual(['a'])
    // `c` would fit, but once one note is a pointer every later one is too, so order stays rank order.
    expect(r.more).toEqual([
        { name: 'b', type: 'fact', description: 'about b' },
        { name: 'c', type: 'fact', description: 'about c' },
    ])
    expect(r.omitted).toBe(0)
    expect(budgetNotes(notes, 100_000).more).toEqual([])
    // A cap of one pointer leaves the rest counted, not listed.
    const capped = budgetNotes(notes, 1000, { maxPointers: 1 })
    expect(capped.more.map(p => p.name)).toEqual(['b'])
    expect(capped.omitted).toBe(1)
})

test('budgetNotes keeps 460 matches pointers within the pointer budget, path included', () => {
    const notes = Array.from({ length: 460 }, (_, i) =>
        note(`note-${i}`, 'michael '.repeat(200), { description: 'd'.repeat(150) }),
    )
    const pathOf = (name: string) => `/Users/someone/vault/.daemon/memory/${name}.md`
    const r = budgetNotes(notes, undefined, { pathOf })
    const pointerChars = r.more.reduce(
        (sum, p) => sum + p.name.length + p.type.length + p.description.length + pathOf(p.name).length,
        0,
    )
    expect(r.more.length).toBeGreaterThan(0)
    expect(r.more.length).toBeLessThanOrEqual(MAX_POINTERS)
    expect(pointerChars).toBeLessThanOrEqual(POINTER_BUDGET_CHARS)
    expect(r.notes.length + r.more.length + r.omitted).toBe(460)
    expect(r.omitted).toBeGreaterThan(0)
})

test('budgetNotes counts a Windows path as the result writes it, each backslash twice', () => {
    const notes = Array.from({ length: 460 }, (_, i) => note(`note-${i}`, 'michael '.repeat(200), { description: 'd'.repeat(20) }))
    const pathOf = (name: string) => `C:\\Users\\${'a\\'.repeat(60)}${name}.md`
    const { more } = budgetNotes(notes, undefined, { pathOf })
    expect(more.length).toBeGreaterThan(0)
    expect(more.reduce((sum, p) => sum + JSON.stringify(pathOf(p.name)).length, 0)).toBeLessThanOrEqual(POINTER_BUDGET_CHARS)
})

test('budgetNotes always returns the first note, cut when it alone is over budget', () => {
    const r = budgetNotes([note('huge', 'q'.repeat(50_000)), note('small', 'ok')], 9000)
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]!.content.length).toBeLessThan(9100)
    expect(r.notes[0]!.content).toContain('cut at the result budget')
    expect(r.more.map(p => p.name)).toEqual(['small'])
})

test('orderMatches puts the note about the keyword first, and orders a filter-only query by updated', () => {
    const passing = note('weekly-groceries', 'milk eggs and a bside sticker mention', { updated: '2026-10-01' })
    const about = note('bside-team', 'the bside design team and its people', { tags: ['bside'], updated: '2026-09-01' })
    expect(orderMatches([passing, about], ['bside'])[0]!.name).toBe('bside-team')
    expect(orderMatches([about, passing], []).map(n => n.name)).toEqual(['weekly-groceries', 'bside-team'])
})
