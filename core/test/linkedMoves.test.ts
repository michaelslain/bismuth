// Moving and deleting in a vault with links in it. A script an agent runs can leave them anywhere, and swap one for a
// folder while the app works, so nothing may go through one to what decides what is hidden or what the daemon runs.
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { deleteEntry, moveEntry } from '../src/files'
import { deleteEntrySynced, moveEntrySynced } from '../src/gcal/moveSynced'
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
        expect(() => deleteEntry(vault, 'Open/mail.md', undefined, to => to.startsWith('.trash/') && swap('.trash'))).toThrow('is a link')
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
