import { describe, expect, test } from 'bun:test'
import { DEFAULT_INKS } from './diagramInks'
import { drawPlot, scopePlot } from './vegaDraw'
import { plotErrorLine } from './vegaSpec'
import * as samples from './_diagramSamples'

const base = {
    data: { values: [{ a: 'x', b: 1 }, { a: 'y', b: 3 }] },
    mark: 'bar',
    encoding: { x: { field: 'a', type: 'nominal' }, y: { field: 'b', type: 'quantitative' } },
}
const draw = (spec: object) => drawPlot(JSON.stringify(spec), DEFAULT_INKS)
const why = (spec: object) => draw(spec).then(() => 'no error', plotErrorLine)

describe('drawPlot', () => {
    test.each(['LORENZ', 'FUNCTIONS', 'BARS', 'COLUMNS', 'MANY_COLUMNS', 'SCATTER', 'HEATMAP', 'PLOT_PIE'] as const)(
        '%s draws, with every mark placed',
        async name => {
            const svg = await drawPlot(samples[name], DEFAULT_INKS)
            expect(svg).toMatch(/^<svg[^>]* width="100%" style="max-width: [\d.]+px" viewBox=/)
            expect(svg).not.toMatch(/NaN|undefined/)
        },
    )
    test('names along the bottom are level when they fit, and upright when they do not', async () => {
        const turned = (svg: string) => /rotate\(-?\d+\)[^>]*>(february|wednesday)</.test(svg)
        expect(turned(await drawPlot(samples.COLUMNS, DEFAULT_INKS))).toBe(false)
        expect(turned(await drawPlot(samples.MANY_COLUMNS, DEFAULT_INKS))).toBe(true)
    })
    test('draws in the inks, and a spec keeps its own colour', async () => {
        const svg = await draw(base)
        expect(svg).toContain(`fill="${DEFAULT_INKS.ramp[0]}"`)
        expect(svg).toContain(`fill="${DEFAULT_INKS.muted}"`)
        expect(svg).not.toContain('fill="white"')
        expect(await draw({ ...base, mark: { type: 'bar', color: '#123456' } })).toContain('#123456')
    })
    test('an expression that fails is an error, not an empty plot', async () => {
        const calc = (calculate: string) => why({ ...base, transform: [{ calculate, as: 'c' }] })
        expect(await calc('nope(datum.b)')).toBe('Unrecognized function: nope')
        expect(await calc('pow(datum.b')).toBe('Unexpected end of input')
    })
    test('an expression cannot reach code outside the plot', async () => {
        const calc = (calculate: string) => why({ ...base, transform: [{ calculate, as: 'c' }] })
        expect(await calc("datum.a.constructor.constructor('return 1')()")).not.toBe('no error')
        expect(await calc('window')).not.toBe('no error')
    })
    test('draws with no eval, as the packaged app requires', async () => {
        const real = globalThis.Function
        globalThis.Function = (() => {
            throw new Error('eval blocked')
        }) as unknown as FunctionConstructor
        try {
            await drawPlot(samples.FUNCTIONS, DEFAULT_INKS)
        } finally {
            globalThis.Function = real
        }
    })
    test('a link on a mark is dropped', async () => {
        const svg = await draw({
            ...base,
            encoding: { ...base.encoding, href: { value: 'https://example.com/a' } },
        })
        expect(svg).not.toContain('example.com')
        expect(svg).not.toContain('<a ')
        expect(svg).not.toContain('</a>')
    })
})

test('two copies of a plot never share a clip path or gradient', async () => {
    const svg = await draw({
        ...base,
        mark: {
            type: 'bar',
            clip: true,
            color: { gradient: 'linear', stops: [{ offset: 0, color: 'red' }, { offset: 1, color: 'blue' }] },
        },
    })
    const ids = (s: string) => [...s.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]!)
    const refs = (s: string) => [...s.matchAll(/url\(#([^)]+)\)/g)].map(m => m[1]!)
    const [a, b] = [scopePlot(svg, 1), scopePlot(svg, 2)]
    expect(ids(a).length).toBeGreaterThan(1)
    expect(refs(a).every(r => ids(a).includes(r))).toBe(true)
    expect(ids(a).some(i => ids(b).includes(i))).toBe(false)
})
