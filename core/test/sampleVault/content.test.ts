import { describe, expect, test } from 'bun:test'
import { basename } from 'node:path'
import { parseFrontmatter } from '../../src/frontmatter'
import { addDaysISO } from '../../src/dates'
import { CHART_PDF, sampleVaultFiles } from '../../src/sampleVault/content'

// a day in every month of a year, the first and the last of some among them
const DAYS = ['2027-01-03', '2027-01-31', '2027-02-28', ...Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, '0')}-14`), '2028-02-29', '2027-12-31']

describe.each(DAYS)('the sample vault made on %s', today => {
    const files = sampleVaultFiles(today)
    const names = new Set([...Object.keys(files), CHART_PDF].map(f => basename(f).replace(/\.(md|base\.jsonl)$/, '')))
    const objects = Object.entries(files)
        .filter(([f]) => f.startsWith('objects/'))
        .map(([, text]) => parseFrontmatter(text).data as Record<string, unknown>)

    test('every link leads to a file of the vault', () => {
        const dead = Object.entries(files).flatMap(([f, text]) => [...text.matchAll(/\[\[([^\]|#]+)/g)].filter(m => !names.has(m[1]!)).map(m => `${f}: ${m[1]}`))
        expect(dead).toEqual([])
    })
    test('every column of the board has cards', () => {
        for (const status of ['to find', 'next', 'seen']) expect(objects.filter(o => o.status === status).length).toBeGreaterThan(1)
        expect(objects).toHaveLength(26)
    })
    test('nights are behind today and the club talk is ahead of it', () => {
        const nights = Object.keys(files).filter(f => f.startsWith('nights/')).map(f => basename(f, '.md'))
        expect(nights).toHaveLength(12)
        for (const n of nights) expect(n < today && n > addDaysISO(today, -100)).toBe(true)
        for (const [, due] of files['Club talk.md']!.matchAll(/\[due (\S+)\]/g)) expect(due! >= today).toBe(true)
    })
    test('something is on the home page calendar in the next four days', () => {
        const rows = files['Calendar.base.jsonl']!.trim().split('\n').slice(1)
        const soon = Array.from({ length: 4 }, (_, i) => addDaysISO(today, i))
        expect(rows.some(r => soon.some(d => r.includes(d)))).toBe(true)
    })
    test('evenings out start after dark, and the weekend is a Saturday to come', () => {
        const rows = files['Calendar.base.jsonl']!.trim().split('\n').slice(1).map(r => JSON.parse(r) as Record<string, string>)
        const out = rows.filter(r => r.category === 'Observing')
        expect(out.length).toBe(14)
        for (const r of out) {
            const [, month] = r.date!.split('-').map(Number)
            expect(r.startTime! >= (month! > 4 && month! < 9 ? '22:00' : month! > 2 && month! < 11 ? '20:30' : '19:00')).toBe(true)
            expect(r.startTime! < r.endTime! && /^\d\d:\d\d$/.test(r.endTime!)).toBe(true)
        }
        const weekend = rows.find(r => r.title === 'Dark sky weekend')!
        expect(new Date(`${weekend.date}T00:00Z`).getUTCDay()).toBe(6)
        expect(weekend.date! > addDaysISO(today, 4)).toBe(true)
    })
    test('no text shows a gap where a value was meant to be', () => {
        for (const [f, text] of Object.entries(files)) expect(`${f} ${/undefined|NaN|null|\[object O/.exec(text)?.[0] ?? ''}`).toBe(`${f} `)
    })
})

test('the theme and the keys of the machine are the ones asked for', () => {
    const mac = sampleVaultFiles('2027-01-03', { theme: 'paper', mac: true })
    expect(mac['.settings']).toContain('theme: paper')
    expect(mac['Start here.md']).toContain('Cmd+Shift+O')
    expect(sampleVaultFiles('2027-01-03')['Start here.md']).toContain('Ctrl+Shift+O')
})
