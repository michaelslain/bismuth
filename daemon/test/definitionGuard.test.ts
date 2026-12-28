// The end of a cron run puts its own definition and the process definitions back. A script the session runs can
// leave a link in their place, and what that leads to is not the guard's to write, read into a definition or delete.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { guardDefinitions } from '../src/daemon/definitionGuard'

const made: string[] = []
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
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

test('what the person adds and edits between two overlapping runs is kept by the later one', async () => {
    const v = vaultWith({ '.daemon/processes/gone.md': 'gone\n' })
    const first = await guard(v.root)
    writeFileSync(v.at('.daemon/processes/new.md'), 'new\n')
    writeFileSync(v.at('.daemon/processes/p.md'), 'edited\n')
    rmSync(v.at('.daemon/processes/gone.md'))
    const second = await guard(v.root)
    await second.restore()
    expect(v.read('.daemon/processes/new.md')).toBe('new\n')
    expect(v.read('.daemon/processes/p.md')).toBe('edited\n')

    // the first puts back what it found, and the second had not taken that for its own run's doing
    const third = await guard(v.root)
    await first.restore()
    await third.restore()
    const there = readdirSync(v.at('.daemon/processes')).sort()
    expect(there.filter(f => f.endsWith('.md'))).toEqual(['gone.md', 'p.md'])
    // the later runs began after them, so their text is kept beside what came back
    expect(there.filter(f => !f.endsWith('.md')).map(f => v.read(`.daemon/processes/${f}`))).toEqual(['new\n', 'edited\n'])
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
                else rmSync(at)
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
    writeFileSync(at, PROCESS)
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

test('a definition that two runs deleted, one after the other, is kept in a copy', async () => {
    const v = vaultWith()
    const p = v.at('.daemon/processes/p.md')
    const a = await guard(v.root)
    rmSync(p)
    const b = await guard(v.root)
    await a.restore()
    expect(v.read('.daemon/processes/p.md')).toBe(PROCESS)
    rmSync(p)
    await b.restore()
    expect(keptIn(v.at('.daemon/processes'))).toEqual([PROCESS])
})
