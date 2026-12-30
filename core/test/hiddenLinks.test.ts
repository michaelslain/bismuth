import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, linkSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hiddenText } from '../src/hiddenInChats'
import { outsideLinks } from '../src/outsideLinks'
import { createDenyEntries } from '../src/server/denyMemo'
import { buildDenyPaths, changedElsewhere, closedPlaces, isDeniedPath, sandboxDenyRead, unnamedRefusal } from '../src/visibility'
import { makeVault, tempDir } from './helpers'

const HIDDEN = '---\nvisibility: hidden\n---\nx'
const priorDaemon = process.env.BISMUTH_DAEMON_DIR
const scripts: ReturnType<typeof Bun.spawn>[] = []
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('links-daemon-')
})
afterEach(() => {
    for (const s of scripts.splice(0)) s.kill('SIGKILL')
    if (priorDaemon === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = priorDaemon
})
const register = (...vaults: string[]) => writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify(vaults))
const vaultWith = (files: Record<string, string> = {}) => realpathSync(makeVault({ '.settings': '', 'Open/o.md': 'x', ...files }))
const away = () => realpathSync(tempDir('away-'))
const relink = (to: string, at: string) => {
    rmSync(at, { recursive: true, force: true })
    mkdirSync(dirname(at), { recursive: true })
    symlinkSync(to, at)
}
const rules = (vault: string, ...folders: string[]) => writeFileSync(join(vault, '.settings'), `folderVisibility:\n${folders.map(f => `  ${f}: hidden\n`).join('')}`)
/** A path of `folder` with a name that is no text in UTF-8. */
const odd = (folder: string, ...rest: string[]) => Buffer.concat([Buffer.from(`${folder}/caf`), Buffer.from([0xe9]), Buffer.from(rest.map(r => `/${r}`).join(''))])

// root opens every folder
const asUser = test.skipIf(process.getuid?.() === 0)
const onLinux = test.skipIf(process.platform !== 'linux')

describe('a list that is remembered', () => {
    /** A vault that a link leads out of to `out`, beside another one that hides a folder. */
    const linked = () => {
        const other = vaultWith({ 'Private/s.md': 'x', 'Private/deep/d.md': 'x' })
        rules(other, 'Private')
        const vault = vaultWith()
        register(vault, other)
        const out = away()
        mkdirSync(join(out, 'in/deep'), { recursive: true })
        writeFileSync(join(out, 'in/deep/n.md'), 'x')
        symlinkSync(join(out, 'in'), join(vault, 'N'))
        return { other, vault, out }
    }

    const cases: Record<string, { first?: (p: ReturnType<typeof linked>) => void; then: (p: ReturnType<typeof linked>) => void; note: string }> = {
        'a link made in the folder that a link of the vault leads to': { then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'in/l')), note: 'N/l/s.md' },
        'a link made deep in it': { then: ({ other, out }) => relink(join(other, 'Private/s.md'), join(out, 'in/deep/l.md')), note: 'N/deep/l.md' },
        'a link in a folder made there': { then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'in/new/er/l')), note: 'N/new/er/l/s.md' },
        'a link there that leads elsewhere now': {
            first: ({ other, out }) => relink(join(other, 'Open'), join(out, 'in/l')),
            then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'in/l')),
            note: 'N/l/s.md',
        },
        'a link in place of the folder itself': { then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'in')), note: 'N/s.md' },
        'a link in place of a folder in it': { then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'in/deep')), note: 'N/deep/s.md' },
        'a link on the way of a link to one file': {
            first: ({ vault, out }) => {
                writeFileSync(join(out, 'far.md'), 'x')
                relink(join(out, 'far.md'), join(out, 'way.md'))
                symlinkSync(join(out, 'way.md'), join(vault, 'f.md'))
            },
            then: ({ other, out }) => relink(join(other, 'Private/s.md'), join(out, 'way.md')),
            note: 'f.md',
        },
        'a link on the way back into the vault': {
            first: ({ vault, out }) => {
                relink(join(vault, 'Open'), join(out, 'back'))
                symlinkSync(join(out, 'back'), join(vault, 'B'))
            },
            then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'back')),
            note: 'B/s.md',
        },
        'a link where a link of the vault led to nothing': {
            first: ({ vault, out }) => symlinkSync(join(out, 'later'), join(vault, 'L')),
            then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'later')),
            note: 'L/s.md',
        },
        'a link where a folder of git leads': {
            first: ({ vault, out }) => relink(join(out, 'in'), join(vault, '.git/x')),
            then: ({ other, out }) => relink(join(other, 'Private'), join(out, 'in/l')),
            note: '.git/x/l/s.md',
        },
    }
    for (const [what, { first, then, note }] of Object.entries(cases))
        test(`is made again for ${what}, with no change in the vault`, async () => {
            const at = linked()
            first?.(at)
            const { denyEntriesForRequest } = createDenyEntries({ vault: at.vault, requestChannel: () => 'chat', version: () => 1, forget() {} })
            const ask = () => denyEntriesForRequest(new Request('http://localhost/'))
            const before = await ask()
            expect(isDeniedPath(before, note)).toBe(false)
            expect(await ask()).toBe(before)
            then(at)
            const after = await ask()
            expect(isDeniedPath(after, note)).toBe(true)
            expect(await ask()).toBe(after)
        })

    test('stays as it is for an ordinary change outside, which would start an open chat again', async () => {
        const { vault, out } = linked()
        relink(join(out, 'in/deep'), join(out, 'in/l'))
        const list = await buildDenyPaths(vault, 'chat')
        writeFileSync(join(out, 'in/new.md'), 'x')
        writeFileSync(join(out, 'in/deep/n.md'), 'more')
        mkdirSync(join(out, 'in/made/here'), { recursive: true })
        writeFileSync(join(out, 'in/made/here/a.md'), 'x')
        renameSync(join(out, 'in/new.md'), join(out, 'in/made/new.md'))
        expect(await changedElsewhere(list)).toBe(false)
        // a folder that came meanwhile is watched from then on
        symlinkSync(join(out, 'in'), join(out, 'in/made/here/l'))
        expect(await changedElsewhere(list)).toBe(true)
    })

    test('is made again for a folder outside that arrives where a rule of the other vault hides it', async () => {
        const { other, vault } = linked()
        rules(other, 'Open/later')
        symlinkSync(join(other, 'Open'), join(vault, 'O'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(await changedElsewhere(list)).toBe(false)
        mkdirSync(join(other, 'Open/later'))
        writeFileSync(join(other, 'Open/later/n.md'), 'x')
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'O/later/n.md')).toBe(true)
    })

    test('is made again for a note that hides itself, new in a folder outside', async () => {
        const { vault, out } = linked()
        const list = await buildDenyPaths(vault, 'chat')
        writeFileSync(join(out, 'in/deep/own.md'), HIDDEN)
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'N/deep/own.md')).toBe(true)
    })

    test('is made again for a new note in a folder outside that a rule hides, of this vault or another', async () => {
        const { other, vault, out } = linked()
        rules(vault, 'N/deep', 'N/later/in')
        symlinkSync(join(other, 'Private'), join(vault, 'P'))
        const news: [string, string][] = [
            [join(out, 'in/deep/new.md'), 'N/deep/new.md'],
            [join(out, 'in/later/in/new.md'), 'N/later/in/new.md'],
            [join(other, 'Private/new.md'), 'P/new.md'],
        ]
        for (const [at, note] of news) {
            const list = await buildDenyPaths(vault, 'chat')
            expect([await changedElsewhere(list), isDeniedPath(list, note)], note).toEqual([false, false])
            mkdirSync(dirname(at), { recursive: true })
            writeFileSync(at, 'x')
            expect(await changedElsewhere(list), note).toBe(true)
            expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), note), note).toBe(true)
        }
    })

    asUser('is made again for a new note outside that cannot be opened', async () => {
        const { vault, out } = linked()
        const list = await buildDenyPaths(vault, 'chat')
        writeFileSync(join(out, 'in/s.md'), HIDDEN)
        chmodSync(join(out, 'in/s.md'), 0)
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'N/s.md')).toBe(true)
    })

    test('is made again for a second name of a hidden note, made in a folder outside', async () => {
        const { other, vault, out } = linked()
        rules(vault, 'Own')
        mkdirSync(join(vault, 'Own'))
        writeFileSync(join(vault, 'Own/s.md'), 'x')
        for (const [i, from] of [join(vault, 'Own/s.md'), join(other, 'Private/s.md')].entries()) {
            const list = await buildDenyPaths(vault, 'chat')
            expect(await changedElsewhere(list)).toBe(false)
            linkSync(from, join(out, `in/second${i}.md`))
            expect(await changedElsewhere(list)).toBe(true)
            expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), `N/second${i}.md`)).toBe(true)
        }
        // in place of an ordinary note
        writeFileSync(join(out, 'in/plain.md'), 'x')
        const list = await buildDenyPaths(vault, 'chat')
        expect([await changedElsewhere(list), isDeniedPath(list, 'N/plain.md')]).toEqual([false, false])
        linkSync(join(vault, 'Own/s.md'), join(out, 'in/tmp'))
        renameSync(join(out, 'in/tmp'), join(out, 'in/plain.md'))
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'N/plain.md')).toBe(true)
    })

    test('and the new list asks the other vaults again which files they hide', async () => {
        const { other, vault, out } = linked()
        writeFileSync(join(other, 'Open/sk.md'), HIDDEN)
        linkSync(join(other, 'Open/o.md'), join(out, 'in/o.md'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(list, 'N/o.md')).toBe(false)
        writeFileSync(join(other, 'Open/sk.png'), 'x')
        linkSync(join(other, 'Open/sk.png'), join(out, 'in/z.png'))
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'N/z.png')).toBe(true)
    })

    test('is made again for a new file beside a note of the same name that hides itself', async () => {
        const { vault, out } = linked()
        writeFileSync(join(out, 'in/secret.md'), HIDDEN)
        const list = await buildDenyPaths(vault, 'chat')
        writeFileSync(join(out, 'in/secret.pdf'), 'x')
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'N/secret.pdf')).toBe(true)
    })

    test('has a hidden note that was being saved when it was read', async () => {
        const { vault, out } = linked()
        const at = join(out, 'in/deep/n.md')
        // empties the note and writes it, as an editor does
        const script = `const { openSync, writeSync, closeSync } = require('node:fs'); const wait = ms => { for (const end = performance.now() + ms; performance.now() < end; ); }; console.log('ready'); for (;;) { const f = openSync(${JSON.stringify(at)}, 'w'); wait(0.3); writeSync(f, ${JSON.stringify(HIDDEN)}); closeSync(f); wait(8) }`
        writeFileSync(at, HIDDEN)
        const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe' })
        scripts.push(child)
        await child.stdout.getReader().read()
        const seen = { denied: 0, noticed: 0, missed: 0 }
        for (const end = Date.now() + 1500; Date.now() < end; ) {
            const list = await buildDenyPaths(vault, 'chat')
            seen[isDeniedPath(list, 'N/deep/n.md') ? 'denied' : (await changedElsewhere(list)) ? 'noticed' : 'missed']++
        }
        expect(seen.missed).toBe(0)
        expect(seen.denied).toBeGreaterThan(0)
    }, 15_000)

    onLinux('stays as it is beside a linked note with a name of the same start that is no text', async () => {
        const { vault, out } = linked()
        writeFileSync(join(out, 'caf.md'), 'x')
        writeFileSync(Buffer.concat([Buffer.from(join(out, 'caf.')), Buffer.from([0xe9])]), 'x')
        symlinkSync(join(out, 'caf.md'), join(vault, 'caf.md'))
        expect(await changedElsewhere(await buildDenyPaths(vault, 'chat'))).toBe(false)
    })

    test('stays as it is for a folder reached by the notes and by git, with links to nothing', async () => {
        const { vault, out } = linked()
        symlinkSync(join(out, 'in/loop'), join(out, 'in/loop'))
        symlinkSync('nowhere', join(out, 'in/none'))
        relink(join(out, 'in'), join(vault, '.git/x'))
        expect(await changedElsewhere(await buildDenyPaths(vault, 'chat'))).toBe(false)
    })

    test('is made again when the note beside a linked picture comes back and hides it', async () => {
        const { vault, out } = linked()
        writeFileSync(join(out, 'pic.png'), 'x')
        writeFileSync(join(out, 'away.txt'), HIDDEN)
        symlinkSync(join(out, 'pic.png'), join(vault, 'pic.png'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(list, 'pic.png')).toBe(false)
        renameSync(join(out, 'away.txt'), join(out, 'pic.md'))
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'pic.png')).toBe(true)
    })

    onLinux('is made again for a link in a folder outside with a name that is no text', async () => {
        const { other, vault, out } = linked()
        mkdirSync(odd(join(out, 'in')))
        await Bun.sleep(20)
        const list = await buildDenyPaths(vault, 'chat')
        expect(await changedElsewhere(list)).toBe(false)
        symlinkSync(join(other, 'Private'), odd(join(out, 'in'), 'l'))
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), join(other, 'Private/s.md'))).toBe(true)
    })

    for (const [what, moved] of Object.entries({ 'a folder outside': 'up/in', 'the folder above it': 'up' })) test(`is right while a script moves ${what} away and back`, async () => {
        const vault = vaultWith()
        register(vault)
        const out = away()
        const at = join(out, 'up/in')
        mkdirSync(at, { recursive: true })
        for (const name of ['n.md', 'pic.md']) writeFileSync(join(at, name), HIDDEN)
        writeFileSync(join(at, 'pic.png'), 'x')
        symlinkSync(at, join(vault, 'N'))
        symlinkSync(join(at, 'pic.png'), join(vault, 'pic.png'))
        const [here, there] = [join(out, moved), join(out, `${moved}2`)]
        const script = `const { renameSync } = require('node:fs'); const wait = ms => { for (const end = performance.now() + Math.random() * ms; performance.now() < end; ); }; process.stdin.on('data', () => { process.exit(0) }); console.log('ready'); const turn = () => { for (const end = performance.now() + 5; performance.now() < end; ) { renameSync(${JSON.stringify(here)}, ${JSON.stringify(there)}); wait(0.3); renameSync(${JSON.stringify(there)}, ${JSON.stringify(here)}); wait(0.3) } setImmediate(turn) }; turn()`
        for (let i = 0; i < 12; i++) {
            const child = Bun.spawn([process.execPath, '-e', script], { stdin: 'pipe', stdout: 'pipe' })
            scripts.push(child)
            await child.stdout.getReader().read()
            const list = await buildDenyPaths(vault, 'chat').catch(() => null)
            child.stdin.write('end')
            child.stdin.flush()
            await child.exited
            if (list && !(isDeniedPath(list, 'N/n.md') && isDeniedPath(list, 'pic.png'))) expect(await changedElsewhere(list)).toBe(true)
        }
    }, 20_000)
})

describe('what a list rests on outside', () => {
    const entries = (folder: string) => readdirSync(folder, { withFileTypes: true })
    const watch = (areHidden = false) => outsideLinks('/no/vault', () => false, async () => areHidden)
    const settled = async () => {
        const folder = away()
        writeFileSync(join(folder, 'a.md'), 'x')
        await Bun.sleep(20)
        return folder
    }

    test('is steady while nothing moves', async () => {
        const [folder, outside] = [await settled(), watch()]
        ;(await outside.folder(folder))(entries(folder))
        outside.link(join(folder, 'l'), undefined, 'end', async () => 'end')
        expect([await outside.isSteady(), await outside.hasChanged()]).toEqual([true, false])
    })

    const moves: Record<string, (outside: ReturnType<typeof outsideLinks>, folder: string) => Promise<void> | void> = {
        'a link that was found to lead to two places': outside => {
            for (const end of ['one', 'other']) outside.link('/out/l', undefined, end, async () => 'one')
        },
        'a link that leads elsewhere by the end': outside => outside.link('/out/l', undefined, 'one', async () => 'other'),
        'a link that cannot be looked at any more': outside => outside.link('/out/l', undefined, 'one', () => Promise.reject(new Error('shut'))),
        'a folder that was gone when it was listed': async (outside, folder) => (await outside.folder(folder))('gone'),
        'a hidden note that was gone when it was read': async (outside, folder) => {
            ;(await outside.folder(folder))(entries(folder))
            outside.file(join(folder, 'a.md'))
        },
        'a hidden note that another one was in the place of': async (outside, folder) => {
            ;(await outside.folder(folder))(entries(folder))
            outside.file(join(folder, 'a.md'), statSync(folder))
        },
        'a file of no folder that was looked at, gone when it was read': (outside, folder) => outside.file(join(folder, 'a.md')),
        'a folder that was another one when it was listed': async (outside, folder) => (await outside.folder(folder))([]),
        'a folder above it that was moved away between a name and its look': (outside, folder) => outside.gone(folder),
        'a folder that could not be looked at just before': async (outside, folder) => {
            const at = join(folder, 'in')
            mkdirSync(at)
            writeFileSync(join(at, 'b.md'), 'x')
            chmodSync(folder, 0)
            const listed = await outside.folder(at)
            chmodSync(folder, 0o700)
            listed(entries(at))
        },
        'a folder that was gone just before': async (outside, folder) => {
            const at = join(folder, 'later')
            const listed = await outside.folder(at)
            renameSync(await settled(), at)
            listed(entries(at))
            renameSync(at, `${at}2`)
        },
        'a folder that was listed twice, with a hidden note made between': async (outside, folder) => {
            for (const name of ['b.md', 'c.md']) {
                ;(await outside.folder(folder))(entries(folder))
                writeFileSync(join(folder, name), 'x')
            }
        },
    }
    for (const [what, move] of Object.entries(moves))
        (what.includes('could not be') ? asUser : test)(`is not steady with ${what}, and counts as changed from then on`, async () => {
            const [folder, outside] = [await settled(), watch(true)]
            await move(outside, folder)
            expect([await outside.isSteady(), await outside.hasChanged()]).toEqual([false, true])
        })

    test('is steady while ordinary files are written, saved and removed, and folders move back to where they were', async () => {
        const [folder, outside] = [await settled(), watch()]
        const at = join(folder, 'a.md')
        ;(await outside.folder(folder))(entries(folder))
        outside.file(at, statSync(at))
        writeFileSync(at, 'more')
        expect(await outside.isSteady()).toBe(true)
        outside.file(at, statSync(at))
        writeFileSync(join(folder, 'tmp'), 'x')
        ;(await outside.folder(folder))(entries(folder))
        renameSync(join(folder, 'tmp'), at)
        renameSync(folder, `${folder}2`)
        renameSync(`${folder}2`, folder)
        expect([await outside.isSteady(), await outside.hasChanged()]).toEqual([true, false])
    })

    asUser('leaves out a folder that is shut, where a list would be made again for each question', async () => {
        const [folder, outside] = [await settled(), watch()]
        mkdirSync(join(folder, 'in'))
        chmodSync(folder, 0)
        ;(await outside.folder(join(folder, 'in')))()
        expect([await outside.isSteady(), await outside.hasChanged()]).toEqual([true, false])
        chmodSync(folder, 0o700)
    })

    test('reads a new note again that was gone when it was read', async () => {
        const folder = await settled()
        let answer: boolean | undefined
        const outside = outsideLinks('/no/vault', () => false, async () => answer)
        ;(await outside.folder(folder))(entries(folder))
        writeFileSync(join(folder, 'b.md'), 'x')
        // a file that comes and goes says nothing
        expect(await outside.hasChanged()).toBe(false)
        answer = true
        expect(await outside.hasChanged()).toBe(true)
    })
})

describe('a link in the notes that cannot be looked at', () => {
    for (const [what, name] of Object.entries({ 'a picture beside a note that hides itself': 'pic.png', 'a note another vault hides': 'l.md', 'a note there that is not made yet': 'later.md' }))
        asUser(`is in every list while a script shuts and opens the folder it leads to: ${what}`, async () => {
            const other = vaultWith({ 'Private/s.md': 'x' })
            rules(other, 'Private')
            const out = away()
            const shut = join(out, 'in')
            mkdirSync(shut)
            writeFileSync(join(shut, 'pic.png'), 'x')
            writeFileSync(join(shut, 'pic.md'), HIDDEN)
            symlinkSync(join(other, 'Private/s.md'), join(shut, 'l.md'))
            symlinkSync(join(other, 'Private/later.md'), join(shut, 'later.md'))
            const vault = vaultWith()
            register(vault, other)
            symlinkSync(join(shut, name), join(vault, name))
            const script = `const { chmodSync } = require('node:fs'); console.log('ready'); for (;;) for (const mode of [0, 0o600, 0o700, 0o700]) { chmodSync(${JSON.stringify(shut)}, mode); for (const end = performance.now() + Math.random() * 0.2; performance.now() < end; ); }`
            const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe' })
            scripts.push(child)
            await child.stdout.getReader().read()
            const seen = { denied: 0, missed: 0, refused: 0 }
            for (const end = Date.now() + 1500; Date.now() < end; ) {
                const list = await buildDenyPaths(vault, 'chat').catch(() => null)
                seen[list === null ? 'refused' : isDeniedPath(list, name) ? 'denied' : 'missed']++
            }
            child.kill('SIGKILL')
            await child.exited
            chmodSync(shut, 0o700)
            expect(seen.missed).toBe(0)
            expect(seen.denied).toBeGreaterThan(0)
        }, 15_000)

    test('is as hidden as the file is under its name, such as that of a base', async () => {
        const vault = vaultWith()
        const out = away()
        writeFileSync(join(out, 'store.txt'), '{"visibility":"hidden"}')
        writeFileSync(join(out, 'open.txt'), '{"view":"table"}')
        symlinkSync(join(out, 'store.txt'), join(vault, 'b.base.jsonl'))
        symlinkSync(join(out, 'open.txt'), join(vault, 'c.base.jsonl'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(['b', 'c'].map(n => isDeniedPath(list, `${n}.base.jsonl`))).toEqual([true, false])
    })

    test('and leads to nothing hides nothing', async () => {
        const vault = vaultWith()
        register(vault)
        symlinkSync('nowhere/at/all', join(vault, 'a'))
        symlinkSync(`${away()}/none.md`, join(vault, 'c.md'))
        // longer than a path can be, in bytes; macOS makes no such link
        if (process.platform !== 'darwin') symlinkSync(`none/${Array(17).fill('é'.repeat(110)).join('/')}`, join(vault, 'long'))
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
    })
})

describe('a name in the notes that is no text', () => {
    const setUp = () => {
        const other = vaultWith({ 'Private/s.md': 'x' })
        rules(other, 'Private')
        const vault = vaultWith()
        register(vault, other)
        return { other, vault, secret: join(other, 'Private/s.md') }
    }
    onLinux('closes what a link with such a name, or in a folder with one, leads to, and nothing else', async () => {
        for (const make of [
            ({ vault, secret }: ReturnType<typeof setUp>) => symlinkSync(secret, odd(vault)),
            ({ vault, secret }: ReturnType<typeof setUp>) => symlinkSync(secret, odd(join(vault, 'Open'))),
            ({ vault, secret }: ReturnType<typeof setUp>) => {
                mkdirSync(odd(vault, 'deep'), { recursive: true })
                symlinkSync(secret, odd(vault, 'deep', 'l.md'))
            },
            // in a folder outside that a link leads to
            ({ vault, secret }: ReturnType<typeof setUp>) => {
                const out = away()
                symlinkSync(out, join(vault, 'N'))
                symlinkSync(secret, odd(out))
            },
        ]) {
            const at = setUp()
            make(at)
            const list = await buildDenyPaths(at.vault, 'chat')
            expect([at.secret, 'Open/o.md'].map(p => isDeniedPath(list, p))).toEqual([true, false])
            expect(unnamedRefusal(list)).toBeNull()
        }
    })

    onLinux('judges what a link with an ordinary name leads to there', async () => {
        const { vault, secret } = setUp()
        const out = away()
        mkdirSync(odd(out))
        writeFileSync(odd(out, 'n.md'), 'x')
        symlinkSync(odd(out, 'n.md'), join(vault, 'l.md'))
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        writeFileSync(odd(out, 'n.md'), HIDDEN)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'l.md')).toBe(true)
        rmSync(join(vault, 'l.md'))
        // only by way of such a name
        symlinkSync(secret, odd(out, 'l'))
        symlinkSync(odd(out, 'l'), join(vault, 'l.md'))
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'l.md')).toBe(true)
    })

    onLinux('closes the folder of a second name of a hidden note', async () => {
        const { vault } = setUp()
        rules(vault, 'Private')
        mkdirSync(join(vault, 'Private'))
        writeFileSync(join(vault, 'Private/s.md'), 'x')
        linkSync(join(vault, 'Private/s.md'), odd(join(vault, 'Open')))
        const list = await buildDenyPaths(vault, 'chat')
        expect(['Private/s.md', 'Open/o.md', 'a.md'].map(p => isDeniedPath(list, p))).toEqual([true, true, false])
        expect(unnamedRefusal(list)).toBeNull()
    })

    onLinux('closes the folder of a note that hides itself, and nothing for ordinary ones', async () => {
        const { vault } = setUp()
        writeFileSync(odd(vault), 'x')
        mkdirSync(odd(join(vault, 'Open')))
        writeFileSync(odd(join(vault, 'Open'), 'n.md'), '---\nvisibility: chat-only\n---\nx')
        writeFileSync(join(vault, 'a\uFFFD.md'), 'x')
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        expect(isDeniedPath(await buildDenyPaths(vault, 'daemon'), 'Open/o.md')).toBe(true)
        writeFileSync(odd(join(vault, 'Open'), 'n.md'), HIDDEN)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'Open/o.md')).toBe(true)
    })
})

describe('a link of git to a folder that holds the vault', () => {
    const setUp = (files: Record<string, string>) => {
        const top = realpathSync(tempDir('around-'))
        for (const [path, text] of Object.entries({ 'in/vault/a.md': 'x', ...files })) {
            mkdirSync(dirname(join(top, path)), { recursive: true })
            writeFileSync(join(top, path), text)
        }
        const vault = join(top, 'in/vault')
        relink(top, join(vault, '.git/x'))
        return { top, vault }
    }

    test('closes the notes of another vault that hide themselves, and nothing else', async () => {
        const { top, vault } = setUp({ 'other/Open/own.md': HIDDEN, 'other/Open/own.png': 'x', 'other/Open/chat.md': '---\nvisibility: chat-only\n---\nx', 'other/Open/o.md': 'x', 'other/Private/y.md': '---\nvisibility: all\n---\nx' })
        const other = join(top, 'other')
        rules(other, 'Private')
        register(vault, other)
        const chat = await buildDenyPaths(vault, 'chat')
        const daemon = await buildDenyPaths(vault, 'daemon')
        for (const p of ['.git/x/other/Open/own.md', join(other, 'Open/own.md'), join(other, 'Open/own.png')]) expect(isDeniedPath(chat, p), p).toBe(true)
        expect(sandboxDenyRead(chat, vault)).toContain(join(other, 'Open/own.md'))
        // their text is looked for in what an agent is given
        expect(new Set(chat.filter(e => e.abs.endsWith('own.md')).map(hiddenText))).toEqual(new Set([HIDDEN]))
        for (const p of ['.git/x/other/Open/o.md', join(other, 'Open/o.md'), join(other, 'Open/chat.md'), 'a.md', '.git/x/in/vault/a.md']) expect(isDeniedPath(chat, p), p).toBe(false)
        expect(isDeniedPath(daemon, join(other, 'Open/chat.md'))).toBe(true)
    })

    test('also when the other vault is the folder around it, or links back to this one', async () => {
        const { top, vault } = setUp({ 'beside/own.md': HIDDEN, 'in/own.md': HIDDEN, 'in/vault/.settings': '' })
        writeFileSync(join(top, '.settings'), '')
        symlinkSync(vault, join(top, 'beside/back'))
        symlinkSync(join(top, 'beside'), join(vault, 'out'))
        register(vault, top)
        const denied = await buildDenyPaths(vault, 'chat')
        for (const p of ['beside/own.md', 'in/own.md']) expect(isDeniedPath(denied, join(top, p)), p).toBe(true)
        expect(isDeniedPath(denied, 'a.md')).toBe(false)
    })

    test('and has the list refuse while the other vault cannot tell', async () => {
        const { top, vault } = setUp({ 'other/.settings': 'chatVisibility: [', 'other/o.md': 'x' })
        register(vault, join(top, 'other'))
        writeFileSync(join(top, 'other/.settings'), 'folderVisibility: [')
        await expect(buildDenyPaths(vault, 'chat')).rejects.toThrow('cannot look into')
    })

    test('leaves the vault open by the links it was opened by, and closes all beside them', async () => {
        const { top, vault } = setUp({ 'in/links/n.md': 'x', 'in/links/deep/n.md': 'x', 'in/sib.md': 'x', 'in/stuff/n.md': 'x', 'far/n.md': 'x' })
        rules(top, 'in')
        register(vault, top)
        symlinkSync(vault, join(top, 'in/links/current'))
        symlinkSync(vault, join(top, 'in/links/deep/current'))
        // by one link and then another, also in a folder that only the hidden one leads to
        symlinkSync(vault, join(top, 'in/stuff/current'))
        symlinkSync(join(top, 'in/stuff'), join(top, 'in/links/way'))
        symlinkSync(vault, join(top, 'far/current'))
        symlinkSync(join(top, 'far'), join(top, 'in/far'))
        for (const by of ['in/links/current', 'in/links/deep/current', 'in/links/way/current', 'in/far/current', 'in/vault']) {
            const root = join(top, by)
            const denied = await buildDenyPaths(root, 'chat')
            for (const p of ['a.md', join(root, 'a.md'), join(vault, 'a.md')]) expect(isDeniedPath(denied, p), `${by} ${p}`).toBe(false)
            for (const p of [...closedPlaces(denied, root), ...sandboxDenyRead(denied, root)]) for (const v of [root, vault]) expect(`${v}/a.md`.startsWith(`${p}/`), `${by} ${p}`).toBe(false)
            for (const p of ['in/links/n.md', 'in/links/deep/n.md', 'in/sib.md', 'in/stuff/n.md', 'far/n.md']) expect(isDeniedPath(denied, join(top, p)), `${by} ${p}`).toBe(true)
        }
    })

    onLinux('has the shell refused when a file beside the vault has a name that is no text', async () => {
        const { top, vault } = setUp({ 'in/links/n.md': 'x' })
        rules(top, 'in')
        register(vault, top)
        symlinkSync(vault, join(top, 'in/links/current'))
        writeFileSync(odd(join(top, 'in')), 'x')
        expect(unnamedRefusal(await buildDenyPaths(vault, 'chat'))).toContain('Rename')
        renameSync(odd(join(top, 'in')), odd(join(top, 'in/links')))
        expect(unnamedRefusal(await buildDenyPaths(join(top, 'in/links/current'), 'chat'))).toContain('Rename')
        // in a folder that is closed whole it needs no rule of its own
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), join(top, 'in/links/n.md'))).toBe(true)
    })
})
