import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bismuthHome } from '../src/bismuthHome'
import { deleteEntry, moveEntry, writeNote } from '../src/files'
import { appendJot } from '../src/jot'
import { blockedWrite, checkOutsideWrite, guardOutsideWrites, mayWriteAt, outsideWriteAt, settleBlockedWrite, unguardOutsideWrites } from '../src/outsideWrite'
import { allowAlways, allowedPlaces, allowOnce, canAllowAlways, commandPrint, forgetPlace, isAlwaysAllowed, outsideWritesFile, takeOnce } from '../src/outsideWriteStore'
import { makeVault, tempDir } from './helpers'

const outsideDir = () => realpathSync(tempDir('outside-'))

afterEach(() => {
    unguardOutsideWrites()
    rmSync(outsideWritesFile(), { force: true })
})

describe('outsideWriteAt', () => {
    test('a path in the vault, linked inside it or not, stays in', () => {
        const vault = makeVault({ 'a.md': 'a', 'Real/b.md': 'b' })
        symlinkSync('Real', join(vault, 'Link'))
        for (const p of ['a.md', 'new/x.md', 'Link/b.md', '..not/x.md']) expect(outsideWriteAt(vault, p), p).toBeNull()
    })

    test('a vault that is itself reached through a link is not outside of itself', () => {
        const vault = makeVault({ 'a.md': 'a' })
        const alias = join(outsideDir(), 'alias')
        symlinkSync(vault, alias)
        expect(outsideWriteAt(alias, 'a.md')).toBeNull()
        expect(outsideWriteAt(alias, 'new/x.md')).toBeNull()
    })

    test('names the landing, the link and the place, for a file, a folder, a chain and a link to nothing', () => {
        const vault = makeVault({ 'Notes/a.md': 'a' })
        const out = outsideDir()
        symlinkSync(join(out, 'rc'), join(vault, 'file.md'))
        symlinkSync(out, join(vault, 'Notes/away'))
        symlinkSync('Notes/away', join(vault, 'chain'))
        expect(outsideWriteAt(vault, 'file.md')).toMatchObject({ landing: join(out, 'rc'), link: 'file.md', place: join(out, 'rc') })
        expect(outsideWriteAt(vault, 'Notes/away/x/y.md')).toMatchObject({ landing: join(out, 'x/y.md'), link: 'Notes/away', place: out })
        expect(outsideWriteAt(vault, 'chain/z.md')).toMatchObject({ landing: join(out, 'z.md'), link: 'chain', place: out })
    })

    test('a write that replaces a link does not follow it, and one in a linked folder still leaves', () => {
        const vault = makeVault({})
        const out = outsideDir()
        symlinkSync(join(out, 'rc'), join(vault, 'file.md'))
        symlinkSync(out, join(vault, 'away'))
        expect(outsideWriteAt(vault, 'file.md', { replaces: true })).toBeNull()
        expect(outsideWriteAt(vault, 'away/x.md', { replaces: true })?.landing).toBe(join(out, 'x.md'))
    })

    test('links that lead in a circle are an error, never a pass', () => {
        const vault = makeVault({})
        symlinkSync('b', join(vault, 'a'))
        symlinkSync('a', join(vault, 'b'))
        expect(() => outsideWriteAt(vault, 'a/x.md')).toThrow('circle')
    })
})

describe('a process that works for an agent', () => {
    function linked() {
        const vault = makeVault({ 'a.md': 'a' })
        const out = outsideDir()
        writeFileSync(join(out, 'rc'), 'kept\n')
        symlinkSync(join(out, 'rc'), join(vault, 'Inbox.md'))
        symlinkSync(out, join(vault, 'Away'))
        return { vault, out, text: () => readFileSync(join(out, 'rc'), 'utf8') }
    }

    test('the owner writes, moves and deletes through any link', async () => {
        const { vault, out, text } = linked()
        await writeNote(vault, 'Inbox.md', 'mine\n')
        expect(text()).toBe('mine\n')
        moveEntry(vault, 'a.md', 'Away/a.md')
        deleteEntry(vault, 'Away/a.md')
        expect(readdirSync(out)).toEqual(['rc'])
        expect(existsSync(outsideWritesFile())).toBe(false)
    })

    test('is refused each kind of write, with nothing changed on either side', async () => {
        const { vault, out, text } = linked()
        guardOutsideWrites({ vaults: [vault] })
        const refused = expect.objectContaining({ code: 'OUTSIDE_VAULT', statusCode: 403 })
        await expect(writeNote(vault, 'Inbox.md', 'x')).rejects.toEqual(refused)
        await expect(writeNote(vault, 'Away/new/x.md', 'x')).rejects.toEqual(refused)
        await expect((async () => appendJot(vault, 'Inbox.md', 'x'))()).rejects.toEqual(refused)
        await expect((async () => moveEntry(vault, 'a.md', 'Away/a.md'))()).rejects.toEqual(refused)
        await expect((async () => deleteEntry(vault, 'Away/rc'))()).rejects.toEqual(refused)
        expect(text()).toBe('kept\n')
        expect(readdirSync(out)).toEqual(['rc'])
        expect(readFileSync(join(vault, 'a.md'), 'utf8')).toBe('a')
    })

    test('the refusal names the link and never the place', async () => {
        const { vault, out } = linked()
        guardOutsideWrites({ vaults: [vault] })
        const error = await writeNote(vault, 'Inbox.md', 'x').catch(e => e as Error)
        expect((error as Error).message).toContain('Inbox.md')
        expect((error as Error).message).not.toContain(out)
        expect(blockedWrite()).toMatchObject({ partly: false, write: { landing: join(out, 'rc') } })
    })

    test('after a yes that write goes through, and another place still does not', async () => {
        const { vault, out, text } = linked()
        guardOutsideWrites({ vaults: [vault] })
        await writeNote(vault, 'Inbox.md', 'x').catch(() => {})
        settleBlockedWrite(true)
        await writeNote(vault, 'Inbox.md', 'yes\n')
        expect(text()).toBe('yes\n')
        await expect(writeNote(vault, 'Away/other.md', 'x')).rejects.toMatchObject({ code: 'OUTSIDE_VAULT' })
        expect(existsSync(join(out, 'other.md'))).toBe(false)
    })

    test('a write before the refused one is told of, so the command is not run twice', async () => {
        const { vault } = linked()
        guardOutsideWrites({ vaults: [vault] })
        await writeNote(vault, 'a.md', 'first')
        await writeNote(vault, 'Inbox.md', 'x').catch(() => {})
        expect(blockedWrite()?.partly).toBe(true)
    })

    test('what a move or a delete carries along is checked with it, before anything moves', () => {
        const vault = makeVault({ '.daemon/pages/id.md': 'page', '.daemon/pages/.triggers/id': 'x', 'a.pdf': 'a', 'a.pdf.draw': 'ink', 'b.pdf.draw': 'older ink' })
        const [state, trash] = [outsideDir(), outsideDir()]
        writeFileSync(join(state, 'id.json'), '{"own":1}')
        symlinkSync(state, join(vault, '.daemon/pages/.state'))
        symlinkSync(trash, join(vault, '.trash'))
        guardOutsideWrites({ vaults: [vault] })
        for (const work of [
            () => deleteEntry(vault, '.daemon/pages/id.md'),
            () => moveEntry(vault, '.daemon/pages/id.md', '.daemon/pages/other.md'),
            () => moveEntry(vault, 'a.pdf', 'b.pdf'),
        ])
            expect(work).toThrow('leads outside the vault')
        expect(readFileSync(join(state, 'id.json'), 'utf8')).toBe('{"own":1}')
        expect(readdirSync(trash)).toEqual([])
        expect(readFileSync(join(vault, 'a.pdf.draw'), 'utf8')).toBe('ink')
        expect(readFileSync(join(vault, 'b.pdf.draw'), 'utf8')).toBe('older ink')
        expect(existsSync(join(vault, '.daemon/pages/.triggers/id'))).toBe(true)
    })

    test('a record the app can do without asks nobody', () => {
        const { vault } = linked()
        guardOutsideWrites({ vaults: [vault] })
        expect(mayWriteAt(join(vault, 'Away/log'))).toBe(false)
        expect(mayWriteAt(join(vault, 'log'))).toBe(true)
        expect(blockedWrite()).toBeUndefined()
    })

    test('a vault named by its link and by its real path is the same vault', () => {
        const { vault } = linked()
        const alias = join(outsideDir(), 'alias')
        symlinkSync(vault, alias)
        guardOutsideWrites({ vaults: [alias] })
        for (const v of [alias, realpathSync(vault)]) expect(() => checkOutsideWrite(join(v, 'Inbox.md')), v).toThrow('outside the vault')
    })
})

describe('what the person allowed', () => {
    const JOT = { args: ['jot', 'x'], cwd: '/v' }

    test('once is one run of one command, for all it was allowed', () => {
        const vault = makeVault({})
        const print = commandPrint(JOT)
        allowOnce(vault, print, ['/a'])
        allowOnce(vault, print, ['/b'])
        allowOnce(vault, commandPrint({ ...JOT, cwd: '/w' }), ['/c'])
        expect(takeOnce(vault, commandPrint({ ...JOT, args: ['jot', 'y'] }))).toEqual([])
        expect(takeOnce(vault, print)).toEqual(['/a', '/b'])
        expect(takeOnce(vault, print)).toEqual([])
        expect(takeOnce(vault, commandPrint({ ...JOT, cwd: '/w' }))).toEqual(['/c'])
    })

    test('a process that does many things never uses a yes to one run', async () => {
        const vault = makeVault({})
        const out = outsideDir()
        symlinkSync(out, join(vault, 'Away'))
        allowOnce(vault, commandPrint(JOT), [join(out, 'x.md')])
        guardOutsideWrites({ vaults: [vault] })
        await expect(writeNote(vault, 'Away/x.md', 'x')).rejects.toMatchObject({ code: 'OUTSIDE_VAULT' })
        guardOutsideWrites({ vaults: [vault] }, () => JOT)
        await writeNote(vault, 'Away/x.md', 'x')
        expect(readdirSync(out)).toEqual(['x.md'])
    })

    test('processes that change the list at once lose nothing', async () => {
        const vault = makeVault({})
        const store = join(import.meta.dir, '../src/outsideWriteStore.ts')
        const run = (n: number) =>
            Bun.spawn(['bun', '-e', `const { allowAlways } = await import(${JSON.stringify(store)}); for (let i = 0; i < 15; i++) allowAlways(${JSON.stringify(vault)}, '/p${n}-' + i, false)`], { stderr: 'inherit' }).exited
        expect(await Promise.all([run(1), run(2), run(3)])).toEqual([0, 0, 0])
        expect(allowedPlaces(vault)).toHaveLength(45)
    }, 30_000)

    test('always covers the folder and not its neighbour, for this vault, until it is taken back', () => {
        const vault = makeVault({})
        const out = outsideDir()
        allowAlways(vault, out, true)
        expect(isAlwaysAllowed(vault, join(out, 'x/y.md'))).toBe(true)
        expect(isAlwaysAllowed(vault, `${out}-2/x.md`)).toBe(false)
        expect(isAlwaysAllowed(makeVault({}), join(out, 'x.md'))).toBe(false)
        expect(allowedPlaces(vault)).toEqual([`${out}/`])
        expect(forgetPlace(vault, out)).toBe(true)
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(false)
    })

    test('always for a file is not for what a folder there would hold', () => {
        const vault = makeVault({})
        allowAlways(vault, '/x/fish', false)
        expect(isAlwaysAllowed(vault, '/x/fish')).toBe(true)
        expect(isAlwaysAllowed(vault, '/x/fish/config.fish')).toBe(false)
    })

    test('a link led elsewhere after a yes is asked about again', async () => {
        const vault = makeVault({})
        const [first, second] = [outsideDir(), outsideDir()]
        symlinkSync(first, join(vault, 'Away'))
        allowAlways(vault, first, true)
        guardOutsideWrites({ vaults: [vault] })
        await writeNote(vault, 'Away/x.md', 'x')
        rmSync(join(vault, 'Away'))
        symlinkSync(second, join(vault, 'Away'))
        await expect(writeNote(vault, 'Away/x.md', 'x')).rejects.toMatchObject({ code: 'OUTSIDE_VAULT' })
        expect(readdirSync(second)).toEqual([])
    })

    test('the home folder, what is above it and the folder this list is in are never allowed as a whole', () => {
        for (const p of [homedir(), '/', bismuthHome(), bismuthHome('cache')]) expect(canAllowAlways(p), p).toBe(false)
        expect(canAllowAlways(join(homedir(), 'Documents'))).toBe(true)
    })

    test('nor are they when a link leads to the home folder, as a Mac has for its temp folders', () => {
        const saved = process.env.BISMUTH_HOME
        const real = outsideDir()
        const link = join(outsideDir(), 'home')
        symlinkSync(real, link)
        process.env.BISMUTH_HOME = join(link, 'bismuth')
        try {
            // before the folder is there, and after
            for (const make of [() => {}, () => mkdirSync(join(real, 'bismuth'))]) {
                make()
                for (const p of [real, link, join(real, 'bismuth'), join(link, 'bismuth/cache/x')]) expect(canAllowAlways(p), p).toBe(false)
                expect(canAllowAlways(join(real, 'notes'))).toBe(true)
            }
        } finally {
            if (saved === undefined) delete process.env.BISMUTH_HOME
            else process.env.BISMUTH_HOME = saved
        }
    })

    test('the list is readable by the person alone, and a broken one allows nothing', () => {
        const vault = makeVault({})
        const out = outsideDir()
        allowAlways(vault, out, true)
        if (process.platform !== 'win32') expect(statSync(outsideWritesFile()).mode & 0o777).toBe(0o600)
        for (const text of ['{', '[]', 'null', `{"${realpathSync(vault)}": {"always": "${out}"}}`]) {
            mkdirSync(bismuthHome(), { recursive: true })
            writeFileSync(outsideWritesFile(), text)
            expect(isAlwaysAllowed(vault, join(out, 'x')), text).toBe(false)
        }
        // and is put aside, not written over
        writeFileSync(outsideWritesFile(), '{ broken')
        allowAlways(vault, out, true)
        expect(readFileSync(`${outsideWritesFile()}.broken`, 'utf8')).toBe('{ broken')
        rmSync(`${outsideWritesFile()}.broken`)
    })
})
