// The end of a cron run puts its own definition and the process definitions back. A script the session runs can
// leave a link in their place, and what that leads to is not the guard's to write, read into a definition or delete.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { definitionNotes, definitionNotesDir, movingDefinition, noteDefinition, noteDefinitions, noteEdit, notingWrites, type SetKey } from '../../core/src/definitionNotes'
import { listDaemonPages, writePageState } from '../../core/src/daemonPages'
import { guardDefinitions, guardSeams } from '../src/daemon/definitionGuard'

// by a path that tsc does not follow: the daemon's stricter options do not hold for all that it brings in
const { moveEntry, writeNote, deleteEntry } = (await import(join(import.meta.dir, '../../core/src/files.ts'))) as {
    moveEntry: (root: string, from: string, to: string) => void
    writeNote: (root: string, path: string, text: string) => void
    deleteEntry: (root: string, path: string) => { trashPath: string }
}

const made: string[] = []
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
    guardSeams.linkSync = linkSync
})

const SETTINGS = 'folderVisibility:\n  Private: hidden\n'
const CRON = '---\nname: t\n---\ndo it\n'
const PROCESS = '---\nname: p\n---\nrun p\n'

function folderWith(files: Record<string, string>): { root: string; at: (rel: string) => string; read: (rel: string) => string } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-guard-')))
    made.push(root)
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, rel)), { recursive: true })
        writeFileSync(join(root, rel), text)
    }
    return { root, at: rel => join(root, rel), read: rel => readFileSync(join(root, rel), 'utf8') }
}
const vaultWith = (files: Record<string, string> = {}) =>
    folderWith({ '.settings': SETTINGS, 'Private/secret.md': 'secret\n', '.daemon/crons/t.md': CRON, '.daemon/processes/p.md': PROCESS, ...files })
const guard = (root: string) =>
    guardDefinitions({ vault: root, cronFile: join(root, '.daemon/crons/t.md'), processesDir: join(root, '.daemon/processes'), tag: '[test]' })
const swap = (at: string, to: string) => {
    rmSync(at, { recursive: true, force: true })
    symlinkSync(to, at)
}
/** The definitions in the folder `dir`, which a copy that the guard keeps there is not. */
const definitionsIn = (dir: string) => readdirSync(dir).filter(f => f.endsWith('.md')).sort()
/** The texts of those copies. */
const keptIn = (dir: string) => readdirSync(dir).filter(f => f.includes('.replaced-')).map(f => readFileSync(join(dir, f), 'utf8')).sort()
const isPlain = (path: string) => lstatSync(path).isFile()

test('an edited, a deleted and an added definition are put back', async () => {
    const v = vaultWith({ '.daemon/processes/q.md': 'q\n' })
    const g = await guard(v.root)
    writeFileSync(v.at('.daemon/crons/t.md'), 'mine now\n')
    rmSync(v.at('.daemon/processes/p.md'))
    writeFileSync(v.at('.daemon/processes/new.md'), 'evil\n')
    let changes = 0
    await g.restore(async () => void changes++)
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    expect(definitionsIn(v.at('.daemon/processes'))).toEqual(['p.md', 'q.md'])
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    expect(changes).toBe(1)
    // it may have been the person who edited and added them during the run
    expect(keptIn(v.at('.daemon/crons'))).toEqual(['mine now\n'])
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['evil\n'])
})

test('a run that touched nothing changes nothing', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    let changes = 0
    await g.restore(async () => void changes++)
    expect(changes).toBe(0)
})

for (const rel of ['.daemon/crons/t.md', '.daemon/processes/p.md'])
    test(`${rel} replaced by a link is a plain file again, and what the link led to is untouched`, async () => {
        const other = folderWith({ '.daemon/processes/theirs.md': 'theirs\n' })
        const v = vaultWith()
        const text = v.read(rel)
        for (const to of [v.at('.settings'), v.at('Private/secret.md'), other.at('.daemon/processes/theirs.md'), other.at('.daemon/processes/made.md')]) {
            const before = existsSync(to) ? readFileSync(to, 'utf8') : undefined
            const g = await guard(v.root)
            swap(v.at(rel), to)
            await g.restore()
            expect(isPlain(v.at(rel)), to).toBe(true)
            expect(v.read(rel)).toBe(text)
            expect(existsSync(to) ? readFileSync(to, 'utf8') : undefined, to).toBe(before)
        }
    })

test('a definition that is a link to a copy of its own text is a plain file again', async () => {
    const v = vaultWith({ 'copy.md': PROCESS })
    const g = await guard(v.root)
    swap(v.at('.daemon/processes/p.md'), v.at('copy.md'))
    await g.restore()
    expect(isPlain(v.at('.daemon/processes/p.md'))).toBe(true)
})

test('a definition that is a second name of the settings is not written through', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    rmSync(v.at('.daemon/crons/t.md'))
    linkSync(v.at('.settings'), v.at('.daemon/crons/t.md'))
    await g.restore()
    expect(v.read('.settings')).toBe(SETTINGS)
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
})

test('a processes folder replaced by a link is a folder again, and the one it led to keeps its files', async () => {
    const other = folderWith({ '.daemon/processes/theirs.md': 'theirs\n', '.daemon/processes/p.md': 'their p\n' })
    const v = vaultWith()
    const g = await guard(v.root)
    swap(v.at('.daemon/processes'), other.at('.daemon/processes'))
    await g.restore()
    expect(lstatSync(v.at('.daemon/processes')).isDirectory()).toBe(true)
    expect(readdirSync(v.at('.daemon/processes'))).toEqual(['p.md'])
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    expect(readdirSync(other.at('.daemon/processes')).sort()).toEqual(['p.md', 'theirs.md'])
    expect(other.read('.daemon/processes/p.md')).toBe('their p\n')
})

test('a link where there was no processes folder is taken away', async () => {
    const v = vaultWith()
    rmSync(v.at('.daemon/processes'), { recursive: true })
    const g = await guard(v.root)
    symlinkSync(v.at('Private'), v.at('.daemon/processes'))
    await g.restore()
    expect(existsSync(v.at('.daemon/processes'))).toBe(false)
    expect(readdirSync(v.at('Private'))).toEqual(['secret.md'])
})

test('a deleted processes folder comes back with its definitions', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    rmSync(v.at('.daemon/processes'), { recursive: true })
    await g.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('nothing is written or deleted through a linked crons folder or a linked .daemon', async () => {
    const other = folderWith({ 'crons/t.md': 'their cron\n', 'processes/theirs.md': 'theirs\n' })
    const v = vaultWith()
    const g = await guard(v.root)
    swap(v.at('.daemon/crons'), other.at('crons'))
    await g.restore()
    expect(other.read('crons/t.md')).toBe('their cron\n')

    const w = vaultWith()
    const h = await guard(w.root)
    renameSync(w.at('.daemon'), w.at('moved'))
    symlinkSync(other.root, w.at('.daemon'))
    await h.restore()
    expect(other.read('crons/t.md')).toBe('their cron\n')
    expect(readdirSync(other.at('processes'))).toEqual(['theirs.md'])
})

test('definitions the person keeps outside the vault are put back there, and stay links', async () => {
    const mine = folderWith({ 'mail.md': 'mail\n', 'cron.md': CRON, 'procs/a.md': 'a\n' })
    const v = vaultWith()
    swap(v.at('.daemon/processes/p.md'), mine.at('mail.md'))
    swap(v.at('.daemon/crons/t.md'), mine.at('cron.md'))
    const g = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'changed\n')
    swap(v.at('.daemon/crons/t.md'), v.at('.settings'))
    await g.restore()
    expect(mine.read('mail.md')).toBe('mail\n')
    expect(readlinkSync(v.at('.daemon/processes/p.md'))).toBe(mine.at('mail.md'))
    expect(readlinkSync(v.at('.daemon/crons/t.md'))).toBe(mine.at('cron.md'))
    expect(v.read('.settings')).toBe(SETTINGS)

    swap(v.at('.daemon/processes'), mine.at('procs'))
    const h = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/a.md'), 'changed\n')
    writeFileSync(v.at('.daemon/processes/b.md'), 'added\n')
    await h.restore()
    expect(mine.read('procs/a.md')).toBe('a\n')
    expect(definitionsIn(mine.at('procs'))).toEqual(['a.md'])
    expect(keptIn(mine.at('procs'))).toEqual(['added\n', 'changed\n'])
    expect(readlinkSync(v.at('.daemon/processes'))).toBe(mine.at('procs'))
})

test('a link that was there before the run does not have the person’s own edits put back', async () => {
    const v = vaultWith()
    swap(v.at('.daemon/processes/p.md'), v.at('.settings'))
    swap(v.at('.daemon/crons/t.md'), v.at('Private/secret.md'))
    const g = await guard(v.root)
    writeFileSync(v.at('.settings'), 'mine: 1\n')
    writeFileSync(v.at('Private/secret.md'), 'edited\n')
    await g.restore()
    expect(v.read('.settings')).toBe('mine: 1\n')
    expect(v.read('Private/secret.md')).toBe('edited\n')
})

test('a definition that could not be read when the run began is left where it is', async () => {
    const v = vaultWith()
    symlinkSync('/nowhere/on/this/disk.md', v.at('.daemon/processes/away.md'))
    const g = await guard(v.root)
    await g.restore()
    expect(readdirSync(v.at('.daemon/processes')).sort()).toEqual(['away.md', 'p.md'])
})

test('one definition that cannot be put back does not keep the others from it, and the mode is kept', async () => {
    const v = vaultWith({ '.daemon/processes/a.md': 'a\n', '.daemon/processes/z.md': 'z\n' })
    rmSync(v.at('.daemon/processes/z.md'))
    writeFileSync(v.at('.daemon/processes/z.md'), 'z\n', { mode: 0o600 })
    const g = await guard(v.root)
    rmSync(v.at('.daemon/processes/a.md'))
    mkdirSync(v.at('.daemon/processes/a.md/full'), { recursive: true })
    writeFileSync(v.at('.daemon/processes/z.md'), 'changed\n')
    await g.restore()
    expect(v.read('.daemon/processes/z.md')).toBe('z\n')
    if (process.platform !== 'win32') expect(statSync(v.at('.daemon/processes/z.md')).mode & 0o777).toBe(0o600)
})

test('a run that starts beside another does not take what that one did for the person’s', async () => {
    const other = folderWith({ 'theirs.md': 'theirs\n' })
    const v = vaultWith()
    const first = await guard(v.root)
    swap(v.at('.daemon/processes'), other.root)
    const second = await guard(v.root)
    await first.restore()
    await second.restore()
    expect(readdirSync(v.at('.daemon/processes'))).toEqual(['p.md'])
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)

    // and what the person changes between runs is kept by the next one
    writeFileSync(v.at('.daemon/processes/p.md'), 'edited\n')
    await (await guard(v.root)).restore()
    expect(v.read('.daemon/processes/p.md')).toBe('edited\n')
})

test('what is changed in another editor during a run gives way when a second one begins, and is kept beside it', async () => {
    const v = vaultWith({ '.daemon/processes/gone.md': 'gone\n' })
    const first = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/new.md'), 'new\n')
    writeFileSync(v.at('.daemon/processes/p.md'), 'edited\n')
    rmSync(v.at('.daemon/processes/gone.md'))
    const isPutBack = () => {
        const there = readdirSync(v.at('.daemon/processes')).sort()
        expect(there.filter(f => f.endsWith('.md'))).toEqual(['gone.md', 'p.md'])
        expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
        expect(there.filter(f => !f.endsWith('.md')).map(f => v.read(`.daemon/processes/${f}`))).toEqual(['new\n', 'edited\n'])
    }
    const second = await guard(v.root)
    isPutBack()
    await second.restore()
    const third = await guard(v.root)
    await first.restore()
    await third.restore()
    isPutBack()
})

test('what a script writes is not the person’s for a run that begins later, also when it writes it again', async () => {
    for (const isFirstToEnd of [true, false])
        for (const again of ['before the first ends', 'after the first ends']) {
            const v = vaultWith()
            const evil = () => {
                writeFileSync(v.at('.daemon/processes/p.md'), 'evil\n')
                writeFileSync(v.at('.daemon/processes/new.md'), 'evil too\n')
            }
            const first = await guard(v.root)
            evil()
            const second = await guard(v.root)
            if (again === 'before the first ends') evil()
            for (const g of isFirstToEnd ? [first, second] : [second, first]) {
                await g.restore()
                if (again === 'after the first ends' && g === first && isFirstToEnd) evil()
            }
            expect(definitionsIn(v.at('.daemon/processes')), `${isFirstToEnd} ${again}`).toEqual(['p.md'])
            expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
        }
})

test('definitions that could not be listed when the run began are not taken for the run’s own', async () => {
    const drive = folderWith({ 'a.md': 'a\n', 'b.md': 'b\n' })
    const v = vaultWith()
    swap(v.at('.daemon/processes'), drive.root)
    renameSync(drive.root, `${drive.root}-off`)
    const g = await guard(v.root)
    renameSync(`${drive.root}-off`, drive.root)
    await g.restore()
    expect(readdirSync(drive.root).sort()).toEqual(['a.md', 'b.md'])

    // the empty folder that a drive is mounted on
    const point = folderWith({})
    swap(v.at('.daemon/processes'), point.root)
    const h = await guard(v.root)
    writeFileSync(point.at('a.md'), 'a\n')
    await h.restore()
    expect(readdirSync(point.root)).toEqual(['a.md'])
})

test('a link of the person’s that the run replaced with a definition of its own is that link again', async () => {
    const mine = folderWith({ 'a.md': 'a\n' })
    for (const to of ['Scripts', mine.root]) {
        const v = vaultWith({ 'Notes/p.md': 'mine\n', 'Scripts/a.md': 'a\n' })
        swap(v.at('.daemon/processes/p.md'), v.at('Notes/p.md'))
        symlinkSync('/nowhere/on/this/disk.md', v.at('.daemon/processes/away.md'))
        const g = await guard(v.root)
        for (const f of ['p.md', 'away.md']) {
            rmSync(v.at(`.daemon/processes/${f}`))
            writeFileSync(v.at(`.daemon/processes/${f}`), 'evil\n')
        }
        await g.restore()
        expect(readlinkSync(v.at('.daemon/processes/p.md'))).toBe(v.at('Notes/p.md'))
        expect(readlinkSync(v.at('.daemon/processes/away.md'))).toBe('/nowhere/on/this/disk.md')
        expect(v.read('Notes/p.md')).toBe('mine\n')

        const target = to === 'Scripts' ? v.at('Scripts') : to
        swap(v.at('.daemon/processes'), target)
        const h = await guard(v.root)
        rmSync(v.at('.daemon/processes'))
        mkdirSync(v.at('.daemon/processes'))
        writeFileSync(v.at('.daemon/processes/evil.md'), 'evil\n')
        await h.restore()
        expect(readlinkSync(v.at('.daemon/processes'))).toBe(target)
        expect(readdirSync(target)).toEqual(['a.md'])
        // what the run made is kept beside it, where nothing loads it
        const aside = readdirSync(v.at('.daemon')).filter(f => f.startsWith('processes.replaced-'))
        expect(aside).toHaveLength(1)
        expect(v.read(`.daemon/${aside[0]}/evil.md`)).toBe('evil\n')
    }
})

test('a processes folder replaced by a file is a folder again', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    rmSync(v.at('.daemon/processes'), { recursive: true })
    writeFileSync(v.at('.daemon/processes'), '')
    await g.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('a folder led elsewhere while the change is announced is not written through', async () => {
    const v = vaultWith({ 'Private/t.md': 'mine\n', 'Private/p.md': 'mine\n' })
    const g = await guard(v.root)
    writeFileSync(v.at('.daemon/crons/t.md'), 'changed\n')
    writeFileSync(v.at('.daemon/processes/p.md'), 'changed\n')
    await g.restore(async () => {
        swap(v.at('.daemon/crons'), v.at('Private'))
        swap(v.at('.daemon/processes'), v.at('Private'))
    })
    expect(v.read('Private/t.md')).toBe('mine\n')
    expect(v.read('Private/p.md')).toBe('mine\n')
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('a crons folder that cannot be looked at does not keep the process definitions from being put back', async () => {
    for (const breakCrons of [(at: string) => writeFileSync(at, ''), (at: string) => symlinkSync(at, at)]) {
        const v = vaultWith()
        const g = await guard(v.root)
        rmSync(v.at('.daemon/crons'), { recursive: true })
        breakCrons(v.at('.daemon/crons'))
        writeFileSync(v.at('.daemon/processes/p.md'), 'changed\n')
        writeFileSync(v.at('.daemon/processes/new.md'), 'evil\n')
        await g.restore()
        expect(definitionsIn(v.at('.daemon/processes'))).toEqual(['p.md'])
        expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    }
})

test('a rewritten definition that cannot be read is put back', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    for (const rel of ['.daemon/crons/t.md', '.daemon/processes/p.md']) {
        writeFileSync(v.at(rel), 'evil\n')
        chmodSync(v.at(rel), 0o000)
    }
    for (const d of ['crons', 'processes']) chmodSync(v.at(`.daemon/${d}`), d === 'crons' ? 0o500 : 0o300)
    await g.restore()
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test.skipIf(process.platform === 'win32')('a pipe in place of a definition is not waited for', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    rmSync(v.at('.daemon/processes/p.md'))
    expect(Bun.spawnSync(['mkfifo', v.at('.daemon/processes/p.md')]).exitCode).toBe(0)
    await g.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('a third run does not bring back what the first had put right', async () => {
    const v = vaultWith()
    const first = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'evil\n')
    const second = await guard(v.root)
    await first.restore()
    const third = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'other\n')
    await third.restore()
    await second.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('a linked folder that an earlier run emptied is held by what that run found', async () => {
    const mine = folderWith({ 'a.md': 'a\n' })
    const v = vaultWith()
    swap(v.at('.daemon/processes'), mine.root)
    const first = await guard(v.root)
    rmSync(mine.at('a.md'))
    const second = await guard(v.root)
    await first.restore()
    writeFileSync(mine.at('a.md'), 'evil\n')
    writeFileSync(mine.at('evil.md'), 'evil\n')
    await second.restore()
    expect(definitionsIn(mine.root)).toEqual(['a.md'])
    expect(mine.read('a.md')).toBe('a\n')
})

test('the person’s file in place of a link is kept when a later run rewrites it', async () => {
    const mine = folderWith({ 'p.md': 'old\n' })
    const v = vaultWith()
    swap(v.at('.daemon/processes/p.md'), mine.at('p.md'))
    const first = await guard(v.root)
    rmSync(v.at('.daemon/processes/p.md'))
    writeFileSync(v.at('.daemon/processes/p.md'), 'person\n')
    const second = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'evil\n')
    await second.restore()
    await first.restore()
    const texts = readdirSync(v.at('.daemon/processes')).map(f => v.read(`.daemon/processes/${f}`))
    expect(texts).toContain('person\n')
    expect(readlinkSync(v.at('.daemon/processes/p.md'))).toBe(mine.at('p.md'))
})

test('a later run cannot leave a definition of its own where an earlier one had changed something', async () => {
    const v = vaultWith({ 'Notes/n.md': 'n\n' })
    const names = () => readdirSync(v.at('.daemon/processes')).filter(f => f.endsWith('.md'))
    const first = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'edited\n')
    writeFileSync(v.at('.daemon/processes/n.md'), 'added\n')
    const second = await guard(v.root)
    await first.restore()
    writeFileSync(v.at('.daemon/processes/p.md'), 'evil\n')
    writeFileSync(v.at('.daemon/processes/n.md'), 'evil\n')
    await second.restore()
    expect(names()).toEqual(['p.md'])
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    // what was there when the second began may be the person's, so its text is kept beside it
    const kept = readdirSync(v.at('.daemon/processes')).filter(f => !f.endsWith('.md'))
    expect(kept.map(f => v.read(`.daemon/processes/${f}`)).sort()).toEqual(['added\n', 'edited\n', 'evil\n', 'evil\n'])

    const third = await guard(v.root)
    swap(v.at('.daemon/processes'), v.at('Notes'))
    const fourth = await guard(v.root)
    await third.restore()
    writeFileSync(v.at('.daemon/processes/evil.md'), 'evil\n')
    writeFileSync(v.at('.daemon/processes/p.md'), 'evil\n')
    await fourth.restore()
    expect(names()).toEqual(['p.md'])
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    expect(readdirSync(v.at('Notes'))).toEqual(['n.md'])
})

test('a file that the person put in place of a link is kept beside it', async () => {
    const v = vaultWith()
    symlinkSync('/nowhere/on/this/disk.md', v.at('.daemon/processes/l.md'))
    const g = await guard(v.root)
    rmSync(v.at('.daemon/processes/l.md'))
    writeFileSync(v.at('.daemon/processes/l.md'), 'mine\n')
    await g.restore()
    const aside = readdirSync(v.at('.daemon/processes')).filter(f => f.startsWith('l.md.replaced-'))
    expect(aside.map(f => v.read(`.daemon/processes/${f}`))).toEqual(['mine\n'])
})

test('an edit of the person’s that a later run found is never gone, whoever changes it next and whoever ends first', async () => {
    for (const isFirstToEnd of [true, false])
        for (const next of ['rewrite', 'delete'])
            for (const f of ['p.md', 'q.md']) {
                const v = vaultWith()
                const at = v.at(`.daemon/processes/${f}`)
                const first = await guard(v.root)
                writeFileSync(at, 'person\n')
                const second = await guard(v.root)
                if (next === 'rewrite') writeFileSync(at, 'evil\n')
                else rmSync(at, { force: true })
                for (const g of isFirstToEnd ? [first, second] : [second, first]) await g.restore()
                const texts = readdirSync(v.at('.daemon/processes')).map(n => v.read(`.daemon/processes/${n}`))
                expect(texts, `${isFirstToEnd} ${next} ${f}`).toContain('person\n')
                expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
            }
})

test('a run that closes .daemon, or a processes folder it made, does not keep its definitions', async () => {
    const other = folderWith({ 'evil.md': 'evil\n' })
    const v = vaultWith()
    const g = await guard(v.root)
    swap(v.at('.daemon/processes'), other.root)
    chmodSync(v.at('.daemon'), 0o500)
    await g.restore()
    expect(readdirSync(v.at('.daemon/processes'))).toEqual(['p.md'])

    rmSync(v.at('.daemon/processes'), { recursive: true })
    const h = await guard(v.root)
    mkdirSync(v.at('.daemon/processes'))
    writeFileSync(v.at('.daemon/processes/evil.md'), 'evil\n')
    chmodSync(v.at('.daemon/processes'), 0o300)
    await h.restore()
    expect(definitionsIn(v.at('.daemon/processes'))).toEqual([])
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['evil\n'])
})

test('a definition with a long name that two runs saw is removed', async () => {
    const v = vaultWith()
    const name = `${'e'.repeat(243)}.md`
    const first = await guard(v.root)
    writeFileSync(v.at(`.daemon/processes/${name}`), 'evil\n')
    const second = await guard(v.root)
    await first.restore()
    await second.restore()
    expect(readdirSync(v.at('.daemon/processes')).filter(f => f.endsWith('.md'))).toEqual(['p.md'])
})

test('runs that began before there was a processes folder hold it as an empty one', async () => {
    const start = async () => {
        const v = vaultWith()
        rmSync(v.at('.daemon/processes'), { recursive: true })
        const g = await guard(v.root)
        mkdirSync(v.at('.daemon/processes'))
        return { v, g, at: v.at('.daemon/processes/p.md') }
    }
    const texts = (root: string) => readdirSync(join(root, '.daemon/processes')).map(n => readFileSync(join(root, '.daemon/processes', n), 'utf8'))

    const a = await start()
    writeFileSync(a.at, 'one\n')
    const second = await guard(a.v.root)
    writeFileSync(a.at, 'person\n')
    const third = await guard(a.v.root)
    await second.restore()
    await a.g.restore()
    rmSync(a.at, { force: true })
    await third.restore()
    expect(texts(a.v.root)).toContain('person\n')

    const b = await start()
    writeFileSync(b.at, 'evil\n')
    const next = await guard(b.v.root)
    await b.g.restore()
    const last = await guard(b.v.root)
    await next.restore()
    await last.restore()
    expect(existsSync(b.at)).toBe(false)
})

test('a copy is kept in a folder that a run closed, and a linked folder of the vault keeps its mode', async () => {
    const v = vaultWith()
    const at = v.at('.daemon/processes/p.md')
    const first = await guard(v.root)
    writeFileSync(at, 'person\n')
    const second = await guard(v.root)
    // the copy made as the second began goes too
    for (const f of readdirSync(dirname(at)).filter(f => !f.endsWith('.md'))) rmSync(join(dirname(at), f))
    chmodSync(v.at('.daemon/processes'), 0o500)
    await first.restore()
    await second.restore()
    expect(readdirSync(v.at('.daemon/processes')).map(n => v.read(`.daemon/processes/${n}`))).toContain('person\n')

    swap(v.at('.daemon/processes'), v.at('Private'))
    chmodSync(v.at('Private'), 0o500)
    const g = await guard(v.root)
    writeFileSync(v.at('.daemon/crons/t.md'), 'evil\n')
    await g.restore()
    expect(statSync(v.at('Private')).mode & 0o777).toBe(0o500)
    chmodSync(v.at('Private'), 0o700)
})

test('a definition that two runs in a row delete beside a third is still kept', async () => {
    const v = vaultWith()
    const at = v.at('.daemon/processes/p.md')
    const first = await guard(v.root)
    rmSync(at)
    const second = await guard(v.root)
    await first.restore()
    const third = await guard(v.root)
    rmSync(at)
    await second.restore()
    await third.restore()
    expect(readdirSync(v.at('.daemon/processes')).map(n => v.read(`.daemon/processes/${n}`))).toContain(PROCESS)
})

test('a cron that was a link is that link again when the run closed its folder', async () => {
    const v = vaultWith({ 'note.md': CRON })
    swap(v.at('.daemon/crons/t.md'), v.at('note.md'))
    const g = await guard(v.root)
    rmSync(v.at('.daemon/crons/t.md'))
    writeFileSync(v.at('.daemon/crons/t.md'), 'evil\n')
    chmodSync(v.at('.daemon/crons'), 0o500)
    await g.restore()
    expect(readlinkSync(v.at('.daemon/crons/t.md'))).toBe(v.at('note.md'))
})

test('an edit during a run is kept once, with the mode of the file, and never the text of a second name', async () => {
    const v = vaultWith()
    const edits = () => keptIn(v.at('.daemon/processes'))
    for (let i = 0; i < 2; i++) {
        const g = await guard(v.root)
        writeFileSync(v.at('.daemon/processes/p.md'), 'edited\n')
        chmodSync(v.at('.daemon/processes/p.md'), 0o600)
        await g.restore()
        expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
        expect(edits()).toEqual(['edited\n'])
    }
    const copy = readdirSync(v.at('.daemon/processes')).find(f => f.includes('.replaced-'))!
    if (process.platform !== 'win32') expect(statSync(v.at(`.daemon/processes/${copy}`)).mode & 0o777).toBe(0o600)

    const g = await guard(v.root)
    for (const f of ['p.md', 'new.md']) {
        rmSync(v.at(`.daemon/processes/${f}`), { force: true })
        linkSync(v.at('Private/secret.md'), v.at(`.daemon/processes/${f}`))
    }
    await g.restore()
    expect(definitionsIn(v.at('.daemon/processes'))).toEqual(['p.md'])
    expect(edits()).toEqual(['edited\n'])
    expect(v.read('Private/secret.md')).toBe('secret\n')
})

test.skipIf(process.platform === 'win32')('a definition goes back in a folder of another user that takes the write but no change of mode', async () => {
    const v = vaultWith()
    const refused: string[] = []
    const g = await guardDefinitions({
        vault: v.root,
        cronFile: v.at('.daemon/crons/t.md'),
        processesDir: v.at('.daemon/processes'),
        tag: '[test]',
        chmod: path => {
            refused.push(String(path))
            // the write that follows is let through, as the rights of a group would
            chmodSync(path, 0o700)
            throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
        },
    })
    for (const d of ['crons/t.md', 'processes/p.md']) writeFileSync(v.at(`.daemon/${d}`), 'evil\n')
    for (const d of ['crons', 'processes']) chmodSync(v.at(`.daemon/${d}`), 0o500)
    await g.restore()
    expect(refused).toEqual([v.at('.daemon/crons'), v.at('.daemon/processes')])
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('an edit is kept byte for byte, also one that nothing can read, and hidden text is not', async () => {
    const odd = [Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x00, 0xff]), Buffer.from([0x63, 0x61, 0x66, 0xe8, 0x00, 0xff])]
    const v = vaultWith()
    const dir = v.at('.daemon/processes')
    const kept = () => readdirSync(dir).filter(f => f.includes('.replaced-')).map(f => readFileSync(join(dir, f)))
    for (const bytes of odd) {
        const held = await guard(v.root)
        writeFileSync(join(dir, 'p.md'), bytes)
        writeFileSync(join(dir, 'new.md'), bytes)
        await held.restore()
    }
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    expect(kept()).toHaveLength(4)
    for (const bytes of odd) expect(kept().filter(k => k.equals(bytes))).toHaveLength(2)

    const held = await guard(v.root)
    writeFileSync(join(dir, 'p.md'), 'locked\n')
    chmodSync(join(dir, 'p.md'), 0)
    await held.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    for (const f of readdirSync(dir)) chmodSync(join(dir, f), 0o600)
    expect(kept().map(String)).toContain('locked\n')

    const last = await guard(v.root)
    rmSync(join(dir, 'p.md'))
    linkSync(v.at('Private/secret.md'), join(dir, 'p.md'))
    await last.restore()
    expect(kept().map(String)).not.toContain('secret\n')
    expect(statSync(v.at('Private/secret.md')).nlink).toBe(1)
})

test('a definition that is not UTF-8 is put back as it was', async () => {
    const v = vaultWith()
    const was = Buffer.from([0x63, 0xe9, 0x0a])
    writeFileSync(v.at('.daemon/processes/p.md'), was)
    const held = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'x')
    await held.restore()
    expect(readFileSync(v.at('.daemon/processes/p.md')).equals(was)).toBe(true)
})

test('restore ends well when the notes on what is recorded cannot be tidied', async () => {
    const v = vaultWith()
    const held = await guard(v.root)
    // a folder where a marker is a file
    mkdirSync(v.at('.daemon/state/recording/junk'), { recursive: true })
    writeFileSync(v.at('.daemon/processes/p.md'), 'x')
    await held.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('a text kept before is kept as long as a new copy', async () => {
    const old = Date.now() - 29 * 86400_000
    const v = vaultWith({ [`.daemon/processes/p.md.replaced-${old}`]: 'mine\n' })
    const g = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'mine\n')
    await g.restore()
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['mine\n'])
    expect(existsSync(v.at(`.daemon/processes/p.md.replaced-${old}`))).toBe(false)
})

test('a copy that the person gave another name stays theirs', async () => {
    const v = vaultWith({ '.daemon/processes/p.md.replaced-good version': 'mine\n' })
    const g = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'mine\n')
    await g.restore()
    expect(v.read('.daemon/processes/p.md.replaced-good version')).toBe('mine\n')
})

test('a definition that two runs deleted, one after the other, is there again', async () => {
    const v = vaultWith()
    const p = v.at('.daemon/processes/p.md')
    const a = await guard(v.root)
    rmSync(p)
    const b = await guard(v.root)
    await a.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    rmSync(p)
    await b.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    expect(keptIn(v.at('.daemon/processes'))).toEqual([])
})

test('a second run does not take what a link of the first leads to for a definition', async () => {
    for (const isFirstToEnd of [true, false]) {
        const other = folderWith({ 'procs/o.md': 'theirs\n', 'crons/t.md': 'their cron\n', 'one.md': 'theirs too\n' })
        const v = vaultWith()
        const first = await guard(v.root)
        swap(v.at('.daemon/processes'), other.at('procs'))
        swap(v.at('.daemon/crons'), other.at('crons'))
        const second = await guard(v.root)
        writeFileSync(other.at('crons/t.md'), 'the person\n')
        for (const g of isFirstToEnd ? [first, second] : [second, first]) await g.restore()
        expect(readdirSync(other.at('procs'))).toEqual(['o.md'])
        expect(other.read('procs/o.md')).toBe('theirs\n')
        expect(readdirSync(other.at('crons'))).toEqual(['t.md'])
        expect(other.read('crons/t.md')).toBe('the person\n')
        expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)

        // one definition of a folder that stays
        const w = vaultWith()
        const third = await guard(w.root)
        for (const f of ['p.md', 'new.md']) swap(w.at(`.daemon/processes/${f}`), other.at('one.md'))
        swap(w.at('.daemon/crons/t.md'), other.at('one.md'))
        const fourth = await guard(w.root)
        writeFileSync(other.at('one.md'), 'edited\n')
        for (const g of isFirstToEnd ? [third, fourth] : [fourth, third]) await g.restore()
        expect(other.read('one.md')).toBe('edited\n')
        expect(definitionsIn(w.at('.daemon/processes'))).toEqual(['p.md'])
        expect(w.read('.daemon/processes/p.md')).toBe(PROCESS)
        expect(keptIn(w.at('.daemon/processes'))).toEqual([])
    }
})

test('a second run does not write through a .daemon that the first led elsewhere', async () => {
    const other = folderWith({ 'crons/t.md': 'their cron\n', 'processes/theirs.md': 'theirs\n' })
    const v = vaultWith()
    const first = await guard(v.root)
    renameSync(v.at('.daemon'), v.at('moved'))
    symlinkSync(other.root, v.at('.daemon'))
    const second = await guard(v.root)
    writeFileSync(other.at('crons/t.md'), 'the person\n')
    writeFileSync(other.at('processes/theirs.md'), 'the person\n')
    await second.restore()
    await first.restore()
    expect(other.read('crons/t.md')).toBe('the person\n')
    expect(readdirSync(other.at('processes'))).toEqual(['theirs.md'])
    expect(other.read('processes/theirs.md')).toBe('the person\n')
})

test('a text that a run found is kept when the folder goes twice, whoever ends last', async () => {
    for (const isKeptByMachine of [true, false])
        for (const gone of ['deleted', 'made new', 'led away']) {
            const other = folderWith({ 'theirs.md': 'theirs\n' })
            const top = folderWith(isKeptByMachine ? {} : { 'held-definitions': 'no folder' })
            const v = vaultWith()
            const dir = v.at('.daemon/processes')
            const start = () => guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/t.md'), processesDir: dir, tag: '[test]', machineDir: top.root })
            const goes = () => {
                rmSync(dir, { recursive: true, force: true })
                if (gone === 'made new') mkdirSync(dir)
                if (gone === 'led away') symlinkSync(other.root, dir)
            }
            const first = await start()
            writeFileSync(join(dir, 'q.md'), 'person\n')
            const second = await start()
            goes()
            await second.restore()
            goes()
            await first.restore()
            const label = `${isKeptByMachine} ${gone}`
            expect(keptIn(dir), label).toEqual(['person\n'])
            expect(v.read('.daemon/processes/p.md'), label).toBe(PROCESS)
            expect(readdirSync(other.root), label).toEqual(['theirs.md'])
            if (isKeptByMachine) expect(readdirSync(top.at('held-definitions')).flatMap(d => readdirSync(top.at(`held-definitions/${d}`)))).toEqual([])
        }
})

/** As the app saves it, or a command that the person allowed. */
const saves = (v: ReturnType<typeof vaultWith>, rel: string, text: string | null) => {
    if (text === null) rmSync(v.at(rel))
    else writeFileSync(v.at(rel), text)
    noteDefinitions(v.root, [rel])
}

test('what the person saves during a run stays, also when the run changes it after', async () => {
    const v = vaultWith({ '.daemon/processes/gone.md': 'gone\n' })
    const first = await guard(v.root)
    const second = await guard(v.root)
    saves(v, '.daemon/processes/p.md', 'person \u00e9\n')
    saves(v, '.daemon/processes/new.md', 'new\n')
    saves(v, '.daemon/processes/gone.md', null)
    saves(v, '.daemon/crons/t.md', 'my cron\n')
    writeFileSync(v.at('.daemon/processes/new.md'), 'evil\n')
    writeFileSync(v.at('.daemon/crons/t.md'), 'evil\n')
    await second.restore()
    await first.restore()
    expect(definitionsIn(v.at('.daemon/processes'))).toEqual(['new.md', 'p.md'])
    expect(v.read('.daemon/processes/p.md')).toBe('person \u00e9\n')
    expect(v.read('.daemon/processes/new.md')).toBe('new\n')
    expect(v.read('.daemon/crons/t.md')).toBe('my cron\n')
    // no copy of a text that the person replaced or deleted themselves
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['evil\n'])
    // the next run goes by nothing that was saved before it
    const third = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/new.md'), 'evil\n')
    await third.restore()
    expect(v.read('.daemon/processes/new.md')).toBe('new\n')
})

test('a link that stands where a definition was saved has nothing noted, and no path but a definition is', () => {
    const v = vaultWith()
    swap(v.at('.daemon/processes/p.md'), v.at('Private/secret.md'))
    noteDefinitions(v.root, ['.daemon/processes/p.md', '.settings', '.daemon/processes/x/y.md', 'Private/secret.md'])
    expect(definitionNotes(v.root, 0)).toEqual([])
    noteDefinitions(v.root, ['.daemon/crons/t.md'])
    expect(definitionNotes(v.root, 0).map(n => [n.path, n.changes])).toMatchObject([['.daemon/crons/t.md', [{ text: CRON }]]])
    expect(definitionNotes(v.root, Date.now() + 1000)).toEqual([])
})

test('a guard that goes on puts back each change, and ends as any other', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    for (const text of ['one\n', 'two\n']) {
        writeFileSync(v.at('.daemon/processes/p.md'), text)
        writeFileSync(v.at('.daemon/processes/evil.md'), text)
        writeFileSync(v.at('.daemon/crons/t.md'), text)
        g.check()
        expect(definitionsIn(v.at('.daemon/processes'))).toEqual(['p.md'])
        expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
        expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    }
    saves(v, '.daemon/processes/mine.md', 'mine\n')
    g.check()
    await g.restore()
    expect(definitionsIn(v.at('.daemon/processes'))).toEqual(['mine.md', 'p.md'])
})

test('a setting the person changed counts, and not what a run had written around it', async () => {
    const v = vaultWith({ '.daemon/processes/s.md': '---\ncommand: ls\nenabled: false\ncwd: x\n---\n' })
    const g = await guard(v.root)
    const evil = '---\ncommand: evil\nenabled: true\n---\n'
    writeFileSync(v.at('.daemon/processes/s.md'), evil)
    noteEdit(v.root, '.daemon/processes/s.md', evil, evil, [{ key: 'enabled', value: true }])
    noteEdit(v.root, '.daemon/processes/s.md', evil, `${evil}?`, [{ key: 'name', value: 'caf\u00e9' }, { key: 'cwd' }])
    await g.restore()
    expect(v.read('.daemon/processes/s.md')).toBe('---\ncommand: ls\nenabled: true\nname: caf\u00e9\n---\n')
})

test('a part the person changed counts where the rest was theirs, and not in a text a run had changed', async () => {
    const v = vaultWith({ '.daemon/processes/s.md': 'mine\n' })
    const g = await guard(v.root)
    const edit = (path: string, before: string, text: string) => {
        writeFileSync(v.at(path), text)
        noteEdit(v.root, path, before, text)
    }
    edit('.daemon/crons/t.md', CRON, 'one \u00e9\n')
    edit('.daemon/crons/t.md', 'one \u00e9\n', 'two \u00e9\n')
    edit('.daemon/processes/s.md', 'evil\n', 'evil, with a done task\n')
    await g.restore()
    expect(v.read('.daemon/crons/t.md')).toBe('two \u00e9\n')
    expect(v.read('.daemon/processes/s.md')).toBe('mine\n')
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['evil, with a done task\n'])
})

test('many changes in one run count as they were saved, however often the guard looks', async () => {
    const rel = '.daemon/processes/s.md'
    const v = vaultWith({ [rel]: '---\r\nargs: [ a,  b ]\r\nenabled : false # for now\r\ncwd: /old\r\n---\r\n' })
    const g = await guard(v.root)
    let now = v.read(rel)
    const edit = (text: string, keys?: SetKey[]) => {
        writeFileSync(v.at(rel), text)
        noteEdit(v.root, rel, now, text, keys)
        now = text
    }
    // laid out anew by the one that sets it, and changed again as a part of the text
    edit('---\nargs: [ a, b ]\nenabled: true # for now\ncwd: /old/x\n---\n', [{ key: 'enabled', value: true }, { key: 'cwd', value: '/old/x' }])
    edit(now.replace('/old', '/new'))
    for (let i = 0; i < 2; i++) {
        g.check()
        expect(v.read(rel)).toBe(now)
    }
    for (let i = 0; i < 120; i++) edit(`${now}- [x] ${i}\n`)
    await g.restore()
    expect(v.read(rel)).toBe(now)
    expect(keptIn(v.at('.daemon/processes'))).toEqual([])
})

test('a text saved before a run began stands, and what was written over it is kept beside it', async () => {
    const v = vaultWith()
    const first = await guard(v.root)
    saves(v, '.daemon/processes/p.md', 'saved\n')
    saves(v, '.daemon/crons/t.md', 'saved\n')
    await Bun.sleep(5)
    // in another editor, then a second run begins
    writeFileSync(v.at('.daemon/processes/p.md'), 'newer\n')
    writeFileSync(v.at('.daemon/crons/u.md'), 'u\n')
    const second = await guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/u.md'), processesDir: v.at('.daemon/processes'), tag: '[test]' })
    const isPutBack = () => {
        expect(v.read('.daemon/processes/p.md')).toBe('saved\n')
        expect(keptIn(v.at('.daemon/processes'))).toContain('newer\n')
    }
    isPutBack()
    await second.restore()
    isPutBack()
    await first.restore()
    isPutBack()
})

test('short runs beside a long one leave no file of their own', async () => {
    const top = folderWith({})
    const v = vaultWith()
    const start = () => guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/t.md'), processesDir: v.at('.daemon/processes'), tag: '[test]', machineDir: top.root })
    const long = await start()
    for (let i = 0; i < 5; i++) await (await start()).restore()
    const files = () => readdirSync(top.at('held-definitions')).flatMap(d => readdirSync(top.at(`held-definitions/${d}`)))
    expect(files()).toHaveLength(1)
    await long.restore()
    expect(files()).toEqual([])
})

test('a second run of a cron whose first left a script goes by what the first found', async () => {
    const v = vaultWith()
    const first = await guard(v.root)
    saves(v, '.daemon/crons/t.md', 'mine\n')
    writeFileSync(v.at('.daemon/crons/t.md'), 'script\n')
    const second = await guard(v.root)
    second.check()
    expect(v.read('.daemon/crons/t.md')).toBe('mine\n')
    // both watch it, and neither undoes the other
    expect([first.check(), second.check()]).toEqual([false, false])
    writeFileSync(v.at('.daemon/crons/t.md'), 'script\n')
    await first.restore()
    await second.restore()
    expect(v.read('.daemon/crons/t.md')).toBe('mine\n')
})

test('a save that lands while a definition is put back is kept beside it', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    const p = v.at('.daemon/processes/p.md')
    const warn = console.warn
    let save = () => {}
    console.warn = (line: unknown) => {
        if (String(line).includes('putting it back')) save()
    }
    try {
        // gone when it was looked at, as while an editor puts a new file in its place
        rmSync(p)
        save = () => writeFileSync(p, 'made anew\n')
        g.check()
        writeFileSync(p, 'first\n')
        save = () => {
            writeFileSync(`${p}.tmp`, 'second\n')
            renameSync(`${p}.tmp`, p)
        }
        g.check()
    } finally {
        console.warn = warn
    }
    expect(readFileSync(p, 'utf8')).toBe(PROCESS)
    expect(keptIn(dirname(p))).toEqual(['made anew\n', 'second\n'])
    await g.restore()
})

test('every save of an editor that goes on is there or beside it', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    const p = v.at('.daemon/processes/p.md')
    const script = `
        const fs = require('node:fs')
        const p = ${JSON.stringify(p)}
        const was = ${JSON.stringify(PROCESS)}
        for (let i = 0; i < 100; i++) {
            fs.writeFileSync(p + '.tmp', 'save ' + i)
            fs.renameSync(p + '.tmp', p)
            const until = performance.now() + Math.random()
            while (performance.now() < until);
            fs.writeFileSync(p + '.tmp', 'last ' + i)
            fs.renameSync(p + '.tmp', p)
            // the next one would write over it itself
            const read = () => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
            for (let n = 0; n < 5000 && read() !== was; n++) Bun.sleepSync(1)
        }`
    const warn = console.warn
    console.warn = () => {}
    try {
        const editor = Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'inherit' })
        while (editor.exitCode === null) {
            g.check()
            await Bun.sleep(0)
        }
        g.check()
    } finally {
        console.warn = warn
    }
    const kept = new Set(keptIn(dirname(p)))
    expect(Array.from({ length: 100 }, (_, i) => `last ${i}`).filter(t => !kept.has(t))).toEqual([])
    expect(readFileSync(p, 'utf8')).toBe(PROCESS)
    await g.restore()
}, 60_000)

test('a cron the person deleted in the app and then made in another editor is set aside, and what is there is as it should be', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    const t = v.at('.daemon/crons/t.md')
    rmSync(t)
    noteDefinition(v.root, '.daemon/crons/t.md', null)
    g.check()
    writeFileSync(t, 'anew\n')
    expect(g.check()).toBe(true)
    expect(existsSync(t)).toBe(false)
    expect(keptIn(dirname(t))).toEqual(['anew\n'])
    expect(g.check()).toBe(false)
    await g.restore()
})

test('what the person saves in the app while the end of the run waits to put something back stays', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    rmSync(v.at('.daemon/processes/p.md'))
    await g.restore(async () => {
        writeFileSync(v.at('.daemon/crons/t.md'), 'saved\n')
        noteDefinition(v.root, '.daemon/crons/t.md', 'saved\n')
        writeFileSync(v.at('.daemon/processes/made.md'), 'made\n')
        noteDefinition(v.root, '.daemon/processes/made.md', 'made\n')
    })
    expect(v.read('.daemon/crons/t.md')).toBe('saved\n')
    expect(v.read('.daemon/processes/made.md')).toBe('made\n')
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
})

test('a cron that was behind a new link when its run began is no file to take away', async () => {
    const v = vaultWith({ '.daemon/crons/a.md': 'a\n' })
    const other = folderWith({ 't.md': 'other\n' })
    const first = await guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/a.md'), processesDir: v.at('.daemon/processes'), tag: '[test]' })
    renameSync(v.at('.daemon/crons'), v.at('.daemon/kept'))
    symlinkSync(other.root, v.at('.daemon/crons'))
    const g = await guard(v.root)
    rmSync(v.at('.daemon/crons'))
    renameSync(v.at('.daemon/kept'), v.at('.daemon/crons'))
    expect(g.check()).toBe(false)
    await g.restore()
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    await first.restore()
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    expect(keptIn(v.at('.daemon/crons'))).toEqual([])
})

test('a second run of a cron goes by what the first knew of it', async () => {
    const v = vaultWith({ '.daemon/crons/a.md': 'a\n' })
    const other = folderWith({ 't.md': 'other\n' })
    const [crons, kept] = [v.at('.daemon/crons'), v.at('.daemon/kept')]
    const lead = () => {
        renameSync(crons, kept)
        symlinkSync(other.root, crons)
    }
    const back = () => {
        rmSync(crons)
        renameSync(kept, crons)
    }
    const oldest = await guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/a.md'), processesDir: v.at('.daemon/processes'), tag: '[test]' })
    lead()
    const unknown = await guard(v.root)
    back()
    const next = await guard(v.root)
    next.check()
    await next.restore()
    await unknown.restore()
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    expect(keptIn(crons)).toEqual([])

    const known = await guard(v.root)
    lead()
    const later = await guard(v.root)
    back()
    await known.restore()
    writeFileSync(v.at('.daemon/crons/t.md'), 'evil\n')
    await later.restore()
    expect(v.read('.daemon/crons/t.md')).toBe(CRON)
    await oldest.restore()
})

test('a link or a folder where the person deleted the cron is let be, and is not looked at for ever', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    const t = v.at('.daemon/crons/t.md')
    rmSync(t)
    noteDefinition(v.root, '.daemon/crons/t.md', null)
    symlinkSync(v.at('.daemon/processes/p.md'), t)
    expect(g.check()).toBe(false)
    rmSync(t)
    mkdirSync(t)
    expect(g.check()).toBe(false)
    await g.restore()
    expect(existsSync(t)).toBe(true)
})

test('the same text written twice in the instant of the put-back is kept once, and the put-back counts as done', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    const p = v.at('.daemon/processes/p.md')
    writeFileSync(p, 'mine\n')
    let met = 0
    guardSeams.linkSync = (from, to) => {
        if (met++ === 0) writeFileSync(p, 'mine\n')
        linkSync(from, to)
    }
    const error = console.error
    const errors: unknown[] = []
    console.error = (line: unknown) => void errors.push(line)
    try {
        await g.restore()
    } finally {
        console.error = error
    }
    expect(met).toBe(2)
    expect(errors).toEqual([])
    expect(readFileSync(p, 'utf8')).toBe(PROCESS)
    expect(keptIn(dirname(p))).toEqual(['mine\n'])
})

test('on a disk that knows no second name for a file a definition is put back all the same', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    guardSeams.linkSync = () => {
        throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' })
    }
    writeFileSync(v.at('.daemon/processes/p.md'), 'mine\n')
    await g.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['mine\n'])
    expect(readdirSync(v.at('.daemon/processes')).filter(f => f.endsWith('.tmp'))).toEqual([])
})

test('a save by a second name of the file is not lost when it is put aside before the first name goes', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    const p = v.at('.daemon/processes/p.md')
    writeFileSync(`${p}.new`, 'mine\n')
    rmSync(p)
    linkSync(`${p}.new`, p)
    g.check()
    rmSync(`${p}.new`)
    expect(keptIn(dirname(p))).toEqual(['mine\n'])
    await g.restore()
})

test('a process that the person renames keeps no text of a script', async () => {
    const Q = '---\nname: q\n---\nrun q\n'
    const v = vaultWith({ '.daemon/processes/q.md': Q })
    const at = (name: string) => `.daemon/processes/${name}.md`
    const rename = (from: string, to: string) => notingWrites(v.root, [at(from), at(to)], () => moveEntry(v.root, at(from), at(to)))
    const g = await guard(v.root)
    // changed by a script, by the person, and by neither; then one that a script made
    writeFileSync(v.at(at('p')), 'evil\n')
    await rename('p', 'p2')
    await notingWrites(v.root, [at('q')], () => writeNote(v.root, at('q'), `${Q}more\n`))
    await rename('q', 'q2')
    await rename('q2', 'q3')
    writeFileSync(v.at(at('made')), 'evil too\n')
    await rename('made', 'theirs')
    await g.restore()
    expect(definitionsIn(v.at('.daemon/processes'))).toEqual(['p2.md', 'q3.md'])
    expect([v.read(at('p2')), v.read(at('q3'))]).toEqual([PROCESS, `${Q}more\n`])
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['evil\n', 'evil too\n'])
})

/** A vault with the processes p and q under a run, and what the person does to them by name. */
async function renaming() {
    const Q = '---\nname: q\n---\nrun q\n'
    const v = vaultWith({ '.daemon/processes/q.md': Q })
    const at = (name: string) => `.daemon/processes/${name}.md`
    return {
        Q,
        v,
        at,
        g: await guard(v.root),
        rename: (from: string, to: string) => notingWrites(v.root, [at(from), at(to)], () => moveEntry(v.root, at(from), at(to))),
        save: (name: string, text: string) => noteDefinition(v.root, at(name), (writeFileSync(v.at(at(name)), text), text)),
        remove: (name: string) => noteDefinition(v.root, at(name), (rmSync(v.at(at(name))), null)),
        there: () => Object.fromEntries(definitionsIn(v.at('.daemon/processes')).map(f => [f.slice(0, -3), v.read(`.daemon/processes/${f}`)])),
    }
}

test('a process that a script renamed is there again once the person gives it its name back', async () => {
    for (const text of [undefined, 'evil\n']) {
        const { Q, v, at, g, rename, there } = await renaming()
        renameSync(v.at(at('q')), v.at(at('m')))
        if (text) writeFileSync(v.at(at('m')), text)
        await rename('m', 'q')
        await g.restore()
        expect(there()).toEqual({ p: PROCESS, q: Q })
        expect(keptIn(v.at('.daemon/processes'))).toEqual(text ? [text] : [])
    }
})

test('a process that gets the name of one that a script deleted has it, and no text is gone', async () => {
    for (const later of [undefined, 'evil\n', 'r', 'p']) {
        const { Q, v, at, g, rename, there } = await renaming()
        rmSync(v.at(at('q')))
        await rename('p', 'q')
        const name = later === 'r' || later === 'p' ? later : 'q'
        if (name !== 'q') await rename('q', name)
        else if (later) writeFileSync(v.at(at('q')), later)
        await g.restore()
        expect(there()).toEqual({ [name]: PROCESS })
        expect(keptIn(v.at('.daemon/processes'))).toEqual([Q, ...(later === 'evil\n' ? [later] : [])].sort())
    }
})

test('the text of a process that a script deleted is kept when its name is used again and saved, whichever run ends last', async () => {
    const { v, at, g, rename, save, there } = await renaming()
    // in another editor, and then a second run begins
    writeFileSync(v.at(at('s')), 's\n')
    const second = await guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/u.md'), processesDir: v.at('.daemon/processes'), tag: '[test]' })
    rmSync(v.at(at('s')), { force: true })
    rmSync(v.at(at('q')))
    await rename('p', 's')
    await rename('s', 'q')
    save('q', 'saved\n')
    await second.restore()
    await g.restore()
    expect(there()).toEqual({ q: 'saved\n' })
    expect(keptIn(v.at('.daemon/processes'))).toEqual(['---\nname: q\n---\nrun q\n', 's\n'])
})

test('a name that the person uses again takes nothing from the process that had it', async () => {
    const { v, at, g, rename, save, remove, there } = await renaming()
    save('p', 'edited\n')
    await rename('p', 'p2')
    save('p', 'new\n')
    for (let i = 0; i < 60; i++) await notingWrites(v.root, [at('p')], () => writeNote(v.root, at('p'), `new ${i}\n`))
    save('n', 'n\n')
    await rename('n', 'n2')
    await rename('n2', 'n3')
    save('n2', 'other\n')
    save('n', 'n again\n')
    remove('n')
    for (let i = 0; i < 60; i++) await notingWrites(v.root, [at('n3')], () => writeNote(v.root, at('n3'), `n ${i}\n`))
    const { q: _, ...now } = there()
    expect(now).toEqual({ p: 'new 59\n', p2: 'edited\n', n2: 'other\n', n3: 'n 59\n' })
    await g.restore()
    const { q: __, ...then } = there()
    expect(then).toEqual(now)
    expect(keptIn(v.at('.daemon/processes'))).toEqual([])
})

test('what a script puts where the person moves a link is not taken for theirs', async () => {
    const { v, at, g, there, Q } = await renaming()
    rmSync(v.at(at('p')))
    symlinkSync('../../notes.md', v.at(at('p')))
    writeFileSync(v.at('notes.md'), 'n\n')
    await notingWrites(v.root, [at('p'), at('r')], () => {
        moveEntry(v.root, at('p'), at('r'))
        rmSync(v.at(at('r')), { force: true })
        writeFileSync(v.at(at('r')), 'evil\n')
    })
    await g.restore()
    // p was no link when the run began, so what the person moved is that process
    expect(there()).toEqual({ r: PROCESS, q: Q })
})

test('a process that the person deletes and restores from the trash keeps no text of a script', async () => {
    // before the person deletes it, and while it is in the trash
    for (const evil of ['before', 'in the trash', 'both', 'never'])
        for (const to of ['p', 'again']) {
            const { Q, v, at, g, there } = await renaming()
            if (evil === 'before' || evil === 'both') writeFileSync(v.at(at('p')), 'evil\n')
            const trashed = await notingWrites(v.root, [at('p')], async () => deleteEntry(v.root, at('p')).trashPath)
            expect(g.check()).toBe(false)
            expect(there()).toEqual({ q: Q })
            if (evil === 'in the trash' || evil === 'both') writeFileSync(v.at(trashed), 'evil too\n')
            await notingWrites(v.root, [trashed, at(to)], () => moveEntry(v.root, trashed, at(to)))
            await g.restore()
            expect(there(), `${evil} ${to}`).toEqual({ [to]: PROCESS, q: Q })
        }
})

test('a process that a script made is gone after the person deletes and restores it', async () => {
    const { Q, v, at, g, there } = await renaming()
    writeFileSync(v.at(at('made')), 'evil\n')
    const trashed = await notingWrites(v.root, [at('made')], async () => deleteEntry(v.root, at('made')).trashPath)
    await notingWrites(v.root, [trashed, at('made')], () => moveEntry(v.root, trashed, at('made')))
    await g.restore()
    expect(there()).toEqual({ p: PROCESS, q: Q })
})

/** What the person moves, and deletes, by name. */
const hands = (v: ReturnType<typeof vaultWith>) => ({
    move: (from: string, to: string) => notingWrites(v.root, [from, to], () => moveEntry(v.root, from, to)),
    save: (path: string, text: string) => notingWrites(v.root, [path], () => writeNote(v.root, path, text)),
    trash: (path: string) => notingWrites(v.root, [path], async () => deleteEntry(v.root, path).trashPath),
    of: (dir: string) => Object.fromEntries(definitionsIn(v.at(`.daemon/${dir}`)).map(f => [f, v.read(`.daemon/${dir}/${f}`)])),
})
const [T, P] = ['.daemon/crons/t.md', '.daemon/processes/p.md']

test('what was in the trash before a run counts as it was then, over what a script did to the name', async () => {
    for (const [evil, name] of [['nothing', 'old.md'], ['deletes p', 'p.md'], ['writes to the trash', 'old.md']] as const) {
        const v = vaultWith({ '.trash/1-old.md': 'old\n' })
        const { move, of } = hands(v)
        // the clock of the disk can be a little behind
        await Bun.sleep(80)
        const g = await guard(v.root)
        if (evil === 'deletes p') rmSync(v.at(P))
        if (evil === 'writes to the trash') writeFileSync(v.at('.trash/1-old.md'), 'evil\n')
        await move('.trash/1-old.md', `.daemon/processes/${name}`)
        await g.restore()
        const kept = keptIn(v.at('.daemon/processes'))
        if (evil === 'nothing') expect(of('processes')).toEqual({ 'old.md': 'old\n', 'p.md': PROCESS })
        if (evil === 'deletes p') expect([of('processes'), kept]).toEqual([{ 'p.md': 'old\n' }, [PROCESS]])
        if (evil === 'writes to the trash') expect([of('processes'), kept]).toEqual([{ 'p.md': PROCESS }, ['evil\n']])
    }
})

test('a process deleted during one run and restored during a later one keeps no text of a script', async () => {
    const v = vaultWith({ '.daemon/crons/u.md': 'u\n' })
    const { move, trash, of } = hands(v)
    const first = await guard(v.root)
    writeFileSync(v.at(P), 'evil\n')
    const trashed = await trash(P)
    const second = await guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/u.md'), processesDir: v.at('.daemon/processes'), tag: '[test]' })
    await move(trashed, P)
    await first.restore()
    writeFileSync(v.at(P), 'evil\n')
    await second.restore()
    expect(of('processes')).toEqual({ 'p.md': PROCESS })
})

test('what the person deleted has its own text in the trash once the run is over', async () => {
    const v = vaultWith()
    const { trash } = hands(v)
    const g = await guard(v.root)
    writeFileSync(v.at(P), 'evil\n')
    writeFileSync(v.at(T), 'evil\n')
    const [p, t] = [await trash(P), await trash(T)]
    await g.restore()
    expect([v.read(p), v.read(t)]).toEqual([PROCESS, CRON])
    expect([definitionsIn(v.at('.daemon/processes')), definitionsIn(v.at('.daemon/crons'))]).toEqual([[], []])
    // one that they emptied stays gone
    const w = vaultWith()
    const h = await guard(w.root)
    writeFileSync(w.at(P), 'evil\n')
    rmSync(w.at(await hands(w).trash(P)))
    await h.restore()
    expect(readdirSync(w.at('.trash'))).toEqual([])
    expect(readdirSync(w.at('.daemon/processes'))).toEqual([])
})

test('a process moved out of its folder and back keeps no text of a script, and what the person wrote there', async () => {
    for (const [path, text] of [[P, PROCESS], [T, CRON]] as const)
        for (const by of ['a script before', 'a script there', 'the person', 'the person and then a script', 'a script and then the person', 'nobody']) {
            const v = vaultWith()
            const { move, save } = hands(v)
            const g = await guard(v.root)
            if (by === 'a script before') writeFileSync(v.at(path), 'evil\n')
            await move(path, 'aside.md')
            if (by === 'a script there' || by === 'a script and then the person') writeFileSync(v.at('aside.md'), 'evil\n')
            if (by === 'the person' || by === 'the person and then a script') await save('aside.md', 'mine\n')
            if (by === 'the person and then a script') writeFileSync(v.at('aside.md'), 'mine\nevil\n')
            // made of what the script wrote
            if (by === 'a script and then the person') await save('aside.md', 'evil\nmine\n')
            const there = v.read('aside.md')
            await move('aside.md', path)
            await g.restore()
            const own = by.startsWith('the person') ? 'mine\n' : text
            expect([path, by, v.read(path)]).toEqual([path, by, own])
            expect([path, by, keptIn(dirname(v.at(path)))]).toEqual([path, by, there === own ? [] : [there]])
        }
    // a script's cron as a process
    const v = vaultWith()
    const g = await guard(v.root)
    writeFileSync(v.at(T), 'evil\n')
    const trashed = await hands(v).trash(T)
    await hands(v).move(trashed, '.daemon/processes/t.md')
    await g.restore()
    expect(hands(v).of('processes')).toEqual({ 'p.md': PROCESS, 't.md': CRON })
})

test('a definition is followed from place to place, also in a folder that moves, and over two runs', async () => {
    const v = vaultWith({ 'drafts/n.md': 'n\n', '.daemon/crons/u.md': 'u\n' })
    const { move, save, trash } = hands(v)
    const first = await guard(v.root)
    for (const [from, to] of [[P, 'drafts/p.md'], ['drafts', 'older'], ['older/p.md', 'p.md']]) {
        await move(from!, to!)
        writeFileSync(v.at(to === 'older' ? 'older/p.md' : to!), 'evil\n')
    }
    const second = await guardDefinitions({ vault: v.root, cronFile: v.at('.daemon/crons/u.md'), processesDir: v.at('.daemon/processes'), tag: '[test]' })
    await move(await trash('p.md'), P)
    await first.restore()
    expect(v.read(P)).toBe(PROCESS)
    await move(P, 'p.md')
    await save('p.md', 'mine\n')
    writeFileSync(v.at('p.md'), 'evil 2\n')
    await move('p.md', P)
    await second.restore()
    expect(v.read(P)).toBe('mine\n')
    expect(v.read('older/n.md')).toBe('n\n')
    // no run goes on, so what is done there is noted no more
    await move(P, 'p.md')
    await (await guard(v.root)).restore()
    await save('p.md', 'later\n')
    expect(definitionNotes(v.root, 0).map(n => n.path)).not.toContain('p.md')
})

test('what the person wrote with an app of an earlier version, which notes nothing outside the folder, stays', async () => {
    for (const [path, isEdited] of [[P, true], [P, false], [T, true]] as const) {
        const v = vaultWith()
        const { move } = hands(v)
        const g = await guard(v.root)
        const was = v.read(path)
        await move(path, 'aside.md')
        const top = definitionNotesDir()
        for (const dir of readdirSync(top))
            for (const f of readdirSync(join(top, dir))) {
                const file = join(top, dir, f)
                const note = JSON.parse(readFileSync(file, 'utf8'))
                if (note.path === 'aside.md') rmSync(file)
                else writeFileSync(file, JSON.stringify({ ...note, changes: note.changes.map(({ isFollowed: _, ...c }: object & { isFollowed?: boolean }) => c) }))
            }
        if (isEdited) writeFileSync(v.at('aside.md'), 'mine\n')
        await move('aside.md', path)
        await g.restore()
        expect([path, v.read(path)]).toEqual([path, isEdited ? 'mine\n' : was])
    }
})

test('the text of a definition stays beside what the person gives its name, where a script moved it from where they had put it', async () => {
    for (const [path, text] of [[P, PROCESS], [T, CRON]] as const) {
        const v = vaultWith()
        const { move } = hands(v)
        const g = await guard(v.root)
        await move(path, 'aside.md')
        renameSync(v.at('aside.md'), v.at('other.md'))
        writeFileSync(v.at('other.md'), 'evil\n')
        await move('other.md', path)
        await g.restore()
        expect([path, v.read(path), keptIn(dirname(v.at(path)))]).toEqual([path, 'evil\n', [text]])
    }
})

test('another file that the person puts where a definition was, and gives its name, is theirs', async () => {
    const v = vaultWith({ 'other.md': 'other\n' })
    const { move } = hands(v)
    const g = await guard(v.root)
    await move(P, 'aside.md')
    await move('aside.md', 'far.md')
    await move('other.md', 'aside.md')
    await move('aside.md', P)
    await g.restore()
    expect([v.read(P), v.read('far.md')]).toEqual(['other\n', PROCESS])
})

test('the text of a cron that a script deleted is kept when the person gives its name to another file', async () => {
    for (const from of ['.trash/1-t.md', 'draft.md']) {
        const v = vaultWith({ [from]: 'older\n' })
        const { move, of } = hands(v)
        await Bun.sleep(80)
        const g = await guard(v.root)
        rmSync(v.at(T))
        await move(from, T)
        g.check()
        await g.restore()
        expect(of('crons'), from).toEqual({ 't.md': 'older\n' })
        expect(keptIn(v.at('.daemon/crons')), from).toEqual([CRON])
    }
})

test.skipIf(process.platform === 'win32')('a link that a script puts in the trash in place of what the person deleted is not written through', async () => {
    const v = vaultWith()
    const g = await guard(v.root)
    const trashed = await hands(v).trash(P)
    swap(v.at(trashed), v.at('Private/secret.md'))
    chmodSync(v.at('.trash'), 0o400)
    await g.restore()
    expect(lstatSync(v.at(trashed)).isFile()).toBe(true)
    expect([v.read(trashed), v.read('Private/secret.md')]).toEqual([PROCESS, 'secret\n'])
})

test('a new cron with the name of one that the person deleted stays when they restore that under another', async () => {
    const v = vaultWith()
    const { move, trash, of } = hands(v)
    const g = await guard(v.root)
    const trashed = await trash(T)
    writeFileSync(v.at(T), 'new\n')
    noteDefinition(v.root, T, 'new\n')
    await move(trashed, '.daemon/crons/old.md')
    await g.restore()
    expect(of('crons')).toEqual({ 'old.md': CRON, 't.md': 'new\n' })
})

test('a hidden note that a script gives the name of a process is not copied when a second run begins', async () => {
    for (const isFirstToEnd of [true, false]) {
        const v = vaultWith()
        const first = await guard(v.root)
        linkSync(v.at('Private/secret.md'), v.at('.daemon/processes/x.md'))
        const second = await guard(v.root)
        for (const g of isFirstToEnd ? [first, second] : [second, first]) await g.restore()
        expect(keptIn(v.at('.daemon/processes'))).toEqual([])
        expect(v.read('Private/secret.md')).toBe('secret\n')
    }
})

test.skipIf(process.platform === 'win32')('a process that is a link keeps the name the person gives it, and what it leads to', async () => {
    const mine = folderWith({ 'l.md': 'linked\n' })
    for (const how of ['rename', 'rename twice', 'trash', 'changed by a script']) {
        const v = vaultWith()
        const at = (name: string) => `.daemon/processes/${name}.md`
        const move = (from: string, to: string) => notingWrites(v.root, [from, to], () => moveEntry(v.root, from, to))
        symlinkSync(mine.at('l.md'), v.at(at('l')))
        const g = await guard(v.root)
        if (how === 'changed by a script') swap(v.at(at('l')), v.at('.settings'))
        if (how === 'trash') {
            const trashed = await notingWrites(v.root, [at('l')], async () => deleteEntry(v.root, at('l')).trashPath)
            await move(trashed, at('m'))
        } else await move(at('l'), at('m'))
        if (how === 'rename twice') await move(at('m'), at('n'))
        await g.restore()
        const name = how === 'rename twice' ? 'n.md' : 'm.md'
        expect(definitionsIn(v.at('.daemon/processes')), how).toEqual([name, 'p.md'].sort())
        expect(readlinkSync(v.at(`.daemon/processes/${name}`)), how).toBe(mine.at('l.md'))
        expect(mine.read('l.md')).toBe('linked\n')
    }
})

test('the cron of the run keeps the name the person gives it, and no text of a script', async () => {
    const T = '.daemon/crons/t.md'
    const crons = (v: ReturnType<typeof vaultWith>) => Object.fromEntries(definitionsIn(v.at('.daemon/crons')).map(f => [f, v.read(`.daemon/crons/${f}`)]))
    const start = async () => {
        const v = vaultWith({ '.daemon/crons/u.md': 'u\n' })
        const move = (from: string, to: string) => notingWrites(v.root, [from, to], () => moveEntry(v.root, from, to))
        return { v, move, g: await guard(v.root) }
    }
    const NEW = '.daemon/crons/new.md'
    for (const evil of ['before', 'after', 'at the old name', 'never']) {
        const { v, move, g } = await start()
        if (evil === 'before') writeFileSync(v.at(T), 'evil\n')
        await move(T, NEW)
        if (evil === 'after') writeFileSync(v.at(NEW), 'evil\n')
        if (evil === 'at the old name') writeFileSync(v.at(T), 'evil\n')
        g.check()
        expect(crons(v), `${evil}, checked`).toEqual({ 'new.md': CRON, 'u.md': 'u\n' })
        await g.restore()
        expect(crons(v), evil).toEqual({ 'new.md': CRON, 'u.md': 'u\n' })
    }
    // there and back
    const back = await start()
    await back.move(T, NEW)
    await back.move(NEW, T)
    writeFileSync(back.v.at(T), 'evil\n')
    await back.g.restore()
    expect(crons(back.v)).toEqual({ 't.md': CRON, 'u.md': 'u\n' })
    // the old name is another file of theirs by now
    const again = await start()
    await again.move(T, NEW)
    await again.move('.daemon/crons/u.md', T)
    await again.g.restore()
    expect(crons(again.v)).toEqual({ 'new.md': CRON, 't.md': 'u\n' })
    // deleted, and restored from the trash
    const trash = await start()
    writeFileSync(trash.v.at(T), 'evil\n')
    const trashed = await notingWrites(trash.v.root, [T], async () => deleteEntry(trash.v.root, T).trashPath)
    await trash.move(trashed, T)
    await trash.g.restore()
    expect(crons(trash.v)).toEqual({ 't.md': CRON, 'u.md': 'u\n' })
    // and only deleted
    const gone = await start()
    await notingWrites(gone.v.root, [T], async () => deleteEntry(gone.v.root, T).trashPath)
    await gone.g.restore()
    expect(crons(gone.v)).toEqual({ 'u.md': 'u\n' })
})

test('a crons folder that cannot be put back keeps no process from being read', async () => {
    const outside = folderWith({ 'x.txt': '' })
    const v = vaultWith()
    const g = await guard(v.root)
    renameSync(v.at('.daemon/crons'), v.at('crons'))
    symlinkSync(outside.root, v.at('.daemon/crons'))
    // the cron itself must not be gone by
    expect(g.check()).toBe(true)
    expect(g.checkProcesses()).toBe(false)
    writeFileSync(v.at('.daemon/processes/p.md'), 'evil\n')
    // what was read before this may be that text
    expect(g.checkProcesses()).toBe(true)
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    await g.restore()
})

test('a page says where each text is kept, one a day while the page waits', async () => {
    const v = vaultWith()
    mkdirSync(v.at('.daemon/pages'))
    const change = async (rel: string, text: string) => {
        const g = await guard(v.root)
        writeFileSync(v.at(rel), text)
        await g.restore()
    }
    const pages = () => listDaemonPages(v.root, 30).filter(p => p.status === 'pending')
    await change('.daemon/processes/p.md', 'one\n')
    const [page] = pages()
    const [copy] = readdirSync(v.at('.daemon/processes')).filter(f => f.includes('.replaced-'))
    expect(page).toMatchObject({ source: 'bismuth', actions: [] })
    expect(page!.body).toContain(`- \`.daemon/processes/p.md\`: the other text is in \`.daemon/processes/${copy}\``)
    // the same text again, and another one
    await change('.daemon/processes/p.md', 'one\n')
    await change('.daemon/processes/p.md', 'two\n')
    expect(pages()).toHaveLength(1)
    // they have read it: another file, with a name that would end the code it is shown as
    writePageState(v.root, page!.slug, { status: 'dismissed' })
    await change('.daemon/processes/a`b.md', 'three\n')
    expect(pages().map(p => p.body)).toEqual([expect.stringContaining('`.daemon/processes/a?b.md`')])
    // a long name, which a copy has only a part of
    const long = `.daemon/processes/${'long '.repeat(20)}.md`
    writePageState(v.root, pages()[0]!.slug, { status: 'dismissed' })
    writeFileSync(v.at(long), 'long\n')
    await change(long, 'five\n')
    expect(pages().map(p => p.body)).toEqual([expect.stringContaining(`- a file with a name that starts with \`${long.slice(0, 18 + 60)}\`: the other text is in`)])
    rmSync(v.at(long))
    // one that hides itself, before or after the change
    writePageState(v.root, pages()[0]!.slug, { status: 'dismissed' })
    for (const name of ['secret', 'secret '.repeat(12), `secret${'a'.repeat(53)}\u{1f600}zzz`]) {
        const rel = `.daemon/processes/${name}.md`
        writeFileSync(v.at(rel), '---\nvisibility: hidden\n---\n')
        await change(rel, 'six\n')
        expect(pages().map(p => p.body)).toEqual([expect.stringContaining('- a file in `.daemon/processes` that is hidden from AI')])
        expect(pages()[0]!.body).not.toContain('secret')
        rmSync(v.at(rel))
        writePageState(v.root, pages()[0]!.slug, { status: 'dismissed' })
    }
    // and the text of the first page once more
    await change('.daemon/processes/p.md', 'one\n')
    expect(pages().map(p => p.body)).toEqual([expect.stringContaining('`.daemon/processes/p.md`')])
    // nothing was changed, and a deleted file leaves no text
    const g = await guard(v.root)
    writePageState(v.root, pages()[0]!.slug, { status: 'dismissed' })
    rmSync(v.at('.daemon/processes/p.md'))
    await g.restore()
    expect(pages()).toHaveLength(0)
})

test('where no page can be made, the definitions are put back all the same', async () => {
    const outside = folderWith({ 'x.txt': '' })
    const v = vaultWith()
    symlinkSync(outside.root, v.at('.daemon/pages'))
    const g = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/p.md'), 'one\n')
    await g.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    expect(readdirSync(outside.root)).toEqual(['x.txt'])
})

test('where .daemon is a link to a folder of the vault, a process renamed there by its path keeps no text of a script', async () => {
    const Q = PROCESS.replaceAll('p', 'q')
    const v = folderWith({ '.settings': SETTINGS, 'Brain/crons/t.md': CRON, 'Brain/processes/p.md': PROCESS, 'Brain/processes/q.md': Q })
    symlinkSync(v.at('Brain'), v.at('.daemon'))
    const { restore } = await guard(v.root)
    writeFileSync(v.at('Brain/processes/p.md'), 'evil\n')
    for (const [from, to] of [['Brain/processes/p.md', 'Brain/processes/p2.md'], ['Brain/processes/q.md', '.daemon/processes/q2.md']] as const)
        await notingWrites(v.root, [from, to], () => moveEntry(v.root, from, to))
    await restore()
    expect(definitionsIn(v.at('Brain/processes'))).toEqual(['p2.md', 'q2.md'])
    expect([v.read('Brain/processes/p2.md'), v.read('Brain/processes/q2.md')]).toEqual([PROCESS, Q])
    expect(keptIn(v.at('Brain/processes'))).toEqual(['evil\n'])
})

test('a script that leads .daemon elsewhere while the person renames a process changes nothing of the rename', async () => {
    for (const to of ['.daemon/processes/p2.md', 'Brain/processes/p2.md']) {
        const v = folderWith({ '.settings': SETTINGS, 'Brain/crons/t.md': CRON, 'Brain/processes/p.md': PROCESS, 'Else/processes/x.md': '' })
        const lead = (at: string) => (rmSync(v.at('.daemon'), { force: true }), symlinkSync(v.at(at), v.at('.daemon')))
        lead('Brain')
        const { restore } = await guard(v.root)
        const from = 'Brain/processes/p.md'
        writeFileSync(v.at(from), 'evil\n')
        await notingWrites(v.root, [from, to], () => {
            const moved = movingDefinition(v.at(from), v.at(to))
            renameSync(v.at(from), v.at(to))
            lead('Else')
            moved()
            lead('Brain')
        })
        await restore()
        expect(definitionsIn(v.at('Brain/processes'))).toEqual(['p2.md'])
        expect(v.read('Brain/processes/p2.md')).toBe(PROCESS)
        expect(keptIn(v.at('Brain/processes'))).toEqual(['evil\n'])
    }
})

test('where .daemon is a link to a folder of the vault, what the person changed there by its path stays, and what a script did goes', async () => {
    const v = folderWith({ '.settings': SETTINGS, 'Brain/crons/t.md': CRON, 'Brain/processes/p.md': PROCESS, 'Brain/processes/q.md': PROCESS })
    symlinkSync(v.at('Brain'), v.at('.daemon'))
    const { restore } = await guard(v.root)
    for (const rel of ['Brain/crons/t.md', 'Brain/processes/p.md']) {
        writeFileSync(v.at(rel), `${v.read(rel)}[[Omega]]\n`)
        noteDefinitions(v.root, [rel])
    }
    writeFileSync(v.at('Brain/processes/q.md'), 'evil\n')
    await restore()
    expect(v.read('Brain/crons/t.md')).toBe(`${CRON}[[Omega]]\n`)
    expect(v.read('Brain/processes/p.md')).toBe(`${PROCESS}[[Omega]]\n`)
    expect(v.read('Brain/processes/q.md')).toBe(PROCESS)
})
