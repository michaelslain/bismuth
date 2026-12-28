// core/test/gcal/colors.test.ts
// Bismuth category color (hex OR theme token) → nearest Google event colorId.
import { test, expect } from 'bun:test'
import { nearestGoogleColorId, categoryColorId } from '../../src/gcal/colors'

test('hex → nearest Google event color', () => {
    expect(nearestGoogleColorId('#d50000')).toBe('11') // red → Tomato
    expect(nearestGoogleColorId('#3f51b5')).toBe('9') // blue → Blueberry
    expect(nearestGoogleColorId('#fbbc04')).toBe('5') // gold → Banana
    expect(nearestGoogleColorId(undefined)).toBeUndefined()
    expect(nearestGoogleColorId('not-a-hex')).toBeUndefined()
})

test('theme swatch tokens resolve to a sensible Google color', () => {
    expect(categoryColorId('blue')).toBe('1') // #8fa3d3 → Lavender
    expect(categoryColorId('gold')).toBe('6') // #cbb27e → Tangerine
    expect(categoryColorId('rose')).toBe('4') // #ce93ae → Flamingo
    expect(categoryColorId('green')).toBe('2') // #a3be8c → Sage
    expect(categoryColorId('#ff2600')).toBe('11') // custom hex passes through → Tomato
    expect(categoryColorId(undefined)).toBeUndefined()
})

test('the `accent` token resolves via the active theme', () => {
    expect(categoryColorId('accent', 'paper')).toBe('10') // #4E7F73 → Basil
    expect(categoryColorId('accent', 'cathode')).toBe('7') // #35F0E0 → Peacock
    expect(categoryColorId('accent', 'riso')).toBe('9') // #2E36A8 → Blueberry
    expect(categoryColorId('accent')).toBe('2') // default ink accent #93BDB0 → Sage
})

test('a settings accent override beats the theme accent; an unreadable one is ignored', () => {
    expect(categoryColorId('accent', 'ink', undefined, '#dc2127')).toBe('11')
    expect(
        categoryColorId('accent', 'ink', { ink: '#51b749' }, '#dc2127'),
    ).toBe('11')
    expect(categoryColorId('accent', 'paper', undefined, 'rgb(1,2,3)')).toBe(
        categoryColorId('accent', 'paper'),
    )
})

test('toGoogle sets colorId from the category via the color map', async () => {
    const { toGoogle } = await import('../../src/gcal/map')
    const body = toGoogle(
        {
            title: 'X',
            date: '2026-06-24',
            startTime: '09:00',
            category: 'Exams',
        },
        'America/Los_Angeles',
        { Exams: '11' },
    )
    expect(body.colorId).toBe('11')
    expect(
        toGoogle({ title: 'Y', date: '2026-06-24' }, 'America/Los_Angeles')
            .colorId,
    ).toBeUndefined()
})

test('a custom theme named after an Object.prototype key does not poison the accent', () => {
    expect(() => categoryColorId('accent', 'constructor')).not.toThrow()
    expect(categoryColorId('accent', 'valueOf')).toBe(
        categoryColorId('accent', 'ink'),
    )
    expect(categoryColorId('accent', 'toString', { toString: '#51b749' })).toBe(
        '10',
    )
})

test('an rgb() custom accent falls back to the ink accent instead of throwing', () => {
    expect(() =>
        categoryColorId('accent', 'dusk', { dusk: 'rgb(1,2,3)' }),
    ).not.toThrow()
    expect(categoryColorId('accent', 'dusk', { dusk: 'rgb(1,2,3)' })).toBe(
        categoryColorId('accent', 'ink'),
    )
    expect(categoryColorId('accent', 'dusk', { dusk: 'hsl(10 20% 30%)' })).toBe(
        categoryColorId('accent', 'ink'),
    )
})

test('categoryColorMap reads categories from a JSONL base config line', async () => {
    const { categoryColorMap } = await import('../../src/gcal/sync')
    const jsonl =
        JSON.stringify({
            type: 'base',
            views: [{ type: 'calendar' }],
            categories: [{ name: 'Exams', color: '#d50000' }],
        }) + '\n'
    expect(categoryColorMap(jsonl)).toEqual({ Exams: '11' })
    const md = `---\ntype: base\ncategories:\n  - name: Exams\n    color: '#d50000'\n---\n`
    expect(categoryColorMap(md)).toEqual({ Exams: '11' })
})

test('a stored `teal` maps to the Google colour of green, the same one every time', () => {
    expect(categoryColorId('teal')).toBe(categoryColorId('green'))
    expect(categoryColorId('teal')).toBeDefined()
})
