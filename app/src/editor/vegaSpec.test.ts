import { describe, expect, test } from 'bun:test'
import { PLOT_HEIGHT, PLOT_WIDTH, plotErrorLine, readPlotSpec } from './vegaSpec'

const why = (source: string): string => {
    try {
        readPlotSpec(source)
    } catch (err) {
        return plotErrorLine(err)
    }
    return 'no error'
}

describe('readPlotSpec', () => {
    test('JSON and YAML read to the same spec', () => {
        const json = '{\n\t"mark": "bar",\n\t"data": {"values": [{"a": 1}]}\n}'
        const yaml = 'mark: bar\ndata:\n  values:\n    - {a: 1}'
        expect(readPlotSpec(json)).toEqual(readPlotSpec(yaml))
    })
    test('a container size becomes the default size, a number stays', () => {
        expect(readPlotSpec('{"mark":"bar","width":"container","height":"container"}')).toMatchObject({
            width: PLOT_WIDTH,
            height: PLOT_HEIGHT,
        })
        expect(readPlotSpec('{"mark":"bar","width":200}').width).toBe(200)
    })
    test('a source that is not a spec says so', () => {
        expect(why('  ')).toBe('the spec is empty')
        expect(why('hello')).toBe('the spec is not a set of keys like data and mark')
        expect(why('{"mark": "bar",\n "data": {"values": [}')).toBe('cannot read line 2')
    })
    test('an address is refused at any depth, but a row may have a url column', () => {
        const refused = 'data from a url is not loaded, put the rows in data.values'
        expect(why('{"data":{"url":"a.csv"},"mark":"bar"}')).toBe(refused)
        expect(why('{"layer":[{"mark":"bar","data":{"url":"a.csv"}}]}')).toBe(refused)
        expect(
            why('{"mark":"bar","transform":[{"lookup":"a","from":{"data":{"url":"a.csv"},"key":"a"}}]}'),
        ).toBe(refused)
        expect(why('{"mark":"bar","data":{"values":[{"data":{"url":"x"}}]}}')).toBe('no error')
    })
    test('a sequence too long to draw is refused', () => {
        const seq = (step: number) =>
            JSON.stringify({ mark: 'line', data: { sequence: { start: 0, stop: 10, step } } })
        expect(why(seq(0.01))).toBe('no error')
        const refused = 'the sequence has too many points, use a larger step'
        expect(why(seq(1e-9))).toBe(refused)
        expect(why(seq(0))).toBe(refused)
    })
    test('an unknown or image mark is named', () => {
        expect(why('{"mark":"blob"}')).toBe('unknown mark: blob')
        expect(why('{"mark":{"type":"image"}}')).toBe('image marks are not drawn')
    })
})
