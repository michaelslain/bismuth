import { test, expect, afterAll } from 'bun:test'
import { parseExpr } from '../../src/bases/parser'
import { evaluate } from '../../src/bases/evaluate'
import { buildChartData } from '../../src/bases/chart'
import { EMPTY_FILE } from '../../src/bases/types'
import type { EvalContext, Row } from '../../src/bases/types'

// A zone east of UTC: local midnight is the PREVIOUS day in UTC.
// Restored afterwards: the gate runs test files in shared workers, and a leaked TZ skews others.
const PRIOR_TZ = process.env.TZ
process.env.TZ = 'Pacific/Auckland'
afterAll(() => {
    if (PRIOR_TZ === undefined) delete process.env.TZ
    else process.env.TZ = PRIOR_TZ
})

const ctx: EvalContext = {
    file: { ...EMPTY_FILE, name: 'n', basename: 'n', path: 'n.md' },
    note: {},
    formula: {},
}

test('today().format() names the local calendar date east of UTC', () => {
    const n = new Date()
    const local = [
        n.getFullYear(),
        String(n.getMonth() + 1).padStart(2, '0'),
        String(n.getDate()).padStart(2, '0'),
    ].join('-')
    expect(evaluate(parseExpr('today().format()'), ctx)).toBe(local)
})

test('a Date at local midnight formats as its local date', () => {
    const d = new Date(2026, 5, 15, 0, 0, 0, 0)
    expect(
        evaluate(parseExpr('d.format()'), {
            ...ctx,
            note: { d },
        }),
    ).toBe('2026-06-15')
})

test('a chart binned on a Date-valued field uses the local day', () => {
    const row: Row = {
        file: { ...EMPTY_FILE, name: 'n', basename: 'n', path: 'n.md' },
        note: { when: new Date(2026, 5, 15, 0, 0, 0, 0) },
        formula: {},
    }
    const d = buildChartData([row], { type: 'bar', x: 'when' })
    expect(d.points.map(p => p.key)).toEqual(['2026-06-15'])
})
