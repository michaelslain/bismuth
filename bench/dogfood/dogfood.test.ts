import { describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { seedFiles, shiftDay } from './vault'
import { brief, ERRANDS, errandsFor, type Finding } from './errands'
import { appendFindings, knownProblems, LEDGER_HEADER } from './ledger'
import { parseKey, parsePoint } from './driver'

const CLI = join(import.meta.dir, '../../cli/src/index.ts')

describe('vault', () => {
    test('shiftDay crosses months', () => {
        expect(shiftDay('2026-12-30', 3)).toBe('2027-01-02')
        expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    })

    test('every seeded base is a valid base', () => {
        const dir = mkdtempSync(join(tmpdir(), 'dogfood-vault-'))
        try {
            const files = seedFiles('2026-12-19')
            for (const [rel, text] of Object.entries(files)) {
                mkdirSync(dirname(join(dir, rel)), { recursive: true })
                writeFileSync(join(dir, rel), text)
            }
            const bases = Object.entries(files).filter(([p, t]) => p.endsWith('.base.jsonl') || t.includes('type: base'))
            expect(bases.length).toBeGreaterThanOrEqual(3)
            for (const [rel] of bases) {
                const r = spawnSync(process.execPath, [CLI, 'base', 'validate', rel], { cwd: dir, env: { ...process.env, BISMUTH_VAULT: dir }, encoding: 'utf8' })
                expect(`${rel}: ${r.stdout}${r.stderr}`).toContain('"ok":true')
            }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    }, 60_000)

    test('the inbox carries due dates around the seed day', () => {
        expect(seedFiles('2026-12-19')['Inbox.md']).toContain('[due 2026-12-20]')
    })
})

describe('errands', () => {
    test('a day takes three distinct errands and a fortnight covers all of them', () => {
        const seen = new Set<string>()
        for (let i = 0; i < Math.ceil(ERRANDS.length / 3); i++) {
            const day = errandsFor(shiftDay('2026-12-19', i))
            expect(new Set(day.map(e => e.id)).size).toBe(3)
            day.forEach(e => seen.add(e.id))
        }
        expect(seen.size).toBe(ERRANDS.length)
    })

    test('the brief names the errands, the known problems and the turn budget', () => {
        const text = brief({ day: '2026-12-19', errands: errandsFor('2026-12-19'), appUrl: 'http://localhost:1', vault: '/v', known: ['editor: x'], maxTurns: 80 })
        for (const e of errandsFor('2026-12-19')) expect(text).toContain(e.task)
        expect(text).toContain('- editor: x')
        expect(text).toContain('about 80 turns')
        expect(text).toContain('Never post')
    })
})

describe('ledger', () => {
    const f = (title: string, where = 'kanban base'): Finding => ({ title, where, steps: 'a\nb', expected: 'it moves', actual: 'it // stays', severity: 'annoying' })

    test('appends new finds once, one line each', () => {
        const one = appendFindings('', '2026-12-19', [f('card will not move'), f('card will not move')])
        expect(one.added).toBe(1)
        expect(one.text.startsWith(LEDGER_HEADER)).toBe(true)
        const two = appendFindings(one.text, '2026-12-20', [f('Card will not move'), f('no undo', 'editor')])
        expect(two.added).toBe(1)
        expect(knownProblems(two.text)).toEqual(['kanban base: card will not move', 'editor: no undo'])
        expect(two.text).toContain('steps: a b')
        expect(two.text).toContain('it / stays')
    })

    test('a ticked line still counts as known, but not as open', () => {
        const text = appendFindings('', '2026-12-19', [f('x')]).text.replace('- [ ]', '- [x]')
        expect(knownProblems(text)).toEqual(['kanban base: x'])
        expect(knownProblems(text, true)).toEqual([])
        expect(appendFindings(text, '2026-12-20', [f('x')]).added).toBe(0)
    })
})

describe('keys', () => {
    test('plain, shifted, special and shortcut keys', () => {
        expect(parseKey('a')).toMatchObject({ key: 'a', code: 'KeyA', keyCode: 65, modifiers: 0, text: 'a' })
        expect(parseKey('Shift+a')).toMatchObject({ key: 'A', modifiers: 8, text: 'A' })
        expect(parseKey('Enter')).toMatchObject({ key: 'Enter', keyCode: 13, text: '\r' })
        const p = parseKey('Meta+p')
        expect(p).toMatchObject({ key: 'p', modifiers: 4 })
        expect(p.text).toBeUndefined()
        expect(parseKey('Meta+a').commands).toEqual(['selectAll'])
        expect(parseKey('Meta+Shift+z').commands).toBeUndefined()
        expect(parseKey('F2')).toMatchObject({ key: 'F2', keyCode: 113 })
        expect(() => parseKey('Hyper+a')).toThrow()
    })
})

test('a point is one word, so control numbers never read as coordinates', () => {
    expect(parsePoint('402,202')).toEqual({ x: 402, y: 202 })
    expect(parsePoint('@19,54')).toEqual({ x: 19, y: 54 })
    expect(parsePoint('20')).toBeNull()
    expect(parsePoint(undefined)).toBeNull()
})
