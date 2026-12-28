// Commands that must refuse rather than empty, overwrite or misread something.
import { expect } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { manifestKey, readManifest, writeManifest } from '../../core/src/gcal/manifest'
import { emptyDoc } from '../../core/src/drawing/model'
import { positionals } from '../src/args'
import { isolateCliEnv, test } from './cliHarness'

isolateCliEnv()

const ENTRY = join(import.meta.dir, '..', 'src', 'index.ts')

async function cli(args: string[], opts: { cwd?: string; stdin?: string; env?: Record<string, string> } = {}) {
    const env: Record<string, string | undefined> = { ...process.env, ...opts.env }
    delete env.BISMUTH_AGENT_CHANNEL
    delete env.BISMUTH_MCP_CHANNEL
    delete env.BISMUTH_VAULT
    const proc = Bun.spawn(['bun', 'run', ENTRY, ...args], {
        cwd: opts.cwd,
        env,
        stdin: new Blob([opts.stdin ?? '']),
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    return { code, stdout, stderr }
}

const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8')

test('positionals keep `---` as a value and take everything after `--`', () => {
    expect(positionals(['***', '---', '--no-snapshot'])).toEqual(['***', '---'])
    expect(positionals(['a', '--', '--no-snapshot', '--scope'])).toEqual(['a', '--no-snapshot', '--scope'])
})

test('replace without a replacement writes nothing', async () => {
    const vault = makeVault({ 'n.md': 'foo\n' })
    const r = await cli(['replace', 'foo', '--no-snapshot', '--vault', vault])
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('usage: bismuth replace')
    expect(read(vault, 'n.md')).toBe('foo\n')
})

test('replace takes `---` as the replacement, and an explicit empty one deletes', async () => {
    const vault = makeVault({ 'n.md': 'a\n***\nfoo\n' })
    expect((await cli(['replace', '***', '---', '--no-snapshot', '--vault', vault])).code).toBe(0)
    expect(read(vault, 'n.md')).toBe('a\n---\nfoo\n')
    expect((await cli(['replace', 'foo', '', '--no-snapshot', '--vault', vault])).code).toBe(0)
    expect(read(vault, 'n.md')).toBe('a\n---\n\n')
})

test('write with no content leaves the note alone', async () => {
    const vault = makeVault({ 'n.md': 'keep\n' })
    for (const extra of [[], ['--content']]) {
        const r = await cli(['write', 'n.md', '--vault', vault, ...extra])
        expect(r.code).not.toBe(0)
        expect(read(vault, 'n.md')).toBe('keep\n')
    }
    expect((await cli(['write', 'n.md', '--vault', vault], { stdin: 'new\n' })).code).toBe(0)
    expect(read(vault, 'n.md')).toBe('new\n')
    expect((await cli(['write', 'n.md', '--content', '', '--vault', vault])).code).toBe(0)
    expect(read(vault, 'n.md')).toBe('')
})

test('export of a drawing reads its path from a named --vault', async () => {
    const vault = makeVault({ 'Sketch.draw': JSON.stringify(emptyDoc()) })
    const elsewhere = mkdtempSync(join(tmpdir(), 'bismuth-elsewhere-'))
    const r = await cli(['export', 'Sketch.draw', '--vault', vault], { cwd: elsewhere })
    expect(r.code).toBe(0)
    expect(existsSync(join(vault, 'Sketch.draw.png'))).toBe(true)
})

test('gcal health reads `./Cal.md` as `Cal.md`', async () => {
    const vault = makeVault({})
    const dir = mkdtempSync(join(tmpdir(), 'bismuth-gcal-'))
    process.env.BISMUTH_GCAL_DIR = dir
    writeManifest({ bases: { [manifestKey(vault, 'Cal.md')]: { links: { g: { bismuthId: 'e' } } } } })
    const r = await cli(['gcal', 'health', './Cal.md', '--vault', vault], { env: { BISMUTH_GCAL_DIR: dir } })
    expect(JSON.parse(r.stdout)).toMatchObject({ basePath: 'Cal.md', linkedEvents: 1 })
})

test('base migrate carries the sync entry for a `..` spelling', async () => {
    const vault = makeVault({ 'Cal.md': '---\ntype: base\nview: calendar\n---\n', 'sub/n.md': 'n\n' })
    const dir = mkdtempSync(join(tmpdir(), 'bismuth-gcal-'))
    process.env.BISMUTH_GCAL_DIR = dir
    writeManifest({ bases: { [manifestKey(vault, 'Cal.md')]: { links: { g: { bismuthId: 'e' } } } } })
    const r = await cli(['base', 'migrate', 'sub/../Cal.md', '--vault', vault], { env: { BISMUTH_GCAL_DIR: dir } })
    expect(r.code).toBe(0)
    expect(Object.keys(readManifest().bases)).toEqual([manifestKey(vault, 'Cal.base.jsonl')])
})

test('a --limit that is not a number is refused', async () => {
    const vault = makeVault({ '.settings': '' })
    for (const args of [['history'], ['daemon', 'logs']]) {
        const r = await cli([...args, '--limit', 'abc', '--vault', vault])
        expect(r.code).not.toBe(0)
        expect(r.stderr).toContain('--limit must be a positive whole number')
    }
})

test('a value flag never takes the next flag as its value', async () => {
    const vault = makeVault({ 'n.md': 'keep\n' })
    const r = await cli(['write', 'n.md', '--content', '--vault', vault], { cwd: vault })
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('--content=--vault')
    expect(r.stderr).toContain('stdin')
    expect(read(vault, 'n.md')).toBe('keep\n')
    for (const [args, text] of [
        [['--content=--word'], '--word'],
        [['--content', '---'], '---'],
        [['--content', '--- x'], '--- x'],
        [['--content', '--some text'], '--some text'],
    ] as const) {
        expect((await cli(['write', 'n.md', ...args, '--vault', vault])).code).toBe(0)
        expect(read(vault, 'n.md')).toBe(text)
    }
})

test('rows --files takes another flag after it, or an expression', async () => {
    const vault = makeVault({ 'n.md': 'a\n', 'm.md': 'b\n' })
    const names = (stdout: string) => (JSON.parse(stdout) as { file: { name: string } }[]).map(r => r.file.name).sort()
    for (const args of [['rows', '--files', '--vault', vault], ['rows', '--files', '--pretty', '--vault', vault]]) {
        const r = await cli(args)
        expect(r.stderr).toBe('')
        expect(names(r.stdout)).toEqual(['m', 'n'])
    }
    const filtered = await cli(['rows', '--files', 'file.name == "n"', '--vault', vault])
    expect(names(filtered.stdout)).toEqual(['n'])
})

test('calendar occurrence commands refuse a date the series does not have and leave the file', async () => {
    const series = JSON.stringify({ type: 'weekly', startDate: '2026-01-05', endDate: '2026-01-26', seriesId: 's' })
    const file =
        '{"type":"base","view":"calendar"}\n' +
        `${JSON.stringify({ id: 'w1', title: 'Weekly', date: '2026-01-05', recurrence: series })}\n`
    const vault = makeVault({ 'Cal.base.jsonl': file })
    for (const command of ['delete-occurrence', 'override']) {
        const r = await cli(['calendar', command, 'Cal.base.jsonl', 'w1', '2026-03-02', '--vault', vault])
        expect(r.code).not.toBe(0)
        expect(r.stderr).toContain('event w1 does not occur on 2026-03-02')
        expect(read(vault, 'Cal.base.jsonl')).toBe(file)
    }
})

test('export refuses a flag value it cannot take and writes no file', async () => {
    const vault = makeVault({
        'n.md': 'text\n',
        'Sketch.draw': JSON.stringify(emptyDoc()),
    })
    const spans = '--cal-span must be "month", "week", "3day" or "day"'
    const modes = '--mode must be "data" or "visual"'
    const starts = '--cal-start must be a date, YYYY-MM-DD'
    const cases: [string[], string][] = [
        [['n.md', '--cal-span', 'year'], `${spans}: year`],
        [['n.md', '--cal-span='], `${spans}: `],
        [['n.md', '--cal-span'], spans],
        [['Sketch.draw', '--cal-span', 'year'], `${spans}: year`],
        [['n.md', '--mode', 'table'], `${modes}: table`],
        [['n.md', '--mode'], modes],
        [['n.md', '--cal-start', '2026-02-30'], `${starts}: 2026-02-30`],
        [['n.md', '--cal-start', 'monday'], `${starts}: monday`],
        [['n.md', '--cal-start'], starts],
    ]
    for (const [args, message] of cases) {
        const cwd = mkdtempSync(join(tmpdir(), 'bismuth-export-'))
        const r = await cli(['export', ...args, '--vault', vault], { cwd })
        expect(r.code).not.toBe(0)
        expect(r.stderr).toContain(message)
        expect(readdirSync(cwd)).toEqual([])
    }
    expect(existsSync(join(vault, 'Sketch.draw.png'))).toBe(false)
    const last = await cli(['export', 'n.md', '--vault', vault, '--cal-span'], { cwd: vault })
    expect(last.code).not.toBe(0)
    expect(last.stderr).toContain(spans)
    // Refused before a vault is looked for.
    const bare = await cli(['export', 'n.md', '--cal-span', 'year'], { cwd: mkdtempSync(join(tmpdir(), 'bismuth-export-')) })
    expect(bare.stderr).toContain(`${spans}: year`)
})
