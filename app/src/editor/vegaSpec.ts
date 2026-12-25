// app/src/editor/vegaSpec.ts
//
// Reads a ```vega-lite fence's source into a spec that is safe and possible to draw inline, and says
// in one short line why a source cannot be drawn. The source is JSON, as Vega-Lite's own docs write
// it, or the same keys as YAML, which is easier to type in a note.
//
// Pure: no vega import, so it is testable under `bun test`.
import { parse, YAMLParseError } from 'yaml'
import { baseRef } from './plotData'

export type PlotSpec = Record<string, unknown>

/** The size of a plot whose spec gives none, and what `"container"` stands for: a fence has no
 *  sized container to measure before it draws. */
export const PLOT_WIDTH = 480
export const PLOT_HEIGHT = 280

/** The most points one `sequence` may generate. A plot column is a few hundred pixels wide, so this
 *  is far past what can be seen; a slipped step (`1e-9`) would otherwise freeze the app. */
const MAX_SEQUENCE = 100_000

/** A spec problem already worded for the reader. */
class PlotError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)

function readSource(source: string): unknown {
    try {
        return JSON.parse(source)
    } catch {
        // YAML, or broken JSON: YAML reads JSON too, and its errors carry a line.
    }
    try {
        return parse(source, { logLevel: 'error' })
    } catch (err) {
        const line = err instanceof YAMLParseError ? err.linePos?.[0].line : undefined
        throw new PlotError(line ? `cannot read line ${line}` : 'cannot read the spec')
    }
}

function checkData(data: Record<string, unknown>): void {
    if ('url' in data)
        throw new PlotError('data from a url is not loaded, put the rows in data.values')
    if ('base' in data && !baseRef(data.base))
        throw new PlotError('data.base takes the name of a base, like "[[Score History]]"')
    const seq = data.sequence
    if (!isObject(seq)) return
    const { start, stop, step = 1 } = seq
    if (typeof start !== 'number' || typeof stop !== 'number' || typeof step !== 'number') return
    const points = Math.abs((stop - start) / step)
    if (!(points <= MAX_SEQUENCE))
        throw new PlotError('the sequence has too many points, use a larger step')
}

const MARKS = new Set(
    (
        'arc area bar boxplot circle errorband errorbar geoshape line point rect rule square text ' +
        'tick trail'
    ).split(' '),
)

function checkMark(mark: unknown): void {
    const type = isObject(mark) ? mark.type : mark
    if (type === 'image') throw new PlotError('image marks are not drawn')
    if (typeof type !== 'string' || !MARKS.has(type)) throw new PlotError(`unknown mark: ${String(type)}`)
}

/** Check every view of a spec, at any depth (layers, facets, lookups), never inside its rows. */
function walk(node: unknown): void {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!isObject(node)) return
    if (isObject(node.data)) checkData(node.data)
    if ('mark' in node) checkMark(node.mark)
    for (const [key, child] of Object.entries(node))
        if (key !== 'values' && key !== 'datasets' && key !== 'config') walk(child)
}

/** The spec a fence's source holds. Throws a PlotError when there is nothing that can be drawn. */
export function readPlotSpec(source: string): PlotSpec {
    if (!source.trim()) throw new PlotError('the spec is empty')
    const spec = readSource(source)
    if (!isObject(spec)) throw new PlotError('the spec is not a set of keys like data and mark')
    walk(spec)
    const sized = { ...spec }
    if (sized.width === 'container') sized.width = PLOT_WIDTH
    if (sized.height === 'container') sized.height = PLOT_HEIGHT
    return sized
}

/** Whether a spec is one plot, not a row or grid of them, so it can take a plot's whole width. */
export function isSinglePlot(spec: PlotSpec): boolean {
    if (!('mark' in spec || 'layer' in spec)) return false
    const encoding = isObject(spec.encoding) ? spec.encoding : {}
    return !('column' in encoding || 'facet' in encoding)
}

/** One short line saying why a plot could not be drawn. Vega quotes the whole spec back in its
 *  messages, so anything from the first brace on is dropped. */
export function plotErrorLine(err: unknown): string {
    const raw = (err instanceof Error ? err.message : String(err)).trim()
    if (err instanceof PlotError) return raw
    if (/^Invalid specification/.test(raw)) return 'the spec has no mark, layer or other view to draw'
    // vega-lite reads into a spec before checking it, so a missing part surfaces as a TypeError.
    if (err instanceof TypeError) return 'could not draw this plot, check its mark and encoding'
    const line = raw.split('\n')[0]!.replace(/\s*[[{].*$/, '').replace(/[.:]$/, '')
    return line || 'could not draw this plot'
}
