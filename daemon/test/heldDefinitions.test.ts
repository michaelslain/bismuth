// A cron run that is cut off with the daemon: what it changed in its own definition and those of the processes is put
// back when the daemon starts again, and what the person changed since stays.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const made: string[] = []
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const CRON = '---\nname: t\n---\ndo it\n'
const PROCESS = '---\nname: p\n---\nrun p \xe9\n'
const GUARD = join(import.meta.dir, '../src/daemon/definitionGuard.ts')

function setup() {
    const top = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-held-')))
    made.push(top)
    const at = (rel: string) => join(top, 'vault/.daemon', rel)
    for (const d of ['crons', 'processes']) mkdirSync(at(d), { recursive: true })
    writeFileSync(at('crons/t.md'), CRON)
    writeFileSync(at('processes/p.md'), PROCESS)
    return { top, vault: join(top, 'vault'), at, read: (rel: string) => readFileSync(at(rel), 'utf8') }
}
type Vault = ReturnType<typeof setup>

/** As `ago`, the run was over by now: each later change is made after it. */
const JUST_NOW = 0.5

/** A daemon of its own process that guards runs, one after another does what each says, and dies. `ago`: that was so
 *  many minutes back. */
function dies(v: Vault, runs: string[], ago = 0) {
    const script = [
        `import { guardDefinitions, restoreInterrupted } from ${JSON.stringify(GUARD)}`,
        `import * as fs from 'node:fs'`,
        `const at = rel => ${JSON.stringify(v.at('') + '/')} + rel`,
        `const guard = () => guardDefinitions({ vault: ${JSON.stringify(v.vault)}, cronFile: at('crons/t.md'), processesDir: at('processes'), tag: '[test]', machineDir: ${JSON.stringify(v.top)} })`,
        `const guards = []`,
        ...runs.map(r => `guards.push(await guard())\n${r}`),
        `process.kill(process.pid, 'SIGKILL')`,
    ].join('\n')
    const file = join(v.top, 'dies.ts')
    writeFileSync(file, script)
    const r = Bun.spawnSync([process.execPath, file], { stdout: 'pipe', stderr: 'pipe' })
    expect(r.signalCode, r.stderr.toString()).toBe('SIGKILL')
    // the disk's clock can be some milliseconds behind
    Bun.sleepSync(20)
    if (ago > 0) for (const f of kept(v)) utimesSync(f, new Date(Date.now() - ago * 60_000), new Date(Date.now() - ago * 60_000))
    Bun.sleepSync(20)
}
/** The next start of the daemon. */
function starts(v: Vault, then = '') {
    const file = join(v.top, 'starts.ts')
    writeFileSync(file, `import { guardDefinitions, restoreInterrupted } from ${JSON.stringify(GUARD)}\nimport * as fs from 'node:fs'\nrestoreInterrupted(${JSON.stringify(v.vault)}, ${JSON.stringify(v.top)})\n${then}`)
    const r = Bun.spawnSync([process.execPath, file], { stdout: 'pipe', stderr: 'pipe' })
    expect(r.exitCode, r.stderr.toString()).toBe(0)
    return r.stderr.toString()
}
const kept = (v: Vault) => {
    const top = join(v.top, 'held-definitions')
    return existsSync(top) ? readdirSync(top).flatMap(d => readdirSync(join(top, d)).map(f => join(top, d, f))) : []
}
const definitionsIn = (v: Vault) => readdirSync(v.at('processes')).filter(f => f.endsWith('.md')).sort()
const copiesIn = (v: Vault, dir: string) => readdirSync(v.at(dir)).filter(f => f.includes('.replaced-')).map(f => v.read(`${dir}/${f}`)).sort()

const EDITS = `
fs.writeFileSync(at('processes/p.md'), 'evil\\n')
fs.writeFileSync(at('processes/new.md'), 'made\\n')
fs.writeFileSync(at('crons/t.md'), 'mine\\n')`

test('an edited, an added and a deleted definition are put back at the next start, and the changes are kept beside', () => {
    const v = setup()
    writeFileSync(v.at('processes/q.md'), 'q\n')
    dies(v, [`${EDITS}\nfs.rmSync(at('processes/q.md'))`])
    expect(v.read('processes/p.md')).toBe('evil\n')
    const [file] = kept(v)
    if (process.platform !== 'win32') expect(statSync(file!).mode & 0o777).toBe(0o600)
    starts(v)
    expect(definitionsIn(v)).toEqual(['p.md', 'q.md'])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(v.read('crons/t.md')).toBe(CRON)
    expect(copiesIn(v, 'processes')).toEqual(['evil\n', 'made\n'])
    expect(copiesIn(v, 'crons')).toEqual(['mine\n'])
    // once
    expect(kept(v)).toEqual([])
    writeFileSync(v.at('processes/p.md'), 'the person\n')
    starts(v)
    expect(v.read('processes/p.md')).toBe('the person\n')
})

test('the text of a process that a script deleted is kept beside the one that the person gave its name', () => {
    const v = setup()
    writeFileSync(v.at('processes/q.md'), 'q\n')
    const core = (name: string) => JSON.stringify(join(import.meta.dir, '../../core/src', name))
    const [p, q] = ['.daemon/processes/p.md', '.daemon/processes/q.md']
    dies(v, [
        `const { notingWrites } = await import(${core('definitionNotes.ts')})
        const { moveEntry } = await import(${core('files.ts')})
        fs.rmSync(at('processes/q.md'))
        await notingWrites(${JSON.stringify(v.vault)}, ['${p}', '${q}'], () => moveEntry(${JSON.stringify(v.vault)}, '${p}', '${q}'), { top: ${JSON.stringify(v.top)} })`,
    ])
    starts(v)
    expect(definitionsIn(v)).toEqual(['q.md'])
    expect(v.read('processes/q.md')).toBe(PROCESS)
    expect(copiesIn(v, 'processes')).toEqual(['q\n'])
    expect(kept(v)).toEqual([])
})

test('a run that ended leaves nothing for the next start', () => {
    const v = setup()
    dies(v, [`${EDITS}\nawait guards[0].restore()\nfs.writeFileSync(at('processes/p.md'), 'the person\\n')`])
    expect(kept(v)).toEqual([])
    starts(v)
    expect(v.read('processes/p.md')).toBe('the person\n')
})

test('what the person changed or added while the daemon was off stays, and a deleted definition comes back', () => {
    const v = setup()
    writeFileSync(v.at('processes/gone.md'), 'gone\n')
    dies(v, [''], 10)
    writeFileSync(v.at('processes/p.md'), 'the person\n')
    writeFileSync(v.at('processes/new.md'), 'the person too\n')
    writeFileSync(v.at('crons/t.md'), 'and here\n')
    rmSync(v.at('processes/gone.md'))
    starts(v)
    // nothing tells who deleted it
    expect(definitionsIn(v)).toEqual(['gone.md', 'new.md', 'p.md'])
    expect(v.read('processes/p.md')).toBe('the person\n')
    expect(v.read('crons/t.md')).toBe('and here\n')
    // the run may have changed it first, so what was there before is at hand
    expect(copiesIn(v, 'processes')).toEqual([PROCESS])
    expect(copiesIn(v, 'crons')).toEqual([CRON])
    expect(kept(v)).toEqual([])
})

test('a folder of processes the person put elsewhere while the daemon was off stays there', () => {
    const v = setup()
    dies(v, [''], 10)
    renameSync(v.at('processes'), join(v.top, 'mine'))
    symlinkSync(join(v.top, 'mine'), v.at('processes'))
    writeFileSync(v.at('processes/p.md'), 'the person\n')
    starts(v)
    expect(realpathSync(v.at('processes'))).toBe(join(v.top, 'mine'))
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(copiesIn(v, 'processes')).toEqual([PROCESS])
    expect(v.read('processes/p.md')).toBe('the person\n')
})

test('a folder of processes that the run replaced by a link is a folder again, and nothing is written where it led', () => {
    const v = setup()
    mkdirSync(join(v.top, 'other'))
    dies(v, [`fs.rmSync(at('processes'), { recursive: true })\nfs.symlinkSync(${JSON.stringify(join(v.top, 'other'))}, at('processes'))`])
    starts(v)
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(readdirSync(join(v.top, 'other'))).toEqual([])
})

test('two runs cut off together leave what was there before the first', () => {
    const v = setup()
    dies(v, [`fs.writeFileSync(at('processes/p.md'), 'first\\n')`, `fs.writeFileSync(at('processes/p.md'), 'second\\n')\nfs.writeFileSync(at('processes/new.md'), 'made\\n')`])
    expect(kept(v)).toHaveLength(2)
    starts(v)
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(copiesIn(v, 'processes')).toEqual(['first\n', 'made\n', 'second\n'])
})

test('a run that begins before the vault is started finds what was there before the one cut off', () => {
    const v = setup()
    dies(v, [EDITS])
    // no pass of its own first: the guard of the new run makes it
    dies(v, [`await guards[0].restore()`])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(definitionsIn(v)).toEqual(['p.md'])
})

test('a definition the person renamed while the daemon was off keeps its name, with the times it had', () => {
    const v = setup()
    dies(v, [''], 10)
    renameSync(v.at('processes/p.md'), v.at('processes/q.md'))
    renameSync(v.at('crons/t.md'), v.at('crons/u.md'))
    starts(v)
    expect(definitionsIn(v)).toEqual(['q.md'])
    expect(readdirSync(v.at('crons'))).toEqual(['u.md'])
    expect(copiesIn(v, 'processes')).toEqual([])
})

test('a file moved in with an old date is set aside in a copy that never expires', () => {
    const v = setup()
    writeFileSync(join(v.top, 'mine.md'), 'mine\n')
    dies(v, [''], 10)
    utimesSync(join(v.top, 'mine.md'), 1, 1)
    renameSync(join(v.top, 'mine.md'), v.at('processes/mine.md'))
    starts(v, `
const { dropOldCopies } = await import(${JSON.stringify(join(import.meta.dir, '../src/daemon/oldCopies.ts'))})
const { vaultPaths } = await import(${JSON.stringify(join(import.meta.dir, '../src/lib/config.ts'))})
dropOldCopies(vaultPaths(${JSON.stringify(v.vault)}), Date.now() + 400 * 86400_000)`)
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(copiesIn(v, 'processes')).toEqual(['mine\n'])
})

test('other changes in the folder since do not keep a deleted definition from coming back, nor does a put-back cut off halfway', () => {
    const v = setup()
    for (let i = 0; i < 20; i++) writeFileSync(v.at(`processes/n${i}.md`), `n${i}\n`)
    dies(v, [`for (let i = 0; i < 20; i++) i % 2 ? fs.rmSync(at('processes/n' + i + '.md')) : fs.writeFileSync(at('processes/n' + i + '.md'), 'evil\\n')`], JUST_NOW)
    writeFileSync(v.at('processes/.DS_Store'), 'x')
    // as a first try left it that died after some of them
    const saved = kept(v).map(f => [f, readFileSync(f), statSync(f).mtime] as const)
    starts(v)
    for (const i of [1, 3, 5]) rmSync(v.at(`processes/n${i}.md`))
    for (const [f, text, at] of saved) {
        writeFileSync(f, text)
        utimesSync(f, at, at)
    }
    starts(v)
    for (let i = 0; i < 20; i++) expect(v.read(`processes/n${i}.md`)).toBe(`n${i}\n`)
})

test.each([
    ['a link through a file', `fs.symlinkSync('/etc/passwd/x', at('processes/zz.md'))`],
    ['a link to itself', `fs.symlinkSync('zz.md', at('processes/zz.md'))`],
    ['a file in place of the folder', `fs.rmSync(at('processes'), { recursive: true })\nfs.writeFileSync(at('processes'), 'evil\\n')`],
])('%s does not keep the put-back from its work', (_, more) => {
    const v = setup()
    dies(v, [`${EDITS}\n${more}`], JUST_NOW)
    starts(v)
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(kept(v)).toEqual([])
})

test('a run cannot pass its change off as the person\'s by a date to come or by a link to a note', () => {
    const v = setup()
    writeFileSync(join(v.vault, 'note.md'), 'a note\n')
    dies(v, [`${EDITS}\nfs.utimesSync(at('processes/p.md'), 4e9, 4e9)\nfs.symlinkSync('../../note.md', at('processes/l.md'))`], JUST_NOW)
    chmodSync(v.at('processes/p.md'), 0o600)
    writeFileSync(join(v.vault, 'note.md'), 'changed since\n')
    starts(v)
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(readFileSync(join(v.vault, 'note.md'), 'utf8')).toBe('changed since\n')
})

test('nothing is put back in the empty folder that waits for a drive', () => {
    const v = setup()
    const drive = join(v.top, 'drive')
    renameSync(v.at('processes'), drive)
    symlinkSync(drive, v.at('processes'))
    dies(v, [`fs.writeFileSync(at('processes/p.md'), 'evil\\n')`], JUST_NOW)
    renameSync(drive, `${drive}-off`)
    mkdirSync(drive)
    starts(v)
    expect(readdirSync(drive)).toEqual([])
    expect(kept(v)).toHaveLength(1)
    rmSync(drive, { recursive: true })
    renameSync(`${drive}-off`, drive)
    starts(v)
    expect(readFileSync(join(drive, 'p.md'), 'utf8')).toBe(PROCESS)
})

test('what was kept is not deleted for its age, for a later version or for damage', () => {
    const v = setup()
    dies(v, [`fs.rmSync(at('processes/p.md'))`])
    const [file] = kept(v)
    const text = readFileSync(file!, 'utf8')
    writeFileSync(file!, text.replace('"version":1', '"version":2'))
    expect(starts(v)).toContain('another version')
    expect(kept(v)).toEqual([file!])
    for (const bad of ['', 'null', '[]', '{"version":1}', text.slice(0, 50)]) {
        writeFileSync(file!, bad)
        expect(starts(v)).toContain('damaged')
        expect(readFileSync(`${file}.damaged`, 'utf8')).toBe(bad)
    }
    writeFileSync(file!, text)
    utimesSync(file!, new Date(Date.now() - 60 * 86400_000), new Date(Date.now() - 60 * 86400_000))
    starts(v)
    expect(v.read('processes/p.md')).toBe(PROCESS)
})

test('the text the run found is kept where the person wrote after the crash', () => {
    const v = setup()
    dies(v, [EDITS], JUST_NOW)
    writeFileSync(v.at('processes/p.md'), 'evil\nand a line\n')
    writeFileSync(v.at('crons/t.md'), 'mine\nand a line\n')
    starts(v)
    expect(v.read('processes/p.md')).toBe('evil\nand a line\n')
    expect(copiesIn(v, 'processes')).toEqual([PROCESS, 'made\n'])
    expect(copiesIn(v, 'crons')).toEqual([CRON])
    expect(kept(v)).toEqual([])
})

test('a run that gave one definition the name of another is undone, also with a new mode since', () => {
    const v = setup()
    writeFileSync(v.at('processes/q.md'), 'q\n')
    dies(v, [`fs.renameSync(at('processes/q.md'), at('processes/p.md'))`], JUST_NOW)
    chmodSync(v.at('processes/p.md'), 0o600)
    starts(v)
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(v.read('processes/q.md')).toBe('q\n')
})

test('a cron that begins once the drive is back finds what was there before the run that was cut off', () => {
    const v = setup()
    const drive = join(v.top, 'drive')
    renameSync(v.at('processes'), drive)
    symlinkSync(drive, v.at('processes'))
    dies(v, [`fs.writeFileSync(at('processes/p.md'), 'evil\\n')`], JUST_NOW)
    renameSync(drive, `${drive}-off`)
    const guard = `guardDefinitions({ vault: ${JSON.stringify(v.vault)}, cronFile: ${JSON.stringify(v.at('crons/t.md'))}, processesDir: ${JSON.stringify(v.at('processes'))}, tag: '[test]', machineDir: ${JSON.stringify(v.top)} })`
    starts(v, `
fs.renameSync(${JSON.stringify(`${drive}-off`)}, ${JSON.stringify(drive)})
const g = await ${guard}
fs.writeFileSync(${JSON.stringify(join(drive, 'p.md'))}, 'evil too\\n')
restoreInterrupted(${JSON.stringify(v.vault)}, ${JSON.stringify(v.top)}, true)
await g.restore()`)
    expect(readFileSync(join(drive, 'p.md'), 'utf8')).toBe(PROCESS)
    expect(kept(v)).toEqual([])
})

test('a cron that is put back can be deleted while the drive of the processes is away', () => {
    const v = setup()
    const drive = join(v.top, 'drive')
    renameSync(v.at('processes'), drive)
    symlinkSync(drive, v.at('processes'))
    dies(v, [`fs.writeFileSync(at('processes/p.md'), 'evil\\n')\nfs.writeFileSync(at('crons/t.md'), 'evil\\n')`], JUST_NOW)
    renameSync(drive, `${drive}-off`)
    starts(v)
    expect(v.read('crons/t.md')).toBe(CRON)
    rmSync(v.at('crons/t.md'))
    starts(v)
    expect(existsSync(v.at('crons/t.md'))).toBe(false)
    renameSync(`${drive}-off`, drive)
    starts(v)
    expect(readFileSync(join(drive, 'p.md'), 'utf8')).toBe(PROCESS)
    expect(existsSync(v.at('crons/t.md'))).toBe(false)
})

test.each(['.daemon/crons', '.daemon', '.daemon/processes'])('with %s behind a link, nothing is put back until its drive is there', rel => {
    const v = setup()
    const drive = join(v.top, 'drive')
    renameSync(join(v.vault, rel), drive)
    symlinkSync(drive, join(v.vault, rel))
    // in the last, the run puts a folder of its own in place of the link
    const swap = rel === '.daemon/processes' ? `fs.unlinkSync(at('processes'))\nfs.mkdirSync(at('processes'))` : ''
    dies(v, [`${EDITS}\n${swap}`], JUST_NOW)
    renameSync(drive, `${drive}-off`)
    mkdirSync(drive)
    starts(v)
    expect(kept(v)).toHaveLength(1)
    expect(readdirSync(drive)).toEqual([])
    rmSync(drive, { recursive: true })
    renameSync(`${drive}-off`, drive)
    starts(v)
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(v.read('crons/t.md')).toBe(CRON)
    expect(kept(v)).toEqual([])
})

test('what the run changed is put right in a folder the person moved elsewhere since', () => {
    const v = setup()
    dies(v, [EDITS], JUST_NOW)
    renameSync(v.at('processes'), join(v.top, 'mine'))
    symlinkSync(join(v.top, 'mine'), v.at('processes'))
    starts(v)
    expect(realpathSync(v.at('processes'))).toBe(join(v.top, 'mine'))
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(copiesIn(v, 'processes')).toEqual(['evil\n', 'made\n'])
    expect(kept(v)).toEqual([])
})

test('a definition that is a link to a drive waits for the drive', () => {
    const v = setup()
    const drive = join(v.top, 'drive')
    mkdirSync(drive)
    for (const rel of ['processes/p.md', 'crons/t.md']) {
        renameSync(v.at(rel), join(drive, rel.slice(-4)))
        symlinkSync(join(drive, rel.slice(-4)), v.at(rel))
    }
    dies(v, [`fs.writeFileSync(at('processes/p.md'), 'evil\\n')\nfs.writeFileSync(at('crons/t.md'), 'evil\\n')`], JUST_NOW)
    renameSync(drive, `${drive}-off`)
    mkdirSync(drive)
    starts(v)
    expect(readdirSync(drive)).toEqual([])
    expect(kept(v)).toHaveLength(1)
    rmSync(drive, { recursive: true })
    renameSync(`${drive}-off`, drive)
    starts(v)
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(v.read('crons/t.md')).toBe(CRON)
    expect(kept(v)).toEqual([])
})

test('a cron put back at the end of its run is not put back again for what could not be', () => {
    const v = setup()
    const drive = join(v.top, 'drive')
    renameSync(v.at('processes'), drive)
    symlinkSync(drive, v.at('processes'))
    dies(v, [`fs.writeFileSync(at('crons/t.md'), 'evil\\n')
fs.writeFileSync(at('processes/p.md'), 'evil\\n')
fs.renameSync(${JSON.stringify(drive)}, ${JSON.stringify(`${drive}-off`)})
await guards[0].restore()`], JUST_NOW)
    expect(v.read('crons/t.md')).toBe(CRON)
    expect(kept(v)).toHaveLength(1)
    rmSync(v.at('crons/t.md'))
    renameSync(`${drive}-off`, drive)
    starts(v)
    expect(existsSync(v.at('crons/t.md'))).toBe(false)
    expect(v.read('processes/p.md')).toBe(PROCESS)
})

test('an edit made through a link that the run left does not leave the definition missing', () => {
    const v = setup()
    const own = join(v.top, 'own')
    dies(v, [`fs.renameSync(at('processes'), ${JSON.stringify(own)})\nfs.symlinkSync(${JSON.stringify(own)}, at('processes'))`], JUST_NOW)
    writeFileSync(v.at('processes/p.md'), 'the person\n')
    starts(v)
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(readFileSync(join(own, 'p.md'), 'utf8')).toBe('the person\n')
})

test('a linked folder that the run emptied is filled again', () => {
    const v = setup()
    const own = join(v.top, 'own')
    renameSync(v.at('processes'), own)
    symlinkSync(own, v.at('processes'))
    dies(v, [`fs.rmSync(at('processes/p.md'))`], JUST_NOW)
    starts(v)
    expect(v.read('processes/p.md')).toBe(PROCESS)
})

test('a folder the run put in place of a link is not the person\'s for a file made in it since', () => {
    const v = setup()
    const own = join(v.top, 'own')
    renameSync(v.at('processes'), own)
    symlinkSync(own, v.at('processes'))
    dies(v, [`fs.unlinkSync(at('processes'))\nfs.mkdirSync(at('processes'))\nfs.writeFileSync(at('processes/evil.md'), 'evil\\n')`], JUST_NOW)
    writeFileSync(v.at('processes/.DS_Store'), 'x')
    starts(v)
    expect(realpathSync(v.at('processes'))).toBe(own)
    expect(definitionsIn(v)).toEqual(['p.md'])
})

test('what cannot be put back yet is tried at the next start', () => {
    const v = setup()
    const drive = join(v.top, 'drive')
    renameSync(v.at('processes'), drive)
    symlinkSync(drive, v.at('processes'))
    dies(v, [`fs.writeFileSync(at('processes/p.md'), 'evil\\n')`])
    renameSync(drive, `${drive}-off`)
    starts(v)
    expect(kept(v)).toHaveLength(1)
    renameSync(`${drive}-off`, drive)
    starts(v)
    expect(readFileSync(join(drive, 'p.md'), 'utf8')).toBe(PROCESS)
    expect(kept(v)).toEqual([])
})

test('a text that an earlier run deleted is kept too when the person wrote the file anew after the crash', () => {
    const v = setup()
    dies(v, [`fs.rmSync(at('processes/p.md'))`, `await guards[0].restore()\nfs.writeFileSync(at('processes/p.md'), 'evil\\n')`], JUST_NOW)
    writeFileSync(v.at('processes/p.md'), 'the person\n')
    starts(v)
    expect(v.read('processes/p.md')).toBe('the person\n')
    expect(copiesIn(v, 'processes')).toContain(PROCESS)
})

test('a processes folder the person made after the crash keeps its files', () => {
    const v = setup()
    rmSync(v.at('processes'), { recursive: true })
    dies(v, [''], JUST_NOW)
    mkdirSync(v.at('processes'))
    writeFileSync(v.at('processes/n.md'), 'the person\n')
    starts(v)
    expect(definitionsIn(v)).toEqual(['n.md'])
    expect(copiesIn(v, 'processes')).toEqual([])
})

test('no copy is written through a link that a run left', () => {
    const v = setup()
    const notes = join(v.vault, 'notes')
    mkdirSync(notes)
    writeFileSync(join(notes, 'p.md'), 'a note\n')
    const lead = `fs.rmSync(at('processes'), { recursive: true })\nfs.symlinkSync(${JSON.stringify(notes)}, at('processes'))`
    dies(v, [lead, `await guards[0].restore()\n${lead}`], JUST_NOW)
    writeFileSync(join(notes, 'p.md'), 'a note of the person\n')
    starts(v)
    expect(readdirSync(notes)).toEqual(['p.md'])
    // the link is of the runs, and gives way to the folder the first of them found
    expect(definitionsIn(v)).toEqual(['p.md'])
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(kept(v)).toEqual([])
    // nothing is tried again
    expect(starts(v)).toBe('')
})

test('what a run found that ended before the crash comes back when a run beside it deleted it again', () => {
    const v = setup()
    const gone = `fs.rmSync(at('processes'), { recursive: true })`
    dies(v, [gone, `await guards[0].restore()\n${gone}`], JUST_NOW)
    starts(v)
    expect(v.read('processes/p.md')).toBe(PROCESS)
    expect(kept(v)).toEqual([])
    expect(starts(v)).toBe('')
})

test('the cron of a run that ended before the crash is the person’s again', () => {
    const v = setup()
    // the second holds a text that gave way when it began, so what it found is kept while the others go on
    dies(v, [`fs.writeFileSync(at('processes/new.md'), 'x')`, '', `await guards[1].restore()\nfs.writeFileSync(at('crons/t.md'), 'the person\\n')`])
    const [first, second, third] = kept(v).sort()
    expect(JSON.parse(readFileSync(second!, 'latin1')).held.isCronRight).toBe(true)
    for (const f of [first!, third!]) rmSync(f)
    starts(v)
    expect(v.read('crons/t.md')).toBe('the person\n')
    expect(kept(v)).toEqual([])
})

test('what the person saved during a run that was cut off stays', () => {
    const v = setup()
    const notes = join(import.meta.dir, '../../core/src/definitionNotes.ts')
    dies(v, [`${EDITS}
fs.writeFileSync(at('processes/mine.md'), 'person\\n')
;(await import(${JSON.stringify(notes)})).noteDefinitions(${JSON.stringify(v.vault)}, ['.daemon/processes/mine.md', '.daemon/crons/t.md'], ${JSON.stringify(v.top)})`])
    starts(v)
    expect(definitionsIn(v)).toEqual(['mine.md', 'p.md'])
    expect(v.read('processes/mine.md')).toBe('person\n')
    expect(v.read('crons/t.md')).toBe('mine\n')
    expect(v.read('processes/p.md')).toBe(PROCESS)
})

test('after a crash, what a command of a script changed is put back, and that of a background process stays', () => {
    const NOTES = join(import.meta.dir, '../../core/src/definitionNotes.ts')
    const ORIGIN = join(import.meta.dir, '../src/daemon/commandOrigin.ts')
    for (const by of ['a script', 'a background process', 'a background process that began later']) {
        const v = setup()
        const line = `[70, 60, process.pid].map(pid => ({ pid, group: pid, startedAt: Date.now() - (pid === process.pid ? 60_000 : 0) }))`
        const background = `(await import(${JSON.stringify(ORIGIN)})).noteBackground(60)`
        dies(v, [
            // it was there as the run began
            ...(by === 'a background process' ? [`;${background}`] : []),
            `;${by.endsWith('later') ? background : ''}
const writer = Buffer.from(JSON.stringify({ line: ${line} })).toString('base64')
const { forWriter } = await import(${JSON.stringify(join(import.meta.dir, '../../core/src/commandWriter.ts'))})
const { noteDefinition } = await import(${JSON.stringify(NOTES)})
fs.writeFileSync(at('processes/p.md'), 'changed\\n')
forWriter(writer, () => noteDefinition(${JSON.stringify(v.vault)}, '.daemon/processes/p.md', 'changed\\n', ${JSON.stringify(v.top)}))`,
        ])
        starts(v)
        expect([by, v.read('processes/p.md')]).toEqual([by, by === 'a script' ? PROCESS : 'changed\n'])
    }
})

test('what the person renamed, or deleted and restored, during a run that was cut off keeps its name and no text of a script', () => {
    const v = setup()
    writeFileSync(v.at('processes/q.md'), 'q\n')
    const core = (file: string) => JSON.stringify(join(import.meta.dir, '../../core/src', file))
    dies(v, [`${EDITS}
fs.writeFileSync(at('processes/q.md'), 'evil\\n')
const { notingWrites } = await import(${core('definitionNotes.ts')})
const { moveEntry, deleteEntry } = await import(${core('files.ts')})
const root = ${JSON.stringify(v.vault)}
const move = (from, to) => notingWrites(root, [from, to], () => moveEntry(root, from, to), { top: ${JSON.stringify(v.top)} })
await move('.daemon/crons/t.md', '.daemon/crons/named.md')
await move('.daemon/processes/p.md', '.daemon/processes/r.md')
const trashed = await notingWrites(root, ['.daemon/processes/q.md'], async () => deleteEntry(root, '.daemon/processes/q.md').trashPath, { top: ${JSON.stringify(v.top)} })
await move(trashed, '.daemon/processes/q.md')`])
    starts(v)
    expect(definitionsIn(v)).toEqual(['q.md', 'r.md'])
    expect([v.read('processes/q.md'), v.read('processes/r.md')]).toEqual(['q\n', PROCESS])
    expect(readdirSync(v.at('crons')).filter(f => f.endsWith('.md'))).toEqual(['named.md'])
    expect(v.read('crons/named.md')).toBe(CRON)
    expect(kept(v)).toEqual([])
})

test('what the person wrote after a crash and then deleted is in the trash as they wrote it, with what the run found beside it', async () => {
    const v = setup()
    dies(v, [`fs.writeFileSync(at('processes/p.md'), 'evil\\n')`], JUST_NOW)
    writeFileSync(v.at('processes/p.md'), 'version 2\n')
    const { notingWrites } = await import('../../core/src/definitionNotes')
    const { deleteEntry } = (await import(join(import.meta.dir, '../../core/src/files.ts'))) as { deleteEntry: (root: string, path: string) => { trashPath: string } }
    const rel = '.daemon/processes/p.md'
    const trashed = await notingWrites(v.vault, [rel], async () => deleteEntry(v.vault, rel).trashPath, { top: v.top })
    starts(v)
    expect(definitionsIn(v)).toEqual([])
    expect(readFileSync(join(v.vault, trashed), 'utf8')).toBe('version 2\n')
    expect(readdirSync(join(v.vault, '.trash')).map(f => readFileSync(join(v.vault, '.trash', f), 'utf8')).sort()).toEqual([PROCESS, 'version 2\n'])
    expect(kept(v)).toEqual([])
})
