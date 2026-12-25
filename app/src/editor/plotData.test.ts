import { describe, expect, test } from 'bun:test'
import { parseBaseFile } from '../../../core/src/bases/parse'
import type { Row } from '../../../core/src/bases/types'
import { DEFAULT_INKS } from './diagramInks'
import { fillPlotData, hasPlotMath, plotBases, plotRows, splitPlotMath } from './plotData'
import { drawPlot } from './vegaDraw'
import { readPlotSpec } from './vegaSpec'

const layered = {
    data: { base: '[[Score History]]' },
    layer: [{ mark: 'line' }, { data: { base: '[[Goals]]' }, mark: 'rule' }],
    facet: { field: 'team', type: 'nominal' },
    spec: {
        data: { base: '[[Score History]]' },
        transform: [{ lookup: 'team', from: { data: { base: '[[Teams]]' }, key: 'team' } }],
        mark: 'bar',
    },
    hconcat: [{ data: { base: '[[Side]]' }, mark: 'bar' }],
}

const row = (name: string, note: Record<string, unknown>): Row => ({
    file: {
        name,
        basename: name,
        path: `games/${name}.md`,
        folder: 'games',
        ext: 'md',
        size: 0,
        ctime: 0,
        mtime: 0,
        tags: [],
        links: [],
    },
    note,
    formula: {},
})

describe('bases a spec names', () => {
    test('found at every depth, in order, once each', () => {
        expect(plotBases(layered)).toEqual([
            '[[Score History]]',
            '[[Goals]]',
            '[[Teams]]',
            '[[Side]]',
        ])
    })

    test('an unquoted link in YAML is a base too, and rows are never searched', () => {
        const spec = readPlotSpec('data: {base: [[Score History]]}\nmark: line')
        expect(plotBases(spec)).toEqual(['[[Score History]]'])
        expect(plotBases({ data: { values: [{ data: { base: '[[No]]' } }] } })).toEqual([])
    })

    test('rows go in as data.values, the rest of data stays, and the spec is left alone', () => {
        const spec = { data: { base: '[[A]]', format: { parse: { d: 'date' } } }, mark: 'bar' }
        const before = JSON.stringify(spec)
        expect(fillPlotData(spec, () => [{ d: '2026-01-01' }])).toEqual({
            data: { format: { parse: { d: 'date' } }, values: [{ d: '2026-01-01' }] },
            mark: 'bar',
        })
        expect(JSON.stringify(spec)).toBe(before)
        const deep = JSON.stringify(layered)
        fillPlotData(layered, () => [])
        expect(JSON.stringify(layered)).toBe(deep)
    })

    test('an address is still refused, beside a base or alone, and a base needs a name', () => {
        expect(() => readPlotSpec('{"data":{"base":"[[A]]","url":"x.csv"},"mark":"bar"}')).toThrow(
            'data from a url',
        )
        expect(() => readPlotSpec('{"layer":[{"data":{"url":"x.csv"},"mark":"bar"}]}')).toThrow(
            'data from a url',
        )
        expect(() => readPlotSpec('{"data":{"base":3},"mark":"bar"}')).toThrow('name of a base')
    })
})

describe('a base as a plot reads it', () => {
    const { config } = parseBaseFile(
        '{"view":"table","formulas":{"net":"wins - losses"},"filters":"wins > 0","sort":[{"property":"wins","direction":"DESC"}]}',
        { name: 'Score History', path: 'Score History.base.jsonl' },
    )
    const rows = [
        row('one', { wins: 1, losses: 3, 'my score': 7 }),
        row('none', { wins: 0, losses: 1 }),
        row('two', { wins: 5, losses: 1, name: 'mine', path: 'kept' }),
    ]

    test('filtered, sorted, with formulas by name and the note name only where free', () => {
        expect(plotRows(config, rows)).toEqual([
            { wins: 5, losses: 1, name: 'mine', path: 'kept', net: 4 },
            { wins: 1, losses: 3, 'my score': 7, net: -2, name: 'one', path: 'games/one.md' },
        ])
    })

    const spec = JSON.stringify({
        data: { base: '[[Score History]]' },
        mark: 'bar',
        encoding: {
            x: { field: 'name', type: 'nominal' },
            y: { field: 'my score', type: 'quantitative' },
        },
    })

    test('a property with a space in its name draws its value', async () => {
        const svg = await drawPlot(spec, DEFAULT_INKS, {
            '[[Score History]]': [{ name: 'one', 'my score': 7 }],
        })
        expect(svg).toContain('my score: 7')
    })

    test('no rows draws an empty plot', async () => {
        const svg = await drawPlot(spec, DEFAULT_INKS, { '[[Score History]]': [] })
        expect(svg).toStartWith('<svg')
        expect(svg).not.toContain('my score: ')
    })

    test('rows nobody read are a missing base, never an empty plot', async () => {
        await expect(drawPlot(spec, DEFAULT_INKS)).rejects.toThrow('no base called Score History')
    })
})

describe('math in a plot', () => {
    test('text and math runs', () => {
        expect(splitPlotMath('$N$ tickets')).toEqual([
            { math: true, value: 'N' },
            { math: false, value: ' tickets' },
        ])
        expect(splitPlotMath('rate $r$ per $t$')).toEqual([
            { math: false, value: 'rate ' },
            { math: true, value: 'r' },
            { math: false, value: ' per ' },
            { math: true, value: 't' },
        ])
    })

    test('a lone or escaped dollar is a dollar', () => {
        expect(splitPlotMath('cost $5')).toEqual([{ math: false, value: 'cost $5' }])
        expect(splitPlotMath('$5 to $10')).toEqual([{ math: false, value: '$5 to $10' }])
        expect(splitPlotMath('\\$x\\$')).toEqual([{ math: false, value: '$x$' }])
        expect(splitPlotMath('')).toEqual([])
    })

    test('found anywhere in a spec, rows included', () => {
        expect(hasPlotMath({ $schema: 'x', title: 'cost $5' })).toBe(false)
        expect(hasPlotMath({ layer: [{ encoding: { y: { title: '$y$' } } }] })).toBe(true)
        expect(hasPlotMath({ data: { values: [{ label: '$\\mu$' }] } })).toBe(true)
    })

    test('vega leaves more room only for a plot with math', async () => {
        const size = async (title: string) => {
            const spec = {
                data: { values: [{ a: 1 }] },
                mark: 'point',
                encoding: { y: { field: 'a', type: 'quantitative', title } },
            }
            const svg = await drawPlot(JSON.stringify(spec), DEFAULT_INKS)
            return Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg)![1])
        }
        expect(await size('$n$')).toBeGreaterThan(await size('nnn'))
    })
})

test('a link in a row reads as the name it shows', () => {
    const { config, rows } = parseBaseFile(
        '{"type":"base","view":"table","formulas":{"to":"link(\\"a/Sub/Note.md\\")"}}\n{"at":"[[x/Plan|the plan]]","all":["[[A]]","b"]}\n',
        { name: 'L', path: 'L.base.jsonl' },
    )
    expect(plotRows(config, rows)[0]).toMatchObject({ to: 'Note', at: 'the plan', all: ['A', 'b'] })
})
