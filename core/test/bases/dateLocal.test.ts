import { afterAll, describe, expect, test } from 'bun:test'
import { addDaysISO, dateCellText, todayISO } from '../../src/dates'
import { evaluate } from '../../src/bases/evaluate'
import { passesFilter } from '../../src/bases/filters'
import { parseExpr } from '../../src/bases/parser'
import { EMPTY_FILE, type EvalContext } from '../../src/bases/types'

// `date()` of a day alone is that day where the person is, west and east of UTC alike. Restored
// afterwards: the gate runs test files in shared workers, and a leaked TZ skews others.
const PRIOR_TZ = process.env.TZ
const setZone = (tz: string | undefined) => {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
}
afterAll(() => setZone(PRIOR_TZ))

const ctx = (note: Record<string, unknown>): EvalContext => ({
    file: { ...EMPTY_FILE, name: 'n', basename: 'n', path: 'n.md' },
    note,
    formula: {},
})

describe.each(['America/Los_Angeles', 'UTC', 'Pacific/Auckland'])('in %s', tz => {
    const run = (expr: string, note: Record<string, unknown> = {}) => {
        setZone(tz)
        return evaluate(parseExpr(expr), ctx(note))
    }
    const keeps = (expr: string, due: string) => {
        setZone(tz)
        return passesFilter(expr, ctx({ due }))
    }

    test('a task due today is due today, not overdue', () => {
        setZone(tz)
        const today = todayISO()
        expect(keeps('date(due) < today()', today)).toBe(false)
        expect(keeps('date(due) == today()', today)).toBe(true)
        expect(keeps('date(due) < today()', addDaysISO(today, -1))).toBe(true)
        expect(keeps('date(due) > today()', addDaysISO(today, 1))).toBe(true)
    })

    test('it keeps its day when it is formatted, shown or read back from text', () => {
        expect(run('date("2026-10-07").format("YYYY-MM-DD")')).toBe('2026-10-07')
        expect(dateCellText(run('date("2026-10-07")') as Date)).toBe('2026-10-07')
        expect(run('date("2026-10-07").toString().slice(0, 10)')).toBe('2026-10-07')
        expect(run('date(date("2026-10-07T14:30").toString()) == date("2026-10-07T14:30")')).toBe(true)
    })

    test('a time with a zone is that moment', () => {
        expect((run('date("2026-10-07T00:00:00Z")') as Date).toISOString()).toBe('2026-10-07T00:00:00.000Z')
    })
})

test('text that is no date matches nothing and has no cell', () => {
    expect(passesFilter('file.name.contains(date(due))', ctx({}))).toBe(false)
    expect(dateCellText(new Date(NaN))).toBe('')
})
