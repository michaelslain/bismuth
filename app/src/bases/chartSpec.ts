// The Vega-Lite spec a `line` base is drawn from. Colours, fonts and rules come from the
// theme's config (editor/vegaTheme.ts), the same one a ```vega-lite plot in a note is drawn with, so
// a spec here says only what is plotted.
//
// Pure: no DOM, no vega import, so it is testable under `bun test`.
import type { ChartData } from '../../../core/src/bases/chart'
import { axisName, valueAxisName } from '../../../core/src/bases/chartText'
import { dayDiff, monthDiff, trendAt, type TrendFit } from '../../../core/src/bases/trend'
import { addDaysISO, binKey, type Bin } from '../../../core/src/dates'
import { hasPlotMath } from '../editor/plotData'
import type { PlotSpec } from '../editor/vegaSpec'

/** The box a chart is drawn in, in pixels, and how wide one letter of its text is. */
export type ChartBox = { width: number; height: number; letter: number }

/** The layer whose marks a pointer or a key can reach: one mark a bucket, its `key` in the row. */
export const BUCKETS = 'buckets'

/** Midnight where the reader is: a bare ISO date read as a date is midnight UTC, the day before in
 *  half the world. */
const at = (iso: string): number => new Date(`${iso.slice(0, 10)}T00:00:00`).getTime()

/** The same midnight as an axis takes it: vega-lite writes a number out as `datetime(ms)`, which the
 *  interpreter the plots run on reads as a year. */
const calendarDay = (iso: string) => {
    const [year, month, date] = iso.slice(0, 10).split('-').map(Number)
    return { year, month, date }
}

const addMonths = (iso: string, n: number): string => {
    const months = Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1 + n
    return `${String(Math.floor(months / 12)).padStart(4, '0')}-${String((months % 12) + 1).padStart(2, '0')}-01`
}

/** How a bucket's date reads, as core's `binLabel` writes it. */
const dateFormat = (bin: Bin): string => (bin === 'month' ? '%b %Y' : '%b %-d')

type TickStep = { unit: Bin | 'year'; n: number }

const TICK_STEPS: TickStep[] = [
    { unit: 'day', n: 1 },
    { unit: 'day', n: 2 },
    { unit: 'week', n: 1 },
    { unit: 'week', n: 2 },
    { unit: 'month', n: 1 },
    { unit: 'month', n: 3 },
    ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].map(n => ({ unit: 'year' as const, n })),
]

const ORDER: TickStep['unit'][] = ['day', 'week', 'month', 'year']

/** Stops once there are more than `max`, and at a date that sorts before the last one: past the year
 *  9999 a date is a letter longer, and would never reach `last`. */
function ticksBy({ unit, n }: TickStep, first: string, last: string, max: number): string[] {
    const months = unit === 'year' ? n * 12 : n
    const byMonth = unit === 'month' || unit === 'year'
    const start = !byMonth
        ? binKey(first, unit as Bin)
        : // A quarter or a decade starts where the calendar's does.
          addMonths('0000-01-01', Math.floor(monthDiff('0000-01-01', first) / months) * months)
    const out: string[] = []
    let before = ''
    for (let t = start; t <= last && t > before && out.length <= max; ) {
        if (t >= first) out.push(t)
        before = t
        t = byMonth ? addMonths(t, months) : addDaysISO(t, unit === 'week' ? n * 7 : n)
    }
    return out
}

/** The dates named under a time axis: whole days, Mondays, months or years, the finest that puts at
 *  most `max` of them between the first bucket and the last, and never finer than the buckets. A
 *  tick is a date a bucket can have, which vega's own weeks (from Sunday) are not. */
export function timeTicks(
    first: string,
    last: string,
    bin: Bin,
    max: number,
): { dates: string[]; format: string } {
    const days = dayDiff(first, last)
    const about = { day: 1, week: 7, month: 30.4, year: 365 }
    for (const step of TICK_STEPS) {
        if (ORDER.indexOf(step.unit) < ORDER.indexOf(bin)) continue
        // Counted before it is walked: a day step over centuries would be a long walk.
        if (days / (about[step.unit] * step.n) > max + 1) continue
        const dates = ticksBy(step, first, last, max)
        if (dates.length > max) continue
        if (dates.length === 0) break
        return {
            dates,
            format: step.unit === 'year' ? '%Y' : dateFormat(step.unit),
        }
    }
    return { dates: [first], format: dateFormat(bin) }
}

/** Whether the value axis starts at zero: always, unless every value sits far enough from it that
 *  the axis would be mostly empty. */
export function fromZero(values: number[]): boolean {
    const min = Math.min(...values)
    const max = Math.max(...values)
    if (min === max || (min <= 0 && max >= 0)) return true
    const [near, far] = min > 0 ? [min, max] : [-max, -min]
    return near <= 0.5 * far
}

/** The value axis's numbers: one for each 40 pixels of its height, about eight at most however tall the
 *  pane, and whole when every value is. */
const valueTicks = (values: number[], height: number) => ({
    tickCount: Math.max(2, Math.min(8, Math.round(height / 40))),
    ...(values.every(Number.isInteger) && { tickMinStep: 1 }),
})

/** Room for a name on an axis, as a share of the side it takes it from. A name with math in it is
 *  never cut, since that would cut its closing `$`. */
const labelLimit = (side: number, names: string[]) => ({
    labelLimit: hasPlotMath(names) ? 0 : Math.round(side * 0.4),
})

function timeAxis(first: string, last: string, bin: Bin, box: ChartBox) {
    // A date and the gap after it: `May 2026` and two letters.
    const max = Math.max(2, Math.floor(box.width / (10 * box.letter)))
    const { dates, format } = timeTicks(first, last, bin, max)
    return { values: dates.map(calendarDay), format, labelOverlap: true }
}

/** The trend, from the first bucket to the last and no further. */
function trendLayer(fit: TrendFit, first: string, last: string, y: (field: string) => object) {
    const span =
        fit.unit === 'month' ? monthDiff(first, last) : dayDiff(first, last) / (fit.unit === 'week' ? 7 : 1)
    return {
        data: { values: [{ at: at(first), to: at(last), from: trendAt(fit, 0), until: trendAt(fit, span) }] },
        mark: { type: 'rule', strokeDash: [2, 4] },
        encoding: { x2: { field: 'to' }, y: y('from'), y2: { field: 'until' } },
    }
}

export function lineSpec(data: ChartData, fit: TrendFit | null, box: ChartBox): PlotSpec {
    const { points } = data
    const values = points.map(p => p.value).filter(Number.isFinite)
    const origin = points[0]!.key
    const last = points.at(-1)!.key
    const rows = points.map(p => ({
        key: p.key,
        at: data.isDate ? at(p.key) : p.label,
        // `price / 0` is a gap in the line: nothing on the axis is its height.
        value: Number.isFinite(p.value) ? p.value : null,
    }))
    const title = axisName(data.x, data.isDate, data.bin) || null
    const x = data.isDate
        ? { field: 'at', type: 'temporal', title, axis: timeAxis(origin, last, data.bin, box) }
        : {
              field: 'at',
              type: 'nominal',
              sort: null,
              title,
              axis: { labelOverlap: true, ...labelLimit(box.height, points.map(p => p.label)) },
          }
    const y = (field: string) => ({
        field,
        type: 'quantitative',
        title: valueAxisName(data.aggregate, data.y),
        // Nothing but zeros has no span of its own to draw an axis over.
        scale: values.every(v => v === 0) ? { domain: [0, 1] } : { zero: fromZero(values) },
        axis: valueTicks(values, box.height),
    })
    // A dot a point, while they stand clear of each other: two dots' width apart.
    const dots = points.length === 1 || box.width / points.length >= 12
    return {
        width: box.width,
        height: box.height,
        autosize: { type: 'fit', contains: 'padding' },
        data: { values: rows },
        encoding: { x },
        layer: [
            ...(fit ? [trendLayer(fit, origin, last, y)] : []),
            { name: BUCKETS, mark: 'line', encoding: { y: y('value') } },
            ...(dots ? [{ mark: 'point', encoding: { y: y('value') } }] : []),
        ],
    }
}
