import { resolveProperty } from '../../../core/src/bases/query'
import { formatValue } from '../../../core/src/bases/chartText'
import { toNumber } from '../../../core/src/bases/values'
import type { Row, ViewConfig } from '../../../core/src/bases/types'
import { rowName, rowText } from './rowText'

export type GaugeRow = {
    label: string
    /** Value over max; 0 when either is missing. Above 1 when the value is past its max. */
    share: number
    /** `42%` against 100, `21/36` against anything else, `—` with no number. */
    value: string
    level: 'ok' | 'warn' | 'stop'
    row: Row
}

const numberAt = (id: string | undefined, row: Row): number | undefined => {
    const v = id === undefined ? undefined : resolveProperty(id, row)
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return undefined
    const n = toNumber(v)
    return Number.isFinite(n) ? n : undefined
}

const bare = (id: string) => id.replace(/^(note|formula)\./, '')

/** What a note is called is its name even when it is a number, such as `1984`. */
const NAMES = new Set(['file.name', 'file.basename', 'file.path'])

/** The first column whose every written value is a number, else the one with the most numbers. */
function numberColumn(rows: Row[], columns: string[]): string | undefined {
    let most: { id: string; count: number } | undefined
    for (const id of columns) {
        const written = rows.map(r => rowText(id, r) !== '')
        const count = rows.filter(r => numberAt(id, r) !== undefined).length
        if (count && count === written.filter(Boolean).length) return id
        if (count > (most?.count ?? 0)) most = { id, count }
    }
    return most?.id
}

/** The columns a gauge reads: `x:` and `y:` when written, else the column of numbers beside the
 *  max, and the first of the others as the name. */
export function gaugeColumns(rows: Row[], view: ViewConfig, columns: string[]) {
    const same = (a: string, b: string | number | undefined) => typeof b === 'string' && bare(a) === bare(b)
    const others = columns.filter(c => !same(c, view.max))
    const y = view.y ?? numberColumn(rows, others.filter(c => !same(c, view.x) && !NAMES.has(c)))
    const x = view.x ?? others.find(c => !same(c, y)) ?? 'file.name'
    return { x, y }
}

/** One gauge per row: its value measured against `max`, a number or a property of the same row. */
export function gaugeRows(
    rows: Row[],
    view: ViewConfig,
    columns: string[],
    unitOf: (property: string) => string | undefined = () => undefined,
): GaugeRow[] {
    const { x, y } = gaugeColumns(rows, view, columns)
    const unit = y === undefined ? undefined : unitOf(bare(y))
    return rows.map(row => {
        const label = rowName(x, row)
        const n = numberAt(y, row)
        const max = typeof view.max === 'string' ? numberAt(view.max, row) : view.max
        if (n === undefined) return { label, share: 0, value: '—', level: 'ok', row }
        const ends = unit ? ` ${unit}` : ''
        if (max === undefined || max <= 0)
            return { label, share: 0, value: formatValue(n) + ends, level: 'ok', row }
        const share = n / max
        const past = (at: number | undefined) => at !== undefined && share * 100 >= at
        return {
            label,
            share,
            value: max === 100 && !unit ? `${formatValue(n)}%` : `${formatValue(n)}/${formatValue(max)}${ends}`,
            level: past(view.stop) ? 'stop' : past(view.warn) ? 'warn' : 'ok',
            row,
        }
    })
}
