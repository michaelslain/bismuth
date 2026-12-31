// core/test/mods/modConsent.test.ts: a mod that reads notes is given the hidden ones only as the person agreed to it by
// switching it on. `told` says `limited` for one that runs without them.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bismuthHome } from '../../src/bismuthHome'
import { agentAskKey, AGENT_KEY_HEADER } from '../../src/ownerToken'
import { readRunRecords } from '../../src/runRegistry'
import { agreedMods, agreeToMod, agreeToModsSaved, asModFiles, madeOf, modConsentDir, noteModSet, withdrawMod } from '../../src/mods/modConsent'
import { refusesModText } from '../../src/mods/modGate'
import { MOD_FILE_UNTOLD } from '../../src/mods/types'
import { createServer } from '../../src/server'
import { setSettingInFile } from '../../src/settings'
import { daemonMachineDir } from '../../src/vaultRegistry'
import { machineDenyPaths } from '../../src/visibility'
import { makeVault } from '../helpers'
import { ownerFetch } from '../support/ownerFetch'

const AGENT_ENV = ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL'] as const
let saved: (string | undefined)[] = []
beforeEach(() => {
    saved = AGENT_ENV.map(k => process.env[k])
    for (const k of AGENT_ENV) delete process.env[k]
})
afterEach(() => {
    AGENT_ENV.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k]
        else process.env[k] = saved[i]
    })
})

const HIDING = 'folderVisibility:\n  Secret: hidden\n'
const ON = `${HIDING}mods:\n  tally: true\n`

const manifest = (permissions: string[]) =>
    JSON.stringify({ id: 'tally', name: 'Tally', description: 'd', version: '1.0.0', entry: 'main.js', permissions, adds: {} })

const vaultWith = (settings: string, permissions?: string[]) =>
    makeVault({
        '.settings': settings,
        'Secret/s.md': 's',
        ...(permissions && { '.mods/tally/mod.json': manifest(permissions), '.mods/tally/main.js': 'x' }),
    })

const asks = (vault: string, permissions: string[]) => {
    mkdirSync(join(vault, '.mods/tally'), { recursive: true })
    writeFileSync(join(vault, '.mods/tally/mod.json'), manifest(permissions))
    writeFileSync(join(vault, '.mods/tally/main.js'), 'x')
}

type Told = { id: string; state: string; enabled: boolean; limited?: true; waits?: true; made?: string; reason?: string }

async function served(
    vault: string,
    work: (app: { told: () => Promise<Told | undefined>; send: (method: string, path: string, body: object) => Promise<Response>; base: string }) => Promise<void>,
) {
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await work({
            base,
            told: async () => {
                const mod = ((await (await ownerFetch(`${base}/mods`)).json()) as Told[])[0]
                if (!mod?.limited) return mod
                // it runs all the same
                expect(mod).toMatchObject({ state: 'on', enabled: true })
                return { ...mod, state: 'limited' }
            },
            send: (method, path, body) => ownerFetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        })
    } finally {
        server.stop(true)
    }
}

describe('a mod that reads notes in a vault that hides some', () => {
    test('that runs when core first looks goes on running', async () => {
        await served(vaultWith(ON, ['notes:read']), async ({ told }) => {
            expect((await told())?.state).toBe('on')
        })
    })

    test('that asks for it only after the person switched it on leaves out the hidden notes until they switch it on again', async () => {
        const vault = vaultWith(ON, ['network'])
        await served(vault, async ({ told, send }) => {
            expect((await told())?.state).toBe('on')
            asks(vault, ['network', 'notes:read'])
            expect(await told()).toMatchObject({ state: 'limited', reason: expect.stringContaining('did not agree to all it asks') })
            const switched = (await (await send('POST', '/mods/switch', { id: 'tally', on: true })).json()) as Told
            expect(switched.state).toBe('on')
            expect((await told())?.state).toBe('on')
        })
    })

    test('that was switched on before it was there leaves out the hidden notes', async () => {
        const vault = vaultWith(HIDING)
        await served(vault, async ({ told }) => {
            expect(await told()).toBeUndefined()
            writeFileSync(join(vault, '.settings'), ON)
            asks(vault, ['notes:read'])
            expect((await told())?.state).toBe('limited')
        })
    })

    test('counts what was on before the first change an agent makes, not what that change turns on', async () => {
        const vault = vaultWith(HIDING)
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        await setSettingInFile(vault, ['mods', 'tally'], true)
        delete process.env.BISMUTH_AGENT_CHANNEL
        asks(vault, ['notes:read'])
        await served(vault, async ({ told }) => {
            expect((await told())?.state).toBe('limited')
        })
    })

    for (const [way, on] of [
        ['a setting', (send: (m: string, p: string, b: object) => Promise<Response>) => send('POST', '/set-setting', { path: ['mods', 'tally'], value: true })],
        ['saving .settings', (send: (m: string, p: string, b: object) => Promise<Response>) => send('PUT', '/file', { path: '.settings', contents: ON, baseText: HIDING })],
    ] as const)
        test(`is agreed to by ${way} in the app`, async () => {
            const vault = vaultWith(HIDING, ['notes:read'])
            await served(vault, async ({ told, send }) => {
                expect((await told())?.state).toBe('off')
                expect((await on(send)).status).toBe(200)
                expect((await told())?.state).toBe('on')
            })
        })

    test('a mod that reads none is as it was, and a vault that hides nothing a mod can read has no reason to tell', async () => {
        for (const [settings, permissions] of [[HIDING, ['network']], ['editor:\n  lineHeight: 2\n', ['notes:read']]] as const) {
            const vault = vaultWith(settings)
            // a mod reaches no dot folder
            mkdirSync(join(vault, '.daemon/memory'), { recursive: true })
            writeFileSync(join(vault, '.daemon/memory/m.md'), '---\nvisibility: hidden\n---\nx')
            await served(vault, async ({ told }) => {
                await told()
                writeFileSync(join(vault, '.settings'), `${settings}mods:\n  tally: true\n`)
                asks(vault, [...permissions])
                const now = await told()
                expect(now?.state).toBe(settings === HIDING ? 'on' : 'limited')
                expect(now?.reason).toBeUndefined()
            })
        }
    })

    test('the record is the owner alone to read, and closed to agents', async () => {
        await served(vaultWith(ON, ['notes:read']), async ({ told }) => {
            await told()
        })
        const dir = bismuthHome('mods-agreed')
        const [file] = readdirSync(dir)
        expect(statSync(join(dir, file!)).mode & 0o777).toBe(0o600)
        expect(machineDenyPaths()).toContain(dir)
    })
})

describe('the files of a mod that reads notes in a vault that hides some', () => {
    const js = (vault: string) => join(vault, '.mods/tally/main.js')
    const save = (send: (m: string, p: string, b: object) => Promise<Response>, contents: string, baseText: string) =>
        send('PUT', '/file', { path: '.mods/tally/main.js', contents, baseText })

    for (const [what, edit] of [
        ['changed', (v: string) => writeFileSync(js(v), 'y')],
        ['added', (v: string) => writeFileSync(join(v, '.mods/tally/more.js'), 'y')],
        ['added in a folder', (v: string) => (mkdirSync(join(v, '.mods/tally/lib')), writeFileSync(join(v, '.mods/tally/lib/a.js'), 'y'))],
        ['taken away', (v: string) => rmSync(join(v, '.mods/tally/data.txt'))],
    ] as const)
        test(`one ${what} keeps the hidden notes from it until the person switches it on again`, async () => {
            const vault = vaultWith(ON, ['notes:read'])
            writeFileSync(join(vault, '.mods/tally/data.txt'), 'd')
            await served(vault, async ({ told, send }) => {
                expect((await told())?.state).toBe('on')
                edit(vault)
                expect(await told()).toMatchObject({ state: 'limited', reason: expect.stringContaining('it was changed') })
                await send('POST', '/mods/switch', { id: 'tally', on: true })
                expect((await told())?.state).toBe('on')
            })
        })

    test('a mod is given each file it was made of when it was switched on', async () => {
        const vault = vaultWith(ON, ['notes:read'])
        const put = (rel: string, text: string | Uint8Array) => writeFileSync(join(vault, '.mods/tally', rel), text)
        mkdirSync(join(vault, '.mods/tally/dist'))
        put('dist/a.js', 'a')
        put('.dot.js', 'd')
        put('wide.txt', new Uint8Array([0xff, 0xfe, 0x61, 0, 0x62, 0]))
        put('marked.txt', new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))
        symlinkSync('dist', join(vault, '.mods/tally/lib'))
        symlinkSync('..', join(vault, '.mods/tally/dist/up'))
        await served(vault, async ({ told, send, base }) => {
            await send('POST', '/mods/switch', { id: 'tally', on: true })
            for (const path of ['main.js', 'dist/a.js', '.dot.js', 'lib/a.js', 'wide.txt', 'marked.txt'])
                expect([path, (await ownerFetch(`${base}/mods/file?id=tally&path=${path}&reads=1`)).status]).toEqual([path, 200])
            expect((await told())?.state).toBe('on')
        })
    })

    test('what a Mac writes in its folder does not count', async () => {
        const vault = vaultWith(ON, ['notes:read'])
        await served(vault, async ({ told }) => {
            await told()
            writeFileSync(join(vault, '.mods/tally/.DS_Store'), 'y')
            writeFileSync(join(vault, '.mods/tally/._main.js'), 'y')
            expect((await told())?.state).toBe('on')
            writeFileSync(join(vault, '.mods/tally/.data.json'), 'y')
            expect((await told())?.state).toBe('limited')
        })
    })

    test('one the person saves in the app stays agreed to, and a save over the change of another does not', async () => {
        const vault = vaultWith(ON, ['notes:read'])
        await served(vault, async ({ told, send }) => {
            await told()
            expect((await save(send, 'mine', 'x')).status).toBe(200)
            expect((await send('PUT', '/file', { path: '.mods/tally/data.json', contents: '{}', baseText: '', fresh: true })).status).toBe(200)
            expect((await told())?.state).toBe('on')
            writeFileSync(js(vault), 'theirs')
            expect((await save(send, 'theirs and mine', 'theirs')).status).toBe(200)
            expect((await told())?.state).toBe('limited')
        })
    })

    test('a mod started as one that reads notes is not given a changed file', async () => {
        const vault = vaultWith(ON, ['notes:read'])
        await served(vault, async ({ told, base }) => {
            await told()
            const read = (path: string) => ownerFetch(`${base}/mods/file?id=tally&path=${path}`)
            expect(await (await read('main.js&reads=1')).text()).toBe('x')
            expect(await (await read('./main.js&reads=1')).text()).toBe('x')
            writeFileSync(js(vault), 'y')
            writeFileSync(join(vault, '.mods/tally/.more.js'), 'z')
            expect((await read('main.js&reads=1')).status).toBe(403)
            expect((await read('.more.js&reads=1')).status).toBe(403)
            expect(await (await read('main.js')).text()).toBe('y')
        })
    })

    test('where the vault hides nothing it is given each file, and no reason is told', async () => {
        const vault = vaultWith('mods:\n  tally: true\n', ['notes:read'])
        await served(vault, async ({ told, base }) => {
            await told()
            writeFileSync(js(vault), 'y')
            const now = await told()
            expect(now?.state).toBe('limited')
            expect(now?.reason).toBeUndefined()
            expect(await (await ownerFetch(`${base}/mods/file?id=tally&path=main.js&reads=1`)).text()).toBe('y')
        })
    })
})

describe('the notes of a mod that is kept from the hidden ones', () => {
    test('are all but those, also when one is hidden later', async () => {
        const vault = vaultWith(HIDING)
        const put = (rel: string, text: string) => writeFileSync(join(vault, rel), text)
        put('open.md', 'o')
        put('own.md', '---\nvisibility: chat-only\n---\nzebra')
        put('later.md', 'zebra')
        put('data.txt', 'd')
        symlinkSync('Secret', join(vault, 'Link'))
        await served(vault, async ({ base }) => {
            const list = async () => ((await (await ownerFetch(`${base}/mods/notes`)).json()) as string[]).sort()
            const text = async (path: string) => ((await (await ownerFetch(`${base}/mods/note?path=${path}`)).json()) as { text: string | null }).text
            expect(await list()).toEqual(['later.md', 'open.md'])
            expect(await text('open.md')).toBe('o')
            for (const path of ['own.md', 'Secret/s.md', 'Link/s.md', 'Secret/none.md', 'none.md']) expect([path, await text(path)]).toEqual([path, null])
            put('later.md', '---\nvisibility: hidden\n---\nzebra')
            expect(await text('later.md')).toBeNull()
            await waitUntil(async () => !(await list()).includes('later.md'))
        })
    })
})

/** Until core has seen the change on the disk. */
async function waitUntil(is: () => Promise<boolean>): Promise<void> {
    const end = Date.now() + 8000
    while (!(await is())) {
        if (Date.now() > end) throw new Error('it did not come')
        await Bun.sleep(50)
    }
}

test('a file of a mod that is a hidden note by another name is not given to it', async () => {
    const vault = vaultWith(HIDING.replace('Secret: hidden', 'Secret: hidden\n  Away: hidden'), ['network'])
    linkSync(join(vault, 'Secret/s.md'), join(vault, '.mods/tally/hard.txt'))
    // its own file, whatever it says of itself
    writeFileSync(join(vault, '.mods/tally/README.md'), '---\nvisibility: hidden\n---\nmine')
    // a mod that is the vault
    writeFileSync(join(vault, 'mod.json'), readFileSync(join(vault, '.mods/tally/mod.json'), 'utf8'))
    writeFileSync(join(vault, 'open.txt'), 'o')
    symlinkSync('..', join(vault, '.mods/loop'))
    // mods kept elsewhere: outside the vault, and in a hidden folder
    const kept = makeVault({ 'main.js': 'k', 'mod.json': '{}' })
    linkSync(join(vault, '.settings'), join(kept, 'settings.txt'))
    linkSync(join(vault, 'Secret/s.md'), join(kept, 'note.txt'))
    symlinkSync(kept, join(vault, '.mods/kept'))
    // the hidden folder of the vault is a link out of it, and so is a folder in the place of a mod
    const away = makeVault({ 'private/n.md': 'n', 'mod.json': '{}' })
    symlinkSync(join(away, 'private'), join(vault, 'Away'))
    symlinkSync(join(away, 'private'), join(vault, '.mods/away'))
    symlinkSync(away, join(vault, '.mods/above'))
    // a note beside mod.json that hides it by its name makes no hidden folder
    mkdirSync(join(vault, 'Projects'))
    writeFileSync(join(vault, 'Projects/mod.json'), '{}')
    writeFileSync(join(vault, 'Projects/main.js'), 'p')
    for (const name of ['mod.md', 'private.md']) writeFileSync(join(vault, 'Projects', name), '---\nvisibility: hidden\n---\np')
    symlinkSync('../Projects', join(vault, '.mods/projects'))
    // a mod the person keeps in there
    mkdirSync(join(away, 'private/dev'))
    for (const name of ['main.js', 'mod.json']) writeFileSync(join(away, 'private/dev', name), '{}')
    symlinkSync(join(away, 'private/dev'), join(vault, '.mods/dev'))
    writeFileSync(join(vault, 'Secret/main.js'), 'm')
    writeFileSync(join(vault, 'Secret/mod.json'), '{}')
    // a folder with no mod in it, which another process put in the place of one
    mkdirSync(join(vault, 'Secret/plain'))
    writeFileSync(join(vault, 'Secret/plain/n.md'), 'n')
    symlinkSync('../Secret/plain', join(vault, '.mods/swapped'))
    symlinkSync('../Secret', join(vault, '.mods/mine'))
    agreeToMod(vault, 'mine')
    agreeToMod(vault, 'dev')
    agreeToMod(vault, 'kept')
    // one that a chat made in an open folder, which it then hid
    writeFileSync(join(vault, 'Secret/plain/mod.json'), '{}')
    await served(vault, async ({ base }) => {
        const status = async (id: string, path: string) => (await ownerFetch(`${base}/mods/file?id=${id}&path=${path}`)).status
        expect(await status('tally', 'main.js')).toBe(200)
        expect(await status('tally', 'README.md')).toBe(200)
        expect(await status('tally', 'hard.txt')).toBe(404)
        expect(await status('loop', 'open.txt')).toBe(200)
        expect(await status('kept', 'main.js')).toBe(200)
        expect(await status('kept', 'settings.txt')).toBe(404)
        expect(await status('away', 'n.md')).toBe(404)
        expect(await status('dev', 'main.js')).toBe(200)
        expect(await status('projects', 'main.js')).toBe(200)
        expect(await status('projects', 'private.md')).toBe(404)
        expect(await status('above', 'private/n.md')).toBe(404)
        expect(await status('kept', 'note.txt')).toBe(404)
        expect(await status('mine', 'main.js')).toBe(200)
        writeFileSync(join(vault, 'Secret/later.md'), 'n')
        expect(await status('mine', 'later.md')).toBe(404)
        expect(await status('loop', '.settings')).toBe(404)
        expect(await status('swapped', 'n.md')).toBe(404)
        expect(await status('loop', 'Secret/s.md')).toBe(404)
    })
    // where nothing can be judged, only what may be another note is held back
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Secret: hidd\n')
    await served(vault, async ({ base }) => {
        const answer = async (id: string, path: string) => {
            const res = await ownerFetch(`${base}/mods/file?id=${id}&path=${path}`)
            return [res.status, res.status === 200 ? '' : await res.text()]
        }
        expect(await answer('tally', 'main.js')).toEqual([200, ''])
        expect(await answer('kept', 'main.js')).toEqual([200, ''])
        expect((await answer('above', 'private/n.md'))[0]).toBe(503)
        expect(await answer('tally', 'hard.txt')).toEqual([503, `hard.txt of tally ${MOD_FILE_UNTOLD}`])
    })
})

for (const of of ['the vault', 'another vault']) test(`a hidden note of ${of} put in the place of an open file while that is read is not given`, async () => {
    const vault = vaultWith(HIDING, ['network'])
    const holder = of === 'the vault' ? vault : vaultWith(HIDING)
    if (holder !== vault) {
        mkdirSync(daemonMachineDir(), { recursive: true })
        writeFileSync(join(daemonMachineDir(), 'vaults.json'), JSON.stringify([holder]))
    }
    const note = join(holder, 'Secret/s.md')
    writeFileSync(note, 'zebra')
    const spots = ['.mods/tally/f.txt', 'f.md'].map(rel => join(vault, rel))
    for (const spot of spots) writeFileSync(spot, 'plain')
    await served(vault, async ({ base }) => {
        const code = `const f = require('node:fs'); const tmp = ${JSON.stringify(join(vault, 'swap'))}
            const put = (make, at) => { try { make(tmp); f.renameSync(tmp, at) } catch {} }
            console.log('on'); for (;;) for (const at of ${JSON.stringify(spots)}) {
                put(t => f.symlinkSync(${JSON.stringify(note)}, t), at); put(t => f.writeFileSync(t, 'plain'), at)
                put(t => f.linkSync(${JSON.stringify(note)}, t), at); put(t => f.writeFileSync(t, 'plain'), at)
            }`
        const swapper = Bun.spawn(['bun', '-e', code], { stdout: 'pipe' })
        try {
            await swapper.stdout.getReader().read()
            const seen = new Set<string>()
            for (let i = 0; i < 60; i++)
                for (const at of ['/mods/file?id=tally&path=f.txt', '/mods/note?path=f.md']) seen.add(await (await ownerFetch(base + at)).text())
            expect([...seen].filter(t => t.includes('zebra'))).toEqual([])
            expect([...seen].some(t => t.includes('plain'))).toBe(true)
        } finally {
            swapper.kill()
            rmSync(join(daemonMachineDir(), 'vaults.json'), { force: true })
        }
    })
}, 30_000)

describe('GET /mods/note', () => {
    test('says of each note whether it is hidden from ai', async () => {
        const vault = vaultWith(HIDING)
        writeFileSync(join(vault, 'open.md'), 'o')
        writeFileSync(join(vault, 'own.md'), '---\nvisibility: chat-only\n---\n')
        await served(vault, async ({ base }) => {
            const hidden = async (path: string) => ((await (await ownerFetch(`${base}/mods/note?path=${path}`)).json()) as { hidden: boolean }).hidden
            expect(await hidden('Secret/s.md')).toBe(true)
            expect(await hidden('own.md')).toBe(true)
            expect(await hidden('open.md')).toBe(false)
            writeFileSync(join(vault, 'open.md'), '---\nvisibility: hidden\n---\n')
            expect(await hidden('open.md')).toBe(true)
            symlinkSync('Secret', join(vault, 'Link'))
            expect(await hidden('Link/s.md')).toBe(true)
            expect(await hidden('Link/fresh.md')).toBe(true)
            expect(await hidden('fresh.md')).toBe(false)
            // one that is not there yet goes by the folder its link leads to
            mkdirSync(join(vault, 'Real'))
            symlinkSync('Real', join(vault, 'Journal'))
            expect(await hidden('Journal/fresh.md')).toBe(false)
            symlinkSync('Secret/later.md', join(vault, 'later-link.md'))
            expect(await hidden('later-link.md')).toBe(true)
            expect(await hidden('Secret/fresh.md')).toBe(true)
            // open by its own name, and reached from the hidden folder too
            mkdirSync(join(vault, 'Open'))
            writeFileSync(join(vault, 'Open/o.md'), 'o')
            expect(await hidden('Open/o.md')).toBe(false)
            symlinkSync('../Open', join(vault, 'Secret/more'))
            writeFileSync(join(vault, 'open.md'), 'changed')
            await waitUntil(() => hidden('Open/o.md'))
        })
    })
})

describe('the record', () => {
    const recordOf = () => join(modConsentDir(), readdirSync(modConsentDir()).map(f => [statSync(join(modConsentDir(), f)).mtimeMs, f] as const).sort((a, b) => b[0] - a[0])[0]![1])

    test('a mod the person switched off is no longer in it, however it was switched', async () => {
        const vault = vaultWith(ON, ['notes:read'])
        await served(vault, async ({ told, send }) => {
            for (const off of [
                () => send('POST', '/mods/switch', { id: 'tally', on: false }),
                () => send('POST', '/set-setting', { path: ['mods', 'tally'], value: false }),
                () => send('POST', '/set-setting', { path: ['mods'], value: {} }),
                () => send('POST', '/set-setting', { path: ['mods'], value: { tally: false } }),
                () => send('PUT', '/file', { path: '.settings', contents: HIDING }),
                () => send('PUT', '/file', { path: '.settings', contents: HIDING, baseText: readFileSync(join(vault, '.settings'), 'utf8') }),
            ]) {
                expect((await told())?.state).toBe('on')
                expect((await off()).status).toBe(200)
                expect(agreedMods(vault)).toEqual({})
                writeFileSync(join(vault, '.settings'), ON)
                expect((await told())?.state).toBe('limited')
                await send('POST', '/mods/switch', { id: 'tally', on: true })
            }
        })
    })

    test('a save of half a line neither takes a yes back nor gives one', () => {
        const vault = vaultWith(ON, ['notes:read'])
        const had = agreedMods(vault)
        writeFileSync(join(vault, '.mods/tally/main.js'), 'theirs')
        const broken = `${ON}  other\n`
        agreeToModsSaved(vault, ON, broken)
        agreeToModsSaved(vault, broken, `${broken}x`)
        agreeToModsSaved(vault, `${broken}x`, ON)
        expect(agreedMods(vault)).toEqual(had!)
        agreeToModsSaved(vault, broken, `${ON}  second: true\n`)
        expect(agreedMods(vault)).toEqual(had!)
    })

    test('a line of the settings that is half typed, or cut and put back, says yes to nothing new', () => {
        const vault = vaultWith(ON, ['notes:read'])
        const had = agreedMods(vault)!
        writeFileSync(join(vault, '.mods/tally/main.js'), 'theirs')
        const steps = (...texts: string[]) => texts.reduce((before, text) => (agreeToModsSaved(vault, before, text), text))
        steps(ON, ON.replace('true', 'tru'), ON)
        expect(agreedMods(vault)).toEqual(had)
        steps(ON, HIDING, `${HIDING}# x\n`, ON)
        expect(agreedMods(vault)).toEqual(had)
        // off where the text before could not be read
        agreeToModsSaved(vault, 'a: [', ON.replace('true', 'false'))
        expect(agreedMods(vault)).toEqual({})
        agreeToMod(vault, 'tally')
        writeFileSync(join(vault, '.mods/tally/main.js'), 'theirs again')
        // a yes that another process records counts over what an earlier cut left
        const yesElsewhere = () => {
            const at = JSON.stringify(join(import.meta.dir, '../../src/mods/modConsent.ts'))
            const run = Bun.spawnSync(['bun', '-e', `(await import(${at})).agreeToMod(${JSON.stringify(vault)}, 'tally')`], { env: process.env })
            expect(run.exitCode).toBe(0)
            had.tally = agreedMods(vault)!.tally!
        }
        for (const between of [[], [ON, HIDING]]) {
            steps(ON, HIDING)
            writeFileSync(join(vault, '.mods/tally/main.js'), `theirs ${between.length}`)
            yesElsewhere()
            if (between.length > 0) steps(...between)
            steps(HIDING, ON)
            expect(agreedMods(vault)).toEqual(had)
        }
        writeFileSync(join(vault, '.mods/tally/main.js'), 'and again')
        // off, and on again, is a yes to the mod as it is
        steps(ON, ON.replace('true', 'fals'), ON.replace('true', 'false'), ON.replace('true', 'tru'), ON)
        expect(agreedMods(vault)!.tally!.files['main.js']).not.toBe(had.tally!.files['main.js'])
    })

    test('the whole section set at once agrees to what it adds, and leaves what stays on as it was', () => {
        const vault = vaultWith(ON, ['notes:read'])
        const had = agreedMods(vault)!
        writeFileSync(join(vault, '.mods/tally/main.js'), 'theirs')
        noteModSet(vault, ['mods'], { tally: true, other: true })
        expect(agreedMods(vault)).toEqual({ ...had, other: { permissions: [], files: expect.anything() } })
        noteModSet(vault, ['mods'], undefined)
        expect(agreedMods(vault)).toEqual({})
    })

    test('keeps every change when many processes write it at once, also beside a lock that a crash left', async () => {
        const ids = Array.from({ length: 8 }, (_, i) => `m${i}`)
        const vault = makeVault({ '.settings': 'mods:\n  off: true\n', ...Object.fromEntries(ids.map(id => [`.mods/${id}/mod.json`, '{"permissions":["notes:read"]}'])) })
        expect(Object.keys(agreedMods(vault)!)).toEqual(['off'])
        const lock = `${recordOf()}.lock`
        writeFileSync(lock, 'gone')
        utimesSync(lock, new Date(0), new Date(0))
        const at = JSON.stringify(join(import.meta.dir, '../../src/mods/modConsent.ts'))
        const run = (code: string) => Bun.spawn(['bun', '-e', `const m = await import(${at}); const v = ${JSON.stringify(vault)}; ${code}`], { env: process.env, stderr: 'pipe' })
        const all = [...ids.map(id => run(`m.agreeToMod(v, '${id}')`)), run(`m.withdrawMod(v, 'off')`)]
        try {
            expect(await Promise.all(all.map(p => p.exited))).toEqual(all.map(() => 0))
        } finally {
            for (const p of all) p.kill()
        }
        expect(Object.keys(agreedMods(vault)!).sort()).toEqual(ids)
    }, 30_000)

    test('of an older Bismuth, which holds no files, takes them as they are; and is still read by it', () => {
        const vault = vaultWith(ON, ['notes:read'])
        agreedMods(vault)
        const file = recordOf()
        expect(JSON.parse(readFileSync(file, 'utf8')).tally).toEqual(['notes:read'])
        writeFileSync(file, '{"tally":["notes:read"]}')
        expect(Object.keys(agreedMods(vault)!.tally!.files).sort()).toEqual(['main.js', 'mod.json'])
        expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).$files.tally).sort()).toEqual(['main.js', 'mod.json'])
        withdrawMod(vault, 'tally')
        agreeToMod(vault, 'tally')
        expect(agreedMods(vault)!.tally!.permissions).toEqual(['notes:read'])
    })
})

describe('POST /agent/settings switching on a mod that reads notes', () => {
    const post = async (vault: string) => {
        let out = { status: 0, text: '' }
        await served(vault, async ({ base }) => {
            const token = readRunRecords().find(r => r.vault === vault)!.token!
            const r = await fetch(`${base}/agent/settings`, {
                method: 'POST',
                headers: { [AGENT_KEY_HEADER]: agentAskKey(token), 'Content-Type': 'application/json' },
                body: JSON.stringify({ vault, path: ['mods', 'tally'], value: true }),
            })
            out = { status: r.status, text: await r.text() }
        })
        return out
    }

    test('is done, and the mod runs without the hidden notes', async () => {
        for (const settings of ['editor:\n  lineHeight: 2\n', HIDING]) {
            const vault = vaultWith(settings, ['notes:read'])
            expect((await post(vault)).status).toBe(200)
            await served(vault, async ({ told }) => expect((await told())?.state).toBe('limited'))
        }
    })
})

describe('a switch in the app', () => {
    test('says yes to the mod as the page showed it, not to a change since', async () => {
        const vault = vaultWith(HIDING, ['notes:read'])
        await served(vault, async ({ told, send }) => {
            const shown = await told()
            expect(shown?.made).toBeString()
            writeFileSync(join(vault, '.mods/tally/main.js'), 'changed by a script')
            const answer = (await (await send('POST', '/mods/switch', { id: 'tally', on: true, made: shown!.made })).json()) as Told
            expect(answer).toMatchObject({ state: 'on', limited: true, reason: expect.stringContaining('it was changed') })
            // the answer is what the page shows from then on
            await send('POST', '/mods/switch', { id: 'tally', on: false })
            expect(await (await send('POST', '/mods/switch', { id: 'tally', on: true, made: answer.made })).json()).not.toHaveProperty('limited')
            asks(vault, ['notes:read', 'notes:write'])
            await send('POST', '/mods/switch', { id: 'tally', on: false })
            expect(await (await send('POST', '/mods/switch', { id: 'tally', on: true, made: answer.made })).json()).toHaveProperty('limited', true)
        })
    })

    test('is as the page showed it whatever a Mac wrote in the folder', async () => {
        const vault = vaultWith(HIDING, ['notes:read'])
        await served(vault, async ({ told, send }) => {
            const { made } = (await told())!
            writeFileSync(join(vault, '.mods/tally/.DS_Store'), 'x')
            expect(await (await send('POST', '/mods/switch', { id: 'tally', on: true, made })).json()).not.toHaveProperty('limited')
        })
    })
})

test('a yes to what the page showed is none to a file that the page leaves out', async () => {
    const vault = vaultWith(HIDING, ['notes:read'])
    const litter = join(vault, '.mods/tally/._lib.js')
    writeFileSync(litter, 'as it was')
    const made = madeOf(vault, 'tally')
    writeFileSync(litter, 'put there by a script')
    agreeToMod(vault, 'tally', made)
    expect(await refusesModText(vault, 'tally', '._lib.js', 'put there by a script')).toBe(true)
    expect(await refusesModText(vault, 'tally', 'main.js', readFileSync(join(vault, '.mods/tally/main.js'), 'utf8'))).toBe(false)
})

test('a change in a folder that a mod is a link to is told as one of the mod', () => {
    const vault = vaultWith(ON)
    mkdirSync(join(vault, 'Secret/dev/lib'), { recursive: true })
    mkdirSync(join(vault, '.mods/plain'), { recursive: true })
    symlinkSync('../Secret/dev', join(vault, '.mods/tally'))
    symlinkSync('../gone', join(vault, '.mods/broken'))
    expect(asModFiles(vault, ['Secret/dev/lib/a.js', 'Secret/devil.js', 'n.md', '.mods/plain/x.js', 'Secret/dev'])).toEqual(['.mods/tally/lib/a.js', '.mods/tally'])
    expect(asModFiles(vault, [])).toEqual([])
    expect(asModFiles(makeVault({}), ['n.md'])).toEqual([])
})

describe('a mod that is kept in a hidden folder', () => {
    const kept = (permissions: string[]) => {
        const vault = vaultWith(ON)
        mkdirSync(join(vault, 'Secret/dev'))
        writeFileSync(join(vault, 'Secret/dev/mod.json'), manifest(permissions))
        writeFileSync(join(vault, 'Secret/dev/main.js'), 'x')
        mkdirSync(join(vault, '.mods'))
        symlinkSync('../Secret/dev', join(vault, '.mods/tally'))
        return vault
    }

    for (const permissions of [['network'], ['notes:read']]) test(`waits once it was changed, until the person switches it off and on (${permissions[0]})`, async () => {
        const vault = kept(permissions)
        await served(vault, async ({ told, send }) => {
            expect(await told()).not.toHaveProperty('waits')
            writeFileSync(join(vault, 'Secret/dev/main.js'), 'changed')
            const waiting = await told()
            expect(waiting).toMatchObject({ state: 'on', enabled: true, waits: true, reason: 'waits for you to switch it off and on: it was changed' })
            expect(waiting).not.toHaveProperty('limited')
            await send('POST', '/mods/switch', { id: 'tally', on: false })
            expect(await (await send('POST', '/mods/switch', { id: 'tally', on: true })).json()).not.toHaveProperty('waits')
            expect(await told()).not.toHaveProperty('waits')
        })
    })

    test('one linked from an open folder, or in its own place, waits for nobody', async () => {
        const vault = kept(['network'])
        await served(vault, async ({ told }) => {
            await told()
            writeFileSync(join(vault, 'Secret/dev/main.js'), 'changed')
            writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Other: hidden\nmods:\n  tally: true\n')
            expect(await told()).not.toHaveProperty('waits')
        })
    })
})
