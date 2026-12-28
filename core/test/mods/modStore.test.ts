import { describe, expect, test } from 'bun:test'
import { mkdirSync, symlinkSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../helpers'
import {
    ModInvalidError,
    getMod,
    listMods,
    readModFile,
    recordFault,
    setModEnabled,
} from '../../src/mods/modStore'
import { AppError } from '../../src/error'

const manifest = (id: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
        id,
        name: `Mod ${id}`,
        description: `the ${id} mod`,
        version: '1.0.0',
        entry: 'main.js',
        permissions: ['network'],
        adds: { commands: [{ id: 'go', label: 'Go' }], pages: [{ id: 'p', title: 'P' }] },
        ...extra,
    })
const vaultWith = (settings: string | null = 'mods:\n  alpha: true\n') =>
    makeVault({
        ...(settings === null ? {} : { '.settings': settings }),
        '.mods/alpha/mod.json': manifest('alpha'),
        '.mods/alpha/main.js': 'x',
        '.mods/beta/mod.json': manifest('beta'),
        '.mods/beta/main.js': 'x',
        '.mods/.DS_Store': 'junk',
        '.mods/empty/.keep': '',
    })
/** The settings writer the desktop route uses, reduced to what mods need. */
const recorder = () => {
    const calls: [string[], unknown][] = []
    return { calls, write: async (p: string[], v: unknown) => void calls.push([p, v]) }
}

describe('listMods', () => {
    test('a missing .mods is empty', async () => {
        expect(await listMods(makeVault({ 'a.md': '#' }))).toEqual([])
    })

    test('sorted by id; dot entries and files are never mods; only true is on', async () => {
        const v = vaultWith()
        writeFileSync(join(v, '.mods/stray.txt'), 'file')
        const list = await listMods(v)
        expect(list.map(m => [m.id, m.state, m.enabled])).toEqual([
            ['alpha', 'on', true],
            ['beta', 'off', false],
            ['empty', 'invalid', false],
        ])
    })

    test('entry fields: dir, words, permissions and adds', async () => {
        const [alpha] = await listMods(vaultWith())
        expect(alpha).toMatchObject({
            id: 'alpha',
            dir: '.mods/alpha',
            name: 'Mod alpha',
            description: 'the alpha mod',
            version: '1.0.0',
            valid: true,
            problems: [],
            lastFault: null,
            permissions: ['network'],
            adds: ['1 command', '1 page'],
        })
        expect(alpha.manifest?.entry).toBe('main.js')
    })

    test('only the boolean true turns a mod on', async () => {
        for (const v of ['"true"', '1', 'yes-please', 'null'])
            expect((await listMods(vaultWith(`mods:\n  alpha: ${v}\n`)))[0].state).toBe('off')
    })

    test('a missing or corrupt .settings means every mod is off', async () => {
        for (const s of [null, 'mods: : : broken\n', 'mods: 3\n'])
            expect((await listMods(vaultWith(s))).filter(m => m.enabled)).toEqual([])
    })

    test('a missing or unparseable mod.json is invalid with a problem', async () => {
        const v = makeVault({ '.mods/a/main.js': 'x', '.mods/b/mod.json': '{nope', '.mods/b/main.js': 'x' })
        const list = await listMods(v)
        expect(list.map(m => [m.id, m.state, m.manifest, m.problems[0].message])).toEqual([
            ['a', 'invalid', null, 'is missing'],
            ['b', 'invalid', null, 'is not valid json'],
        ])
    })

    test('an invalid manifest keeps its name and lists its problems', async () => {
        const v = makeVault({
            '.mods/a/mod.json': manifest('a', { entry: 'gone.js' }),
            '.settings': 'mods:\n  a: true\n',
        })
        const [a] = await listMods(v)
        expect(a).toMatchObject({ state: 'invalid', enabled: true, name: 'Mod a' })
        expect(a.problems.map(p => p.path)).toEqual(['entry'])
        expect(a.adds).toEqual([])
    })
})

describe('recordFault', () => {
    test('records, switches off and survives listMods until an enable', async () => {
        const v = vaultWith()
        const { calls, write } = recorder()
        const e = await recordFault(v, 'alpha', { kind: 'hung', message: 'stopped', during: 'render of page p' }, write)
        expect(calls).toEqual([[['mods', 'alpha'], false]])
        expect(e.state).toBe('crashed')
        expect(e.lastFault).toMatchObject({ kind: 'hung', message: 'stopped', during: 'render of page p' })
        expect(new Date(e.lastFault!.at).toString()).not.toBe('Invalid Date')
        // .settings was not rewritten by the recorder, so the mod still reads as enabled but crashed
        expect((await listMods(v))[0].state).toBe('crashed')
        expect(JSON.parse(readFileSync(join(v, '.mods/.faults.json'), 'utf8')).alpha.kind).toBe('hung')
        const after = await setModEnabled(v, 'alpha', true, write)
        expect(after.lastFault).toBeNull()
        expect(after.state).toBe('on')
    })

    test('without a writer only the faults file changes', async () => {
        const v = vaultWith()
        await recordFault(v, 'beta', { kind: 'threw', message: 'x', during: 'load' })
        expect((await getMod(v, 'beta'))?.state).toBe('crashed')
    })

    test('faults are per mod and unknown ids are 404', async () => {
        const v = vaultWith()
        await recordFault(v, 'alpha', { kind: 'threw', message: 'x', during: 'load' })
        expect((await getMod(v, 'beta'))?.lastFault).toBeNull()
        await expect(recordFault(v, 'nope', { kind: 'threw', message: 'x', during: 'load' })).rejects.toMatchObject({
            statusCode: 404,
        })
    })

    test('a corrupt faults file reads as no faults', async () => {
        const v = vaultWith()
        writeFileSync(join(v, '.mods/.faults.json'), '{{{')
        expect((await listMods(v))[0].lastFault).toBeNull()
    })
})

describe('setModEnabled', () => {
    test('writes mods.<id> through the writer and returns the entry', async () => {
        const v = vaultWith()
        // the writer must really land the change now: setModEnabled confirms it by re-reading
        const { setSettingInFile } = await import('../../src/settings')
        const calls: [string[], unknown][] = []
        const write = async (p: string[], val: unknown) => {
            calls.push([p, val])
            await setSettingInFile(v, p, val)
        }
        const e = await setModEnabled(v, 'beta', true, write)
        expect(calls).toEqual([[['mods', 'beta'], true]])
        expect(e.id).toBe('beta')
        await setModEnabled(v, 'beta', false, write)
        expect(calls[1]).toEqual([['mods', 'beta'], false])
    })

    test('refuses an invalid mod with its problems, and an unknown id with 404', async () => {
        const v = vaultWith()
        const { calls, write } = recorder()
        const err = await setModEnabled(v, 'empty', true, write).catch(e => e)
        expect(err).toBeInstanceOf(ModInvalidError)
        expect(err.statusCode).toBe(400)
        expect(err.problems.length).toBeGreaterThan(0)
        await expect(setModEnabled(v, 'nope', true, write)).rejects.toBeInstanceOf(AppError)
        expect(calls).toEqual([])
    })

    test('turning off an invalid mod is allowed', async () => {
        const v = makeVault({ '.mods/a/mod.json': '{}' })
        const { calls, write } = recorder()
        await setModEnabled(v, 'a', false, write)
        expect(calls).toEqual([[['mods', 'a'], false]])
    })
})

describe('readModFile', () => {
    test('reads a file inside the mod, nested too', async () => {
        const v = vaultWith()
        mkdirSync(join(v, '.mods/alpha/lib'))
        writeFileSync(join(v, '.mods/alpha/lib/a.txt'), 'deep')
        expect(await readModFile(v, 'alpha', 'main.js')).toBe('x')
        expect(await readModFile(v, 'alpha', 'lib/a.txt')).toBe('deep')
    })

    test('refuses .., absolute paths and other tricks with 400', async () => {
        const v = vaultWith()
        writeFileSync(join(v, 'secret.md'), 'secret')
        for (const rel of [
            '../beta/main.js',
            '../../secret.md',
            '/etc/passwd',
            'a/../../beta/main.js',
            '',
            '.',
            'lib//a',
            'a\\b',
        ])
            await expect(readModFile(v, 'alpha', rel)).rejects.toMatchObject({ statusCode: 400 })
        await expect(readModFile(v, '../alpha', 'main.js')).rejects.toMatchObject({ statusCode: 400 })
        await expect(readModFile(v, '.faults.json', 'x')).rejects.toMatchObject({ statusCode: 400 })
    })

    test('refuses a symlink that resolves outside the folder', async () => {
        const v = vaultWith()
        writeFileSync(join(v, 'secret.md'), 'secret')
        symlinkSync(join(v, 'secret.md'), join(v, '.mods/alpha/link.txt'))
        await expect(readModFile(v, 'alpha', 'link.txt')).rejects.toMatchObject({ statusCode: 400 })
    })

    test('a missing file is 404', async () => {
        await expect(readModFile(vaultWith(), 'alpha', 'nope.js')).rejects.toMatchObject({ statusCode: 404 })
        expect(existsSync(join(vaultWith(), '.mods/.faults.json'))).toBe(false)
    })
})

describe('setModEnabled with an uneditable .settings', () => {
    test('throws and leaves the recorded fault when the write did not land', async () => {
        const vault = vaultWith('a: [unclosed')
        const { setSettingInFile } = await import('../../src/settings')
        await recordFault(vault, 'alpha', { kind: 'threw', message: 'm', during: 'd' })
        const write = (p: string[], v: unknown) => setSettingInFile(vault, p, v)
        const err = await setModEnabled(vault, 'alpha', true, write).catch(e => e)
        expect(err).toBeInstanceOf(AppError)
        expect(err.message).toContain('nothing was saved')
        expect((await getMod(vault, 'alpha'))?.lastFault).not.toBeNull()
    })

    test('a bare mods: key is replaced by a map', async () => {
        const vault = vaultWith('mods:\n')
        const { setSettingInFile } = await import('../../src/settings')
        const write = (p: string[], v: unknown) => setSettingInFile(vault, p, v)
        expect((await setModEnabled(vault, 'alpha', true, write)).enabled).toBe(true)
    })

    test('a mod named after an Object.prototype key has no fault until it records one', async () => {
        const vault = makeVault({
            '.settings': 'mods:\n  constructor: true\n',
            '.mods/constructor/mod.json': manifest('constructor'),
            '.mods/constructor/main.js': 'x',
        })
        const mod = await getMod(vault, 'constructor')
        expect(mod?.lastFault).toBeNull()
        expect(mod?.state).toBe('on')
    })
})
