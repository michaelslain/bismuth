// Put back and redo of a daemon run: real scratch vaults, the real recorder builds every record.
// Each test would fail if a person's words were lost, merged badly or overwritten.
import { test, expect, afterEach, onTestFinished, spyOn } from 'bun:test'
import {
    existsSync,
    linkSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    realpathSync,
    renameSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { personalGit, restoreGit } from './support/personalGit'
import { commitVault } from '../src/backup'
import { bismuthHome, vaultCacheKey } from '../src/bismuthHome'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { gitRaw, inRuns, readBlob, readRun, runsDir, writeBlob, writeRun } from '../src/daemonRuns/store'
import { redoRun, undoHooks, undoRun } from '../src/daemonRuns/undo'
import { beginUserWrite, clearRecordings, recordingEnded } from '../src/daemonRuns/userWrites'
import { runWritePaths } from '../src/daemonRuns/writePaths'
import { moveEntry, trashName } from '../src/files'
import { finishOwed } from '../src/linkFix/moveLinks'
import { owe } from '../src/linkFix/owedMoves'
import { guardOutsideWrites, unguardOutsideWrites } from '../src/outsideWrite'
import { manifestKey, readManifest, writeManifest } from '../src/gcal/manifest'
import { moveEntrySynced } from '../src/gcal/moveSynced'
import type { RunRecord } from '../src/daemonRuns/types'
import { useSpawnBudget } from './spawnBudget'

// Every test here runs real git: 2.4 s idle at most, slower when the Mac is shared, so Bun's 5 s
// default fails tests that work.
useSpawnBudget()

afterEach(() => {
    restoreGit()
    delete undoHooks.afterFile
    unguardOutsideWrites()
})

function put(root: string, rel: string, data: string | Uint8Array): void {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), data)
}
const read = (root: string, rel: string): string => readFileSync(join(root, rel), 'utf8')
const bytes = (root: string, rel: string): number[] => Array.from(readFileSync(join(root, rel)))

async function vaultWith(files: Record<string, string | Uint8Array>, memory?: Record<string, string>): Promise<string> {
    const vault = tempDir('bismuth-undo-')
    for (const [rel, data] of Object.entries(files)) put(vault, rel, data)
    await commitVault(vault, 'init')
    if (memory) {
        const mem = join(vault, '.daemon', 'memory')
        for (const [rel, text] of Object.entries(memory)) put(mem, rel, text)
        await commitVault(mem, 'init')
    }
    return vault
}

/** Run `change` inside one open tool call of a recorded run and finish it. */
async function recorded(vault: string, change: () => void): Promise<string> {
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run.toolStarted('t', {})
    change()
    await run.toolFinished('t')
    await run.finish()
    return run.id
}

const rec = async (vault: string, id: string): Promise<RunRecord> => (await readRun(join(vault, '.daemon'), id))!
const trashed = (vault: string): string[] => (existsSync(join(vault, '.trash')) ? readdirSync(join(vault, '.trash')) : [])

test('an untouched file goes back byte for byte: CRLF, no final newline, a BOM', async () => {
    const before = '﻿line one\r\nline two\r\nno final newline'
    const vault = await vaultWith({ 'a.md': before, 'b.md': 'untouched' })
    const id = await recorded(vault, () => put(vault, 'a.md', '﻿line one\r\nline 2\r\nno final newline\r\nmore'))
    const res = await undoRun(vault, id)
    expect(res).toEqual({ changed: ['a.md'], already: [], left: [] })
    expect(bytes(vault, 'a.md')).toEqual(Array.from(Buffer.from(before)))
    expect(read(vault, 'b.md')).toBe('untouched')
})

test('edited elsewhere since: the later edit stays and only the run is reversed', async () => {
    const base = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n'
    const vault = await vaultWith({ 'n.md': base })
    const id = await recorded(vault, () => put(vault, 'n.md', base.replace('two', 'TWO by the run')))
    put(vault, 'n.md', read(vault, 'n.md').replace('nine', 'my own words'))
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual(['n.md'])
    expect(read(vault, 'n.md')).toBe(base.replace('nine', 'my own words'))
})

test('edited in the same lines since: left untouched, reported as a conflict, no markers', async () => {
    const vault = await vaultWith({ 'plan.md': 'a\nshared line\nb\n' })
    const id = await recorded(vault, () => put(vault, 'plan.md', 'a\nrun wrote this\nb\n'))
    put(vault, 'plan.md', 'a\nI wrote this instead\nb\n')
    const res = await undoRun(vault, id)
    expect(res).toEqual({ changed: [], already: [], left: [{ path: 'plan.md', reason: 'conflict' }] })
    expect(read(vault, 'plan.md')).toBe('a\nI wrote this instead\nb\n')
    expect((await rec(vault, id)).undone).toBeUndefined()
})

test('a file the run created goes to the trash; edited since, it is left', async () => {
    const vault = await vaultWith({ 'keep.md': 'k' })
    const id = await recorded(vault, () => {
        put(vault, 'new/made.md', 'daemon text')
        put(vault, 'new/mine.md', 'daemon text 2')
    })
    put(vault, 'new/mine.md', 'daemon text 2 and my addition')
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual(['new/made.md'])
    expect(res.left).toEqual([{ path: 'new/mine.md', reason: 'edited' }])
    expect(existsSync(join(vault, 'new/made.md'))).toBe(false)
    expect(read(vault, 'new/mine.md')).toBe('daemon text 2 and my addition')
    const t = trashed(vault)
    expect(t.length).toBe(1)
    expect(read(join(vault, '.trash'), t[0]!)).toBe('daemon text')
})

test('a folder the run created is removed once the put back empties it, and only then', async () => {
    const vault = await vaultWith({ 'keep.md': 'k' })
    const id = await recorded(vault, () => {
        put(vault, 'made/deep/a.md', 'x')
    })
    await undoRun(vault, id)
    expect(existsSync(join(vault, 'made'))).toBe(false)
    const id2 = await recorded(vault, () => put(vault, 'made2/a.md', 'x'))
    put(vault, 'made2/mine.md', 'my own file')
    await undoRun(vault, id2)
    expect(existsSync(join(vault, 'made2/a.md'))).toBe(false)
    expect(read(vault, 'made2/mine.md')).toBe('my own file')
})

test('a put back that cannot make its folder does not say that something is at the path', async () => {
    const vault = await vaultWith({ 'gone.md': 'goodbye' })
    const id = await recorded(vault, () => rmSync(join(vault, 'gone.md')))
    rmSync(join(vault, '.daemon/locks'), { recursive: true, force: true })
    put(vault, '.daemon/locks', 'a file of mine')
    const { left } = await undoRun(vault, id)
    expect(left.map(l => l.reason)).not.toContain('exists')
    expect(read(vault, '.daemon/locks')).toBe('a file of mine')
})

test('a file the run deleted is written back, unless something is at the path now', async () => {
    const vault = await vaultWith({ 'x/gone.md': 'goodbye\r\n', 'y.md': 'why' })
    const id = await recorded(vault, () => {
        rmSync(join(vault, 'x/gone.md'))
        rmSync(join(vault, 'x'), { recursive: true })
        rmSync(join(vault, 'y.md'))
    })
    put(vault, 'y.md', 'a new note of mine')
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual(['x/gone.md'])
    expect(res.left).toEqual([{ path: 'y.md', reason: 'exists' }])
    expect(bytes(vault, 'x/gone.md')).toEqual(Array.from(Buffer.from('goodbye\r\n')))
    expect(read(vault, 'y.md')).toBe('a new note of mine')
})

test('a rename the run made goes back as a move and keeps the google sync state', async () => {
    const gcal = tempDir('bismuth-gcal-undo-')
    const prior = process.env.BISMUTH_GCAL_DIR
    process.env.BISMUTH_GCAL_DIR = gcal
    try {
        const vault = await vaultWith({ 'cal.base.jsonl': '{"view":"calendar"}\n' })
        const sync = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok', calendarId: 'cal-1' }
        writeManifest({ bases: { [manifestKey(vault, 'cal.base.jsonl')]: sync } })
        const id = await recorded(vault, () => {
            renameSync(join(vault, 'cal.base.jsonl'), join(vault, 'cal2.base.jsonl'))
            writeManifest({ bases: { [manifestKey(vault, 'cal2.base.jsonl')]: sync } })
        })
        const res = await undoRun(vault, id)
        expect(res.changed.sort()).toEqual(['cal.base.jsonl', 'cal2.base.jsonl'])
        expect(read(vault, 'cal.base.jsonl')).toBe('{"view":"calendar"}\n')
        expect(existsSync(join(vault, 'cal2.base.jsonl'))).toBe(false)
        const keys = Object.keys(readManifest().bases).map(k => k.slice(manifestKey(vault, '').length))
        expect(keys).toEqual(['cal.base.jsonl'])
        expect(trashed(vault)).toEqual([]) // a move, not a trash and a rewrite
        // and redo moves it again
        await redoRun(vault, id)
        expect(existsSync(join(vault, 'cal.base.jsonl'))).toBe(false)
        expect(read(vault, 'cal2.base.jsonl')).toBe('{"view":"calendar"}\n')
        expect(Object.keys(readManifest().bases).map(k => k.slice(manifestKey(vault, '').length))).toEqual([
            'cal2.base.jsonl',
        ])
    } finally {
        if (prior === undefined) delete process.env.BISMUTH_GCAL_DIR
        else process.env.BISMUTH_GCAL_DIR = prior
        rmSync(gcal, { recursive: true, force: true })
    }
})

test('a binary file goes back exactly or is left, never merged', async () => {
    const b0 = new Uint8Array([0, 1, 2, 3, 255, 0, 9])
    const b1 = new Uint8Array([0, 9, 9, 9, 255, 0, 8])
    const b2 = new Uint8Array([7, 7, 0, 0, 7])
    const vault = await vaultWith({ 'p.bin': b0, 'q.bin': b0 })
    const id = await recorded(vault, () => {
        put(vault, 'p.bin', b1)
        put(vault, 'q.bin', b1)
    })
    put(vault, 'q.bin', b2)
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual(['p.bin'])
    expect(res.left).toEqual([{ path: 'q.bin', reason: 'conflict' }])
    expect(bytes(vault, 'p.bin')).toEqual(Array.from(b0))
    expect(bytes(vault, 'q.bin')).toEqual(Array.from(b2))
})

test('a symlink, and a path escaping the area, are unreadable and untouched', async () => {
    const vault = await vaultWith({ 'real.md': 'r0', 'link.md': 'l0' })
    const outside = tempDir('bismuth-outside-')
    put(outside, 'target.md', 'outside words')
    const id = await recorded(vault, () => {
        put(vault, 'real.md', 'r1')
        put(vault, 'link.md', 'l1')
    })
    rmSync(join(vault, 'link.md'))
    symlinkSync(join(outside, 'target.md'), join(vault, 'link.md'))
    const r = await rec(vault, id)
    r.files.push({ area: 'vault', path: '../escape.md', edits: [{ before: r.files[0]!.edits[0]!.before, after: null }] })
    await writeRun(join(vault, '.daemon'), r)
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual(['real.md'])
    expect(res.left.map(l => `${l.path}:${l.reason}`).sort()).toEqual(['../escape.md:unreadable', 'link.md:unreadable'])
    expect(lstatSync(join(vault, 'link.md')).isSymbolicLink()).toBe(true)
    expect(read(outside, 'target.md')).toBe('outside words')
    expect(existsSync(join(vault, '..', 'escape.md'))).toBe(false)
})

test('dirty memory files follow the same rules under .daemon/memory', async () => {
    const vault = await vaultWith({ 'v.md': 'v0' }, { 'brain.md': 'old thought\n', 'gone.md': 'forgotten' })
    const mem = join(vault, '.daemon', 'memory')
    const id = await recorded(vault, () => {
        put(mem, 'brain.md', 'new thought\n')
        put(mem, 'fresh.md', 'created')
        rmSync(join(mem, 'gone.md'))
    })
    const res = await undoRun(vault, id)
    expect(res.changed.sort()).toEqual(['.daemon/memory/brain.md', '.daemon/memory/fresh.md', '.daemon/memory/gone.md'])
    expect(read(mem, 'brain.md')).toBe('old thought\n')
    expect(read(mem, 'gone.md')).toBe('forgotten')
    expect(existsSync(join(mem, 'fresh.md'))).toBe(false)
    expect(trashed(vault).length).toBe(1) // the vault's own trash
    await redoRun(vault, id)
    expect(read(mem, 'brain.md')).toBe('new thought\n')
    expect(read(mem, 'fresh.md')).toBe('created')
    expect(existsSync(join(mem, 'gone.md'))).toBe(false)
})

test('the put back is recorded and pinned before the first file is written', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1')
        put(vault, 'b.md', 'b1')
    })
    let seen = false
    undoHooks.afterFile = async () => {
        seen = true
        const r = await rec(vault, id)
        expect(r.undone?.applying).toBe(true)
        expect(r.undone?.files.map(f => f.path).sort()).toEqual(['a.md', 'b.md'])
        for (const f of r.undone!.files)
            for (const e of f.edits)
                for (const sha of [e.before, e.after]) if (sha) expect((await readBlob(vault, 'vault', sha)).length).toBeGreaterThan(0)
        const pin = await gitRaw(vault, ['for-each-ref', '--format=%(refname)', `refs/bismuth/run-${id}`])
        expect(new TextDecoder().decode(pin.out).trim()).toBe(`refs/bismuth/run-${id}`)
        const tree = new TextDecoder().decode((await gitRaw(vault, ['ls-tree', '-r', '--name-only', `refs/bismuth/run-${id}`])).out)
        for (const f of r.undone!.files)
            for (const e of f.edits) for (const sha of [e.before, e.after]) if (sha) expect(tree).toContain(sha)
    }
    await undoRun(vault, id)
    expect(seen).toBe(true)
    const after = await rec(vault, id)
    expect(after.undone?.applying).toBeUndefined()
    expect(after.undone?.files.length).toBe(2)
})

test('redo reverses the put back and keeps edits made between; undo, redo, undo works', async () => {
    const base = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n'
    const vault = await vaultWith({ 'n.md': base, 'del.md': 'to be deleted', 'k.md': 'k' })
    const run1 = base.replace('l2', 'RUN')
    const id = await recorded(vault, () => {
        put(vault, 'n.md', run1)
        put(vault, 'added.md', 'added by run')
        rmSync(join(vault, 'del.md'))
    })
    await undoRun(vault, id)
    expect(read(vault, 'n.md')).toBe(base)
    expect(read(vault, 'del.md')).toBe('to be deleted')
    expect(existsSync(join(vault, 'added.md'))).toBe(false)
    // the person edits while it is put back
    put(vault, 'n.md', base.replace('l9', 'MINE'))
    const redo = await redoRun(vault, id)
    expect(redo.left).toEqual([])
    expect(read(vault, 'n.md')).toBe(run1.replace('l9', 'MINE'))
    expect(read(vault, 'added.md')).toBe('added by run')
    expect(existsSync(join(vault, 'del.md'))).toBe(false)
    expect((await rec(vault, id)).undone).toBeUndefined()
    // and again
    const again = await undoRun(vault, id)
    expect(again.left).toEqual([])
    expect(read(vault, 'n.md')).toBe(base.replace('l9', 'MINE'))
    expect(read(vault, 'del.md')).toBe('to be deleted')
    expect(existsSync(join(vault, 'added.md'))).toBe(false)
})

test('killed halfway, run again: it finishes and redo still restores everything', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0', 'c.md': 'c0' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1')
        put(vault, 'b.md', 'b1')
        put(vault, 'c.md', 'c1')
        put(vault, 'new.md', 'created')
    })
    undoHooks.afterFile = n => {
        if (n === 1) throw new Error('killed')
    }
    await expect(undoRun(vault, id)).rejects.toThrow('killed')
    const mid = await rec(vault, id)
    expect(mid.undone?.applying).toBe(true)
    expect(mid.undone?.files.length).toBe(4)
    delete undoHooks.afterFile
    const res = await undoRun(vault, id)
    expect(res.already.length).toBe(1) // the one that was done
    expect(res.changed.length).toBe(3)
    for (const [f, v] of [['a.md', 'a0'], ['b.md', 'b0'], ['c.md', 'c0']] as const) expect(read(vault, f)).toBe(v)
    expect(existsSync(join(vault, 'new.md'))).toBe(false)
    const done = await rec(vault, id)
    expect(done.undone?.applying).toBeUndefined()
    expect(done.undone?.files.length).toBe(4)
    await redoRun(vault, id)
    for (const [f, v] of [['a.md', 'a1'], ['b.md', 'b1'], ['c.md', 'c1'], ['new.md', 'created']] as const) expect(read(vault, f)).toBe(v)
})

test('what the person did with a file that a killed try had done stays: restored from the trash, or edited', async () => {
    const vault = await vaultWith({ 'a.md': 'one\ntwo\nthree\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'one\nRUN\nthree\n')
        for (const n of ['x', 'y', 'z']) put(vault, `${n}.md`, `made ${n}`)
    })
    const left = () => ['x', 'y', 'z'].filter(n => existsSync(join(vault, `${n}.md`)))
    // killed once a.md and one of the made files are done
    undoHooks.afterFile = () => {
        if (left().length < 3 && read(vault, 'a.md').includes('two')) throw new Error('killed')
    }
    await expect(undoRun(vault, id)).rejects.toThrow('killed')
    const gone = ['x', 'y', 'z'].filter(n => !left().includes(n))
    expect(gone.length).toBeGreaterThan(0)
    // the person wants the run's version of both after all
    for (const n of gone) await moveEntry(vault, `.trash/${trashed(vault).find(t => t.endsWith(`-${n}.md`))}`, `${n}.md`)
    put(vault, 'a.md', 'one\nRUN\nthree\n')
    // killed once more, after one file, and what the first try had noted still counts
    undoHooks.afterFile = () => {
        throw new Error('killed again')
    }
    if (left().length > gone.length + 1) await expect(undoRun(vault, id)).rejects.toThrow('killed again')
    delete undoHooks.afterFile
    const res = await undoRun(vault, id)
    expect(res.left).toEqual([])
    expect(left()).toEqual(gone)
    expect(read(vault, 'a.md')).toBe('one\nRUN\nthree\n')
    expect((await rec(vault, id)).undone?.applying).toBeUndefined()
    // the note is gone with the try: put back, redone and put back again, all of it goes
    expect(readdirSync(runsDir(join(vault, '.daemon'))).filter(n => n.endsWith('.done'))).toEqual([])
    await redoRun(vault, id)
    await undoRun(vault, id)
    expect(left()).toEqual([])
    expect(read(vault, 'a.md')).toBe('one\ntwo\nthree\n')
})

test('a file that a killed redo brought back and the person deleted stays deleted, and a moved one stays where it is', async () => {
    const vault = await vaultWith({ 'k.md': 'k', 'old/note.md': 'a note with some words of its own' })
    const id = await recorded(vault, () => {
        put(vault, 'x.md', 'made x')
        put(vault, 'y.md', 'made y')
        mkdirSync(join(vault, 'new'))
        renameSync(join(vault, 'old/note.md'), join(vault, 'new/note.md'))
    })
    await undoRun(vault, id)
    const isThere = (rel: string) => existsSync(join(vault, rel))
    undoHooks.afterFile = () => {
        if (isThere('new/note.md') && (isThere('x.md') || isThere('y.md'))) throw new Error('killed')
    }
    await expect(redoRun(vault, id)).rejects.toThrow('killed')
    delete undoHooks.afterFile
    const done = ['x.md', 'y.md'].filter(isThere)
    for (const rel of done) await moveEntry(vault, rel, `.trash/9-${rel}`)
    await moveEntry(vault, 'new/note.md', 'old/note.md')
    await redoRun(vault, id)
    for (const rel of ['x.md', 'y.md']) expect(isThere(rel)).toBe(!done.includes(rel))
    expect(isThere('old/note.md')).toBe(true)
    expect(isThere('new/note.md')).toBe(false)
})

test('a note of what was done that is damaged or cannot be read stops no put back', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1')
        put(vault, 'b.md', 'b1')
    })
    undoHooks.afterFile = () => {
        throw new Error('killed')
    }
    await expect(undoRun(vault, id)).rejects.toThrow('killed')
    delete undoHooks.afterFile
    writeFileSync(join(runsDir(join(vault, '.daemon')), `${id}.done`), '\n["undo","vault\\u0000zz.md"]\n["undo",7,null]\n{"half')
    await undoRun(vault, id)
    expect(read(vault, 'a.md') + read(vault, 'b.md')).toBe('a0b0')
})

test.skipIf(process.platform === 'win32')('what a script put in the place of the note is not written to, and stops no put back', async () => {
    const outside = join(tempDir('bismuth-undo-out-'), 'mine')
    const plant: Record<string, (at: string) => void> = {
        'a link': at => symlinkSync(outside, at),
        'a second name': at => linkSync(outside, at),
        'a pipe': at => void Bun.spawnSync(['mkfifo', at]),
        'a folder': at => mkdirSync(join(at, 'in it'), { recursive: true }),
    }
    for (const [what, make] of Object.entries(plant)) {
        writeFileSync(outside, 'my own')
        const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0', 'c.md': 'c0' })
        const id = await recorded(vault, () => ['a', 'b', 'c'].forEach(n => put(vault, `${n}.md`, `${n}1`)))
        const at = join(runsDir(join(vault, '.daemon')), `${id}.done`)
        make(at)
        // the first try is cut short with it there again
        undoHooks.afterFile = () => {
            rmSync(at, { force: true, recursive: true })
            make(at)
            throw new Error('killed')
        }
        await expect(undoRun(vault, id)).rejects.toThrow('killed')
        delete undoHooks.afterFile
        await undoRun(vault, id)
        expect([what, read(vault, 'a.md') + read(vault, 'b.md') + read(vault, 'c.md')]).toEqual([what, 'a0b0c0'])
        expect([what, readFileSync(outside, 'utf8'), existsSync(at)]).toEqual([what, 'my own', false])
    }
}, 30_000)

test('a note of an older put back of the run says nothing of this one', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' })
    const id = await recorded(vault, () => ['a', 'b'].forEach(n => put(vault, `${n}.md`, `${n}1`)))
    undoHooks.afterFile = () => {
        throw new Error('killed')
    }
    await expect(undoRun(vault, id)).rejects.toThrow('killed')
    delete undoHooks.afterFile
    put(vault, 'a.md', 'a1')
    put(vault, 'b.md', 'b1')
    writeFileSync(join(runsDir(join(vault, '.daemon')), `${id}.done`), '["undo","2020-01-01T00:00:00.000Z","vault\\u0000a.md","vault\\u0000b.md"]\n')
    await undoRun(vault, id)
    expect(read(vault, 'a.md') + read(vault, 'b.md')).toBe('a0b0')
})

test('a file changed between the read and the write is left', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1')
        put(vault, 'b.md', 'b1')
    })
    undoHooks.afterFile = n => {
        if (n === 1) put(vault, 'b.md', 'b1 and I typed')
    }
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual(['a.md'])
    expect(res.left).toEqual([{ path: 'b.md', reason: 'conflict' }])
    expect(read(vault, 'b.md')).toBe('b1 and I typed')
    // the plan it did not carry out is not in the record, so redo cannot disturb b.md
    const r = await rec(vault, id)
    expect(r.undone?.files.map(f => f.path)).toEqual(['a.md'])
    await redoRun(vault, id)
    expect(read(vault, 'b.md')).toBe('b1 and I typed')
    expect(read(vault, 'a.md')).toBe('a1')
})

test('two put backs at once: one wins, the other gets 409', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const id = await recorded(vault, () => put(vault, 'a.md', 'a1'))
    const [x, y] = await Promise.allSettled([undoRun(vault, id), undoRun(vault, id)])
    const ok = [x, y].filter(s => s.status === 'fulfilled')
    const bad = [x, y].filter(s => s.status === 'rejected') as PromiseRejectedResult[]
    expect(ok.length).toBe(1)
    expect(bad.length).toBe(1)
    expect(bad[0]!.reason.statusCode).toBe(409)
    expect(read(vault, 'a.md')).toBe('a0')
    // a second, later one is 409 as well: it is put back already
    await expect(undoRun(vault, id)).rejects.toMatchObject({ code: 'ECONFLICT', statusCode: 409 })
})

test('unknown run is 404; redo with nothing put back is 409', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    await expect(undoRun(vault, 'nope')).rejects.toMatchObject({ statusCode: 404 })
    await expect(redoRun(vault, 'nope')).rejects.toMatchObject({ statusCode: 404 })
    const id = await recorded(vault, () => put(vault, 'a.md', 'a1'))
    await expect(redoRun(vault, id)).rejects.toMatchObject({ statusCode: 409 })
})

test('a live run is 409; a run the daemon died in can be put back', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'live' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    await run.toolFinished('t')
    expect((await rec(vault, run.id)).endedAt).toBeUndefined()
    await expect(undoRun(vault, run.id)).rejects.toMatchObject({ statusCode: 409 })
    expect(read(vault, 'a.md')).toBe('a1')
    recordingEnded(vault, run.id) // the daemon died: nothing is recording any more
    const res = await undoRun(vault, run.id)
    expect(res.changed).toEqual(['a.md'])
    expect(read(vault, 'a.md')).toBe('a0')
    clearRecordings(vault)
})

test('files other than the run\'s own are never touched', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'other.md': 'o0' })
    const id = await recorded(vault, () => put(vault, 'a.md', 'a1'))
    const r = await rec(vault, id)
    r.others.push({ area: 'vault', path: 'other.md', edits: [{ before: r.files[0]!.edits[0]!.before, after: r.files[0]!.edits[0]!.after }] })
    await writeRun(join(vault, '.daemon'), r)
    await undoRun(vault, id)
    expect(read(vault, 'other.md')).toBe('o0')
})

// -- the person's files a run's record does not name ------------------------------------------

const pdf = (tag: string): Uint8Array => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, ...Buffer.from(tag)])

/** Every file of the vault but the machinery, as text. */
function tree(vault: string, dir = ''): Record<string, string> {
    const out: Record<string, string> = {}
    for (const e of readdirSync(join(vault, dir), { withFileTypes: true })) {
        const rel = dir ? `${dir}/${e.name}` : e.name
        if (rel === '.git' || rel === '.trash' || rel === '.daemon') continue
        if (e.isDirectory()) Object.assign(out, tree(vault, rel))
        else out[rel] = readFileSync(join(vault, rel), 'latin1')
    }
    return out
}

async function withGcal(fn: () => Promise<void>): Promise<void> {
    const prior = process.env.BISMUTH_GCAL_DIR
    process.env.BISMUTH_GCAL_DIR = tempDir('bismuth-gcal-undo-')
    try {
        await fn()
    } finally {
        if (prior === undefined) delete process.env.BISMUTH_GCAL_DIR
        else process.env.BISMUTH_GCAL_DIR = prior
    }
}
const syncedAt = (vault: string): string[] =>
    Object.keys(readManifest().bases).map(k => k.slice(manifestKey(vault, '').length))

test('a move is not put back over ink: both drawings keep their bytes and the file is left', async () => {
    const vault = await vaultWith({ 'p.pdf': pdf('p'), 'p.pdf.draw': 'ORIGINAL INK' })
    const id = await recorded(vault, () => {
        mkdirSync(join(vault, 'sub'))
        renameSync(join(vault, 'p.pdf'), join(vault, 'sub/p.pdf'))
    })
    put(vault, 'sub/p.pdf.draw', 'NEW INK')
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual([])
    expect(res.left.map(l => `${l.path}:${l.reason}`).sort()).toEqual(['p.pdf:exists', 'sub/p.pdf:exists'])
    expect(read(vault, 'p.pdf.draw')).toBe('ORIGINAL INK')
    expect(read(vault, 'sub/p.pdf.draw')).toBe('NEW INK')
    expect(existsSync(join(vault, 'sub/p.pdf'))).toBe(true)
})

test('ink and notes the person added travel with a file that moves back, are named, and move again on redo', async () => {
    const vault = await vaultWith({ 'p.pdf': pdf('p') })
    const id = await recorded(vault, () => {
        mkdirSync(join(vault, 'sub'))
        renameSync(join(vault, 'p.pdf'), join(vault, 'sub/p.pdf'))
    })
    put(vault, 'sub/p.pdf.draw', 'MY INK')
    put(vault, 'sub/p.pdf.md', 'my notes')
    const paths = ['p.pdf', 'p.pdf.draw', 'p.pdf.md', 'sub/p.pdf', 'sub/p.pdf.draw', 'sub/p.pdf.md']
    expect(await runWritePaths(vault, id)).toEqual(expect.arrayContaining(paths))
    const res = await undoRun(vault, id)
    expect(res.left).toEqual([])
    expect(res.changed.sort()).toEqual(paths)
    expect(read(vault, 'p.pdf.draw')).toBe('MY INK')
    expect(read(vault, 'p.pdf.md')).toBe('my notes')
    expect(existsSync(join(vault, 'sub'))).toBe(false)
    put(vault, 'p.pdf.draw', 'MORE INK')
    expect((await redoRun(vault, id)).left).toEqual([])
    expect(read(vault, 'sub/p.pdf.draw')).toBe('MORE INK')
    expect(read(vault, 'sub/p.pdf.md')).toBe('my notes')
    expect(existsSync(join(vault, 'p.pdf.draw'))).toBe(false)
})

test('a pdf the run created stays when the person added notes or ink to it', async () => {
    for (const side of ['n.pdf.md', 'n.pdf.draw']) {
        const vault = await vaultWith({ 'k.md': 'k' })
        const id = await recorded(vault, () => put(vault, 'n.pdf', pdf('n')))
        put(vault, side, 'MINE')
        const res = await undoRun(vault, id)
        expect(res).toEqual({ changed: [], already: [], left: [{ path: 'n.pdf', reason: 'edited' }] })
        expect(read(vault, side)).toBe('MINE')
        expect(existsSync(join(vault, 'n.pdf'))).toBe(true)
        expect(trashed(vault)).toEqual([])
    }
})

test('a pdf and its notes that the run both made, or both moved, go back and come again whole', async () => {
    const vault = await vaultWith({ 'k.md': 'k', 'm.pdf': pdf('m'), 'm.pdf.md': 'notes of m', 'm.pdf.draw': 'ink of m' })
    const before = tree(vault)
    const id = await recorded(vault, () => {
        put(vault, 'n.pdf', pdf('n'))
        put(vault, 'n.pdf.md', 'summary')
        mkdirSync(join(vault, 'sub'))
        for (const f of ['m.pdf', 'm.pdf.md', 'm.pdf.draw']) renameSync(join(vault, f), join(vault, 'sub', f))
    })
    const after = tree(vault)
    const res = await undoRun(vault, id)
    expect(res.left).toEqual([])
    expect(res.already).toEqual([])
    expect(tree(vault)).toEqual(before)
    const redo = await redoRun(vault, id)
    expect(redo.left).toEqual([])
    expect(redo.already).toEqual([])
    expect(tree(vault)).toEqual(after)
})

test('two moved files with the same bytes go back to their own names, each with its own ink', async () => {
    const vault = await vaultWith({ 'a.pdf': pdf('x'), 'b.pdf': pdf('x') })
    const id = await recorded(vault, () => {
        mkdirSync(join(vault, 's'))
        renameSync(join(vault, 'a.pdf'), join(vault, 's/aa.pdf'))
        renameSync(join(vault, 'b.pdf'), join(vault, 's/b.pdf'))
    })
    put(vault, 's/b.pdf.draw', 'ink of b')
    // the pair that only the bytes match comes before the one that the name settles
    const r = await rec(vault, id)
    const order = ['s/aa.pdf', 'b.pdf', 'a.pdf', 's/b.pdf']
    r.files.sort((x, y) => order.indexOf(x.path) - order.indexOf(y.path))
    await writeRun(join(vault, '.daemon'), r)
    expect((await undoRun(vault, id)).left).toEqual([])
    expect(read(vault, 'b.pdf.draw')).toBe('ink of b')
    expect(Object.keys(tree(vault)).sort()).toEqual(['a.pdf', 'b.pdf', 'b.pdf.draw'])
})

test('an inbox page the person answered stays, its answer with it', async () => {
    for (const side of ['.state/ask.json', '.triggers/ask']) {
        const vault = await vaultWith({ 'k.md': 'k' })
        const id = await recorded(vault, () => put(vault, '.daemon/pages/ask.md', '---\ntitle: ask\n---\nsend it?\n'))
        expect((await rec(vault, id)).files.map(f => f.path)).toEqual(['.daemon/pages/ask.md'])
        put(vault, `.daemon/pages/${side}`, '{"status":"working"}')
        expect((await undoRun(vault, id)).left).toEqual([{ path: '.daemon/pages/ask.md', reason: 'edited' }])
        expect(existsSync(join(vault, '.daemon/pages/ask.md'))).toBe(true)
        expect(read(vault, `.daemon/pages/${side}`)).toBe('{"status":"working"}')
    }
})

test('an empty folder the person already had is not removed', async () => {
    const vault = await vaultWith({ 'k.md': 'k' })
    mkdirSync(join(vault, 'Inbox'))
    await Bun.sleep(20)
    const id = await recorded(vault, () => put(vault, 'Inbox/new/a.md', 'x'))
    await undoRun(vault, id)
    expect(readdirSync(join(vault, 'Inbox'))).toEqual([])
})

// -- names that differ only by case -----------------------------------------------------------

const caseBlind = ((): boolean => {
    const dir = tempDir('bismuth-case-')
    writeFileSync(join(dir, 'a'), '')
    return existsSync(join(dir, 'A'))
})()

/** A record that holds exactly these edits (contents, null = not there), built by hand: the recorder
 *  reads a rename by case as no change of name, another git can read it as a delete and an add. */
async function recordOf(vault: string, files: [string, string | null, string | null][]): Promise<string> {
    const id = await recorded(vault, () => {})
    const r = await rec(vault, id)
    const store = (c: string | null) => (c === null ? null : writeBlob(vault, 'vault', Buffer.from(c)))
    for (const [path, before, after] of files)
        r.files.push({ area: 'vault', path, edits: [{ before: await store(before), after: await store(after) }] })
    await writeRun(join(vault, '.daemon'), r)
    return id
}

test.skipIf(!caseBlind)('a rename by case only is not recorded, and nothing happens to the note', async () => {
    for (const backedUp of [true, false]) {
        const vault = await vaultWith({ 'k.md': 'k', ...(backedUp && { 'Draft.md': 'MY DRAFT' }) })
        if (!backedUp) put(vault, 'Draft.md', 'MY DRAFT')
        put(vault, 'Draft.md.draw', 'MY INK')
        const id = await recorded(vault, () => renameSync(join(vault, 'Draft.md'), join(vault, 'draft.md')))
        expect((await rec(vault, id)).files).toEqual([])
        expect(await undoRun(vault, id)).toEqual({ changed: [], already: [], left: [] })
        await expect(redoRun(vault, id)).rejects.toMatchObject({ statusCode: 409 })
        expect(tree(vault)).toEqual({ 'k.md': 'k', 'draft.md': 'MY DRAFT', 'Draft.md.draw': 'MY INK' })
        expect(trashed(vault)).toEqual([])
    }
})

test.skipIf(!caseBlind)('a note renamed by case and edited gets its text back under the name it has', async () => {
    for (const shape of ['recorded', 'a delete and an add'] as const) {
        const vault = await vaultWith({ 'k.md': 'k' })
        put(vault, 'Draft.md', 'one\ntwo\nthree\nfour\n')
        const change = () => {
            renameSync(join(vault, 'Draft.md'), join(vault, 'draft.md'))
            put(vault, 'draft.md', 'ONE\ntwo\nthree\nfour\n')
        }
        let id: string
        if (shape === 'recorded') {
            id = await recorded(vault, change)
            expect((await rec(vault, id)).files.map(f => f.path)).toEqual(['Draft.md'])
        } else {
            change()
            id = await recordOf(vault, [
                ['Draft.md', 'one\ntwo\nthree\nfour\n', null],
                ['draft.md', null, 'ONE\ntwo\nthree\nfour\n'],
            ])
        }
        put(vault, 'draft.md.draw', 'MY INK')
        const rest = { 'k.md': 'k', 'draft.md.draw': 'MY INK' }
        for (let round = 0; round < 2; round++) {
            expect((await undoRun(vault, id)).left).toEqual([])
            expect(tree(vault)).toEqual({ ...rest, 'draft.md': 'one\ntwo\nthree\nfour\n' })
            expect((await redoRun(vault, id)).left).toEqual([])
            expect(tree(vault)).toEqual({ ...rest, 'draft.md': 'ONE\ntwo\nthree\nfour\n' })
        }
        put(vault, 'draft.md', 'ONE\ntwo\nthree\nmine\n') // edited since, elsewhere
        expect((await undoRun(vault, id)).left).toEqual([])
        expect(tree(vault)).toEqual({ ...rest, 'draft.md': 'one\ntwo\nthree\nmine\n' })
        expect((await redoRun(vault, id)).left).toEqual([])
        put(vault, 'draft.md', 'my own line\ntwo\n') // and in the same line
        expect((await undoRun(vault, id)).changed).toEqual([])
        expect(tree(vault)).toEqual({ ...rest, 'draft.md': 'my own line\ntwo\n' })
        expect(trashed(vault)).toEqual([])
    }
})

test.skipIf(!caseBlind)('a rename by case recorded as a delete and an add goes back as a rename, never to the trash', async () => {
    const vault = await vaultWith({ 'k.md': 'k' })
    put(vault, 'draft.md', 'MY DRAFT')
    const id = await recordOf(vault, [
        ['Draft.md', 'MY DRAFT', null],
        ['draft.md', null, 'MY DRAFT'],
    ])
    for (let round = 0; round < 2; round++) {
        const res = await undoRun(vault, id)
        expect(res.left).toEqual([])
        expect(res.changed.sort()).toEqual(['Draft.md', 'draft.md'])
        expect(tree(vault)).toEqual({ 'k.md': 'k', 'Draft.md': 'MY DRAFT' })
        expect((await redoRun(vault, id)).left).toEqual([])
        expect(tree(vault)).toEqual({ 'k.md': 'k', 'draft.md': 'MY DRAFT' })
    }
    // renamed back by hand: nothing left to do
    renameSync(join(vault, 'draft.md'), join(vault, 'Draft.md'))
    expect(await undoRun(vault, id)).toMatchObject({ changed: [], left: [] })
    // renamed, and edited by the person since: the note stays as it is
    renameSync(join(vault, 'Draft.md'), join(vault, 'draft.md'))
    put(vault, 'draft.md', 'MY DRAFT, longer')
    expect(await undoRun(vault, id)).toMatchObject({ changed: [], already: [] })
    expect(tree(vault)).toEqual({ 'k.md': 'k', 'draft.md': 'MY DRAFT, longer' })
    expect(trashed(vault)).toEqual([])
})

test.skipIf(!caseBlind)('a rename by case of a folder, or of a note or pdf with ink beside it, loses nothing', async () => {
    const before: Record<string, string> = { 'Dir/a.md': 'WORDS', 'P.pdf': 'pdf', 'N.md': 'note' }
    const renames: [string, string, string, string][] = [
        ['Dir', 'dir', 'Dir/a.md', 'dir/a.md'],
        ['P.pdf', 'p.pdf', 'P.pdf', 'p.pdf'],
        ['N.md', 'n.md', 'N.md', 'n.md'],
    ]
    for (const byHand of [false, true])
        for (const [from, to, gone, added] of renames) {
            const vault = await vaultWith({ 'k.md': 'k' })
            put(vault, gone, before[gone]!)
            const move = () => renameSync(join(vault, from), join(vault, to))
            let id: string
            if (byHand) {
                move()
                id = await recordOf(vault, [
                    [gone, before[gone]!, null],
                    [added, null, before[gone]!],
                ])
            } else id = await recorded(vault, move)
            put(vault, `${added}.draw`, 'MY INK')
            const now = { 'k.md': 'k', [added]: before[gone]!, [`${added}.draw`]: 'MY INK' }
            const res = await undoRun(vault, id)
            expect(res.changed).toEqual([])
            if (byHand) expect(res.left.length).toBeGreaterThan(0)
            expect(tree(vault)).toEqual(now)
            await expect(redoRun(vault, id)).rejects.toMatchObject({ statusCode: 409 })
            expect(tree(vault)).toEqual(now)
            expect(trashed(vault)).toEqual([])
        }
})

test.skipIf(!caseBlind)('a synced base renamed by case since the run made it keeps its sync state', async () => {
    await withGcal(async () => {
        const vault = await vaultWith({ 'k.md': 'k' })
        const id = await recorded(vault, () => put(vault, 'cal.base.jsonl', '{"view":"calendar"}\n{"id":"row-1"}\n'))
        renameSync(join(vault, 'cal.base.jsonl'), join(vault, 'Cal.base.jsonl'))
        const sync = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok' }
        writeManifest({ bases: { [manifestKey(vault, 'Cal.base.jsonl')]: sync } })
        await undoRun(vault, id)
        expect(syncedAt(vault).map(p => p.replace(/\d+/, 'N'))).toEqual(['.trash/N-Cal.base.jsonl'])
        expect((await redoRun(vault, id)).left).toEqual([])
        expect(syncedAt(vault)).toEqual(Object.keys(tree(vault)).filter(p => p !== 'k.md'))
    })
})

// -- google sync state ------------------------------------------------------------------------

// the second name is as long as a disk takes, and shortened in the trash
test.each(['cal.base.jsonl', `${'c'.repeat(244)}.base.jsonl`])('the synced base %s the run made keeps its sync state through put back, redo and put back', async name => {
    await withGcal(async () => {
        const vault = await vaultWith({ 'k.md': 'k' })
        const id = await recorded(vault, () => put(vault, name, '{"view":"calendar"}\n{"id":"row-1"}\n'))
        const sync = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok' }
        writeManifest({ bases: { [manifestKey(vault, name)]: sync } })
        for (let round = 0; round < 2; round++) {
            await undoRun(vault, id)
            expect(syncedAt(vault).map(p => p.replace(/\d+/, 'N'))).toEqual([`.trash/N-${trashName(name)}`])
            expect((await redoRun(vault, id)).left).toEqual([])
            expect(read(vault, name)).toContain('row-1')
            expect(syncedAt(vault)).toEqual([name])
        }
        expect(Object.values(readManifest().bases)).toEqual([sync])
    })
})

test('a long synced base that the trash has in another accent form keeps its sync state through a redo', async () => {
    await withGcal(async () => {
        const name = `${'é'.repeat(76).normalize('NFC')}.base.jsonl`
        const vault = await vaultWith({ 'k.md': 'k' })
        const id = await recorded(vault, () => put(vault, name, '{"view":"calendar"}\n{"id":"row-1"}\n'))
        const sync = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok' }
        writeManifest({ bases: { [manifestKey(vault, name)]: sync } })
        await undoRun(vault, id)
        // on a Mac the disk may have the name with loose accents, which is longer and so cut there
        const [there] = syncedAt(vault)
        const asOnMac = `.trash/1-${trashName(name.normalize('NFD'))}`
        expect(asOnMac.normalize('NFC')).not.toContain(name)
        renameSync(join(vault, there!), join(vault, asOnMac))
        writeManifest({ bases: { [manifestKey(vault, asOnMac)]: sync } })
        expect((await redoRun(vault, id)).left).toEqual([])
        expect(syncedAt(vault)).toEqual([name])
    })
})

test('a synced base the run renamed and changed is left, never doubled', async () => {
    await withGcal(async () => {
        const row = '{"id":"row-1","title":"dentist"}\n'
        const vault = await vaultWith({ 'cal.base.jsonl': `{"view":"calendar"}\n${row}` })
        const sync = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok' }
        for (const later of ['by the run', 'by the person']) {
            put(vault, 'cal.base.jsonl', `{"view":"calendar"}\n${row}`)
            const grow = () => put(vault, 'work.base.jsonl', `{"view":"calendar"}\n${row}{"id":"row-2"}\n`)
            const id = await recorded(vault, () => {
                renameSync(join(vault, 'cal.base.jsonl'), join(vault, 'work.base.jsonl'))
                if (later === 'by the run') grow()
            })
            writeManifest({ bases: { [manifestKey(vault, 'work.base.jsonl')]: sync } })
            if (later === 'by the person') grow()
            const res = await undoRun(vault, id)
            expect(res.changed).toEqual([])
            expect(res.left.length).toBe(2)
            expect(Object.keys(tree(vault))).toEqual(['work.base.jsonl'])
            expect(syncedAt(vault)).toEqual(['work.base.jsonl'])
            rmSync(join(vault, 'work.base.jsonl'))
        }
    })
})

// -- files the run moved ----------------------------------------------------------------------

const NOTE = 'milk and eggs\ncall the dentist\nbuy stamps\n'
/** Move a file as the app does, its ink and companion note along. */
const mv = (vault: string, from: string, to: string): void => {
    mkdirSync(join(vault, to, '..'), { recursive: true })
    moveEntry(vault, from, to)
}
const reasons = (l: { path: string; reason: string }[]): string[] => l.map(x => `${x.path}:${x.reason}`).sort()
/** Run `fn` killed after each file in turn until it gets through. */
async function killedEverywhere(fn: () => Promise<unknown>): Promise<void> {
    for (let at = 1; ; at++) {
        undoHooks.afterFile = n => {
            if (n === at) throw new Error('killed')
        }
        try {
            await fn()
            return
        } catch (e) {
            if ((e as Error).message !== 'killed') throw e
        } finally {
            delete undoHooks.afterFile
        }
    }
}

test('a moved file that was edited since moves back with the edits, and forward again on redo', async () => {
    const vault = await vaultWith({ 'n.md': NOTE, 'p.pdf': pdf('p'), 'p.pdf.md': 'about p\n', 'd/a.md': 'aa one\n', 'd/b.md': 'bb two\n' })
    const id = await recorded(vault, () => {
        mv(vault, 'n.md', 'S/n.md')
        mv(vault, 'p.pdf', 'S/p.pdf')
        mkdirSync(join(vault, 'S/in'), { recursive: true })
        renameSync(join(vault, 'd'), join(vault, 'S/in/d'))
    })
    put(vault, 'S/n.md', `${NOTE}my own line\n`)
    put(vault, 'S/n.md.draw', 'MY INK')
    put(vault, 'S/p.pdf', pdf('p and my highlight'))
    put(vault, 'S/p.pdf.md', 'nothing like it was') // it belongs to the pdf, whatever it says
    put(vault, 'S/p.pdf.draw', 'INK OF P')
    put(vault, 'S/in/d/b.md', 'bb two and mine\n')
    const moved = tree(vault)
    const back = Object.fromEntries(Object.entries(moved).map(([f, t]) => [f.replace('S/in/', '').replace('S/', ''), t]))
    const all = [...Object.keys(moved), ...Object.keys(back)].sort()
    expect(await runWritePaths(vault, id)).toEqual(expect.arrayContaining(all))
    const res = await undoRun(vault, id)
    expect(res.left).toEqual([])
    expect(res.changed.sort()).toEqual(all)
    expect(tree(vault)).toEqual(back)
    put(vault, 'n.md', `${NOTE}my own line\nand another\n`)
    expect(await runWritePaths(vault, id)).toEqual(expect.arrayContaining(all))
    expect((await redoRun(vault, id)).left).toEqual([])
    expect(tree(vault)).toEqual({ ...moved, 'S/n.md': `${NOTE}my own line\nand another\n` })
    expect((await rec(vault, id)).undone).toBeUndefined()
    expect(trashed(vault)).toEqual([])
})

test('a moved and edited file survives a put back and a redo killed after any file', async () => {
    const vault = await vaultWith({ 'n.md': NOTE, 'p.pdf': pdf('p'), 'p.pdf.md': 'about p\n', 'e.md': 'e0\n' })
    const id = await recorded(vault, () => {
        mv(vault, 'n.md', 'S/n.md')
        mv(vault, 'p.pdf', 'S/p.pdf')
        put(vault, 'e.md', 'e1\n')
    })
    put(vault, 'S/n.md', `${NOTE}mine\n`)
    put(vault, 'S/p.pdf.md', 'about p\nmine\n')
    const moved = tree(vault)
    for (let round = 0; round < 2; round++) {
        await killedEverywhere(async () => expect((await undoRun(vault, id)).left).toEqual([]))
        expect(tree(vault)).toEqual({
            'n.md': `${NOTE}mine\n`,
            'p.pdf': moved['S/p.pdf']!,
            'p.pdf.md': 'about p\nmine\n',
            'e.md': 'e0\n',
        })
        await killedEverywhere(async () => expect((await redoRun(vault, id)).left).toEqual([]))
        expect(tree(vault)).toEqual(moved)
    }
}, 60_000)

test('a moved file that was moved on or deleted since stays so, and both its rows say so', async () => {
    for (const how of ['moved on', 'deleted'] as const) {
        const vault = await vaultWith({ 'n.md': NOTE, 'e.md': 'e0\n' })
        const id = await recorded(vault, () => {
            mv(vault, 'n.md', 'S/n.md')
            put(vault, 'e.md', 'e1\n')
        })
        if (how === 'moved on') mv(vault, 'S/n.md', 'mine/n.md')
        else rmSync(join(vault, 'S/n.md'))
        const mine: Record<string, string> = how === 'moved on' ? { 'mine/n.md': NOTE } : {}
        const res = await undoRun(vault, id)
        expect({ ...res, left: reasons(res.left) }).toEqual({ changed: ['e.md'], already: [], left: ['S/n.md:moved', 'n.md:moved'] })
        expect(tree(vault)).toEqual({ ...mine, 'e.md': 'e0\n' })
        expect((await redoRun(vault, id)).left).toEqual([])
        expect(tree(vault)).toEqual({ ...mine, 'e.md': 'e1\n' })
    }
    // and the same while it is put back: redo does not bring a copy either
    const vault = await vaultWith({ 'n.md': NOTE })
    const id = await recorded(vault, () => mv(vault, 'n.md', 'S/n.md'))
    await undoRun(vault, id)
    mv(vault, 'n.md', 'mine/n.md')
    expect(reasons((await redoRun(vault, id)).left)).toEqual(['S/n.md:moved', 'n.md:moved'])
    expect(tree(vault)).toEqual({ 'mine/n.md': NOTE })
}, 60_000)

test('with something new at the old path the moved file stays, its ink and notes with it', async () => {
    const vault = await vaultWith({ 'p.pdf': pdf('p'), 'p.pdf.md': 'about p\n', 'p.pdf.draw': 'INK', 'n.md': NOTE })
    const id = await recorded(vault, () => {
        mv(vault, 'p.pdf', 'S/p.pdf')
        mv(vault, 'n.md', 'S/n.md')
    })
    put(vault, 'p.pdf', pdf('another'))
    put(vault, 'n.md', 'a new note of mine\n')
    const now = tree(vault)
    const res = await undoRun(vault, id)
    expect(res.changed).toEqual([])
    expect(reasons(res.left)).toEqual(
        ['S/n.md', 'S/p.pdf', 'S/p.pdf.draw', 'S/p.pdf.md', 'n.md', 'p.pdf', 'p.pdf.draw', 'p.pdf.md'].map(p => `${p}:exists`).sort(),
    )
    expect(tree(vault)).toEqual(now)
    expect(trashed(vault)).toEqual([])
})

test('a moved file the person moved back by hand, edited or not, is already right', async () => {
    for (const text of [NOTE, `${NOTE}mine\n`]) {
        const vault = await vaultWith({ 'n.md': NOTE })
        const id = await recorded(vault, () => mv(vault, 'n.md', 'S/n.md'))
        mv(vault, 'S/n.md', 'n.md')
        put(vault, 'n.md', text)
        expect(await undoRun(vault, id)).toMatchObject({ changed: [], left: [] })
        expect(tree(vault)).toEqual({ 'n.md': text })
    }
})

test('another file at the new path is not taken for the one the run moved', async () => {
    const vault = await vaultWith({ 'n.md': NOTE })
    const id = await recorded(vault, () => mv(vault, 'n.md', 'S/n.md'))
    mv(vault, 'S/n.md', 'mine/n.md')
    put(vault, 'S/n.md', 'something else altogether\n')
    const now = tree(vault)
    const res = await undoRun(vault, id)
    expect({ ...res, left: reasons(res.left) }).toEqual({ changed: [], already: [], left: ['S/n.md:moved', 'n.md:moved'] })
    expect(tree(vault)).toEqual(now)
})

test('two runs that moved one file are put back in either order without a second copy', async () => {
    for (const first of ['the older', 'the newer'] as const) {
        const vault = await vaultWith({ 'p.pdf': pdf('p'), 'p.pdf.draw': 'INK' })
        const a = await recorded(vault, () => mv(vault, 'p.pdf', 'b/p.pdf'))
        const b = await recorded(vault, () => mv(vault, 'b/p.pdf', 'c/p.pdf'))
        const at = () => Object.keys(tree(vault)).sort()
        if (first === 'the older') {
            expect(reasons((await undoRun(vault, a)).left)).toEqual(['b/p.pdf.draw:moved', 'b/p.pdf:moved', 'p.pdf.draw:moved', 'p.pdf:moved'])
            expect(at()).toEqual(['c/p.pdf', 'c/p.pdf.draw'])
        }
        expect((await undoRun(vault, b)).left).toEqual([])
        expect(at()).toEqual(['b/p.pdf', 'b/p.pdf.draw'])
        expect((await undoRun(vault, a)).left).toEqual([])
        expect(at()).toEqual(['p.pdf', 'p.pdf.draw'])
        expect(reasons((await redoRun(vault, b)).left)).toEqual(['b/p.pdf.draw:moved', 'b/p.pdf:moved', 'c/p.pdf.draw:moved', 'c/p.pdf:moved'])
        expect((await rec(vault, b)).undone?.partial).toBeUndefined() // nothing came back
        expect((await redoRun(vault, a)).left).toEqual([])
        expect((await redoRun(vault, b)).left).toEqual([])
        expect(at()).toEqual(['c/p.pdf', 'c/p.pdf.draw'])
        expect(trashed(vault)).toEqual([])
    }
}, 60_000)

test('a synced base the run moved is never doubled when it was moved on or edited since', async () => {
    await withGcal(async () => {
        const base = '{"view":"calendar"}\n{"id":"row-1","title":"dentist"}\n'
        const sync = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok' }
        for (const how of ['moved on', 'edited'] as const) {
            const vault = await vaultWith({ 'cal.base.jsonl': base })
            writeManifest({ bases: { [manifestKey(vault, 'cal.base.jsonl')]: sync } })
            mkdirSync(join(vault, 'S'))
            mkdirSync(join(vault, 'mine'))
            const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
            await run.toolStarted('t', {})
            await moveEntrySynced(vault, 'cal.base.jsonl', 'S/cal.base.jsonl')
            await run.toolFinished('t')
            await run.finish()
            if (how === 'moved on') await moveEntrySynced(vault, 'S/cal.base.jsonl', 'mine/cal.base.jsonl')
            else put(vault, 'S/cal.base.jsonl', `${base}{"id":"row-2"}\n`)
            const now = tree(vault)
            const res = await undoRun(vault, run.id)
            expect(res.changed).toEqual([])
            expect(new Set(res.left.map(l => l.reason))).toEqual(new Set([how === 'edited' ? 'edited' : 'moved']))
            expect(tree(vault)).toEqual(now)
            expect(syncedAt(vault)).toEqual(Object.keys(now))
        }
    })
})

test('a file the run moved and changed goes back whole, killed anywhere, or both ends stay', async () => {
    const tagged = `---\ntags: [list]\n---\n${NOTE}`
    const make = async (to: string) => {
        const vault = await vaultWith({ 'n.md': NOTE })
        const id = await recorded(vault, () => {
            mv(vault, 'n.md', to)
            put(vault, to, tagged)
        })
        return { vault, id }
    }
    for (const to of ['S/n.md', 'S/a better name.md']) {
        const { vault, id } = await make(to)
        for (let round = 0; round < 2; round++) {
            await killedEverywhere(async () => expect((await undoRun(vault, id)).left).toEqual([]))
            expect(tree(vault)).toEqual({ 'n.md': NOTE })
            await killedEverywhere(async () => expect((await redoRun(vault, id)).left).toEqual([]))
            expect(tree(vault)).toEqual({ [to]: tagged })
        }
        const since: [string, (v: string) => void][] = [
            ['edited', v => put(v, to, `${tagged}mine\n`)],
            ['edited', v => put(v, `${to}.draw`, 'MY INK')],
            ['moved', v => mv(v, to, 'mine/n.md')],
            ['moved', v => rmSync(join(v, to))],
            ['exists', v => put(v, 'n.md', 'a new note of mine\n')],
        ]
        for (const [reason, change] of since) {
            const { vault, id } = await make(to)
            change(vault)
            const now = tree(vault)
            const res = await undoRun(vault, id)
            expect(res.changed).toEqual([])
            expect(reasons(res.left)).toEqual([`${to}:${reason}`, `n.md:${reason}`])
            expect(tree(vault)).toEqual(now)
            expect(trashed(vault)).toEqual([])
        }
    }
}, 60_000)

test('a file edited by the person between the run s move and its later edit stays one file', async () => {
    const vault = await vaultWith({ 'n.md': NOTE })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run.toolStarted('a', {})
    mv(vault, 'n.md', 'S/n.md')
    await run.toolFinished('a')
    put(vault, 'S/n.md', `${NOTE}mine\n`)
    await run.toolStarted('b', {})
    put(vault, 'S/n.md', `# list\n${NOTE}mine\n`)
    await run.toolFinished('b')
    await run.finish()
    expect((await rec(vault, run.id)).files.find(f => f.path === 'S/n.md')?.edits.length).toBe(2)
    expect(reasons((await undoRun(vault, run.id)).left)).toEqual(['S/n.md:edited', 'n.md:edited'])
    expect(tree(vault)).toEqual({ 'S/n.md': `# list\n${NOTE}mine\n` })
})

test('files with the same bytes: one moved, all moved, and blank ones', async () => {
    // only one of two twins moved
    let vault = await vaultWith({ 'a.md': NOTE, 'b.md': NOTE })
    let id = await recorded(vault, () => mv(vault, 'a.md', 'S/a.md'))
    put(vault, 'S/a.md', `${NOTE}mine\n`)
    expect((await undoRun(vault, id)).left).toEqual([])
    expect(tree(vault)).toEqual({ 'a.md': `${NOTE}mine\n`, 'b.md': NOTE })
    // whole folders moved: each copy goes to its own folder
    vault = await vaultWith({ 'x/n.md': NOTE, 'y/n.md': NOTE })
    id = await recorded(vault, () => {
        mkdirSync(join(vault, 'S'))
        renameSync(join(vault, 'x'), join(vault, 'S/x'))
        renameSync(join(vault, 'y'), join(vault, 'S/y'))
    })
    put(vault, 'S/y/n.md', `${NOTE}mine of y\n`)
    expect((await undoRun(vault, id)).left).toEqual([])
    expect(tree(vault)).toEqual({ 'x/n.md': NOTE, 'y/n.md': `${NOTE}mine of y\n` })
    // both renamed, and nothing says which is which: the edited one is not guessed at
    vault = await vaultWith({ 'a.md': NOTE, 'b.md': NOTE })
    id = await recorded(vault, () => {
        mv(vault, 'a.md', 'S/one.md')
        mv(vault, 'b.md', 'S/two.md')
    })
    put(vault, 'S/two.md', `${NOTE}mine\n`)
    const res = await undoRun(vault, id)
    expect(res.left.find(l => l.path === 'S/two.md')?.reason).toBe('edited')
    expect(read(vault, 'S/two.md')).toBe(`${NOTE}mine\n`)
    expect(Object.keys(tree(vault)).length).toBe(2)
    // a blank note deleted and another made: not a move
    vault = await vaultWith({ 'old.md': '', 'k.md': 'k' })
    id = await recorded(vault, () => {
        rmSync(join(vault, 'old.md'))
        put(vault, 'fresh.md', '')
    })
    put(vault, 'fresh.md', 'my words\n')
    expect((await undoRun(vault, id)).left).toEqual([{ path: 'fresh.md', reason: 'edited' }])
    expect(tree(vault)).toEqual({ 'k.md': 'k', 'old.md': '', 'fresh.md': 'my words\n' })
}, 60_000)

test('a file the run copied: the copy goes, or stays when it was edited, and the first is not touched', async () => {
    const vault = await vaultWith({ 'n.md': NOTE, 'm.md': `two\n${NOTE}` })
    const id = await recorded(vault, () => {
        put(vault, 'S/n.md', NOTE)
        put(vault, 'S/m.md', `two\n${NOTE}`)
    })
    put(vault, 'S/m.md', `two\n${NOTE}mine\n`)
    expect(await undoRun(vault, id)).toEqual({ changed: ['S/n.md'], already: [], left: [{ path: 'S/m.md', reason: 'edited' }] })
    expect(tree(vault)).toEqual({ 'n.md': NOTE, 'm.md': `two\n${NOTE}`, 'S/m.md': `two\n${NOTE}mine\n` })
    expect((await redoRun(vault, id)).left).toEqual([])
    expect(read(vault, 'S/n.md')).toBe(NOTE)
})

// -- put back again after a redo that left a file ---------------------------------------------

test('after a redo that left a file the run can be put back again, and redone', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n', 'b.md': 'b0\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1\n')
        put(vault, 'b.md', 'b1\n')
    })
    await undoRun(vault, id)
    put(vault, 'b.md', 'mine\n')
    const left = [{ path: 'b.md', reason: 'conflict' as const }]
    for (let round = 0; round < 2; round++) {
        expect((await redoRun(vault, id)).left).toEqual(left)
        expect((await rec(vault, id)).undone).toMatchObject({ partial: true, left })
        expect(read(vault, 'a.md')).toBe('a1\n')
        expect(await undoRun(vault, id)).toEqual({ changed: ['a.md'], already: [], left })
        const { undone } = await rec(vault, id)
        expect(undone?.partial).toBeUndefined()
        expect(undone?.left).toEqual(left)
        expect(undone?.files.map(f => f.path)).toEqual(['a.md', 'b.md'])
        expect(read(vault, 'a.md')).toBe('a0\n')
        await expect(undoRun(vault, id)).rejects.toMatchObject({ statusCode: 409 })
    }
    // put back again with every file in the way: it stays partly redone, and can be tried again
    await redoRun(vault, id)
    put(vault, 'a.md', 'mine too\n')
    expect((await undoRun(vault, id)).changed).toEqual([])
    expect((await rec(vault, id)).undone?.partial).toBe(true)
    put(vault, 'a.md', 'a1\n')
    expect((await undoRun(vault, id)).changed).toEqual(['a.md'])
    expect(read(vault, 'b.md')).toBe('mine\n')
}, 60_000)

test('a redo that could bring nothing back leaves the run put back', async () => {
    const vault = await vaultWith({ 'b.md': 'b0\n' })
    const id = await recorded(vault, () => put(vault, 'b.md', 'b1\n'))
    await undoRun(vault, id)
    put(vault, 'b.md', 'mine\n')
    await redoRun(vault, id)
    const { undone } = await rec(vault, id)
    expect(undone?.partial).toBeUndefined()
    expect(undone?.left).toEqual([{ path: 'b.md', reason: 'conflict' }])
    await expect(undoRun(vault, id)).rejects.toMatchObject({ statusCode: 409 })
})

// -- killed halfway ---------------------------------------------------------------------------

test('killed after any file, put back and redo both finish when run again', async () => {
    const files = { 'e.md': 'e0\n', 'd.md': 'deleted later', 'm.pdf': pdf('m'), 'm.pdf.md': 'm notes', 'r.md': 'renamed later' }
    const vault = await vaultWith(files)
    const before = tree(vault)
    const id = await recorded(vault, () => {
        put(vault, 'e.md', 'e1\n')
        rmSync(join(vault, 'd.md'))
        put(vault, 'n.pdf', pdf('n'))
        put(vault, 'n.pdf.md', 'n notes')
        mkdirSync(join(vault, 's'))
        for (const f of ['m.pdf', 'm.pdf.md', 'r.md']) renameSync(join(vault, f), join(vault, 's', f))
    })
    put(vault, 's/r.md.draw', 'the person s ink')
    const after = tree(vault)
    const inkBack = { ...before, 'r.md.draw': 'the person s ink' }
    for (let at = 1; at <= 7; at++) {
        const kill = (n: number) => {
            if (n === at) throw new Error('killed')
        }
        undoHooks.afterFile = kill
        await expect(undoRun(vault, id)).rejects.toThrow('killed')
        delete undoHooks.afterFile
        expect((await undoRun(vault, id)).left).toEqual([])
        expect(tree(vault)).toEqual(inkBack)
        undoHooks.afterFile = kill
        await expect(redoRun(vault, id)).rejects.toThrow('killed')
        delete undoHooks.afterFile
        expect((await redoRun(vault, id)).left).toEqual([])
        expect(tree(vault)).toEqual(after)
        expect((await rec(vault, id)).undone).toBeUndefined()
    }
}, 60_000)

test('a file put back before the kill and edited since is still known to redo', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n', 'b.md': 'b0\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1\n')
        put(vault, 'b.md', 'b1\n')
    })
    undoHooks.afterFile = () => {
        throw new Error('killed')
    }
    await expect(undoRun(vault, id)).rejects.toThrow('killed')
    delete undoHooks.afterFile
    expect(read(vault, 'a.md')).toBe('a0\n')
    put(vault, 'a.md', 'mine\n')
    // it was put back already, and what was written in it since is the person's
    expect(await undoRun(vault, id)).toEqual({ changed: ['b.md'], already: ['a.md'], left: [] })
    const redo = await redoRun(vault, id)
    expect(redo.changed).toEqual(['b.md'])
    expect(redo.left).toEqual([{ path: 'a.md', reason: 'conflict' }])
    expect(read(vault, 'a.md')).toBe('mine\n')
})

test('a redo that left a file keeps it, and only it, until it is resolved', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n', 'b.md': 'b0\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1\n')
        put(vault, 'b.md', 'b1\n')
    })
    await undoRun(vault, id)
    put(vault, 'b.md', 'mine\n')
    const first = await redoRun(vault, id)
    expect(first).toEqual({ changed: ['a.md'], already: [], left: [{ path: 'b.md', reason: 'conflict' }] })
    expect((await rec(vault, id)).undone?.files.map(f => f.path)).toEqual(['b.md'])
    put(vault, 'b.md', 'b0\n')
    put(vault, 'a.md', 'a1\nand mine\n')
    expect(await redoRun(vault, id)).toEqual({ changed: ['b.md'], already: [], left: [] })
    expect(read(vault, 'a.md')).toBe('a1\nand mine\n')
    expect((await rec(vault, id)).undone).toBeUndefined()
})

test('temp files a killed put back left are removed, and a very long name works', async () => {
    const long = `${'n'.repeat(250)}.md`
    const vault = await vaultWith({ [`d/${long}`]: 'old', 'd/gone.md': 'g' })
    const id = await recorded(vault, () => {
        put(vault, `d/${long}`, 'new')
        rmSync(join(vault, 'd/gone.md'))
    })
    put(vault, `d/.bismuth-undo-${id}-0.tmp`, 'half')
    put(vault, 'd/.bismuth-undo-other-0.tmp', 'not this run')
    const res = await undoRun(vault, id)
    expect(res.left).toEqual([])
    expect(read(vault, `d/${long}`)).toBe('old')
    expect(readdirSync(join(vault, 'd')).sort()).toEqual(['.bismuth-undo-other-0.tmp', 'gone.md', long])
})

test('a lock is honoured while its process renews it, and taken over once it is dead', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const id = await recorded(vault, () => put(vault, 'a.md', 'a1'))
    const lock = join(runsDir(join(vault, '.daemon')), `${id}.lock`)
    const other = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
    onTestFinished(async () => {
        other.kill()
        await other.exited
    })
    writeFileSync(lock, String(other.pid)) // a living process that is not ours
    await expect(undoRun(vault, id)).rejects.toMatchObject({ statusCode: 409 })
    expect(read(vault, 'a.md')).toBe('a1')
    const old = new Date(Date.now() - 11 * 60_000)
    utimesSync(lock, old, old) // the pid was reused: nobody has renewed it
    expect((await undoRun(vault, id)).changed).toEqual(['a.md'])
    writeFileSync(lock, String(process.pid)) // left by an earlier process with this very pid
    expect((await redoRun(vault, id)).changed).toEqual(['a.md'])
    writeFileSync(lock, '') // another process is between making it and filling it
    await expect(undoRun(vault, id)).rejects.toMatchObject({ statusCode: 409 })
    rmSync(lock)
    expect(readdirSync(runsDir(join(vault, '.daemon')))).toEqual([`${id}.json`])
})

// -- other runs, other repos ------------------------------------------------------------------

test('a put back and a redo are the person s writes to a run that is recording, an agent s are its own', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1\n')
        put(vault, 'made.md', 'made')
    })
    for (const [verb, asUser] of [[undoRun, true], [redoRun, true], [undoRun, false]] as const) {
        const b = await startRunRecorder(vault, { kind: 'cron', name: 'b' })
        await b.toolStarted('t', {})
        await verb(vault, id, { asUser })
        await b.toolFinished('t')
        await b.finish()
        const own = (await rec(vault, b.id)).files.map(f => f.path)
        if (asUser) expect(own).toEqual([])
        else expect(own).toContain('a.md')
    }
    expect(read(vault, 'a.md')).toBe('a0\n')
})

test('a file git stores through a filter comes back as it was on disk, or is left when the filter fails', async () => {
    personalGit() // a filter runs when the person's own git config names it
    const vault = tempDir('bismuth-undo-')
    await gitRaw(vault, ['init', '-q'])
    const rot = 'tr a-zA-Z n-za-mN-ZA-M'
    await gitRaw(vault, ['config', '--global', 'filter.rot.clean', rot])
    await gitRaw(vault, ['config', '--global', 'filter.rot.smudge', rot])
    put(vault, '.gitattributes', '*.sec filter=rot\n')
    put(vault, 'a.sec', 'the real words')
    put(vault, 'b.md', 'plain')
    await commitVault(vault, 'init')
    const id = await recorded(vault, () => {
        rmSync(join(vault, 'a.sec'))
        put(vault, 'b.md', 'changed')
    })
    await gitRaw(vault, ['config', '--global', 'filter.rot.smudge', 'false'])
    const failed = await undoRun(vault, id)
    expect(failed).toEqual({ changed: ['b.md'], already: [], left: [{ path: 'a.sec', reason: 'unreadable' }] })
    expect(existsSync(join(vault, 'a.sec'))).toBe(false)
    await redoRun(vault, id)
    await gitRaw(vault, ['config', '--global', 'filter.rot.smudge', rot])
    expect((await undoRun(vault, id)).left).toEqual([])
    expect(read(vault, 'a.sec')).toBe('the real words')
    expect((await redoRun(vault, id)).left).toEqual([])
    expect(existsSync(join(vault, 'a.sec'))).toBe(false)
})

test('with the vault s git made anew its files are unreadable and the memory still goes back', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' }, { 'brain.md': 'old' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1')
        put(vault, '.daemon/memory/brain.md', 'new')
    })
    rmSync(join(vault, '.git'), { recursive: true })
    put(vault, 'b.md', 'b')
    rmSync(join(vault, 'a.md'))
    await commitVault(vault, 'again')
    put(vault, 'a.md', 'a1')
    const res = await undoRun(vault, id)
    expect(res).toEqual({
        changed: ['.daemon/memory/brain.md'],
        already: [],
        left: [{ path: 'a.md', reason: 'unreadable' }],
    })
    expect(read(vault, 'a.md')).toBe('a1')
    expect(read(vault, '.daemon/memory/brain.md')).toBe('old')
    expect((await redoRun(vault, id)).changed).toEqual(['.daemon/memory/brain.md'])
})

test('a record that was edited by hand into another shape is an unknown run', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const id = await recorded(vault, () => put(vault, 'a.md', 'a1'))
    const good = JSON.stringify(await rec(vault, id))
    const at = '2026-01-01T00:00:00.000Z'
    const broken: ((r: any) => void)[] = [
        r => (r.files[0].edits = [null]),
        r => (r.files[0].edits[0].after = '--all'),
        r => delete r.files[0].edits[0].before,
        r => (r.undone = { at }),
        r => (r.undone = null),
        r => (r.undone = { at, files: [{ area: 'vault', path: 'a.md', edits: [null] }] }),
        r => (r.undone = { at, files: [], left: 'b.md' }),
        r => (r.undone = { at, files: [], left: [{ path: 7, reason: 'edited' }] }),
    ]
    for (const brk of broken) {
        const r = JSON.parse(good)
        brk(r)
        await writeRun(join(vault, '.daemon'), r)
        await expect(undoRun(vault, id)).rejects.toMatchObject({ statusCode: 404 })
        await expect(redoRun(vault, id)).rejects.toMatchObject({ statusCode: 404 })
    }
    expect(read(vault, 'a.md')).toBe('a1')
})

test('`check` judges the very record that is applied, and a refusal writes nothing and frees the run', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n', 'b.md': 'b0\n' })
    const id = await recorded(vault, () => put(vault, 'a.md', 'a1\n'))
    const real = await rec(vault, id)
    const no = () => {
        throw new Error('refused')
    }
    const swapped = { ...real, files: [{ ...real.files[0]!, path: 'b.md' }] }
    const swap = async () => void (await writeRun(join(vault, '.daemon'), swapped))
    const before = tree(vault)
    await expect(undoRun(vault, id, { check: no })).rejects.toThrow('refused')
    expect(tree(vault)).toEqual(before)
    expect(await rec(vault, id)).toEqual(real)

    const seen: string[][] = []
    const undone = await undoRun(vault, id, {
        check: async r => {
            seen.push(r.files.map(f => f.path))
            await swap()
        },
    })
    expect(undone.changed).toEqual(['a.md'])
    expect(tree(vault)).toEqual({ 'a.md': 'a0\n', 'b.md': 'b0\n' })

    await expect(redoRun(vault, id, { check: no })).rejects.toThrow('refused')
    expect(tree(vault)).toEqual({ 'a.md': 'a0\n', 'b.md': 'b0\n' })
    const redone = await redoRun(vault, id, {
        check: async r => {
            seen.push(r.undone!.files.map(f => f.path))
            await swap()
        },
    })
    expect(redone.changed).toEqual(['a.md'])
    expect(seen).toEqual([['a.md'], ['a.md']])
    expect(tree(vault)).toEqual({ 'a.md': 'a1\n', 'b.md': 'b0\n' })
})

/** Has `swap` run once the folder of a file that is put back was looked at, right before the file is written. */
function betweenLookAndWrite(folder: string, swap: () => void) {
    const lstat = fs.lstatSync
    let isDone = false
    return spyOn(fs, 'lstatSync').mockImplementation(((path: string, opts: object) => {
        const seen = lstat(path, opts)
        // makeHeld looks at it last, before anything is written
        if (path === folder && !isDone) {
            isDone = true
            swap()
        }
        return seen
    }) as typeof lstat)
}

for (const place of ['outside', 'inside'] as const)
    test(`an agent's put back writes nothing where a folder leads that a script swapped for a link (${place})`, async () => {
        const vault = realpathSync(await vaultWith({ 'notes/a.md': 'before\n', 'notes/gone.md': 'gone\n', 'other/keep.md': 'x\n' }))
        const id = await recorded(vault, () => {
            put(vault, 'notes/a.md', 'after\n')
            rmSync(join(vault, 'notes/gone.md'))
        })
        const to = place === 'outside' ? realpathSync(tempDir('outside-')) : join(vault, 'other')
        writeFileSync(join(to, 'a.md'), 'after\n')
        const before = readdirSync(to).sort()
        guardOutsideWrites({ vaults: [vault] })
        const looked = betweenLookAndWrite(join(vault, 'notes'), () => {
            renameSync(join(vault, 'notes'), join(vault, 'notes-was'))
            symlinkSync(to, join(vault, 'notes'))
        })
        try {
            const res = await undoRun(vault, id, { asUser: false })
            expect(res.changed).toEqual([])
            expect(res.left.map(l => l.path).sort()).toEqual(['notes/a.md', 'notes/gone.md'])
        } finally {
            looked.mockRestore()
        }
        expect(readdirSync(to).sort()).toEqual(before)
        expect(read(to, 'a.md')).toBe('after\n')
        expect(read(vault, 'notes-was/a.md')).toBe('after\n')
    })

test("an agent's put back puts a file and a memory note back, and leaves nothing beside them", async () => {
    const vault = await vaultWith({ 'notes/a.md': 'before\n', 'notes/gone.md': 'gone\n' }, { 'm.md': 'known\n' })
    const id = await recorded(vault, () => {
        put(vault, 'notes/a.md', 'after\n')
        rmSync(join(vault, 'notes/gone.md'))
        put(vault, '.daemon/memory/m.md', 'changed\n')
    })
    guardOutsideWrites({ vaults: [vault] })
    const res = await undoRun(vault, id, { asUser: false })
    expect(res.left).toEqual([])
    expect([read(vault, 'notes/a.md'), read(vault, 'notes/gone.md'), read(vault, '.daemon/memory/m.md')]).toEqual(['before\n', 'gone\n', 'known\n'])
    expect(readdirSync(join(vault, 'notes')).sort()).toEqual(['a.md', 'gone.md'])
    expect(readdirSync(runsDir(join(vault, '.daemon')))).toEqual([`${id}.json`])
})

test("an agent's put back keeps its record and its lock in the vault", async () => {
    const vault = await vaultWith({ 'a.md': 'before\n' })
    const id = await recorded(vault, () => put(vault, 'a.md', 'after\n'))
    const out = tempDir('outside-')
    const runs = runsDir(join(vault, '.daemon'))
    renameSync(runs, join(out, 'runs'))
    symlinkSync(join(out, 'runs'), runs)
    guardOutsideWrites({ vaults: [vault] })
    await expect(undoRun(vault, id, { asUser: false })).rejects.toMatchObject({ code: 'OUTSIDE_VAULT' })
    expect(readdirSync(join(out, 'runs'))).toEqual([`${id}.json`])
    expect(read(vault, 'a.md')).toBe('after\n')
})

// Windows moves no folder a process stands in
test.skipIf(process.platform === 'win32')('a record in a .daemon kept elsewhere as a whole stays in its folder when a script swaps that', () => {
    const vault = realpathSync(tempDir('vault-'))
    const [kept, out] = [realpathSync(tempDir('kept-')), realpathSync(tempDir('outside-'))]
    const runs = join(kept, 'logs/runs')
    mkdirSync(runs, { recursive: true })
    symlinkSync(kept, join(vault, '.daemon'))
    guardOutsideWrites({ vaults: [vault] })
    inRuns(join(vault, '.daemon'), 'r.json', at => {
        renameSync(runs, `${runs}-was`)
        symlinkSync(out, runs)
        writeFileSync(at, '{}')
    })
    expect(readdirSync(out)).toEqual([])
    expect(readdirSync(`${runs}-was`)).toEqual(['r.json'])
})

test('a file the run moved goes back, and so do the links in a note hidden from it', async () => {
    const secret = '---\nvisibility: hidden\n---\n[[Omega]] [[Alpha]] [a](Alpha.md)'
    const vault = await vaultWith({ 'Alpha.md': 'words of the note, long enough to be told as moved', 'secret.md': secret })
    const id = await recorded(vault, () => moveEntry(vault, 'Alpha.md', 'Omega.md'))
    await owe(vault, [{ from: 'Alpha.md', to: 'Omega.md', channel: 'daemon' }])
    await finishOwed(vault)
    expect(read(vault, 'secret.md')).toBe('---\nvisibility: hidden\n---\n[[Omega]] [[Omega]] [a](Omega.md)')
    await undoRun(vault, id)
    expect(existsSync(join(vault, 'Alpha.md'))).toBe(true)
    expect(read(vault, 'secret.md')).toBe(secret)
    await redoRun(vault, id)
    expect(read(vault, 'secret.md')).toBe('---\nvisibility: hidden\n---\n[[Omega]] [[Omega]] [a](Omega.md)')
})

test.each(['home/a.md', 'home/other.md'])('a file the run moved to %s and changed goes back, and so do the links in a note hidden from it', async to => {
    const words = 'words of the note, long enough to be told as moved\n'.repeat(5)
    const secret = '---\nvisibility: hidden\n---\n[[work/a]]'
    const vault = await vaultWith({ 'work/a.md': `${words}[s](src.md)`, 'work/src.md': 'source', 'secret.md': secret })
    const id = await recorded(vault, () => {
        mv(vault, 'work/a.md', to)
        put(vault, to, `${words}[s](../work/src.md)`)
    })
    await owe(vault, [{ from: 'work/a.md', to, channel: 'daemon' }])
    await finishOwed(vault)
    const followed = secret.replace('work/a', to.slice(0, -3))
    expect(read(vault, 'secret.md')).toBe(followed)
    // stopped between writing the old path and taking the new one away, it goes on at the next try
    undoHooks.afterFile = () => Promise.reject(new Error('killed'))
    await undoRun(vault, id).catch(() => {})
    undoHooks.afterFile = undefined
    expect((await undoRun(vault, id)).left).toEqual([])
    expect(read(vault, 'work/a.md')).toBe(`${words}[s](src.md)`)
    expect(read(vault, 'secret.md')).toBe(secret)
    expect((await redoRun(vault, id)).left).toEqual([])
    expect(read(vault, 'secret.md')).toBe(followed)
})

test('a note made from the template of one the run deleted is no move of it', async () => {
    const day = (n: number) => `# day ${n}\n${'the same words of a template\n'.repeat(5)}`
    const secret = '---\nvisibility: hidden\n---\n[[27]] [[28]]'
    const vault = await vaultWith({ 'daily/27.md': day(27), 'secret.md': secret })
    const id = await recorded(vault, () => {
        rmSync(join(vault, 'daily/27.md'))
        put(vault, 'daily/28.md', day(28))
    })
    await undoRun(vault, id)
    expect(read(vault, 'secret.md')).toBe(secret)
    await redoRun(vault, id)
    expect(read(vault, 'secret.md')).toBe(secret)
})

test('a file the run renamed and then edited goes back with the links in a hidden note', async () => {
    const words = 'words of the note, long enough to be told as moved\n'.repeat(5)
    const secret = '---\nvisibility: hidden\n---\n[[Plan]]'
    const vault = await vaultWith({ 'Plan.md': `# Plan\n${words}`, 'secret.md': secret })
    const id = await recorded(vault, () => {
        mv(vault, 'Plan.md', 'Roadmap.md')
        put(vault, 'Roadmap.md', `# Roadmap\n${words}`)
    })
    await owe(vault, [{ from: 'Plan.md', to: 'Roadmap.md', channel: 'daemon' }])
    await finishOwed(vault)
    const followed = secret.replace('Plan', 'Roadmap')
    expect(read(vault, 'secret.md')).toBe(followed)
    await undoRun(vault, id)
    expect(read(vault, 'secret.md')).toBe(secret)
    await redoRun(vault, id)
    expect(read(vault, 'secret.md')).toBe(followed)
})

const isCaseTold = (() => {
    const dir = tempDir('case-')
    writeFileSync(join(dir, 'a'), '')
    return !existsSync(join(dir, 'A'))
})()

// where a disk takes both names for one folder, a script has nothing to swap
test.skipIf(!isCaseTold)('a folder swapped for a link to one of the same letters in another case has nothing put back there', async () => {
    const vault = realpathSync(await vaultWith({ 'notes/a.md': 'before\n', 'Notes/keep.md': 'x\n' }))
    const id = await recorded(vault, () => put(vault, 'notes/a.md', 'after\n'))
    writeFileSync(join(vault, 'Notes/a.md'), 'after\n')
    // after the last look at the folder, when the place to write at is worked out
    const native = fs.realpathSync.native
    let isLooked = false
    const looked = betweenLookAndWrite(join(vault, 'notes'), () => (isLooked = true))
    const placed = spyOn(fs.realpathSync, 'native').mockImplementation(((path: string) => {
        if (isLooked && path === vault) {
            isLooked = false
            renameSync(join(vault, 'notes'), join(vault, 'notes-was'))
            symlinkSync('Notes', join(vault, 'notes'))
        }
        return native(path)
    }) as typeof native)
    try {
        const res = await undoRun(vault, id)
        expect([res.changed, res.left.map(l => l.path)]).toEqual([[], ['notes/a.md']])
    } finally {
        looked.mockRestore()
        placed.mockRestore()
    }
    expect(read(vault, 'Notes/a.md')).toBe('after\n')
    expect(read(vault, 'notes-was/a.md')).toBe('after\n')
})

for (const at of ['.daemon', '.daemon/logs/runs'])
    test.skipIf(process.platform === 'win32')(`a run whose records are behind a link to a hidden folder is not put back, and nothing is written there (${at})`, async () => {
        const vault = realpathSync(await vaultWith({ 'a.md': 'before\n', 'b.md': 'b\n' }))
        const id = await recorded(vault, () => put(vault, 'a.md', 'after\n'))
        mkdirSync(join(vault, 'Private'))
        const kept = join(vault, 'Private/kept')
        renameSync(join(vault, at), kept)
        symlinkSync(kept, join(vault, at))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        const all = () => (readdirSync(kept, { recursive: true }) as string[]).sort().map(f => [f, lstatSync(join(kept, f)).mtimeMs])
        const before = all()
        for (const act of [undoRun, redoRun]) await expect(act(vault, id)).rejects.toThrow('behind a link to a hidden folder')
        expect(all()).toEqual(before)
        expect(read(vault, 'a.md')).toBe('after\n')
        // the folder is hidden no more: a .daemon as a whole is the person's, and a part of it in the notes takes a yes
        writeFileSync(join(vault, '.settings'), '')
        if (at === '.daemon') expect((await undoRun(vault, id)).changed).toEqual(['a.md'])
        else await expect(undoRun(vault, id)).rejects.toThrow('another folder of the vault')
    })

test.skipIf(process.platform === 'win32')('a record that a script leads to a hidden folder while it is put back is not written there', async () => {
    const vault = realpathSync(await vaultWith({ '.settings': 'folderVisibility:\n  Private: hidden\n', 'a.md': 'before\n', 'Private/x.md': 'x' }))
    const id = await recorded(vault, () => put(vault, 'a.md', 'after\n'))
    const runs = runsDir(join(vault, '.daemon'))
    undoHooks.afterFile = () => {
        renameSync(runs, `${runs}-was`)
        symlinkSync(join(vault, 'Private'), runs)
    }
    await undoRun(vault, id).catch(() => {})
    expect(readdirSync(join(vault, 'Private'))).toEqual(['x.md'])
    // the plan was saved first, so the put back can be finished
    rmSync(runs)
    renameSync(`${runs}-was`, runs)
    delete undoHooks.afterFile
    await undoRun(vault, id)
    expect(read(vault, 'a.md')).toBe('before\n')
    expect((await rec(vault, id)).undone?.applying).toBeUndefined()
})

test('a save of the person stays when the run takes the notes of it away before they were ever read', async () => {
    for (const harm of ['deleted', 'emptied', 'one deleted'] as const) {
        const vault = await vaultWith({ 'a.md': 'old', 'b.md': 'old' })
        const state = join(vault, '.daemon/state')
        const id = await recorded(vault, () => {
            const end = beginUserWrite(vault, ['a.md'])
            put(vault, 'a.md', 'mine')
            end?.()
            put(vault, 'b.md', 'of the run')
            const notes = readdirSync(state).filter(n => n.startsWith('user-writes'))
            for (const name of harm === 'one deleted' ? notes.slice(1) : notes) harm === 'emptied' ? writeFileSync(join(state, name), '') : rmSync(join(state, name))
        })
        await undoRun(vault, id).catch(() => {})
        expect(read(vault, 'a.md'), harm).toBe('mine')
    }
})

test.each(['cut back', 'about another file', 'ended early', 'its own'])('a save of the app, another process, stays with its notes in the vault %s', async how => {
    const vault = await vaultWith({ 'a.md': 'old', 'b.md': 'old' })
    const state = join(vault, '.daemon/state')
    const module = join(import.meta.dir, '../src/daemonRuns/userWrites.ts')
    const save = `import { beginUserWrite } from ${JSON.stringify(module)}
        import { writeFileSync } from 'node:fs'
        const end = beginUserWrite(${JSON.stringify(vault)}, ['a.md'])
        writeFileSync(${JSON.stringify(join(vault, 'a.md'))}, 'mine')
        end()`
    const id = await recorded(vault, () => {
        const own = readdirSync(state).filter(n => n.startsWith('user-writes'))
        const app = Bun.spawnSync([process.execPath, '-e', save], { env: { ...process.env }, timeout: 20_000 })
        expect(app.exitCode, app.stderr.toString()).toBe(0)
        const theirs = readdirSync(state).filter(n => n.startsWith('user-writes') && !own.includes(n))
        expect(theirs).toHaveLength(1)
        const shared = 'user-writes.jsonl'
        if (how === 'cut back') {
            rmSync(join(state, theirs[0]!))
            put(state, shared, `${read(state, shared).split('\n')[0]}\n`)
        } else
            for (const name of [theirs[0]!, shared]) {
                const say = (line: string) => {
                    if (!line.includes('"n"')) return line
                    const o = JSON.parse(line)
                    if (o.p && how === 'about another file') o.p = ['zz.md']
                    if (o.p && how === 'its own') o.r = readdirSync(join(state, 'recording'))[0]
                    if (how === 'ended early') o.p ? (o.b = 1) : (o.e = 2)
                    return JSON.stringify(o)
                }
                put(state, name, read(state, name).split('\n').map(say).join('\n'))
            }
        put(vault, 'b.md', 'of the run')
    })
    const r = await rec(vault, id)
    expect([r.files.map(f => f.path), r.others.map(f => f.path)]).toEqual([['b.md'], ['a.md']])
    await undoRun(vault, id)
    expect([read(vault, 'a.md'), read(vault, 'b.md')]).toEqual(['mine', 'old'])
    // nothing of the run stays on this computer
    const kept = bismuthHome('user-writes', vaultCacheKey(realpathSync(vault)))
    expect(existsSync(kept)).toBe(false)
}, 30_000)

// -- files a caller's `skip` leaves as they are -----------------------------------------------

test('skip leaves both ends of a move and counts them: no second copy, and the person can put them back later', async () => {
    const vault = await vaultWith({ 'a.md': 'the words of a\n', 'b.md': 'one\n' })
    const id = await recorded(vault, () => {
        renameSync(join(vault, 'a.md'), join(vault, 'moved.md'))
        put(vault, 'b.md', 'two\n')
    })
    const res = await undoRun(vault, id, { check: () => path => path === 'moved.md' })
    expect(res).toEqual({ changed: ['b.md'], already: [], left: [], withheld: 2 })
    expect([existsSync(join(vault, 'a.md')), read(vault, 'moved.md'), read(vault, 'b.md')]).toEqual([false, 'the words of a\n', 'one\n'])
    expect((await rec(vault, id)).undone).toMatchObject({ partial: true, files: [{ path: 'b.md' }] })

    // redo brings back just what was put back
    expect((await redoRun(vault, id)).changed).toEqual(['b.md'])
    expect((await rec(vault, id)).undone).toBeUndefined()
    await undoRun(vault, id, { check: () => path => path === 'moved.md' })
    const rest = await undoRun(vault, id)
    expect(rest.left).toEqual([])
    expect(rest.changed.sort()).toEqual(['a.md', 'moved.md'])
    expect([read(vault, 'a.md'), existsSync(join(vault, 'moved.md')), read(vault, 'b.md')]).toEqual(['the words of a\n', false, 'one\n'])
    await redoRun(vault, id)
    expect([existsSync(join(vault, 'a.md')), read(vault, 'moved.md'), read(vault, 'b.md')]).toEqual([false, 'the words of a\n', 'two\n'])
})

test('what an agent put back stays as the person left it, when the rest is put back later', async () => {
    const vault = await vaultWith({ 'plan.md': 'one\n', 'zebra.md': 'z1\n' })
    const id = await recorded(vault, () => {
        put(vault, 'plan.md', 'one\nby the run\n')
        put(vault, 'made.md', 'made by the run\n')
        put(vault, 'zebra.md', 'z2\n')
    })
    const skip = { check: () => (path: string) => path === 'zebra.md' }
    expect((await undoRun(vault, id, skip)).changed.sort()).toEqual(['made.md', 'plan.md'])
    // the person wants both after all
    put(vault, 'plan.md', 'one\nby the run\nand my line\n')
    put(vault, 'made.md', 'made by the run\n')
    const now = () => [read(vault, 'plan.md'), read(vault, 'made.md'), read(vault, 'zebra.md')]
    expect((await undoRun(vault, id, skip)).changed).toEqual([])
    expect(now()).toEqual(['one\nby the run\nand my line\n', 'made by the run\n', 'z2\n'])
    expect((await undoRun(vault, id)).changed).toEqual(['zebra.md'])
    expect(now()).toEqual(['one\nby the run\nand my line\n', 'made by the run\n', 'z1\n'])
})

test('an agent\'s put back killed after its first file leaves the rest, and the withheld file, to be put back later', async () => {
    const vault = await vaultWith({ 'a.md': 'a1\n', 'b.md': 'b1\n', 'zebra.md': 'z1\n' })
    const id = await recorded(vault, () => {
        for (const f of ['a', 'b', 'zebra']) put(vault, `${f}.md`, `${f[0]}2\n`)
    })
    undoHooks.afterFile = n => {
        if (n === 1) throw new Error('killed')
    }
    await expect(undoRun(vault, id, { check: () => path => path === 'zebra.md' })).rejects.toThrow('killed')
    delete undoHooks.afterFile
    expect((await rec(vault, id)).undone).toMatchObject({ applying: true, partial: true })
    await undoRun(vault, id)
    expect(['a.md', 'b.md', 'zebra.md'].map(f => read(vault, f))).toEqual(['a1\n', 'b1\n', 'z1\n'])
    await redoRun(vault, id)
    expect(['a.md', 'b.md', 'zebra.md'].map(f => read(vault, f))).toEqual(['a2\n', 'b2\n', 'z2\n'])
})

test('a redo killed after any file leaves nothing that a later put back skips', async () => {
    const vault = await vaultWith({ 'plan.md': 'p1\n', 'zebra.md': 'z1\n' })
    const id = await recorded(vault, () => {
        put(vault, 'plan.md', 'p2\n')
        put(vault, 'made.md', 'made\n')
        put(vault, 'zebra.md', 'z2\n')
    })
    for (const at of [1, 2]) {
        await undoRun(vault, id, { check: () => path => path === 'zebra.md' })
        undoHooks.afterFile = n => {
            if (n === at) throw new Error('killed')
        }
        await expect(redoRun(vault, id)).rejects.toThrow('killed')
        delete undoHooks.afterFile
        await undoRun(vault, id)
        expect([read(vault, 'plan.md'), existsSync(join(vault, 'made.md')), read(vault, 'zebra.md')], `${at}`).toEqual(['p1\n', false, 'z1\n'])
        await redoRun(vault, id)
        expect([read(vault, 'plan.md'), read(vault, 'made.md'), read(vault, 'zebra.md')], `${at}`).toEqual(['p2\n', 'made\n', 'z2\n'])
    }
})

test('a file that a cut-short put back never reached is put back later, hidden or changed meanwhile', async () => {
    for (const how of ['hidden', 'changed']) {
        const vault = await vaultWith({ 'a.md': 'a1\n', 'b.md': 'b1\n', 'zebra.md': 'z1\n' })
        const id = await recorded(vault, () => {
            for (const f of ['a', 'b', 'zebra']) put(vault, `${f}.md`, `${f[0]}2\n`)
        })
        undoHooks.afterFile = n => {
            if (n === 1) throw new Error('killed')
        }
        await expect(undoRun(vault, id, { check: () => path => path === 'zebra.md' })).rejects.toThrow('killed')
        delete undoHooks.afterFile
        const rest = ['a.md', 'b.md'].find(f => read(vault, f).includes('2'))!
        const hidden = how === 'hidden' ? ['zebra.md', rest] : ['zebra.md']
        if (how === 'changed') put(vault, rest, 'mine\n')
        for (let i = 0; i < 2; i++) await undoRun(vault, id, { check: () => path => hidden.includes(path) })
        if (how === 'changed') put(vault, rest, `${rest[0]}2\n`)
        await undoRun(vault, id)
        expect(['a.md', 'b.md', 'zebra.md'].map(f => read(vault, f)), how).toEqual(['a1\n', 'b1\n', 'z1\n'])
    }
})

test('skip on a redo keeps what it left in the record for the person', async () => {
    const vault = await vaultWith({ 'a.md': 'a1\n', 'b.md': 'b1\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a2\n')
        put(vault, 'b.md', 'b2\n')
    })
    await undoRun(vault, id)
    expect(await redoRun(vault, id, { check: () => path => path === 'a.md' })).toEqual({ changed: ['b.md'], already: [], left: [], withheld: 1 })
    expect([read(vault, 'a.md'), read(vault, 'b.md')]).toEqual(['a1\n', 'b2\n'])
    expect((await rec(vault, id)).undone).toMatchObject({ partial: true, files: [{ path: 'a.md' }] })
    expect((await redoRun(vault, id)).changed).toEqual(['a.md'])
    expect(read(vault, 'a.md')).toBe('a2\n')
})
