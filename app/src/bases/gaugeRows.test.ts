import { describe, expect, test } from 'bun:test'
import { syntheticBaseFile, type Row, type ViewConfig } from '../../../core/src/bases/types'
import { gaugeColumns, gaugeRows } from './gaugeRows'

const row = (note: Record<string, unknown>, index = 0): Row => ({
    file: syntheticBaseFile('Usage.base.jsonl'),
    note,
    formula: {},
    index,
})
const view = (v: Partial<ViewConfig>): ViewConfig => ({ type: 'bar', ...v })
const cols = ['note.name', 'note.used', 'note.total']

describe('gaugeRows', () => {
    test('a number max of 100 reads as a percentage', () => {
        const [g] = gaugeRows([row({ name: 'cpu', used: 42 })], view({ max: 100 }), cols)
        expect(g).toMatchObject({ label: 'cpu', share: 0.42, value: '42%', level: 'ok' })
    })
    test('a property max is read from each row and never taken for the value', () => {
        const rows = [row({ total: 36, name: 'memory', used: 21 }), row({ total: 994, name: 'disk', used: 412 })]
        const got = gaugeRows(rows, view({ max: 'total' }), ['note.total', 'note.name', 'note.used'])
        expect(got.map(g => g.value)).toEqual(['21/36', '412/994'])
        expect(got.map(g => g.label)).toEqual(['memory', 'disk'])
    })
    test('the property\'s unit follows the numbers', () => {
        const [g] = gaugeRows([row({ name: 'memory', used: 21, total: 36 })], view({ max: 'total' }), cols, p =>
            p === 'used' ? 'gb' : undefined)
        expect(g!.value).toBe('21/36 gb')
    })
    test('warn and stop start at their own percentage', () => {
        const at = (used: number) =>
            gaugeRows([row({ name: 'x', used })], view({ max: 200, warn: 75, stop: 90 }), cols)[0]!.level
        expect([at(149), at(150), at(179), at(180), at(400)]).toEqual(['ok', 'warn', 'warn', 'stop', 'stop'])
    })
    test('a missing value, a missing max, a zero max and a negative value all still draw', () => {
        const got = gaugeRows(
            [
                row({ name: 'a', total: 5 }),
                row({ name: 'b', used: 3 }),
                row({ name: 'c', used: 3, total: 0 }),
                row({ name: 'd', used: -3, total: 6 }),
            ],
            view({ max: 'total', y: 'used' }),
            cols,
        )
        expect(got.map(g => [g.value, g.share])).toEqual([['—', 0], ['3', 0], ['3', 0], ['-3/6', -0.5]])
    })
    test('a stored row with no name shows a dash', () => {
        expect(gaugeRows([row({ used: 1 })], view({ max: 2, x: 'name', y: 'used' }), cols)[0]!.label).toBe('—')
    })
})

test('x and y are kept as written', () => {
    expect(gaugeColumns([row({ a: 1, b: 2 })], view({ x: 'b', y: 'a', max: 9 }), cols)).toEqual({ x: 'b', y: 'a' })
})

describe('the columns a gauge picks', () => {
    const note = (basename: string, n: Record<string, unknown>): Row => ({
        file: { ...syntheticBaseFile(`${basename}.md`), basename, name: basename },
        note: n,
        formula: {},
    })
    test('a written x or y is not picked again for the other', () => {
        const rows = [row({ week: 3, used: 40 })]
        expect(gaugeRows(rows, view({ x: 'week', max: 100 }), ['note.week', 'note.used'])[0]).toMatchObject({ label: '3', value: '40%' })
        expect(gaugeColumns(rows, view({ y: 'used', max: 100 }), ['note.used', 'note.week']).x).toBe('note.week')
    })
    test('a note called by a number is still its name', () => {
        const rows = [note('1984', { read: 50 }), note('Emma', { read: 20 })]
        const got = gaugeRows(rows, view({ max: 100 }), ['file.name', 'note.read'])
        expect(got.map(g => [g.label, g.value])).toEqual([['1984', '50%'], ['Emma', '20%']])
    })
    test('a column of numbers wins over one that holds a few, and one with gaps still counts', () => {
        const rows = [row({ title: '1984', used: 5 }), row({ title: 'Emma', used: 6 }), row({ title: 'Ulysses' })]
        expect(gaugeColumns(rows, view({ max: 9 }), ['note.title', 'note.used'])).toEqual({ x: 'note.title', y: 'note.used' })
    })
})
