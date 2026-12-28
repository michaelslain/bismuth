import { test, expect } from 'bun:test'
import { passesFilter, combineFilters, filterProblem } from '../../src/bases/filters'
import { runView } from '../../src/bases/query'
import type { EvalContext, FilterNode } from '../../src/bases/types'

const ctx: EvalContext = {
    file: {
        name: 'a',
        basename: 'a',
        path: 'a.md',
        folder: '',
        ext: 'md',
        size: 1,
        ctime: 0,
        mtime: 0,
        tags: ['book'],
        links: ['Textbook'],
    },
    note: { status: 'open', price: 10 },
    formula: { ppu: 6 },
}

test('string leaf filter', () => {
    expect(passesFilter('status != "done"', ctx)).toBe(true)
    expect(passesFilter('status == "done"', ctx)).toBe(false)
})

test('and / or / not trees', () => {
    const f: FilterNode = {
        and: ['file.hasTag("book")', { or: ['price > 5', 'price < 0'] }],
    }
    expect(passesFilter(f, ctx)).toBe(true)
    expect(passesFilter({ not: ['file.hasTag("book")'] }, ctx)).toBe(false)
    expect(passesFilter({ not: ['file.hasTag("movie")'] }, ctx)).toBe(true)
})

test('undefined filter passes everything', () => {
    expect(passesFilter(undefined, ctx)).toBe(true)
})

test('formula references work in filters', () => {
    expect(passesFilter('formula.ppu > 5', ctx)).toBe(true)
})

test('malformed expression fails closed (does not throw)', () => {
    expect(passesFilter('this is not valid )(', ctx)).toBe(false)
})

test('combineFilters ANDs two nodes', () => {
    expect(combineFilters('file.hasTag("book")', 'price > 5')).toEqual({
        and: ['file.hasTag("book")', 'price > 5'],
    })
    expect(combineFilters(undefined, 'price > 5')).toBe('price > 5')
    expect(combineFilters('price > 5', undefined)).toBe('price > 5')
    expect(combineFilters(undefined, undefined)).toBeUndefined()
})

test('a filter of the wrong shape is refused in words, one that only fails to parse is not', () => {
    const bad: [unknown, string][] = [
        [{ and: 'a == 1' }, 'filters: {"and":"a == 1"} is not a filter: write an expression'],
        [{ or: null }, 'filters: {"or":null} is not a filter'],
        [{ and: ['a == 1', { not: 'b' }] }, 'filters.and[1]: {"not":"b"} is not a filter'],
        [5, 'filters: 5 is not a filter'],
    ]
    for (const [node, words] of bad) {
        const filters = node as FilterNode
        expect(filterProblem(node)).toStartWith(words)
        // said for a base with no rows too
        expect(() => runView({ view: { type: 'table' }, filters }, [])).toThrow(words)
        if (!words.includes('[1]')) expect(() => passesFilter(filters, ctx)).toThrow(words)
    }
    for (const node of [undefined, null, '', 'a &&', {}, { and: [] }, { and: ['a == 1', { or: ['b'] }] }, { status: 'done' }])
        expect(filterProblem(node)).toBeNull()
})
