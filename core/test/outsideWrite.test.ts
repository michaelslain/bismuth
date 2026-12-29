import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { bismuthHome } from '../src/bismuthHome'
import { appendBinary, deleteEntry, moveEntry, writeNote } from '../src/files'
import { appendJot } from '../src/jot'
import { blockedWrite, checkOutsideWrite, fillFolder, guardOutsideWrites, mayWriteAt, outsideWriteAt, type OutsideWrites, settleBlockedWrite, unguardOutsideWrites } from '../src/outsideWrite'
import { allowAlways, allowedPlaces, allowOnce, canAllowAlways, commandPrint, forgetPlace, isAlwaysAllowed, outsideWritesFile, takeOnce } from '../src/outsideWriteStore'
import { agentWriteRoots } from '../src/visibilityCliGate'
import { makeVault, tempDir } from './helpers'

const outsideDir = () => realpathSync(tempDir('outside-'))

afterEach(() => {
    unguardOutsideWrites()
    rmSync(outsideWritesFile(), { force: true })
})

describe('the vaults of a command', () => {
    const before = process.env.BISMUTH_DAEMON_DIR
    afterEach(() => {
        if (before === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = before
    })
    /** Two vaults, one in the other, listed in the order that `list` puts them, and a link to each. */
    function nested(list: (outer: string, inner: string) => string[]) {
        const top = outsideDir()
        const [outer, inner] = [join(top, 'o'), join(top, 'o/i')]
        for (const d of ['o/i/sub', 'o/i/.daemon/memory']) mkdirSync(join(top, d), { recursive: true })
        symlinkSync(outer, join(top, 'outer'))
        symlinkSync(inner, join(top, 'inner'))
        const daemon = join(top, 'daemon')
        mkdirSync(daemon)
        writeFileSync(join(daemon, 'vaults.json'), JSON.stringify(list(outer, inner)))
        process.env.BISMUTH_DAEMON_DIR = daemon
        const rootsOf = (named: string) => agentWriteRoots(['write', 'x.md', '--vault', named], { BISMUTH_VAULT: undefined })
        return { top, outer, inner, rootsOf }
    }

    test('a vault in a vault is found over a link, whatever the order of the list', () => {
        for (const list of [(o: string, i: string) => [o, i], (o: string, i: string) => [i, o]]) {
            const { top, inner, rootsOf } = nested(list)
            const link = join(top, 'inner')
            for (const named of [link, join(link, 'sub'), join(link, '.daemon/memory')]) expect(rootsOf(named), named).toEqual({ vaults: [{ path: link, real: inner }], others: [] })
        }
    })

    test('so is one that only its settings show, in a vault that is listed', () => {
        const { top, inner, rootsOf } = nested(o => [o])
        writeFileSync(join(inner, '.settings'), '')
        const link = join(top, 'inner')
        expect(rootsOf(join(link, '.daemon/memory'))).toEqual({ vaults: [{ path: link, real: inner }], others: [] })
    })

    // root may look into every folder, so this shows something only for another user
    test('a listed vault in a folder that is closed to this process stops no command for another vault', () => {
        const { top, outer, rootsOf } = nested((o, i) => [join(o, '../shut/v'), o, i])
        const shut = join(top, 'shut')
        mkdirSync(join(shut, 'v'), { recursive: true })
        chmodSync(shut, 0)
        try {
            expect(rootsOf(join(top, 'outer')).vaults).toEqual([{ path: join(top, 'outer'), real: outer }])
        } finally {
            chmodSync(shut, 0o700)
        }
    })

    test("the session's own vault may be a link to a folder that comes later, as on a drive that is mounted late", () => {
        const { top } = nested(o => [join(o, '../own')])
        const [late, link] = [join(top, 'late'), join(top, 'own')]
        symlinkSync(late, link)
        const roots = agentWriteRoots([], { BISMUTH_VAULT: link })
        expect(roots.vaults).toEqual([{ path: link, real: late }])
        guardOutsideWrites(roots)
        mkdirSync(late)
        checkOutsideWrite(join(link, 'x.md'))
    })

    test('a folder that the environment alone calls a vault is none, and a vault that is known or has settings is one', () => {
        const { top, outer, inner } = nested(o => [o])
        const plain = join(top, 'plain')
        mkdirSync(join(plain, '.daemon/memory'), { recursive: true })
        for (const env of [{ BISMUTH_VAULT: plain }, { BISMUTH_VAULT: outer, BISMUTH_MEMORY_DIR: join(plain, '.daemon/memory') }]) {
            const roots = agentWriteRoots([], env)
            expect(roots.vaults.some(v => v.real === plain)).toBe(false)
            expect(roots.others).toEqual([plain])
            guardOutsideWrites(roots)
            expect(() => checkOutsideWrite(join(plain, 'x.md'))).toThrow('not a vault')
            unguardOutsideWrites()
        }
        expect(agentWriteRoots([], { BISMUTH_VAULT: outer }).vaults[0]).toEqual({ path: outer, real: outer })
        // a folder of a vault stands for the vault, as one that is named does
        expect(agentWriteRoots([], { BISMUTH_VAULT: join(inner, 'sub') }).vaults[0]).toEqual({ path: outer, real: outer })
        writeFileSync(join(plain, '.settings'), '')
        expect(agentWriteRoots([], { BISMUTH_VAULT: plain }).vaults[0]).toEqual({ path: plain, real: plain })
    })

    test('a link that is led out of the vault once the vaults are known lets nothing out', () => {
        for (const settings of [false, true]) {
            const { top, outer, rootsOf } = nested(o => (settings ? [] : [o]))
            if (settings) writeFileSync(join(outer, '.settings'), '')
            const out = join(top, 'out')
            mkdirSync(out)
            const link = join(top, 'outer')
            const roots = rootsOf(link)
            expect(roots.vaults).toEqual([{ path: link, real: outer }])
            rmSync(link)
            symlinkSync(out, link)
            guardOutsideWrites(roots)
            expect(() => checkOutsideWrite(join(link, 'x.md'))).toThrow('refused')
            unguardOutsideWrites()
        }
    })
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

describe('another vault this machine knows', () => {
    const daemonDir = process.env.BISMUTH_DAEMON_DIR
    afterEach(() => {
        if (daemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = daemonDir
    })

    test('what decides what it hides is off-limits under any name, whatever the person allowed', () => {
        process.env.BISMUTH_DAEMON_DIR = tempDir('daemon-')
        const vault = realpathSync(makeVault({ 'a.md': 'a' }))
        const other = realpathSync(makeVault({ 'b.md': 'b', 'rules.txt': '' }))
        symlinkSync('rules.txt', join(other, '.settings'))
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other]))
        allowAlways(vault, other, true)
        guardOutsideWrites({ vaults: [vault] })
        for (const p of ['.settings', 'rules.txt', '.daemon/processes/x.md']) expect(() => checkOutsideWrite(join(other, p)), p).toThrow('off-limits')
        expect(() => checkOutsideWrite(join(other, 'b.md'))).not.toThrow()
    })

    test('its files are off-limits also where it keeps them in the vault of the agent', () => {
        process.env.BISMUTH_DAEMON_DIR = tempDir('daemon-')
        const vault = realpathSync(makeVault({ 'shared/rules.txt': '', 'shared/procs/a.md': '', 'sub/rules.txt': '' }))
        const other = realpathSync(makeVault({ 'b.md': 'b' }))
        mkdirSync(join(other, '.daemon'))
        symlinkSync(join(vault, 'shared/procs'), join(other, '.daemon/processes'))
        symlinkSync(join(vault, 'shared/rules.txt'), join(other, '.settings'))
        symlinkSync('rules.txt', join(vault, 'sub/.settings'))
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other, join(vault, 'sub')]))
        guardOutsideWrites({ vaults: [vault] })
        for (const p of ['shared/rules.txt', 'shared/procs/new.md', 'sub/rules.txt']) expect(() => checkOutsideWrite(join(vault, p)), p).toThrow('off-limits')
        expect(() => checkOutsideWrite(join(vault, 'shared/a.md'))).not.toThrow()
        // moved or deleted with the folder it is in; a vault in the vault may go as a whole
        expect(() => checkOutsideWrite(join(vault, 'shared'), { replaces: true })).toThrow('off-limits')
        expect(() => checkOutsideWrite(join(vault, 'sub'), { replaces: true })).not.toThrow()
    })

    test('a definition that is a link out of an ordinary folder is off-limits by its own name', () => {
        const vault = realpathSync(makeVault({ 'Defs/b.md': '', 'n.md': '' }))
        const out = outsideDir()
        writeFileSync(join(out, 'a.md'), 'kept')
        mkdirSync(join(vault, '.daemon'))
        symlinkSync('../Defs', join(vault, '.daemon/processes'))
        symlinkSync(join(out, 'a.md'), join(vault, 'Defs/a.md'))
        allowAlways(vault, out, true)
        guardOutsideWrites({ vaults: [vault] })
        for (const p of ['Defs/a.md', 'Defs/b.md', '.daemon/processes/a.md']) expect(() => checkOutsideWrite(join(vault, p)), p).toThrow('off-limits')
        expect(() => checkOutsideWrite(join(vault, 'n.md'))).not.toThrow()
    })

    test('a folder that holds what the vault of the agent goes by is neither moved nor deleted, at any link of a chain', () => {
        const vault = realpathSync(makeVault({ 'shared/rules.txt': '', 'mid/n.md': '', 'free/n.md': '' }))
        symlinkSync('mid/link', join(vault, '.settings'))
        symlinkSync('../shared/rules.txt', join(vault, 'mid/link'))
        guardOutsideWrites({ vaults: [vault] })
        for (const p of ['shared', 'mid']) {
            expect(() => deleteEntry(vault, p), p).toThrow('off-limits')
            expect(() => moveEntry(vault, p, 'old'), p).toThrow('off-limits')
        }
        expect(() => moveEntry(vault, 'free', 'old')).not.toThrow()
        expect(existsSync(join(vault, 'old/n.md'))).toBe(true)
    })

    test('no agent writes while the list of vaults cannot be read', () => {
        process.env.BISMUTH_DAEMON_DIR = tempDir('daemon-')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), '{')
        const vault = realpathSync(makeVault({ 'a.md': 'a' }))
        const out = outsideDir()
        allowAlways(vault, out, true)
        guardOutsideWrites({ vaults: [vault] })
        expect(() => checkOutsideWrite(join(out, 'x.md'))).toThrow('cannot tell which')
        expect(() => checkOutsideWrite(join(vault, 'a.md'))).toThrow('cannot tell which')
        unguardOutsideWrites()
        expect(() => checkOutsideWrite(join(vault, 'a.md'))).not.toThrow()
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
        expect(blockedWrite()).toMatchObject({ partly: false, asked: { writes: [{ landing: join(out, 'rc') }] } })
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

    test('a place outside that is named itself is asked about, and not one that a link brings back in', () => {
        const { vault, out } = linked()
        const named = join(out, 'x.pdf')
        const refused = (path: string, opts = {}) => () => checkOutsideWrite(path, opts)
        expect(refused(named)).not.toThrow()
        guardOutsideWrites({ vaults: [vault] })
        expect(refused(join(vault, 'a.md'))).not.toThrow()
        expect(blockedWrite()).toBeUndefined()
        expect(refused(named)).toThrow('is outside the vault, and only the person')
        expect(blockedWrite()).toMatchObject({ asked: { writes: [{ landing: named, place: out }] }, partly: true })
        expect((blockedWrite()!.asked as OutsideWrites).writes[0]).not.toHaveProperty('link', expect.any(String))
        settleBlockedWrite(true)
        expect(refused(named)).not.toThrow()
        // the link in that folder leads elsewhere, or back into the vault
        const other = outsideDir()
        symlinkSync(join(other, 'y'), join(out, 'on'))
        symlinkSync(join(vault, 'a.md'), join(out, 'back'))
        expect(outsideWriteAt(vault, join(out, 'on'))!.landing).toBe(join(other, 'y'))
        expect(refused(join(out, 'back'))).not.toThrow()
        expect(refused(join(out, 'back'), { replaces: true })).toThrow('outside the vault')
        // Bismuth's own files, which no command names
        expect(refused(join(other, 'store'), { own: true })).not.toThrow()
        expect(mayWriteAt(join(other, 'store'))).toBe(true)
    })

    test('a place outside that the command names and fills is asked about once', () => {
        const { vault, out } = linked()
        guardOutsideWrites({ vaults: [vault] })
        fillFolder(join(out, 'copy'))
        expect(() => checkOutsideWrite(join(out, 'copy/a/b.md'))).not.toThrow()
        expect(() => checkOutsideWrite(join(out, 'copy-2/b.md'))).toThrow('outside the vault')
    })

    test('an agent of no vault has nobody to ask, so it writes nowhere outside', () => {
        guardOutsideWrites({ vaults: [] })
        expect(() => checkOutsideWrite(join(outsideDir(), 'x'))).toThrow('they can run this command themselves')
        expect(blockedWrite()).toBeUndefined()
    })

    test('a record the app can do without asks nobody', () => {
        const { vault } = linked()
        guardOutsideWrites({ vaults: [vault] })
        expect(mayWriteAt(join(vault, 'Away/log'))).toBe(false)
        expect(mayWriteAt(join(vault, 'log'))).toBe(true)
        expect(blockedWrite()).toBeUndefined()
    })

    test('a place allowed in the second vault of a session takes what is added to a file there', async () => {
        const [a, b, out] = [realpathSync(makeVault({ 'a.md': '' })), realpathSync(makeVault({ 'b.md': '' })), outsideDir()]
        writeFileSync(join(out, 'x.pdf'), 'one')
        symlinkSync(out, join(b, 'L'))
        allowAlways(b, out, true)
        guardOutsideWrites({ vaults: [a, b] })
        await appendBinary(b, 'L/x.pdf', new TextEncoder().encode('two'), 3)
        expect(readFileSync(join(out, 'x.pdf'), 'utf8')).toBe('onetwo')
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
        expect(allowedPlaces(vault)).toEqual([out + sep])
        expect(forgetPlace(vault, out)).toBe(true)
        expect(isAlwaysAllowed(vault, join(out, 'x.md'))).toBe(false)
    })

    test('a yes to one run is used up by that run under an always, and is gone when the place is forgotten', () => {
        const vault = makeVault({})
        const [out, other] = [outsideDir(), outsideDir()]
        const print = commandPrint(JOT)
        const run = (path: string) => {
            guardOutsideWrites({ vaults: [vault] }, () => JOT)
            checkOutsideWrite(path)
        }
        allowOnce(vault, print, [join(out, 'x')])
        allowAlways(vault, out, true)
        run(join(out, 'x'))
        expect(takeOnce(vault, print)).toEqual([])
        allowOnce(vault, print, [join(out, 'x'), join(other, 'x')])
        forgetPlace(vault, out)
        expect(() => run(join(out, 'x'))).toThrow('outside the vault')
        allowOnce(vault, print, [join(other, 'x')])
        run(join(other, 'x'))
    })

    test.skipIf(process.platform !== 'win32')('a folder on another drive can be allowed, and lets nothing on a third one through', () => {
        const vault = makeVault({})
        allowAlways(vault, 'Y:\\notes', true)
        expect(['Y:\\notes\\a.md', 'Y:\\a.md', 'Z:\\notes\\a.md'].map(p => isAlwaysAllowed(vault, p))).toEqual([true, false, false])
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
