// app/src/editor/plotData.ts
//
// What a ```vega-lite spec takes from outside its own source, and what is in its text: rows from a
// base (`data: {base: "[[Score History]]"}`, wherever a spec takes `data`), and `$…$` math. The app
// (diagramRender.ts) and `bismuth plot check` read the rows their own way and share the rest.
//
// Pure: no DOM, no vega, so it is testable under `bun test`.
import { runView } from '../../../core/src/bases/query'
import { normalizeStoredTaskRow } from '../../../core/src/bases/taskRow'
import { viewMode, type BaseConfig, type Row } from '../../../core/src/bases/types'
import { plainValue } from '../bases/rowText'
import { findInlineMath } from './inlineMath'
import type { PlotSpec } from './vegaSpec'

/** Each base a spec names, to the flat rows it yields. */
export type PlotRows = Record<string, Record<string, unknown>[]>

const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)

/** Keys whose values are rows or settings, never another view of the spec. */
const NOT_VIEWS = new Set(['values', 'datasets', 'config', 'usermeta'])

/** The base a `data.base` names, or null. An unquoted `[[Base]]` reads in YAML as a list in a
 *  list, so that spelling counts too. */
export function baseRef(value: unknown): string | null {
    if (typeof value === 'string') return value.trim() || null
    if (!Array.isArray(value)) return null
    const names = value.flat(Infinity)
    if (names.length === 0 || !names.every(n => typeof n === 'string')) return null
    return `[[${names.join(', ')}]]`
}

/** The line a plot shows when `ref` names no base. */
export const noBase = (ref: string): string =>
    `no base called ${ref.replace(/^\[\[/, '').replace(/\]\]$/, '')}`

/** A copy of `node` with `data` run over every `data` object that names a base. */
function mapBaseData(
    node: unknown,
    data: (ref: string, of: Record<string, unknown>) => unknown,
): unknown {
    if (Array.isArray(node)) return node.map(child => mapBaseData(child, data))
    if (!isObject(node)) return node
    return Object.fromEntries(
        Object.entries(node).map(([key, child]) => {
            if (NOT_VIEWS.has(key)) return [key, child]
            const ref = key === 'data' && isObject(child) ? baseRef(child.base) : null
            return [key, ref ? data(ref, child as Record<string, unknown>) : mapBaseData(child, data)]
        }),
    )
}

/** The bases a spec draws from, in the order it names them, once each. */
export function plotBases(spec: PlotSpec): string[] {
    const refs = new Set<string>()
    mapBaseData(spec, (ref, of) => {
        refs.add(ref)
        return of
    })
    return [...refs]
}

/** The spec with each base's rows as its `data.values`. */
export function fillPlotData(
    spec: PlotSpec,
    rowsOf: (ref: string) => Record<string, unknown>[],
): PlotSpec {
    return mapBaseData(spec, (ref, of) => {
        const { base: _base, ...rest } = of
        return { ...rest, values: rowsOf(ref) }
    }) as PlotSpec
}

/** A row as vega reads it: its properties and formulas by name, a link as the name it shows, and the note's `name` and `path`
 *  where no property has that name (vega would read a `file.name` key as a path into an object). */
function flatRow(row: Row): Record<string, unknown> {
    const flat = Object.fromEntries(
        Object.entries({ ...row.note, ...row.formula }).map(([k, v]) => [k, plainValue(v)]),
    )
    if (!('name' in flat)) flat.name = row.file.name
    if (!('path' in flat)) flat.path = row.file.path
    return flat
}

/** A base's resolved rows as a plot draws them: its formulas, filters, sort and limit applied, the
 *  way a ```query block over it shows them. */
export function plotRows(config: BaseConfig, rows: Row[]): Record<string, unknown>[] {
    const read = viewMode(config.view) === 'tasks' ? rows.map(normalizeStoredTaskRow) : rows
    return runView(config, read).groups.flatMap(g => g.rows).map(flatRow)
}

export type PlotMathPart = { math: boolean; value: string }

/** A line of a plot's text as its plain and math runs, by the rule notes use: a lone dollar stays
 *  text, and `\$` is a dollar. */
export function splitPlotMath(text: string): PlotMathPart[] {
    const parts: PlotMathPart[] = []
    const plain = (run: string) => {
        if (run) parts.push({ math: false, value: run.replace(/\\\$/g, '$') })
    }
    let at = 0
    for (const span of findInlineMath(text)) {
        plain(text.slice(at, span.from))
        parts.push({ math: true, value: span.inner })
        at = span.to
    }
    plain(text.slice(at))
    return parts
}

/** Whether any text a spec holds, its rows' included, has math in it. */
export function hasPlotMath(node: unknown): boolean {
    if (typeof node === 'string') return node.includes('$') && findInlineMath(node).length > 0
    if (Array.isArray(node)) return node.some(hasPlotMath)
    return isObject(node) && Object.values(node).some(hasPlotMath)
}
