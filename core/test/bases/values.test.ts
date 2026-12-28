import { test, expect, describe, beforeAll, afterAll } from 'bun:test'
import { compare, looseEquals, type Link } from '../../src/bases/values'
import { evaluate } from '../../src/bases/evaluate'
import { parseExpr } from '../../src/bases/parser'
import { passesFilter } from '../../src/bases/filters'
import type { EvalContext } from '../../src/bases/types'
import { addDaysISO, todayISO } from '../../src/dates'

function link(path: string, display?: string): Link {
    return display === undefined
        ? { __link: true, path }
        : { __link: true, path, display }
}

test('looseEquals: link without display is not equal to undefined (either arg order)', () => {
    const a = link('note.md')
    expect(looseEquals(a, undefined)).toBe(false)
    expect(looseEquals(undefined, a)).toBe(false)
})

test('looseEquals: link with display equals its display text (either arg order)', () => {
    const a = link('note.md', 'My Note')
    expect(looseEquals(a, 'My Note')).toBe(true)
    expect(looseEquals('My Note', a)).toBe(true)
})

test('looseEquals: link equals its path (either arg order)', () => {
    const a = link('note.md')
    expect(looseEquals(a, 'note.md')).toBe(true)
    expect(looseEquals('note.md', a)).toBe(true)
})

test('a link equals a property written as that wikilink, as in Obsidian', () => {
    const people: Link = { __link: true, path: 'People' }
    expect(looseEquals(people, '[[People]]')).toBe(true)
    expect(looseEquals('[[People|them]]', people)).toBe(true)
    expect(looseEquals(people, '[[Categories/People]]')).toBe(true)
    expect(looseEquals(people, '[[People#Work]]')).toBe(true)
    expect(looseEquals(people, '[[Places]]')).toBe(false)
    expect(looseEquals(people, 'People and more')).toBe(false)
    expect(looseEquals({ __link: true, path: 'Categories/People' } as Link, { __link: true, path: 'People' } as Link)).toBe(true)
})

test('an embedding note`s this compares like a link to that note, as Obsidian`s this is the host file', () => {
    const kyoto = { loc: ['[[Kyoto]]'], file: { name: 'Kyoto', path: 'References/Kyoto.md', tags: [] } }
    expect(looseEquals('[[Kyoto]]', kyoto)).toBe(true)
    expect(looseEquals(kyoto, link('Kyoto'))).toBe(true)
    expect(looseEquals('[[Osaka]]', kyoto)).toBe(false)
    expect(looseEquals(kyoto.file, '[[References/Kyoto]]')).toBe(true)
    expect(looseEquals({ a: 1 }, '[[Kyoto]]')).toBe(false)
})

describe('a Date against date text', () => {
    // A zone off UTC, so local midnight and UTC midnight differ.
    let zone: string | undefined
    beforeAll(() => {
        zone = process.env.TZ
        process.env.TZ = 'America/New_York'
    })
    afterAll(() => {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
    })

    const startOfToday = () => {
        const d = new Date()
        d.setHours(0, 0, 0, 0)
        return d
    }

    test('past, today and future text order and equal against today(), in both operand orders', () => {
        const today = startOfToday()
        const cases = [
            [addDaysISO(todayISO(), -1), -1],
            [todayISO(), 0],
            [addDaysISO(todayISO(), 1), 1],
            ['2099-01-01', 1],
        ] as const
        for (const [text, sign] of cases) {
            expect(Math.sign(compare(text, today))).toBe(sign)
            expect(Math.sign(compare(today, text))).toBe(sign === 0 ? 0 : -sign)
            expect(looseEquals(text, today)).toBe(sign === 0)
            expect(looseEquals(today, text)).toBe(sign === 0)
        }
    })

    test('a time in the text counts, local without a zone', () => {
        const noon = new Date(2026, 0, 15, 12, 0)
        expect(looseEquals('2026-01-15T12:00', noon)).toBe(true)
        expect(looseEquals('2026-01-15 12:00:00', noon)).toBe(true)
        expect(looseEquals('2026-01-15T17:00Z', noon)).toBe(true)
        expect(looseEquals('2026-01-15T13:00-04:00', noon)).toBe(true)
        expect(compare('2026-01-15T11:59', noon)).toBeLessThan(0)
        expect(compare('2026-01-15', noon)).toBeLessThan(0)
        expect(looseEquals('2026-01-15', new Date(2026, 0, 15))).toBe(true)
    })

    test('other text, a day its month lacks included, compares as text', () => {
        const day = new Date(2026, 2, 2)
        for (const text of ['2026-02-30', '2026-02-30T00:00', '2026-03-02T25:00', '2026-3-2', 'soon', '']) {
            expect(looseEquals(text, day)).toBe(false)
            expect(looseEquals(day, text)).toBe(false)
            expect(compare(text, day)).toBe(text.localeCompare(String(day)))
            expect(compare(day, text)).toBe(String(day).localeCompare(text))
        }
    })

    test('filters give the right rows', () => {
        const rows = [addDaysISO(todayISO(), -1), todayISO(), addDaysISO(todayISO(), 1), undefined]
        const passing = (filter: string) =>
            rows.flatMap((due, i) =>
                passesFilter(filter, { note: { due }, formula: {} } as unknown as EvalContext) ? [i] : [],
            )
        expect(passing('note.due == today()')).toEqual([1])
        expect(passing('today() == note.due')).toEqual([1])
        expect(passing('note.due != today()')).toEqual([0, 2, 3])
        expect(passing('note.due < today()')).toEqual([0])
        expect(passing('today() > note.due')).toEqual([0])
        expect(passing('note.due > today()')).toEqual([2])
        expect(passing('note.due <= today()')).toEqual([0, 1])
        // A date alone is its midnight, so today's is before now().
        expect(passing('note.due < now()')).toEqual([0, 1])
    })

    test('text that names no date is neither before nor after one, and a file time compares as its moment', () => {
        const passes = (value: unknown, filter: string) =>
            passesFilter(filter, { note: { due: value }, formula: {} } as unknown as EvalContext)
        for (const text of ['', 'soon', '[[Trip]]'])
            for (const op of ['<', '<=', '>', '>=']) {
                expect(passes(text, `note.due ${op} today()`)).toBe(false)
                expect(passes(text, `today() ${op} note.due`)).toBe(false)
            }
        expect(passes('2020-01-01', 'note.due < date("not a date")')).toBe(false)
        expect(passes('Jan 5, 2020', 'note.due < today()')).toBe(true)
        expect(passes('Jan 5, 2099', 'note.due < today()')).toBe(false)
        expect(passes(Date.now(), 'note.due >= today()')).toBe(true)
        expect(passes(Date.now() - 3 * 86_400_000, 'note.due >= today()')).toBe(false)
    })

    test('whole days from a midnight land on a midnight across a clock change', () => {
        const at = (src: string) => evaluate(parseExpr(src), { note: {}, formula: {} } as unknown as EvalContext)
        // New York moves its clocks on 8 March 2026.
        const start = 'date("2026-03-05T00:00:00")'
        for (const src of [`${start} + "7d"`, `"1w" + ${start}`, `${start}.plus("7d")`])
            expect(at(src)).toEqual(new Date(2026, 2, 12))
        const end = 'date("2026-03-12T00:00:00")'
        for (const src of [`${end} - "7d"`, `${end}.minus("1w")`]) expect(at(src)).toEqual(new Date(2026, 2, 5))
        // Hours, and a time that is no midnight, move by the clock.
        expect(at(`${start} + "168h"`)).toEqual(new Date(2026, 2, 12, 1))
        expect(at('date("2026-03-05T12:00:00") + "7d"')).toEqual(new Date(2026, 2, 12, 13))
    })
})
