import { describe, expect, test } from 'bun:test'
import { buildChartData } from '../../../core/src/bases/chart'
import { fitTrend } from '../../../core/src/bases/trend'
import { syntheticBaseFile, type Row, type ViewConfig } from '../../../core/src/bases/types'
import { DEFAULT_INKS } from '../editor/diagramInks'
import { drawChart } from '../editor/vegaDraw'
import { BUCKETS, fromZero, lineSpec, timeTicks } from './chartSpec'

const rows = (notes: Record<string, unknown>[]): Row[] =>
    notes.map((note, index) => ({ file: syntheticBaseFile('Sample.base.jsonl'), note, formula: {}, index }))
const chart = (notes: Record<string, unknown>[], view: Partial<ViewConfig> = {}) =>
    buildChartData(rows(notes), { type: 'line', x: 'x', y: 'y', ...view })
const BOX = { width: 600, height: 300, letter: 7 }
const line = (data: ReturnType<typeof chart>) =>
    drawChart(lineSpec(data, fitTrend(data.points, data), BOX), BUCKETS, DEFAULT_INKS)
/** The words a drawing shows. */
const words = (svg: string) =>
    [...svg.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].filter(m => !/opacity="0"/.test(m[1]!)).map(m => m[2]!)

describe('timeTicks', () => {
    test('names each day while they fit, then every other, then Mondays, months, quarters, years', () => {
        const at = (last: string, max = 8) => timeTicks('2026-01-01', last, 'day', max)
        expect(at('2026-01-05').dates).toHaveLength(5)
        expect(at('2026-01-12').dates).toEqual(['2026-01-01', '2026-01-03', '2026-01-05', '2026-01-07', '2026-01-09', '2026-01-11'])
        expect(at('2026-02-01').dates).toEqual(['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26'])
        expect(at('2026-06-20')).toMatchObject({ format: '%b %Y' })
        expect(at('2027-06-20').dates).toEqual(['2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01', '2027-01-01', '2027-04-01'])
        expect(at('2031-06-20')).toMatchObject({ format: '%Y' })
    })
    test('is never finer than the buckets', () => {
        expect(timeTicks('2026-06-29', '2026-07-13', 'week', 20).dates).toEqual(['2026-06-29', '2026-07-06', '2026-07-13'])
        expect(timeTicks('2026-01-01', '2026-03-01', 'month', 20).dates).toEqual(['2026-01-01', '2026-02-01', '2026-03-01'])
    })
    test('one bucket is named, and a slip of a date centuries off is still a short axis', () => {
        expect(timeTicks('2026-01-06', '2026-01-06', 'day', 8).dates).toEqual(['2026-01-06'])
        expect(timeTicks('0206-01-06', '2026-01-06', 'day', 8).dates.length).toBeLessThanOrEqual(8)
    })
    test('ends at the last year a date can have', () => {
        for (const [first, bin] of [['2026-01-01', 'day'], ['9999-01-01', 'month'], ['9999-12-28', 'day'], ['9999-12-01', 'week']] as const) {
            const { dates } = timeTicks(first, '9999-12-31', bin, 8)
            expect(dates.length).toBeGreaterThan(0)
            expect(dates.length).toBeLessThanOrEqual(8)
        }
        expect(timeTicks('2026-01-01', '9500-01-01', 'day', 8).dates).toHaveLength(7)
    })
    test('always stays inside the data and under the most that fit', () => {
        for (let days = 0; days < 900; days += 7)
            for (const max of [2, 5, 13]) {
                const last = new Date(Date.UTC(2025, 2, 11 + days)).toISOString().slice(0, 10)
                const { dates } = timeTicks('2025-03-11', last, 'day', max)
                expect(dates.length).toBeGreaterThan(0)
                expect(dates.length).toBeLessThanOrEqual(max)
                expect(dates.every(d => d >= '2025-03-11' && d <= last)).toBe(true)
            }
    })
})

test('fromZero: the axis leaves zero out only when every value is far from it', () => {
    expect([[1200, 1300], [-1300, -1200], [60, 100]].map(fromZero)).toEqual([false, false, false])
    expect([[1, 3], [-3, -1], [-4, 9], [0, 5], [7], [7, 7]].map(fromZero)).toEqual([true, true, true, true, true, true])
})

describe('a line chart', () => {
    test('numbers its axis sparsely in a tall pane, and from 0 to 1 when every value is zero', async () => {
        const numbers = async (values: number[]) => {
            const data = chart(values.map((y, i) => ({ x: `2026-07-${10 + i}`, y })))
            const { svg } = await drawChart(lineSpec(data, null, { ...BOX, height: 900 }), BUCKETS, DEFAULT_INKS)
            return words(svg).filter(w => /^[\d.,]+$/.test(w))
        }
        const tall = await numbers([1200, 1290, 1377])
        expect(tall.length).toBeGreaterThan(3)
        expect(tall.length).toBeLessThanOrEqual(11)
        expect(await numbers([0, 0, 0])).toEqual(['0', '1'])
    })
    test('places each bucket by its date, on the drawing it is placed on', async () => {
        const data = chart([{ x: '2026-07-01', y: 1 }, { x: '2026-07-11', y: 5 }, { x: '2026-07-31', y: 3 }])
        const { svg, marks, plot } = await line(data)
        expect(svg).toContain('width="600" height="300"')
        expect(marks.map(m => m.key)).toEqual(['2026-07-01', '2026-07-11', '2026-07-31'])
        const [a, b, c] = marks
        expect((b!.x - a!.x) / (c!.x - a!.x)).toBeCloseTo(1 / 3, 2)
        expect(b!.y).toBeLessThan(a!.y)
        expect(a!.x).toBeCloseTo(plot.x, 0)
        expect(c!.x).toBeCloseTo(plot.x + plot.w, 0)
    })
    test('names a day as the readout does', async () => {
        const data = chart([{ x: '2026-07-01', y: 1 }, { x: '2026-07-03', y: 5 }])
        expect(words((await line(data)).svg)).toEqual(expect.arrayContaining(data.points.map(p => p.label)))
    })
    test('draws the trend on dates alone, and a chart of one point', async () => {
        const three = [{ x: '2026-07-01', y: 1 }, { x: '2026-07-02', y: 5 }, { x: '2026-07-03', y: 3 }]
        expect((await line(chart(three))).svg).toContain('stroke-dasharray')
        const named = await line(chart(three.map((r, i) => ({ ...r, x: 'abc'[i] }))))
        expect(named.svg).not.toContain('stroke-dasharray')
        expect(named.marks.map(m => m.key)).toEqual(['b', 'c', 'a'])
        const one = await line(chart(three.slice(0, 1)))
        expect(one.marks).toHaveLength(1)
        expect(one.svg).toContain('aria-roledescription="point"')
        expect(one.svg).not.toMatch(/NaN|undefined/)
    })
    test('a value that is no number has a place in time and no height, and leaves the others be', async () => {
        for (const values of [[0, Infinity, 2], [0, Infinity, 0], [1, NaN, 3], [Infinity, Infinity, Infinity]]) {
            const data = chart(values.map((_, i) => ({ x: `2026-07-0${i + 1}`, y: 1 })))
            values.forEach((v, i) => (data.points[i]!.value = v))
            const { svg, marks } = await line(data)
            expect(marks.map(m => Number.isFinite(m.x))).toEqual([true, true, true])
            expect(marks.map(m => Number.isFinite(m.y))).toEqual(values.map(Number.isFinite))
            expect(svg).not.toMatch(/NaN|undefined|Infinity/)
        }
    })
    test('names that are no dates are never walked as dates', async () => {
        const data = chart(['Todo', 'Doing', ''].map((x, i) => ({ x, y: i })))
        expect(words((await line(data)).svg)).toEqual(expect.arrayContaining(['Todo', 'Doing']))
    })
    test('weeks and months of trend end where the data does', async () => {
        for (const bin of ['week', 'month'] as const) {
            const data = chart([1, 2, 3, 4].map(m => ({ x: `2026-0${m}-05`, y: m * 10 })), { bin })
            const { svg } = await line(data)
            expect(svg).not.toMatch(/NaN|undefined/)
            expect(svg).toContain('stroke-dasharray')
        }
    })
})
