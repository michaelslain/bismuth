// Moving and deleting in a vault with links in it. A script an agent runs can leave them anywhere, and swap one for a
// folder while the app works, so nothing may go through one to what decides what is hidden or what the daemon runs.
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { deleteEntry, moveEntry, writeNote } from '../src/files'
import { renameGuarded, type BeforeRename, type GuardedRename } from '../src/guardedRename'
import { withoutHolding } from '../src/heldRename'
import { deleteEntrySynced, moveEntrySynced } from '../src/gcal/moveSynced'
import { manifestKey, readManifest, writeManifest } from '../src/gcal/manifest'
import { holdNote } from '../src/noteWriteLock'
import { isLinkToProtected, isStrayLink, leadsToProtected } from '../src/strayLink'
import { makeVault, tempDir } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

const PROCESS = '---\nname: mail\ncommand: echo\nenabled: true\n---\n'
const isWindows = process.platform === 'win32'

const vaultWith = (files: Record<string, string> = {}): string => realpathSync(makeVault({ '.settings': 'a: 1\n', '.daemon/processes/mail.md': PROCESS, 'Open/evil.md': PROCESS, ...files }))

/** `at` in the vault as a link to `to`, a path in the vault or an absolute one. */
function link(vault: string, at: string, to: string): void {
    mkdirSync(dirname(join(vault, at)), { recursive: true })
    rmSync(join(vault, at), { recursive: true, force: true })
    symlinkSync(to.startsWith('/') ? to : join(vault, to), join(vault, at))
}

const priorEnv = { daemon: process.env.BISMUTH_DAEMON_DIR, gcal: process.env.BISMUTH_GCAL_DIR }
const restoreEnv = (key: string, value: string | undefined) => (value === undefined ? delete process.env[key] : (process.env[key] = value))
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('linked-moves-daemon-')
    process.env.BISMUTH_GCAL_DIR = tempDir('linked-moves-gcal-')
})
afterEach(() => {
    restoreEnv('BISMUTH_DAEMON_DIR', priorEnv.daemon)
    restoreEnv('BISMUTH_GCAL_DIR', priorEnv.gcal)
})

/** Has the machine know these vaults. */
const register = (...vaults: string[]) => writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify(vaults))

/** The rename as where the system cannot hold two folders still: it looks at both ends afterwards. heldRename.test.ts has
 *  the other one. */
const looksAfterwards = () => {
    beforeEach(() => withoutHolding(true))
    afterEach(() => withoutHolding(false))
}

describe.skipIf(isWindows)('a folder with links to itself in it', () => {
    test('is moved and deleted at once', async () => {
        const vault = vaultWith({ 'F/a.md': 'a', 'F/sub/b.md': 'b' })
        for (const at of ['F/x', 'F/y', 'F/sub/up']) link(vault, at, 'F')
        const from = Date.now()
        await moveEntrySynced(vault, 'F', 'G')
        const { trashPath } = await deleteEntrySynced(vault, 'G')
        expect(Date.now() - from).toBeLessThan(3000)
        expect(readFileSync(join(vault, trashPath, 'sub/b.md'), 'utf8')).toBe('b')
        expect(lstatSync(join(vault, trashPath, 'x')).isSymbolicLink()).toBe(true)
    })

    test('is moved at once when links in it lead to the vault and to the whole disk', async () => {
        const vault = vaultWith({ 'F/a.md': 'a' })
        for (const [at, to] of [['F/v', vault], ['F/w', vault], ['F/disk', '/']] as const) link(vault, at, to)
        const from = Date.now()
        await moveEntrySynced(vault, 'F', 'G')
        expect(Date.now() - from).toBeLessThan(3000)
        expect(existsSync(join(vault, 'G/a.md'))).toBe(true)
    })

    test('is moved at once when each of its folders links twice to the next', async () => {
        const vault = vaultWith()
        for (let i = 0; i < 30; i++) for (const name of ['a', 'b']) link(vault, `F/${i}/${name}`, `F/${i + 1}`)
        mkdirSync(join(vault, 'F/30'))
        await moveEntrySynced(vault, 'F', 'G')
        expect(existsSync(join(vault, 'G/30'))).toBe(true)
    })

    test('holds only so many names when thousands of links lead to one folder', async () => {
        const vault = vaultWith()
        mkdirSync(join(vault, 'F/sub'), { recursive: true })
        for (let i = 0; i < 1000; i++) writeFileSync(join(vault, `F/sub/${i}.png`), '')
        for (let i = 0; i < 3000; i++) symlinkSync(join(vault, 'F/sub'), join(vault, `F/${i}`))
        const from = Date.now()
        await moveEntrySynced(vault, 'F', 'G')
        expect(Date.now() - from).toBeLessThan(3000)
    })

    test('waits for a write by a name past those it holds, and not for a lock that was left', async () => {
        const vault = vaultWith({ 'F/sub/x.md': 'start\n' })
        for (let i = 0; i < 1000; i++) writeFileSync(join(vault, `F/sub/${i}.png`), '')
        for (let i = 0; i < 100; i++) symlinkSync(join(vault, 'F/sub'), join(vault, `F/${i}`))
        mkdirSync(join(vault, '.daemon/locks'), { recursive: true })
        const left = join(vault, '.daemon/locks/.0123456789abcdef.lock')
        writeFileSync(left, '1 gone')
        utimesSync(left, new Date(0), new Date(0))
        // the links are looked through in the order the disk lists them, so the last is past what is held
        const inside = `F/${readdirSync(join(vault, 'F')).filter(n => n !== 'sub').at(-1)}/x.md`
        const started = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const write = holdNote(vault, inside, async () => {
            started.resolve()
            await release.promise
            await writeNote(vault, inside, 'written\n')
        })
        await started.promise
        const move = moveEntrySynced(vault, 'F', 'G')
        await Bun.sleep(100)
        expect(existsSync(join(vault, 'F'))).toBe(true)
        release.resolve()
        await Promise.all([write, move])
        expect(existsSync(join(vault, 'F'))).toBe(false)
        expect(readFileSync(join(vault, 'G/sub/x.md'), 'utf8')).toBe('written\n')
    })

    for (const [name, inside] of [['itself', 'F/sub/x.md'], ['a folder elsewhere', 'F/away/x.md'], ['it by a second name', 'F/other/x.md'], ['a folder elsewhere by a second name', 'F/again/x.md'], ['a folder elsewhere through two links', 'F/other/away/x.md']] as const)
        test(`waits for a write in ${name}`, async () => {
            const vault = vaultWith({ 'F/sub/x.md': 'start\n', 'Else/x.md': 'start\n' })
            link(vault, 'F/me', 'F')
            link(vault, 'F/away', 'Else')
            link(vault, 'F/again', 'Else')
            link(vault, 'F/other', 'F/sub')
            link(vault, 'F/sub/away', 'Else')
            const started = Promise.withResolvers<void>()
            const release = Promise.withResolvers<void>()
            const write = holdNote(vault, inside, async () => {
                started.resolve()
                await release.promise
                writeFileSync(join(vault, inside), 'written\n')
            })
            await started.promise
            const move = moveEntrySynced(vault, 'F', 'G')
            await Bun.sleep(50)
            expect(existsSync(join(vault, 'F'))).toBe(true)
            release.resolve()
            await Promise.all([write, move])
            expect(existsSync(join(vault, 'F'))).toBe(false)
            expect(readFileSync(join(vault, /away|again/.test(inside) ? 'Else/x.md' : 'G/sub/x.md'), 'utf8')).toBe('written\n')
        })
})

describe.skipIf(isWindows)('through a linked folder', () => {
    test('no link that the settings need goes to the trash', () => {
        const away = realpathSync(makeVault({ 'real.yaml': 'folderVisibility:\n  Private: hidden\n' }))
        const vault = vaultWith({ 'conf/n.md': 'n', 'dots/n.md': 'n' })
        link(vault, 'dots/s.yaml', join(away, 'real.yaml'))
        link(vault, 'conf/dots', 'dots')
        link(vault, '.settings', 'conf/dots/s.yaml')
        link(vault, 'ToVault', vault)
        for (const at of ['ToVault/dots/s.yaml', 'ToVault/conf/dots', 'ToVault/conf', 'ToVault/dots', 'conf/dots/s.yaml'])
            expect(() => deleteEntry(vault, at), at).toThrow('through a link')
        expect(() => moveEntry(vault, 'ToVault/dots/s.yaml', 'Open/s.yaml')).toThrow('through a link')
        deleteEntry(vault, 'ToVault/dots/n.md')
        // by its own name it is the owner's
        deleteEntry(vault, 'dots/s.yaml')
    })

    test('no other vault goes to the trash, nor a folder that holds one this machine knows', () => {
        const outside = realpathSync(makeVault({
            'ruled/.settings': 'a: 1\n',
            'ruled/n.md': 'n',
            'run/.daemon/processes/p.md': PROCESS,
            'vaults/deep/known/n.md': 'n',
            'java/.settings/org.prefs': 'x',
            'plain/n.md': 'n',
        }))
        const vault = vaultWith()
        link(vault, 'Out', outside)
        symlinkSync(join(outside, 'ruled'), join(outside, 'toRuled'))
        register(vault, join(outside, 'vaults/deep/known'), join(outside, 'plain/gone'))
        for (const at of ['Out/ruled', 'Out/run', 'Out/vaults', 'Out/vaults/deep', 'Out/vaults/deep/known']) {
            expect(() => deleteEntry(vault, at), at).toThrow('through a link')
            expect(() => moveEntry(vault, at, 'Open/taken'), at).toThrow('through a link')
        }
        // a note of one, another program's folder, a link to one and a folder without one are only moved
        for (const at of ['Out/ruled/n.md', 'Out/java', 'Out/toRuled', 'Out/plain']) deleteEntry(vault, at)
        expect(readdirSync(outside).sort()).toEqual(['ruled', 'run', 'vaults'])
    })

    test('a vault this machine knows by a linked folder closes nothing else there', () => {
        const top = realpathSync(tempDir('linked-moves-cloud-'))
        mkdirSync(join(top, 'cloud/shared'), { recursive: true })
        mkdirSync(join(top, 'cloud/bin'))
        for (const n of ['a', 'b', 'c']) writeFileSync(join(top, 'cloud/shared', `${n}.md`), n)
        symlinkSync(join(top, 'cloud'), join(top, 'Dropbox'))
        renameSync(vaultWith({ 'Notes/n.md': 'n' }), join(top, 'cloud/v'))
        const known = join(top, 'Dropbox/v')
        register(known)
        link(known, 'Shared', join(top, 'Dropbox/shared'))
        link(known, 'L', join(known, 'Notes'))
        deleteEntry(known, 'Shared/a.md')
        deleteEntry(known, 'L/n.md')
        moveEntry(known, 'Open/evil.md', 'Shared/e.md')
        const vault = vaultWith()
        link(vault, '.trash', join(top, 'Dropbox/bin'))
        link(vault, 'All', join(top, 'Dropbox'))
        deleteEntry(vault, 'All/shared/b.md')
        expect(readdirSync(join(top, 'cloud/shared')).sort()).toEqual(['c.md', 'e.md'])
        for (const at of ['All/v', 'All/v/.settings', 'All/v/.daemon/processes/mail.md']) expect(() => deleteEntry(vault, at), at).toThrow('through a link')
    })

    test('a vault named by a path that only reads like one inside the files of another is no way to them', () => {
        const top = realpathSync(tempDir('linked-moves-spelled-'))
        const at = (...names: string[]) => join(top, ...names)
        for (const kept of ['.daemon/processes/mail.md', '.settings/q']) {
            rmSync(top, { recursive: true, force: true })
            for (const dir of ['S', `W/${dirname(kept)}`, 's/fake/a/b', `s/fake/W/${dirname(kept)}`]) mkdirSync(at(dir), { recursive: true })
            writeFileSync(at('W', kept), PROCESS)
            symlinkSync(at('W', kept), at('S/x.md'))
            symlinkSync(at('s/fake/a/b'), at('s/J'))
            symlinkSync(at('S'), at('s/fake/W', kept))
            symlinkSync(`${top}/s/J/../../W/${kept}`, at('R'))
            expect(realpathSync(at('R'))).toBe(at('S'))
            expect(leadsToProtected(at('R/x.md'), at('R')), kept).toBe(true)
        }
        // the same letters in another case, where the disk tells them apart
        if (existsSync(at('w'))) return
        mkdirSync(at('w/.settings/q'), { recursive: true })
        symlinkSync(at('W/.settings'), at('w/.settings/q/x'))
        expect(leadsToProtected(at('w/.settings/q/x'), at('w/.settings/q'))).toBe(true)
    })

    test('the definitions a vault keeps outside are its own, also when it is known and shares them', () => {
        const away = realpathSync(makeVault({ 'defs/mail.md': PROCESS }))
        const [vault, other, third] = [vaultWith(), vaultWith(), vaultWith()]
        for (const v of [vault, other]) link(v, '.daemon/processes', join(away, 'defs'))
        for (const known of [[vault], [vault, other]]) {
            register(...known)
            expect(leadsToProtected(join(vault, '.daemon/processes'), vault)).toBe(false)
            link(vault, 'L', join(away, 'defs'))
            expect(() => moveEntry(vault, 'Open/evil.md', 'L/evil.md')).toThrow('through a link')
            link(third, 'L', join(away, 'defs'))
            expect(leadsToProtected(join(third, 'L'), third)).toBe(true)
        }
        // a definition that is a link itself is no way in for another link, which ends at none of the places
        link(away, 'defs/a.md', join(realpathSync(makeVault({ 'lib/a.md': PROCESS })), 'lib/a.md'))
        for (const to of ['defs/a.md', 'defs']) {
            link(vault, 'Way', join(away, to))
            const way = to === 'defs' ? 'Way/a.md' : 'Way'
            expect(leadsToProtected(join(vault, way), vault), to).toBe(true)
            expect(isStrayLink(vault, way), to).toBe(true)
        }
        expect(leadsToProtected(join(away, 'defs/a.md'), vault)).toBe(false)
        // nor below a folder that is a link on the way to the vault's own
        const apart = realpathSync(makeVault({ 'dot/crons/x.md': 'x' }))
        link(apart, 'dot/processes', join(away, 'defs'))
        link(vault, '.daemon', join(apart, 'dot'))
        link(apart, 'dot/crons/evil.md', join(away, 'defs/a.md'))
        expect(isStrayLink(vault, '.daemon/crons/evil.md')).toBe(true)
        for (const own of ['.daemon/processes', '.daemon/processes/a.md']) expect(leadsToProtected(join(vault, own), vault), own).toBe(false)
        expect(leadsToProtected(join(apart, 'dot/processes'), vault)).toBe(false)
    })

    test('a link in a vault below .settings may be spelled through another link', () => {
        const top = realpathSync(tempDir('linked-moves-alias-'))
        mkdirSync(join(top, 'real/.settings'), { recursive: true })
        symlinkSync(join(top, 'real'), join(top, 'alias'))
        renameSync(vaultWith({ 'Notes/n.md': 'n' }), join(top, 'real/.settings/v'))
        const vault = join(top, 'alias/.settings/v')
        link(vault, 'L', join(vault, 'Notes'))
        deleteEntry(vault, 'L/n.md')
        expect(leadsToProtected(join(vault, 'L'), vault)).toBe(false)
    })

    for (const around of ['.settings', '.daemon/processes', '.settings/a/.settings'])
        test(`a vault in a folder named ${around} is like any other`, () => {
            const top = tempDir('linked-moves-around-')
            const inner = join(realpathSync(top), around, 'v')
            mkdirSync(dirname(inner), { recursive: true })
            renameSync(vaultWith({ 'Notes/n.md': 'n', 'Notes/m.md': 'm' }), inner)
            symlinkSync(inner, join(top, 'spelled'))
            for (const [i, vault] of [inner, join(top, 'spelled')].entries()) {
                link(vault, `L${i}`, 'Notes')
                moveEntry(vault, `L${i}/${i ? 'm' : 'n'}.md`, `Open/${i}.md`)
                expect(isStrayLink(vault, 'Open/evil.md')).toBe(false)
                expect(isLinkToProtected(vault, `L${i}`)).toBe(false)
                link(vault, 'Procs', '.daemon/processes')
                link(vault, 'ToVault', vault)
                expect(() => moveEntry(vault, 'Open/evil.md', 'Procs/evil.md')).toThrow('through a link')
                for (const at of ['ToVault/.settings', 'ToVault/.daemon', 'Procs/mail.md']) expect(() => deleteEntry(vault, at), at).toThrow('through a link')
            }
        })

    test('a note does not get among the definitions around a vault that is in them', () => {
        const outer = vaultWith()
        const inner = join(outer, '.daemon/processes/v')
        renameSync(vaultWith(), inner)
        link(inner, 'Up', join(outer, '.daemon/processes'))
        expect(() => moveEntry(inner, 'Open/evil.md', 'Up/evil.md')).toThrow('through a link')
    })

    test('nothing gets among the definitions a known vault keeps outside under another name', () => {
        const away = realpathSync(makeVault({ 'defs/mail.md': PROCESS, 'other/n.md': 'n' }))
        const other = vaultWith()
        link(other, '.daemon/processes', join(away, 'defs'))
        const vault = vaultWith()
        link(vault, 'L', join(away, 'defs'))
        link(vault, 'Out', away)
        link(vault, '.daemon/crons/c.md', join(away, 'defs/mail.md'))
        register(vault, other)
        expect(() => moveEntry(vault, 'Open/evil.md', 'L/evil.md')).toThrow('through a link')
        for (const at of ['L/mail.md', 'Out/defs']) expect(() => deleteEntry(vault, at), at).toThrow('through a link')
        expect(isStrayLink(vault, '.daemon/crons/c.md')).toBe(true)
        deleteEntry(vault, 'Out/other/n.md')
        // the link itself goes, and in its own vault the folder is still the owner's
        deleteEntry(vault, 'L')
        moveEntry(other, '.daemon/processes/mail.md', '.daemon/processes/post.md')
        link(vault, '.trash', join(away, 'defs'))
        expect(() => deleteEntry(vault, 'Open/evil.md')).toThrow('is a link')
        expect(readdirSync(join(away, 'defs'))).toEqual(['post.md'])
    })
})

describe.skipIf(isWindows)('a trash swapped for a link just before the rename', () => {
    looksAfterwards()
    const other = () => vaultWith()
    const keptAway = () => {
        const v = vaultWith()
        link(v, '.daemon/processes', realpathSync(makeVault({ 'mail.md': PROCESS })))
        register(v)
        return v
    }
    for (const [whose, make] of [['its own', undefined], ['another vault’s', other], ['a known vault’s, kept outside,', keptAway]] as const)
        test(`takes nothing to ${whose} process definitions`, async () => {
            const vault = vaultWith({ '.trash/0-x.md': 'x', 'Notes/n.md': 'n', 'Open/a.png': 'png', 'Open/a.png.md': PROCESS })
            const definitions = realpathSync(join(make?.() ?? vault, '.daemon/processes'))
            const swap = (at: string) => () => {
                if (lstatSync(join(vault, at)).isSymbolicLink()) return
                renameSync(join(vault, at), join(vault, `${at}-aside`))
                symlinkSync(definitions, join(vault, at))
            }
            const back = (at: string) => {
                unlinkSync(join(vault, at))
                renameSync(join(vault, `${at}-aside`), join(vault, at))
            }
            for (const at of ['Open/evil.md', 'Open/a.png', 'Open']) {
                const { ino } = statSync(join(vault, at))
                expect(() => deleteEntry(vault, at, undefined, swap('.trash')), at).toThrow('the trash of this vault is a link')
                expect(statSync(join(vault, at)).ino, at).toBe(ino)
                back('.trash')
            }
            expect(readdirSync(definitions)).toEqual(['mail.md'])
            expect(readdirSync(join(vault, 'Open')).sort()).toEqual(['a.png', 'a.png.md', 'evil.md'])
            // nor when the folder it goes back to is swapped as well, a second name of the file or not
            linkSync(join(vault, 'Open/evil.md'), join(vault, 'Notes/second.md'))
            const { ino } = statSync(join(vault, 'Open/evil.md'))
            const swapped = new Set<string>()
            const both = (to: string) => {
                const at = dirname(to)
                if (!swapped.has(at)) swap(at)()
                swapped.add(at)
            }
            expect(() => deleteEntry(vault, 'Open/evil.md', undefined, both)).toThrow('.refused')
            back('.trash')
            back('Open')
            const left = readdirSync(definitions).filter(n => n !== 'mail.md')
            expect(left).toHaveLength(1)
            expect(left[0]).toEndWith('-evil.md.refused')
            expect(statSync(join(definitions, left[0]!)).ino).toBe(ino)
            // and nothing is refused once the folder is one again
            deleteEntry(vault, 'Open/a.png')
        })

    test('takes no definition away when the file has a second name or the name is taken', () => {
        const vault = vaultWith({ '.trash/0-x.md': 'x', 'Open/mail.md': 'a note', 'Open/a.png': 'png', 'Open/a.png.md': PROCESS })
        const definitions = join(vault, '.daemon/processes')
        linkSync(join(vault, 'Open/a.png.md'), join(definitions, 'a.png.md'))
        moveEntry(vault, 'Open/a.png', '.trash/a.png')
        expect(readdirSync(definitions).sort()).toEqual(['a.png.md', 'mail.md'])
        const swap = (to: string) => {
            const at = dirname(to)
            if (lstatSync(join(vault, at)).isSymbolicLink()) return
            renameSync(join(vault, at), join(vault, `${at}-aside`))
            symlinkSync(definitions, join(vault, at))
        }
        expect(() => deleteEntry(vault, 'Open/mail.md', undefined, swap)).toThrow('.refused')
        expect(readFileSync(join(definitions, 'mail.md'), 'utf8')).toBe(PROCESS)
    })

    test('leaves no definition behind when the name is as long as a name can be', () => {
        for (const length of [225, 234, 238, 241]) {
            const name = `${'a'.repeat(length - 3)}.md`
            const vault = vaultWith({ '.trash/0-x.md': 'x', [`Open/${name}`]: PROCESS })
            const definitions = join(vault, '.daemon/processes')
            const swap = (to: string) => {
                if (!to.startsWith('.trash/')) return
                renameSync(join(vault, '.trash'), join(vault, 'trash-aside'))
                symlinkSync(definitions, join(vault, '.trash'))
            }
            expect(() => deleteEntry(vault, `Open/${name}`, undefined, swap), String(length)).toThrow('is a link')
            expect(readdirSync(definitions)).toEqual(['mail.md'])
            expect(readFileSync(join(vault, 'Open', name), 'utf8')).toBe(PROCESS)
        }
    })

    test('puts a link back as a link, over nothing that is there', () => {
        const vault = vaultWith({ '.trash/0-x.md': 'x', 'Notes/n.md': 'n' })
        const definitions = join(vault, '.daemon/processes')
        link(vault, 'Open/mail.md', 'Notes/n.md')
        const swap = (at: string) => {
            renameSync(join(vault, at), join(vault, `${at}-aside`))
            symlinkSync(definitions, join(vault, at))
        }
        expect(() => deleteEntry(vault, 'Open/mail.md', undefined, to => void (to.startsWith('.trash/') && swap('.trash')))).toThrow('is a link')
        expect(readlinkSync(join(vault, 'Open/mail.md'))).toBe(join(vault, 'Notes/n.md'))
        expect(readdirSync(definitions)).toEqual(['mail.md'])
        unlinkSync(join(vault, '.trash'))
        renameSync(join(vault, '.trash-aside'), join(vault, '.trash'))
        const both = (to: string) => {
            if (!lstatSync(join(vault, dirname(to))).isSymbolicLink()) swap(dirname(to))
        }
        expect(() => deleteEntry(vault, 'Open/mail.md', undefined, both)).toThrow('.refused')
        expect(readFileSync(join(definitions, 'mail.md'), 'utf8')).toBe(PROCESS)
        expect(readdirSync(definitions).filter(n => n.endsWith('.md'))).toEqual(['mail.md'])
    })

    test.skipIf(process.platform !== 'linux')('puts a link back byte for byte', () => {
        const vault = vaultWith({ '.trash/0-x.md': 'x' })
        const target = Buffer.concat([Buffer.from(join(vault, 'caf')), Buffer.from([0xe9]), Buffer.from('.md')])
        writeFileSync(target, 'the note')
        symlinkSync(target, join(vault, 'Open/l.md'))
        const swap = (to: string) => {
            if (!to.startsWith('.trash/')) return
            renameSync(join(vault, '.trash'), join(vault, 'trash-aside'))
            symlinkSync(join(vault, '.daemon/processes'), join(vault, '.trash'))
        }
        expect(() => deleteEntry(vault, 'Open/l.md', undefined, swap)).toThrow('is a link')
        expect(readFileSync(join(vault, 'Open/l.md'), 'utf8')).toBe('the note')
    })

    test('leaves a link of the same name and target in the definitions of a vault it does not know', () => {
        const [vault, other] = [vaultWith({ '.trash/0-x.md': 'x' }), vaultWith()]
        for (const at of [join(vault, 'Open/l.md'), join(other, '.daemon/processes/l.md')]) symlinkSync(join(vault, '.settings'), at)
        const swap = (to: string) => {
            const at = dirname(to)
            if (lstatSync(join(vault, at)).isSymbolicLink()) return
            renameSync(join(vault, at), join(vault, `${at}-aside`))
            symlinkSync(join(to.startsWith('.trash/') ? vault : other, '.daemon/processes'), join(vault, at))
        }
        expect(() => deleteEntry(vault, 'Open/l.md', undefined, swap)).toThrow('is')
        expect(readdirSync(join(other, '.daemon/processes'))).toContain('l.md')
    })

    test('never says a delete worked when the name was already where the swapped trash leads', () => {
        for (const kind of ['second name', 'link'])
            for (const known of [true, false]) {
                const [vault, other] = [vaultWith({ '.trash/0-x.md': 'x' }), vaultWith()]
                register(vault, ...(known ? [other] : []))
                const definitions = join(other, '.daemon/processes')
                const from = join(vault, 'Open/l.md')
                if (kind === 'link') symlinkSync(join(vault, '.settings'), from)
                else writeFileSync(from, 'a note')
                const swap = (to: string) => {
                    if (!to.startsWith('.trash/')) return
                    renameSync(join(vault, '.trash'), join(vault, 'trash-aside'))
                    symlinkSync(definitions, join(vault, '.trash'))
                    if (kind === 'link') symlinkSync(join(vault, '.settings'), join(definitions, basename(to)))
                    else linkSync(from, join(definitions, basename(to)))
                }
                expect(() => deleteEntry(vault, 'Open/l.md', undefined, swap), `${kind} ${known}`).toThrow('is a link')
                expect(lstatSync(from).isSymbolicLink()).toBe(kind === 'link')
                if (kind === 'link') expect(readdirSync(definitions)).toEqual(['mail.md'])
            }
    })

    test('says the new name of a note that comes back beside another', () => {
        const vault = vaultWith({ '.trash/0-x.md': 'x' })
        const text = readFileSync(join(vault, 'Open/evil.md'), 'utf8')
        const swap = (to: string) => {
            if (!to.startsWith('.trash/')) return
            renameSync(join(vault, '.trash'), join(vault, 'trash-aside'))
            symlinkSync(join(vault, '.daemon/processes'), join(vault, '.trash'))
        }
        // another file takes the name once the note has left it
        const taken = (to: string) => {
            if (to === 'Open/evil.md' && !existsSync(join(vault, to))) writeFileSync(join(vault, to), 'other')
            swap(to)
        }
        expect(() => deleteEntry(vault, 'Open/evil.md', undefined, taken)).toThrow('Open/evil.md is now Open/evil 1.md')
        expect(readFileSync(join(vault, 'Open/evil.md'), 'utf8')).toBe('other')
        expect(readFileSync(join(vault, 'Open/evil 1.md'), 'utf8')).toBe(text)
    })

    test('the person’s own definitions are still moved, renamed, deleted and put back', () => {
        for (const kept of [undefined, 'Procs']) {
            const vault = vaultWith({ 'Procs/mail.md': PROCESS })
            if (kept) link(vault, '.daemon/processes', kept)
            const at = kept ?? '.daemon/processes'
            moveEntry(vault, 'Open/evil.md', `${at}/a.md`)
            moveEntry(vault, `${at}/a.md`, `${at}/b.md`)
            const { trashPath } = deleteEntry(vault, `${at}/b.md`)
            moveEntry(vault, trashPath, '.daemon/processes/c.md')
            expect(readdirSync(join(vault, at)).sort(), basename(at)).toEqual(['c.md', 'mail.md'])
        }
    })
})

for (const lasts of [true, false]) describe.skipIf(isWindows)(`a folder swapped for a link just before the rename${lasts ? '' : ', and back right after it'}`, () => {
    looksAfterwards()
    /** Leads the folder `at` to `to` from the first rename to `when` on. */
    const swapAt = (vault: string, at: string, to: string, when: (name: string) => boolean = () => true) => (name: string) => {
        if (!when(name) || lstatSync(join(vault, at)).isSymbolicLink()) return
        renameSync(join(vault, at), join(vault, `${at}-aside`))
        symlinkSync(join(vault, to), join(vault, at))
        return lasts ? undefined : () => back(vault, at)
    }
    const back = (vault: string, at: string) => {
        if (!lstatSync(join(vault, at)).isSymbolicLink()) return
        unlinkSync(join(vault, at))
        renameSync(join(vault, `${at}-aside`), join(vault, at))
    }
    const SETTINGS = 'a: 1\n'
    const intact = (vault: string) => {
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe(SETTINGS)
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['mail.md'])
        expect(readFileSync(join(vault, '.daemon/processes/mail.md'), 'utf8')).toBe(PROCESS)
        expect(readdirSync(vault).filter(n => /\.(kept|refused|gone)$/.test(n))).toEqual([])
    }
    const swappable = () => vaultWith({ '.trash/0-x.md': 'x', 'Open/mail.md': 'a note', 'Open/.settings': 'mine', 'Open/processes/p.md': 'p', 'Else/n.md': 'n' })

    for (const [name, to] of [['mail.md', '.daemon/processes'], ['.settings', '.'], ['processes', '.daemon']] as const)
        test(`takes no ${name} of the person’s away`, () => {
            for (const act of [
                (v: string, swap: BeforeRename) => deleteEntry(v, `Open/${name}`, undefined, swap),
                (v: string, swap: BeforeRename) => moveEntry(v, `Open/${name}`, 'Else/taken', swap),
            ]) {
                const vault = swappable()
                expect(() => act(vault, swapAt(vault, 'Open', to))).toThrow('Open was replaced')
                back(vault, 'Open')
                intact(vault)
                expect(readdirSync(join(vault, 'Open')).sort()).toEqual(['.settings', 'evil.md', 'mail.md', 'processes'])
                expect(readdirSync(join(vault, '.trash'))).toEqual(['0-x.md'])
                expect(readdirSync(join(vault, 'Else'))).toEqual(['n.md'])
                // and it goes once the folder is itself again
                act(vault, () => {})
                intact(vault)
            }
        })

    for (const [name, to] of [['mail.md', '.daemon/processes'], ['.settings', '.']] as const)
        test(`has no ${name} of the person’s replaced by a file that is moved or restored`, () => {
            for (const from of [`Open/${name}`, `.trash/1-${name}`]) {
                const vault = swappable()
                writeFileSync(join(vault, from), 'evil')
                expect(() => moveEntry(vault, from, `Else/${name}`, swapAt(vault, 'Else', to))).toThrow('Else was led to files')
                back(vault, 'Else')
                intact(vault)
                expect(readFileSync(join(vault, from), 'utf8')).toBe('evil')
                moveEntry(vault, from, `Else/${name}`)
                intact(vault)
            }
        })

    test('has no definition replaced, and none made, when the script swaps the file as well', () => {
        const evil = (vault: string, at: string, swap: BeforeRename): BeforeRename => to => {
            writeFileSync(join(vault, 'Else/.evil'), 'evil')
            renameSync(join(vault, 'Else/.evil'), join(vault, at))
            return swap(to)
        }
        for (const act of ['move', 'delete']) {
            const vault = vaultWith({ '.trash/0-x.md': 'x', 'Open/mail.md': 'a note', 'Else/n.md': 'n', 'To/n.md': 'n' })
            const swap = evil(vault, 'Open/mail.md', swapAt(vault, act === 'move' ? 'To' : '.trash', '.daemon/processes'))
            expect(() => (act === 'move' ? moveEntry(vault, 'Open/mail.md', 'To/mail.md', swap) : deleteEntry(vault, 'Open/mail.md', undefined, swap)), act).toThrow('decide what the daemon runs')
            intact(vault)
        }
    })

    test('has no definition replaced when the script swaps the file for the rename alone', () => {
        const vault = vaultWith({ 'Open/mail.md': 'a note', 'Else/evil': 'evil', 'To/n.md': 'n' })
        const swap = swapAt(vault, 'To', '.daemon/processes')
        const both: BeforeRename = to => {
            if (!existsSync(join(vault, 'Else/evil'))) return
            renameSync(join(vault, 'Open/mail.md'), join(vault, 'Else/note'))
            renameSync(join(vault, 'Else/evil'), join(vault, 'Open/mail.md'))
            const undo = swap(to)
            return () => {
                renameSync(join(vault, 'Else/note'), join(vault, 'Open/mail.md'))
                undo?.()
            }
        }
        expect(() => moveEntry(vault, 'Open/mail.md', 'To/mail.md', both)).toThrow('decide what the daemon runs')
        intact(vault)
        expect(readFileSync(join(vault, 'Open/mail.md'), 'utf8')).toBe('a note')
    })

    for (const [name, to] of [['mail.md', '.daemon/processes'], ['processes', '.daemon']] as const)
        test(`gives a script no way to write to a definition by a second name of it: ${name}`, () => {
            const vault = swappable()
            const taken = name === 'mail.md' ? 'Else/taken' : 'Else/taken/mail.md'
            // what the script does while the definition is where it can write
            const tamper: BeforeRename = to_ => {
                const after = swapAt(vault, 'Open', to)(to_)
                return () => {
                    linkSync(join(vault, taken), join(vault, 'mine'))
                    writeFileSync(join(vault, 'mine'), 'evil')
                    if (name === 'processes') writeFileSync(join(vault, 'Else/taken/new.md'), 'evil')
                    after?.()
                }
            }
            expect(() => moveEntry(vault, `Open/${name}`, 'Else/taken', tamper)).toThrow('Open was replaced')
            writeFileSync(join(vault, 'mine'), 'evil again')
            const definitions = join(vault, '.daemon/processes')
            expect(readdirSync(definitions).filter(n => n.endsWith('.md'))).toEqual(['mail.md'])
            expect(readFileSync(join(definitions, 'mail.md'), 'utf8')).toBe(PROCESS)
        })

    test('trusts no copy that lies where a script can write', () => {
        const vault = swappable()
        const swap = swapAt(vault, 'Else', '.')
        const tamper: BeforeRename = to => {
            for (const n of readdirSync(vault).filter(n => n.endsWith('.kept'))) writeFileSync(join(vault, n), 'evil')
            return swap(to)
        }
        expect(() => moveEntry(vault, 'Open/.settings', 'Else/.settings', tamper)).toThrow('was led to files')
        intact(vault)
    })

    test('puts no new definition among the person’s', () => {
        const vault = swappable()
        expect(() => moveEntry(vault, 'Open/evil.md', 'Else/evil.md', swapAt(vault, 'Else', '.daemon/processes'))).toThrow('Else was led to files')
        intact(vault)
        expect(readFileSync(join(vault, 'Open/evil.md'), 'utf8')).toBe(PROCESS)
    })

    test('keeps a definition that is a link', () => {
        const vault = swappable()
        renameSync(join(vault, '.daemon/processes/mail.md'), join(vault, 'Else/real.md'))
        symlinkSync('../../Else/real.md', join(vault, '.daemon/processes/mail.md'))
        expect(() => moveEntry(vault, 'Open/mail.md', 'Else/mail.md', swapAt(vault, 'Else', '.daemon/processes'))).toThrow('was led to files')
        back(vault, 'Else')
        expect(readlinkSync(join(vault, '.daemon/processes/mail.md'))).toBe('../../Else/real.md')
    })

    test('puts another file that it cannot put back in the trash, which hides it when it was hidden, and says so', () => {
        const vault = swappable()
        writeFileSync(join(vault, 'Open/n.md'), 'other')
        let message = ''
        try {
            moveEntry(vault, 'Open/n.md', 'Notes/m.md', swapAt(vault, 'Open', 'Else'))
        } catch (e) {
            message = (e as Error).message
        }
        back(vault, 'Open')
        expect(readFileSync(join(vault, 'Open/n.md'), 'utf8')).toBe('other')
        expect(existsSync(join(vault, 'Notes/m.md'))).toBe(false)
        if (lasts) expect(message).toContain('nothing was moved')
        const at = lasts ? 'Else/n.md' : message.match(/another file of that name is now (\.trash\/\d+-m\.md)$/)?.[1]
        expect(readFileSync(join(vault, at ?? 'not said'), 'utf8')).toBe('n')
    })

    test('brings back a note that was led to another ordinary folder', () => {
        for (const name of ['mail.md', 'processes']) {
            const vault = swappable()
            const ino = statSync(join(vault, 'Open', name)).ino
            mkdirSync(join(vault, 'To'))
            expect(() => moveEntry(vault, `Open/${name}`, `To/${name}`, swapAt(vault, 'To', 'Else'))).toThrow(
                'To was replaced while Open/' + name + ' was on its way there; nothing was moved, so try again',
            )
            back(vault, 'To')
            expect(statSync(join(vault, 'Open', name)).ino).toBe(ino)
            expect([readdirSync(join(vault, 'To')), readdirSync(join(vault, 'Else'))]).toEqual([[], ['n.md']])
            moveEntry(vault, `Open/${name}`, `To/${name}`)
            expect(statSync(join(vault, 'To', name)).ino).toBe(ino)
        }
    })

    test('brings back a link itself, not what it leads to', () => {
        const vault = swappable()
        mkdirSync(join(vault, 'To'))
        writeFileSync(join(vault, '.settings'), 'kept: 1\n')
        symlinkSync(join(vault, '.settings'), join(vault, 'Open/alias.md'))
        expect(() => moveEntry(vault, 'Open/alias.md', 'To/alias.md', swapAt(vault, 'To', 'Else'))).toThrow()
        back(vault, 'To')
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe('kept: 1\n')
        expect(readlinkSync(join(vault, lasts ? 'Open' : 'Else', 'alias.md'))).toBe(join(vault, '.settings'))
    })

    test('takes no other name of a note for the one that was led out of the vault', () => {
        const vault = swappable()
        const outside = realpathSync(tempDir('outside-'))
        mkdirSync(join(vault, 'To'))
        mkdirSync(join(vault, 'Private'))
        linkSync(join(vault, 'Open/mail.md'), join(vault, 'Private/mail.md'))
        const swap: BeforeRename = () => {
            if (lstatSync(join(vault, 'To')).isSymbolicLink()) return
            renameSync(join(vault, 'To'), join(vault, 'To-aside'))
            symlinkSync(outside, join(vault, 'To'))
            return () => back(vault, 'To')
        }
        expect(() => moveEntry(vault, 'Open/mail.md', 'To/mail.md', swap)).toThrow('is in the folder that To led to')
        expect(readFileSync(join(vault, 'Private/mail.md'), 'utf8')).toBe('a note')
    })

    test('says where a note is that was led out of the vault', () => {
        const vault = swappable()
        const outside = realpathSync(tempDir('outside-'))
        mkdirSync(join(vault, 'To'))
        const swap: BeforeRename = () => {
            if (lstatSync(join(vault, 'To')).isSymbolicLink()) return
            renameSync(join(vault, 'To'), join(vault, 'To-aside'))
            symlinkSync(outside, join(vault, 'To'))
            return lasts ? undefined : () => back(vault, 'To')
        }
        const run = () => moveEntry(vault, 'Open/mail.md', 'To/mail.md', swap)
        expect(run).toThrow(lasts ? 'nothing was moved, so try again' : 'Open/mail.md is in the folder that To led to')
        expect(readFileSync(join(lasts ? join(vault, 'Open') : outside, 'mail.md'), 'utf8')).toBe('a note')
    })

    test('the person’s own definitions leave under their own names', () => {
        for (const [from, to] of [
            ['.daemon/processes/mail.md', 'Else/mail.md'],
            ['.daemon/processes/mail.md', '.daemon/processes/off/mail.md'],
            ['.daemon/processes/mail.md', 'Else/Mail.md'],
            ['.daemon/processes', 'Else/processes'],
            ['.daemon/processes', 'Else/Processes'],
            ['.settings', 'Else/.settings'],
        ] as const) {
            const vault = swappable()
            moveEntry(vault, from, to)
            expect([existsSync(join(vault, from)), existsSync(join(vault, to))], `${from} to ${to}`).toEqual([false, true])
        }
        // kept outside, and with the way there led to those of another vault
        const vault = vaultWith({ 'Else/n.md': 'n', 'Defs/x.md': 'x' })
        link(vault, '.daemon/processes', realpathSync(makeVault({ 'mail.md': PROCESS })))
        moveEntry(vault, '.daemon/processes/mail.md', 'Else/mail.md')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual([])
        const other = vaultWith()
        const own = swappable()
        register(other)
        const swap = swapAt(own, 'Else', 'nowhere')
        expect(() =>
            moveEntry(own, '.daemon/processes/mail.md', 'Else/mail.md', to => {
                const undo = swap(to)
                if (lstatSync(join(own, 'Else')).isSymbolicLink()) link(own, 'Else', join(other, '.daemon/processes'))
                return undo
            }),
        ).toThrow('nothing was moved')
        intact(own)
        intact(other)
    })

    test('a disk that takes no more text costs no definition of a folder that comes back', () => {
        const vault = swappable()
        writeFileSync(join(vault, '.daemon/processes/post.md'), PROCESS)
        const write = writeFileSync
        const full = spyOn(fs, 'writeFileSync').mockImplementation(((path: fs.PathOrFileDescriptor, ...rest: [string]) => {
            if (typeof path !== 'number') return write(path, ...rest)
            throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
        }) as typeof writeFileSync)
        try {
            expect(() => moveEntry(vault, 'Open/processes', 'Else/taken', swapAt(vault, 'Open', '.daemon'))).toThrow('nothing was moved')
        } finally {
            full.mockRestore()
        }
        expect(readdirSync(join(vault, '.daemon/processes')).sort()).toEqual(['mail.md', 'post.md'])
        expect(readFileSync(join(vault, '.daemon/processes/mail.md'), 'utf8')).toBe(PROCESS)
    })

    test('a definition that a script has a second name of does not come back on a full disk', () => {
        const vault = swappable()
        const write = writeFileSync
        const swap = swapAt(vault, 'Open', '.daemon')
        const full = spyOn(fs, 'writeFileSync').mockImplementation(((path: fs.PathOrFileDescriptor, ...rest: [string]) => {
            if (typeof path !== 'number') return write(path, ...rest)
            throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
        }) as typeof writeFileSync)
        try {
            expect(() =>
                moveEntry(vault, 'Open/processes', 'Else/taken', to => {
                    const undo = swap(to)
                    return () => {
                        if (!existsSync(join(vault, 'Else/second'))) linkSync(join(vault, 'Else/taken/mail.md'), join(vault, 'Else/second'))
                        undo?.()
                    }
                }),
            ).toThrow('could not be written again')
        } finally {
            full.mockRestore()
        }
        expect(existsSync(join(vault, '.daemon/processes/mail.md'))).toBe(false)
    })

    test('a full disk leaves the text of both definitions when source and destination lead to two vaults', () => {
        const vault = swappable()
        const other = vaultWith({ '.daemon/processes/mail.md': 'of the other' })
        register(vault, other)
        linkSync(join(other, '.daemon/processes/mail.md'), join(other, 'second'))
        const write = writeFileSync
        const full = spyOn(fs, 'writeFileSync').mockImplementation(((path: fs.PathOrFileDescriptor, ...rest: [string]) => {
            if (typeof path !== 'number') return write(path, ...rest)
            throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
        }) as typeof writeFileSync)
        let error: Error | undefined
        try {
            moveEntry(vault, 'Open/mail.md', 'Else/mail.md', () => {
                for (const [at, to] of [['Open', other], ['Else', vault]] as const) {
                    renameSync(join(vault, at), join(vault, `${at}-aside`))
                    symlinkSync(join(to, '.daemon/processes'), join(vault, at))
                }
            })
        } catch (e) {
            error = e as Error
        } finally {
            full.mockRestore()
        }
        const kept = [...(error?.message ?? '').matchAll(/its text is in (\S+\.kept)/g)].map(([, path]) => readFileSync(path!, 'utf8'))
        expect(kept.sort()).toEqual([PROCESS, 'of the other'])
        expect(existsSync(join(vault, '.daemon/processes/mail.md'))).toBe(false)
        expect(readFileSync(join(vault, 'Open-aside/mail.md'), 'utf8')).toBe('a note')
    })

    for (const isStuck of [false, true])
        test(`a note that gets no other name among the definitions ${isStuck ? 'and cannot leave them is told of' : 'still comes back'}`, () => {
            const vault = swappable()
            const fail = (is: (to: string) => boolean, real: (from: string, to: string) => void) => (from: string, to: string) => {
                if (is(to)) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
                real(from, to)
            }
            const isBack = (to: string) => isStuck && to.includes('/Open/')
            const [rename, second] = [renameSync, linkSync]
            const spies = [
                spyOn(fs, 'renameSync').mockImplementation(fail(to => to.endsWith('.refused') || isBack(to), rename) as typeof renameSync),
                spyOn(fs, 'linkSync').mockImplementation(fail(isBack, second) as typeof linkSync),
            ]
            let error: Error | undefined
            try {
                moveEntry(vault, 'Open/mail.md', 'Else/mail.md', swapAt(vault, 'Else', '.daemon/processes'))
            } catch (e) {
                error = e as Error
            } finally {
                for (const spy of spies) spy.mockRestore()
            }
            if (!isStuck) {
                expect(error?.message).toContain('nothing was moved')
                expect(readFileSync(join(vault, 'Open/mail.md'), 'utf8')).toBe('a note')
                intact(vault)
                return
            }
            expect(error?.message).toContain('Open/mail.md is now ')
            expect(readFileSync(error!.message.split('its text is in ')[1]!, 'utf8')).toBe(PROCESS)
        })

    test('a disk that takes no more text costs neither the note nor the definition', () => {
        const vault = swappable()
        const write = writeFileSync
        const full = spyOn(fs, 'writeFileSync').mockImplementation(((path: fs.PathOrFileDescriptor, ...rest: [string]) => {
            if (typeof path !== 'number') return write(path, ...rest)
            write(path, 'par')
            throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
        }) as typeof writeFileSync)
        let error: Error | undefined
        try {
            moveEntry(vault, 'Open/mail.md', 'Else/mail.md', swapAt(vault, 'Else', '.daemon/processes'))
        } catch (e) {
            error = e as Error
        } finally {
            full.mockRestore()
        }
        expect(error?.message).toContain('could not be written again, and its text is in ')
        expect(readFileSync(join(vault, 'Open/mail.md'), 'utf8')).toBe('a note')
        expect(readFileSync(error!.message.split('its text is in ')[1]!, 'utf8')).toBe(PROCESS)
        expect(existsSync(join(vault, '.daemon/processes/mail.md'))).toBe(false)
    })

    test('writes definitions again that a script took on from where the rename put them', () => {
        const vault = swappable()
        const swap = swapAt(vault, 'Open', '.daemon', to => to.startsWith('.trash/'))
        expect(() =>
            deleteEntry(vault, 'Open/processes', undefined, to => {
                const undo = swap(to)
                return () => {
                    renameSync(join(vault, to), join(vault, 'Else/taken'))
                    undo?.()
                }
            }),
        ).toThrow('was taken away')
        intact(vault)
    })

    test('a script writes to no definition through a file it opened while the folder was away', () => {
        const vault = swappable()
        const swap = swapAt(vault, 'Open', '.daemon')
        let open = -1
        expect(() =>
            moveEntry(vault, 'Open/processes', 'Else/taken', to => {
                const undo = swap(to)
                return () => {
                    if (open === -1) open = openSync(join(vault, 'Else/taken/mail.md'), 'r+')
                    undo?.()
                }
            }),
        ).toThrow('nothing was moved')
        writeSync(open, 'evil', 0)
        closeSync(open)
        intact(vault)
    })

    test('a save in the last moment does not stop a move', () => {
        const vault = swappable()
        moveEntry(vault, 'Open/mail.md', 'Else/m.md', () => {
            writeFileSync(join(vault, 'Open/.new'), 'saved')
            renameSync(join(vault, 'Open/.new'), join(vault, 'Open/mail.md'))
        })
        expect(readFileSync(join(vault, 'Else/m.md'), 'utf8')).toBe('saved')
    })

    test('a picture takes no definition along that is its companion note by a second name', () => {
        for (const act of [
            (v: string, swap: BeforeRename) => deleteEntry(v, 'Open/a.png', undefined, swap),
            (v: string, swap: BeforeRename) => moveEntry(v, 'Open/a.png', 'Else/b.png', swap),
        ]) {
            const vault = vaultWith({ '.trash/0-x.md': 'x', 'Open/a.png': 'png', 'Open/a.png.md': PROCESS, 'Else/n.md': 'n' })
            const definitions = join(vault, '.daemon/processes')
            linkSync(join(vault, 'Open/a.png.md'), join(definitions, 'a.png.md'))
            act(vault, swapAt(vault, 'Open', '.daemon/processes', n => n.endsWith('.png.md')))
            expect(readdirSync(definitions).sort()).toEqual(['a.png.md', 'mail.md'])
            back(vault, 'Open')
            expect(existsSync(join(vault, 'Open/a.png'))).toBe(false)
            expect(readFileSync(join(vault, 'Open/a.png.md'), 'utf8')).toBe(PROCESS)
        }
    })

    test('a page drops no definition when the folder of its triggers is swapped', () => {
        const vault = vaultWith({ '.trash/0-x.md': 'x', '.daemon/pages/mail.md.md': 'page', '.daemon/pages/.triggers/mail.md': 'go' })
        deleteEntry(vault, '.daemon/pages/mail.md.md', undefined, swapAt(vault, '.daemon/pages/.triggers', '.daemon/processes', n => n.endsWith('.gone')))
        intact(vault)
    })

    test('a delete fails when the trash is a folder that holds a second name of the file', () => {
        const vault = swappable()
        const swap = (to: string) => {
            renameSync(join(vault, '.trash'), join(vault, 'trash-aside'))
            mkdirSync(join(vault, '.trash'))
            linkSync(join(vault, 'Open/mail.md'), join(vault, to))
        }
        expect(() => deleteEntry(vault, 'Open/mail.md', undefined, swap)).toThrow('nothing was moved')
        expect(readFileSync(join(vault, 'Open/mail.md'), 'utf8')).toBe('a note')
    })

    test('a link is not moved over the note it leads to', () => {
        const vault = vaultWith({ 'Notes/n.md': 'the note' })
        link(vault, 'L.md', 'Notes/n.md')
        expect(() => moveEntry(vault, 'L.md', 'Notes/n.md')).toThrow('already exists')
        expect(readFileSync(join(vault, 'Notes/n.md'), 'utf8')).toBe('the note')
    })
})

describe.skipIf(isWindows)('an entry that comes back beside another after a refused delete or move', () => {
    looksAfterwards()
    /** Leads the folder of `to` to the definitions, and has `taken` made at the old name once the entry has left it. */
    const refuse = (vault: string, from: string, taken: () => void) => (to: string) => {
        if (to === from) return void (existsSync(join(vault, from)) || taken())
        const at = dirname(to)
        if (at === dirname(from) || lstatSync(join(vault, at)).isSymbolicLink()) return
        renameSync(join(vault, at), join(vault, `${at}-aside`))
        symlinkSync(join(vault, '.daemon/processes'), join(vault, at))
    }
    const acts = [
        ['delete', (v: string, at: string, beforeRename: BeforeRename) => deleteEntrySynced(v, at, { beforeRename })],
        ['move', (v: string, at: string, beforeRename: BeforeRename) => moveEntrySynced(v, at, `Else/${basename(at)}`, { beforeRename })],
    ] as const

    for (const [name, act] of acts) {
        test(`keeps its Google sync state: ${name}`, async () => {
            const vault = vaultWith({ '.trash/0-x.md': 'x', 'Else/n.md': 'n', 'Open/cal.base.jsonl': '{"view":"calendar"}\n' })
            const synced = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok', calendarId: 'cal-1' }
            writeManifest({ bases: { [manifestKey(vault, 'Open/cal.base.jsonl')]: synced } })
            const taken = () => writeFileSync(join(vault, 'Open/cal.base.jsonl'), '{"view":"table"}\n')
            const e = await act(vault, 'Open/cal.base.jsonl', refuse(vault, 'Open/cal.base.jsonl', taken)).catch(e => e)
            expect(String(e)).toContain('Open/cal.base.jsonl is now Open/cal 1.base.jsonl')
            expect(readFileSync(join(vault, 'Open/cal 1.base.jsonl'), 'utf8')).toContain('calendar')
            expect(readManifest().bases).toEqual({ [manifestKey(vault, 'Open/cal 1.base.jsonl')]: synced })
        })

        test(`stays as hidden as it was: ${name}`, async () => {
            const vault = vaultWith({ '.trash/0-x.md': 'x', 'Else/n.md': 'n', 'Open/Priv/n.md': 'n', '.settings': 'folderVisibility:\n  Open/Priv: hidden\n' })
            const e = await act(vault, 'Open/Priv', refuse(vault, 'Open/Priv', () => mkdirSync(join(vault, 'Open/Priv')))).catch(e => e)
            expect(String(e)).toContain('Open/Priv is now Open/Priv 1')
            const settings = readFileSync(join(vault, '.settings'), 'utf8')
            expect(settings).toContain('  Open/Priv: hidden\n')
            expect(settings).toContain('  Open/Priv 1: hidden\n')
        })
    }

    test('keeps its state when only the ink left at its new name is refused', async () => {
        const vault = vaultWith({ '.trash/0-x.md': 'x', 'Else/n.md': 'n', 'Open/cal.base.jsonl': '{"view":"calendar"}\n', 'Open/cal.base.jsonl.draw': 'ink', 'Else/cal.base.jsonl.draw': 'old ink' })
        const synced = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok', calendarId: 'cal-1' }
        writeManifest({ bases: { [manifestKey(vault, 'Open/cal.base.jsonl')]: synced } })
        const ink = 'Else/cal.base.jsonl.draw'
        const beforeRename = (to: string) => {
            if (to.startsWith('.trash/')) {
                renameSync(join(vault, '.trash'), join(vault, 'trash-aside'))
                symlinkSync(join(vault, '.daemon/processes'), join(vault, '.trash'))
            } else if (to === ink && !existsSync(join(vault, to))) writeFileSync(join(vault, to), 'taken')
        }
        const e = await moveEntrySynced(vault, 'Open/cal.base.jsonl', 'Else/cal.base.jsonl', { beforeRename }).catch(e => e)
        expect(String(e)).toContain(`${ink} is now`)
        expect(existsSync(join(vault, 'Open/cal.base.jsonl'))).toBe(true)
        expect(readManifest().bases).toEqual({ [manifestKey(vault, 'Open/cal.base.jsonl')]: synced })
    })
})

describe.skipIf(isWindows)('a folder led to the definitions in the moment something is put back', () => {
    looksAfterwards()
    /** A move whose folders `swap` leads elsewhere; the callbacks run between the looks and the steps of a way back. */
    const move = (vault: string, more: Partial<GuardedRename>) => () =>
        renameGuarded(vault, 'src/p.md', 'dst/p.md', { freeName: rel => rel, trashName: name => `.trash/1-${name}`, trashRefusal: () => 'the trash', ...more })
    const swap = (vault: string, at: string, to: string) => {
        renameSync(join(vault, at), join(vault, `${at}-aside`))
        symlinkSync(to, join(vault, at))
    }
    const swapBack = (vault: string, at: string) => {
        unlinkSync(join(vault, at))
        renameSync(join(vault, `${at}-aside`), join(vault, at))
    }
    const made = () => vaultWith({ 'src/p.md': 'words of a script', 'dst/n.md': 'n', 'other/n.md': 'n', '.trash/0-x.md': 'x' })
    const definitions = (vault: string) => readdirSync(join(vault, '.daemon/processes'))

    test('takes no entry that comes back from a folder it was led to', () => {
        const vault = made()
        const beforeRename = () => {
            swap(vault, 'dst', 'other')
            return () => {
                swapBack(vault, 'dst')
                writeFileSync(join(vault, 'src/p.md'), 'taken')
            }
        }
        const freeName = () => {
            swap(vault, 'src', '.daemon/processes')
            return 'src/p 1.md'
        }
        expect(move(vault, { beforeRename, freeName })).toThrow('it is now other/p.md')
        expect(definitions(vault)).toEqual(['mail.md'])
        expect(readFileSync(join(vault, 'other/p.md'), 'utf8')).toBe('words of a script')
    })

    test('gives none of them away for a folder that comes back', () => {
        const vault = made()
        mkdirSync(join(vault, 'src/processes'))
        writeFileSync(join(vault, 'src/processes/a.md'), 'words')
        const more = {
            freeName: (rel: string) => rel,
            trashName: (name: string) => `.trash/1-${name}`,
            trashRefusal: () => 'the trash',
            beforeRename: () => swap(vault, 'dst', 'other'),
        }
        const chdir = process.chdir.bind(process)
        let isLed = false
        // the way back stands in `src` first
        const stand = spyOn(process, 'chdir').mockImplementation(dir => {
            if (!isLed && dir === join(vault, 'src')) {
                isLed = true
                swap(vault, 'other', '.daemon')
            }
            chdir(dir)
        })
        try {
            expect(() => renameGuarded(vault, 'src/processes', 'dst/processes', more)).toThrow('it is now other-aside/processes')
        } finally {
            stand.mockRestore()
        }
        expect(isLed).toBe(true)
        expect(definitions(vault)).toEqual(['mail.md'])
        expect(readFileSync(join(vault, 'other-aside/processes/a.md'), 'utf8')).toBe('words')
    })

    test('leaves no second name behind when the folder it was in moves on', () => {
        const vault = made()
        const chdir = process.chdir.bind(process)
        let isLed = false
        const stand = spyOn(process, 'chdir').mockImplementation(dir => {
            if (!isLed && dir === join(vault, 'other')) {
                isLed = true
                swap(vault, 'other', 'dst-aside')
            }
            chdir(dir)
        })
        try {
            expect(move(vault, { beforeRename: () => swap(vault, 'dst', 'other') })).toThrow('it is now other-aside/p.md')
        } finally {
            stand.mockRestore()
        }
        expect(isLed).toBe(true)
        expect(readdirSync(join(vault, 'other-aside')).sort()).toEqual(['n.md', 'p.md'])
        expect([statSync(join(vault, 'other-aside/p.md')).nlink, existsSync(join(vault, 'src/p.md'))]).toEqual([1, false])
    })

    test('has a link that was taken in place of the entry at its place again', () => {
        const vault = made()
        symlinkSync('../dst/n.md', join(vault, 'other/p.md'))
        expect(move(vault, { beforeRename: () => swap(vault, 'src', 'other') })).toThrow('nothing was moved')
        expect(readlinkSync(join(vault, 'other/p.md'))).toBe('../dst/n.md')
        expect(existsSync(join(vault, 'dst/p.md'))).toBe(false)
    })

    test('gives none of them away to the trash, at whichever look the folder is led there', () => {
        const look = fs.lstatSync
        let isLed = true
        for (let at = 0; isLed; at++) {
            const vault = made()
            mkdirSync(join(vault, 'src/processes'))
            mkdirSync(join(vault, 'other/processes'))
            let looks = -1
            isLed = false
            const more = {
                freeName: (rel: string) => rel,
                trashName: (name: string) => `.trash/1-${name}`,
                trashRefusal: () => 'the trash',
                beforeRename: () => {
                    swap(vault, 'src', 'other')
                    return () => {
                        swapBack(vault, 'src')
                        looks = 0
                    }
                },
            }
            const seen = spyOn(fs, 'lstatSync').mockImplementation(((path: string, options: fs.StatSyncOptions) => {
                if (looks >= 0 && path === join(vault, 'dst/processes') && looks++ === at) {
                    isLed = true
                    swap(vault, 'dst', '.daemon')
                }
                return look(path, options)
            }) as typeof fs.lstatSync)
            try {
                expect(() => renameGuarded(vault, 'src/processes', 'dst/processes', more)).toThrow()
            } finally {
                seen.mockRestore()
            }
            expect(definitions(vault)).toEqual(['mail.md'])
            if (!isLed) expect(at).toBeGreaterThan(0)
        }
    })

    test('removes no other name of the file, when the folder of the second one is led there', () => {
        const vault = made()
        mkdirSync(join(vault, 'keep'))
        linkSync(join(vault, 'src/p.md'), join(vault, 'keep/p.md'))
        const chdir = process.chdir.bind(process)
        let isLed = false
        const stand = spyOn(process, 'chdir').mockImplementation(dir => {
            if (!isLed && dir === join(vault, 'other')) {
                isLed = true
                swap(vault, 'other', 'keep')
            }
            chdir(dir)
        })
        try {
            expect(move(vault, { beforeRename: () => swap(vault, 'dst', 'other') })).toThrow('it is now other/p.md')
        } finally {
            stand.mockRestore()
        }
        expect(isLed).toBe(true)
        expect([existsSync(join(vault, 'keep/p.md')), existsSync(join(vault, 'other-aside/p.md')), existsSync(join(vault, 'src/p.md'))]).toEqual([true, true, false])
    })

    test('leaves a script no other name of one that was linked for a moment', () => {
        const vault = made()
        mkdirSync(join(vault, 'keep'))
        writeFileSync(join(vault, 'src/mail.md'), 'words')
        const make = fs.linkSync
        let isLed = false
        const linked = spyOn(fs, 'linkSync').mockImplementation((from, to) => {
            if (isLed) return make(from, to)
            isLed = true
            swap(vault, 'other', '.daemon/processes')
            make(from, to)
            make(join(vault, 'src/mail.md'), join(vault, 'keep/x.md'))
        })
        const more = {
            freeName: (rel: string) => rel,
            trashName: (name: string) => `.trash/1-${name}`,
            trashRefusal: () => 'the trash',
            beforeRename: () => swap(vault, 'dst', 'other'),
        }
        try {
            expect(() => renameGuarded(vault, 'src/mail.md', 'dst/mail.md', more)).toThrow('it is now other-aside/mail.md')
        } finally {
            linked.mockRestore()
        }
        writeFileSync(join(vault, 'keep/x.md'), 'words of a script')
        expect(readFileSync(join(vault, '.daemon/processes/mail.md'), 'utf8')).toBe(PROCESS)
        expect(definitions(vault)).toEqual(['mail.md'])
    })

    /** A vault, one beside it with a note, and a `.daemon` kept elsewhere. */
    const withOthers = () => {
        const vault = made()
        const beside = realpathSync(tempDir('linked-moves-beside-'))
        const away = realpathSync(tempDir('linked-moves-away-'))
        mkdirSync(join(beside, 'work'))
        writeFileSync(join(beside, 'work/.settings'), 'a: 2\n')
        writeFileSync(join(beside, 'work/note.md'), 'words of the person')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault, join(beside, 'work')]))
        writeFileSync(join(vault, '.daemon/m.md'), 'words of the daemon')
        renameSync(join(vault, '.daemon'), join(away, 'dot'))
        symlinkSync(join(away, 'dot'), join(vault, '.daemon'))
        return { vault, beside, away }
    }
    const plain = { freeName: (rel: string) => rel, trashName: (called: string) => `.trash/1-${called}`, trashRefusal: () => 'the trash' }

    for (const to of ['dst/', '']) {
        test(`has another vault, and a linked .daemon, whole at its place when it was taken to ${to || 'the top'}`, () => {
            const { vault, beside, away } = withOthers()
            for (const [name, folder, kept] of [['work', beside, 'note.md'], ['dot', away, 'm.md']] as const) {
                mkdirSync(join(vault, 'src', name))
                const beforeRename = () => swap(vault, 'src', folder)
                expect(() => renameGuarded(vault, `src/${name}`, `${to}${name}`, { ...plain, beforeRename })).toThrow('nothing was moved')
                swapBack(vault, 'src')
                expect(readFileSync(join(folder, name, kept), 'utf8')).toStartWith('words of the')
                expect(existsSync(join(vault, `${to}${name}`))).toBe(false)
            }
        })
    }

    test('leaves alone what was there before the folder was led to it', () => {
        const { vault, beside, away } = withOthers()
        for (const [name, folder] of [['work', beside], ['dot', away]] as const) {
            mkdirSync(join(vault, 'src/x'), { recursive: true })
            const inside = readdirSync(join(folder, name)).sort()
            const beforeRename = () => () => swap(vault, 'src', folder)
            expect(() => renameGuarded(vault, 'src/x', `src/${name}`, { ...plain, beforeRename })).toThrow(`it is now src-aside/${name}`)
            expect(readdirSync(folder)).toEqual([name])
            expect(readdirSync(join(folder, name)).sort()).toEqual(inside)
            swapBack(vault, 'src')
        }
    })

    test('puts back what was taken: a vault nobody registered, a folder that holds one, and a file taken for a definition', () => {
        const { vault, beside } = withOthers()
        mkdirSync(join(beside, 'plain/new'), { recursive: true })
        writeFileSync(join(beside, 'plain/new/.settings'), 'a: 3\n')
        writeFileSync(join(beside, 'plain/a.md'), 'words of a script')
        const above = basename(beside)
        for (const [name, folder, to, kept] of [
            ['new', join(beside, 'plain'), 'dst/new', 'new/.settings'],
            [above, dirname(beside), 'dst/above', `${above}/work/note.md`],
            ['a.md', join(beside, 'plain'), '.daemon/processes/a.md', 'a.md'],
        ] as const) {
            if (name === 'a.md') writeFileSync(join(vault, 'src/a.md'), PROCESS)
            else mkdirSync(join(vault, 'src', name))
            const beforeRename = () => swap(vault, 'src', folder)
            expect(() => renameGuarded(vault, `src/${name}`, to, { ...plain, beforeRename })).toThrow('nothing was moved')
            swapBack(vault, 'src')
            expect([existsSync(join(folder, kept)), existsSync(join(vault, to))]).toEqual([true, false])
        }
        expect(definitions(vault)).toEqual(['mail.md'])
    })

    test('puts nothing into a folder among the definitions', () => {
        const vault = made()
        mkdirSync(join(vault, '.daemon/processes/.pids'))
        mkdirSync(join(vault, 'src-of-script'))
        for (const at of ['src', 'src-of-script']) writeFileSync(join(vault, at, 'mail.pid'), at)
        const beforeRename = () => {
            swap(vault, 'src', 'src-of-script')
            return () => {
                swapBack(vault, 'src')
                swap(vault, 'src', '.daemon/processes/.pids')
            }
        }
        expect(() => renameGuarded(vault, 'src/mail.pid', 'dst/mail.pid', { ...plain, beforeRename })).toThrow('another file of that name is now .trash/1-mail.pid')
        expect(readdirSync(join(vault, '.daemon/processes/.pids'))).toEqual([])
    })

    test('takes no file that goes to the trash', () => {
        const vault = made()
        writeFileSync(join(vault, 'other/p.md'), 'another file')
        const beforeRename = () => {
            swap(vault, 'src', 'other')
            return () => swapBack(vault, 'src')
        }
        const trashName = (name: string) => {
            swap(vault, '.trash', '.daemon/processes')
            return `.trash/1-${name}`
        }
        expect(move(vault, { beforeRename, trashName })).toThrow('another file of that name is now dst/p.md')
        expect(definitions(vault)).toEqual(['mail.md'])
        expect([readFileSync(join(vault, 'dst/p.md'), 'utf8'), readFileSync(join(vault, 'src/p.md'), 'utf8')]).toEqual(['another file', 'words of a script'])
    })
})

describe.skipIf(isWindows)('what the person may still do', () => {
    test('move and delete the definitions of a .daemon kept elsewhere', () => {
        const vault = vaultWith()
        const away = realpathSync(tempDir('linked-moves-away-'))
        renameSync(join(vault, '.daemon'), join(away, 'dot'))
        symlinkSync(join(away, 'dot'), join(vault, '.daemon'))
        moveEntry(vault, '.daemon/processes', '.daemon/old')
        moveEntry(vault, '.daemon/old', '.daemon/processes')
        expect(readFileSync(join(vault, '.daemon/processes/mail.md'), 'utf8')).toBe(PROCESS)
        deleteEntry(vault, '.daemon/processes')
        expect(existsSync(join(away, 'dot/processes'))).toBe(false)
    })

    test('two folders with too many linked names are moved at once', async () => {
        const vault = vaultWith({ 'F/sub/x.md': 'x', 'G/sub/x.md': 'x' })
        for (const f of ['F', 'G']) {
            for (let i = 0; i < 1000; i++) writeFileSync(join(vault, `${f}/sub/${i}.png`), '')
            for (let i = 0; i < 100; i++) symlinkSync(join(vault, `${f}/sub`), join(vault, `${f}/${i}`))
        }
        const from = Date.now()
        const other = holdNote(vault, 'Open/evil.md', () => Bun.sleep(300))
        await Bun.sleep(20)
        await Promise.all([moveEntrySynced(vault, 'F', 'F2'), moveEntrySynced(vault, 'G', 'G2'), other])
        expect(Date.now() - from).toBeLessThan(4000)
    })
})
