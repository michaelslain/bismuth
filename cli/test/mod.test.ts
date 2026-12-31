// cli/test/mod.test.ts — `bismuth mod …` as a real subprocess against a temp vault holding one
// valid mod (`good`) and one invalid mod (`broken`).
import { beforeEach, afterEach, expect } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolateCliEnv, runCli, test } from './cliHarness'

isolateCliEnv()

let vault: string
const GOOD = {
    id: 'good',
    name: 'Good',
    description: 'adds one command',
    version: '1.0.0',
    entry: 'index.js',
    permissions: ['notes:read'],
    adds: { commands: [{ id: 'hello', label: 'Say hello' }] },
}

function writeMod(id: string, manifest: unknown, entry = true) {
    const dir = join(vault, '.mods', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'mod.json'), JSON.stringify(manifest))
    if (entry) writeFileSync(join(dir, 'index.js'), "bismuth.command('hello', () => {})\n")
}

beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), 'mod-cli-'))
    writeFileSync(join(vault, '.settings'), 'daemon:\n  enabled: true\n')
    writeMod('good', GOOD)
    writeMod('broken', { ...GOOD, id: 'broken', entry: 'missing.js', permissions: ['teleport'] })
})
afterEach(() => rmSync(vault, { recursive: true, force: true }))

test('list prints every mod sorted by id, without the manifest', async () => {
    const r = await runCli(vault, 'mod', 'list')
    expect(r.code).toBe(0)
    expect(r.json.map((m: { id: string }) => m.id)).toEqual(['broken', 'good'])
    const good = r.json.find((m: { id: string }) => m.id === 'good')
    expect(good).toMatchObject({
        id: 'good',
        dir: '.mods/good',
        name: 'Good',
        enabled: false,
        valid: true,
        state: 'off',
        problems: [],
        lastFault: null,
        permissions: ['notes:read'],
        adds: ['1 command'],
    })
    expect('manifest' in good).toBe(false)
    expect(r.json.find((m: { id: string }) => m.id === 'broken').state).toBe('invalid')
})

test('check exits 0 for a valid mod and 1 with problems for an invalid one', async () => {
    const ok = await runCli(vault, 'mod', 'check', 'good')
    expect(ok.code).toBe(0)
    expect(ok.json).toEqual({ id: 'good', valid: true, problems: [] })
    const bad = await runCli(vault, 'mod', 'check', 'broken')
    expect(bad.code).toBe(1)
    expect(bad.json.valid).toBe(false)
    expect(bad.json.problems.length).toBeGreaterThan(0)
})

test('enable refuses the invalid mod with exit 1 and its problems', async () => {
    const r = await runCli(vault, 'mod', 'enable', 'broken')
    expect(r.code).toBe(1)
    expect(r.json.problems.length).toBeGreaterThan(0)
    expect(r.err).toContain('broken is invalid')
    expect(readFileSync(join(vault, '.settings'), 'utf8')).not.toContain('broken')
})

test('enable then list shows on, disable shows off', async () => {
    const en = await runCli(vault, 'mod', 'enable', 'good')
    expect(en.code).toBe(0)
    expect(en.json).toMatchObject({ id: 'good', enabled: true, state: 'on' })
    const on = await runCli(vault, 'mod', 'list')
    expect(on.json.find((m: { id: string }) => m.id === 'good').state).toBe('on')
    const dis = await runCli(vault, 'mod', 'disable', 'good')
    expect(dis.code).toBe(0)
    expect(dis.json).toMatchObject({ enabled: false, state: 'off' })
    const off = await runCli(vault, 'mod', 'list')
    expect(off.json.find((m: { id: string }) => m.id === 'good').state).toBe('off')
})

test('an unknown id exits 1 naming .mods/', async () => {
    for (const verb of ['check', 'enable', 'disable']) {
        const r = await runCli(vault, 'mod', verb, 'nope')
        expect(r.code).toBe(1)
        expect(r.err).toContain('no mod named nope in .mods/')
    }
})

test('enable clears a recorded fault', async () => {
    writeFileSync(
        join(vault, '.mods', '.faults.json'),
        JSON.stringify({
            good: { kind: 'threw', message: 'boom', during: 'note-save', at: '2026-12-07T14:02:00.000Z' },
        }),
    )
    const crashed = await runCli(vault, 'mod', 'list')
    const entry = crashed.json.find((m: { id: string }) => m.id === 'good')
    expect(entry.state).toBe('crashed')
    expect(entry.lastFault.message).toBe('boom')
    const en = await runCli(vault, 'mod', 'enable', 'good')
    expect(en.code).toBe(0)
    expect(en.json).toMatchObject({ state: 'on', lastFault: null })
})

test('app commands lists the commands of a mod that is on', async () => {
    await runCli(vault, 'mod', 'enable', 'good')
    const r = await runCli(vault, 'app', 'commands')
    expect(r.json).toContain('mod:good:hello')
    await runCli(vault, 'mod', 'disable', 'good')
    expect((await runCli(vault, 'app', 'commands')).json).not.toContain('mod:good:hello')
})

test('app commands lists the page commands of a mod that is on', async () => {
    writeMod('paged', {
        ...GOOD,
        id: 'paged',
        adds: { pages: [{ id: 'board', title: 'Board' }] },
    })
    await runCli(vault, 'mod', 'enable', 'paged')
    const r = await runCli(vault, 'app', 'commands')
    expect(r.json).toContain('mod:paged:board')
    await runCli(vault, 'mod', 'disable', 'paged')
    expect((await runCli(vault, 'app', 'commands')).json).not.toContain('mod:paged:board')
})

test('enable fails loudly when .settings has YAML errors', async () => {
    writeFileSync(join(vault, '.settings'), 'a: [unclosed')
    const r = await runCli(vault, 'mod', 'enable', 'good')
    expect(r.code).toBe(1)
    expect(r.err).toContain('nothing was saved: .settings has a YAML error at or before line 1. Fix .settings, then try again')
})

test('enable works when .settings has a bare mods: key', async () => {
    writeFileSync(join(vault, '.settings'), 'mods:\n')
    const r = await runCli(vault, 'mod', 'enable', 'good')
    expect(r.code).toBe(0)
    expect(r.json).toMatchObject({ id: 'good', enabled: true })
})

test('enable of an invalid mod reports its real enabled flag and exits 1', async () => {
    const r = await runCli(vault, 'mod', 'enable', 'broken')
    expect(r.code).toBe(1)
    expect(r.json).toMatchObject({ id: 'broken', enabled: false, valid: false })
})

const HIDING = 'folderVisibility:\n  Secret: hidden\n'
const goodOf = async () => (await runCli(vault, 'mod', 'list')).json.find((m: { id: string }) => m.id === 'good')
const setSettings = (text: string) => writeFileSync(join(vault, '.settings'), text)

test('list shows a mod that reads notes as limited where notes are hidden and the person has not switched it on', async () => {
    setSettings(HIDING)
    expect((await goodOf()).state).toBe('off')
    setSettings(`${HIDING}mods:\n  good: true\n`)
    const told = await goodOf()
    expect(told).toMatchObject({ state: 'on', enabled: true, limited: true })
    expect(told.reason).toContain('did not agree to all it asks')

    expect((await runCli(vault, 'mod', 'enable', 'good')).json.state).toBe('on')
    expect((await goodOf()).state).toBe('on')
})

test('a mod that reads notes is on but limited once it was changed, until the person enables it, and after settings unset', async () => {
    mkdirSync(join(vault, 'Secret'))
    writeFileSync(join(vault, 'Secret/s.md'), 's')
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Secret: hidden\n')
    const state = async () => (await runCli(vault, 'mod', 'list')).json.find((m: { id: string }) => m.id === 'good')
    await runCli(vault, 'mod', 'enable', 'good')
    expect((await state()).state).toBe('on')
    writeFileSync(join(vault, '.mods/good/index.js'), 'changed')
    expect(await state()).toMatchObject({ state: 'on', limited: true, reason: expect.stringContaining('was changed') })
    await runCli(vault, 'mod', 'enable', 'good')
    expect((await state()).state).toBe('on')
    await runCli(vault, 'settings', 'unset', 'mods.good')
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Secret: hidden\nmods:\n  good: true\n')
    expect(await state()).toMatchObject({ state: 'on', limited: true, reason: expect.stringContaining('did not agree to all it asks') })
})
