// viewRun: what a run's record shows the log: change, counts and hunks with 3 lines of context.
import { test, expect } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { commitVault } from '../src/backup'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { redoRun, undoHooks, undoRun } from '../src/daemonRuns/undo'
import { viewRun, DIFF_LINE_CAP } from '../src/daemonRuns/view'
import { writeRun, readRun } from '../src/daemonRuns/store'
import { recordingEnded } from '../src/daemonRuns/userWrites'

function put(root: string, rel: string, data: string | Uint8Array): void {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), data)
}
async function vaultWith(files: Record<string, string | Uint8Array>, memory?: Record<string, string>): Promise<string> {
    const vault = tempDir('bismuth-view-')
    for (const [rel, data] of Object.entries(files)) put(vault, rel, data)
    await commitVault(vault, 'init')
    if (memory) {
        const mem = join(vault, '.daemon', 'memory')
        for (const [rel, text] of Object.entries(memory)) put(mem, rel, text)
        await commitVault(mem, 'init')
    }
    return vault
}
async function recorded(vault: string, change: () => void): Promise<string> {
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('t', {})
    change()
    await run.toolFinished('t')
    await run.finish()
    return run.id
}
const lines = (n: number, tag = 'line'): string => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n') + '\n'

test('an unknown run is null', async () => {
    const vault = await vaultWith({ 'a.md': 'a' })
    expect(await viewRun(vault, 'nope')).toBeNull()
})

test('one edit: counts, 3 context lines, line starts, and the change word', async () => {
    const vault = await vaultWith({ 'e.md': lines(20), 'd.md': 'bye\n' })
    const id = await recorded(vault, () => {
        put(vault, 'e.md', lines(20).replace('line 10\n', 'ten\nand a half\n'))
        put(vault, 'n.md', 'one\ntwo\n')
        rmSync(join(vault, 'd.md'))
    })
    const v = (await viewRun(vault, id))!
    expect(v.id).toBe(id)
    expect(v.name).toBe('tidy')
    expect(v.endedAt).toBeDefined()
    expect(v.others).toEqual([])
    expect(v.undoneAt).toBeUndefined()
    const by = Object.fromEntries(v.files.map(f => [f.path, f]))
    const e = by['e.md']!
    expect(e.change).toBe('edited')
    expect([e.added, e.removed]).toEqual([2, 1])
    expect(e.hunks.length).toBe(1)
    expect([e.hunks[0]!.oldStart, e.hunks[0]!.newStart]).toEqual([7, 7])
    expect(e.hunks[0]!.lines).toEqual([
        { kind: 'same', text: 'line 7' },
        { kind: 'same', text: 'line 8' },
        { kind: 'same', text: 'line 9' },
        { kind: 'del', text: 'line 10' },
        { kind: 'add', text: 'ten' },
        { kind: 'add', text: 'and a half' },
        { kind: 'same', text: 'line 11' },
        { kind: 'same', text: 'line 12' },
        { kind: 'same', text: 'line 13' },
    ])
    expect(by['n.md']!.change).toBe('added')
    expect([by['n.md']!.added, by['n.md']!.removed]).toEqual([2, 0])
    expect(by['n.md']!.hunks[0]!.lines.map(l => l.kind)).toEqual(['add', 'add'])
    expect(by['d.md']!.change).toBe('deleted')
    expect([by['d.md']!.added, by['d.md']!.removed]).toEqual([0, 1])
})

test('a file with several edits shows each edit diff in turn, not the person s change between', async () => {
    const vault = await vaultWith({ 'f.md': lines(30) })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t1', { paths: ['f.md'] })
    put(vault, 'f.md', lines(30).replace('line 2\n', 'RUN A\n'))
    await run.toolFinished('t1')
    put(vault, 'f.md', lines(30).replace('line 2\n', 'RUN A\n').replace('line 15\n', 'PERSON\n')) // no call open
    await run.toolStarted('t2', { paths: ['f.md'] })
    put(vault, 'f.md', lines(30).replace('line 2\n', 'RUN A\n').replace('line 15\n', 'PERSON\n').replace('line 28\n', 'RUN B\n'))
    await run.toolFinished('t2')
    await run.finish()
    const v = (await viewRun(vault, run.id))!
    const f = v.files[0]!
    expect([f.added, f.removed]).toEqual([2, 2])
    expect(f.hunks.length).toBe(2)
    const text = f.hunks.flatMap(h => h.lines.filter(l => l.kind !== 'same').map(l => l.text))
    expect(text).toEqual(['line 2', 'RUN A', 'line 28', 'RUN B'])
})

test('a diff over the cap is cut at 400 lines, flagged, and the counts stay whole', async () => {
    const vault = await vaultWith({ 'big.md': lines(10) })
    const id = await recorded(vault, () => put(vault, 'big.md', lines(1000, 'new')))
    const f = (await viewRun(vault, id))!.files[0]!
    expect(f.added).toBe(1000)
    expect(f.removed).toBe(10)
    expect(f.truncated).toBe(true)
    expect(f.hunks.reduce((n, h) => n + h.lines.length, 0)).toBe(DIFF_LINE_CAP)
})

test('a binary file has no hunks and says so; a memory file reads under .daemon/memory', async () => {
    const vault = await vaultWith({ 'p.bin': new Uint8Array([0, 1, 2]) }, { 'brain.md': 'old\n' })
    const id = await recorded(vault, () => {
        put(vault, 'p.bin', new Uint8Array([0, 9, 9, 9]))
        put(join(vault, '.daemon', 'memory'), 'brain.md', 'new\n')
    })
    const v = (await viewRun(vault, id))!
    const by = Object.fromEntries(v.files.map(f => [f.path, f]))
    expect(by['p.bin']).toMatchObject({ binary: true, hunks: [], added: 0, removed: 0 })
    expect(by['.daemon/memory/brain.md']).toMatchObject({ area: 'memory', change: 'edited', added: 1, removed: 1 })
})

test('others are viewed the same way, and a put back shows undoneAt', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n', 'o.md': 'o0\n' })
    const id = await recorded(vault, () => put(vault, 'a.md', 'a1\n'))
    const r = (await readRun(join(vault, '.daemon'), id))!
    r.others.push({ area: 'vault', path: 'o.md', edits: r.files[0]!.edits })
    await writeRun(join(vault, '.daemon'), r)
    expect((await viewRun(vault, id))!.others.map(f => f.path)).toEqual(['o.md'])
    await undoRun(vault, id)
    expect((await viewRun(vault, id))!.undoneAt).toBeDefined()
})

test('a put back killed halfway is not shown as put back until it is finished', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n', 'b.md': 'b0\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1\n')
        put(vault, 'b.md', 'b1\n')
    })
    undoHooks.afterFile = () => {
        throw new Error('killed')
    }
    try {
        await expect(undoRun(vault, id)).rejects.toThrow('killed')
    } finally {
        delete undoHooks.afterFile
    }
    expect((await viewRun(vault, id))!.undoneAt).toBeUndefined()
    await undoRun(vault, id)
    expect((await viewRun(vault, id))!.undoneAt).toBeDefined()
})

test('the view says which files a put back and a redo left, and when a redo was partial', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n', 'b.md': 'b0\n' })
    const id = await recorded(vault, () => {
        put(vault, 'a.md', 'a1\n')
        put(vault, 'b.md', 'b1\n')
    })
    expect(await viewRun(vault, id)).not.toHaveProperty('left')
    put(vault, 'b.md', 'mine\n')
    const left = [{ path: 'b.md', reason: 'conflict' as const }]
    await undoRun(vault, id)
    let v = (await viewRun(vault, id))!
    expect([v.undoneAt !== undefined, v.left, v.partial]).toEqual([true, left, undefined])
    put(vault, 'a.md', 'mine too\n')
    put(vault, 'b.md', 'b1\n')
    await redoRun(vault, id) // nothing comes back
    v = (await viewRun(vault, id))!
    expect([v.left, v.partial]).toEqual([[{ path: 'a.md', reason: 'conflict' }], undefined])
    put(vault, 'a.md', 'a0\n')
    expect((await redoRun(vault, id)).left).toEqual([])
    v = (await viewRun(vault, id))!
    expect([v.undoneAt, v.left, v.partial]).toEqual([undefined, undefined, undefined])
    await undoRun(vault, id)
    put(vault, 'b.md', 'mine\n')
    await redoRun(vault, id)
    v = (await viewRun(vault, id))!
    expect([v.undoneAt !== undefined, v.left, v.partial]).toEqual([true, left, true])
})

test('a run the daemon died in says that some changes were not recorded; a live or finished one does not', async () => {
    const vault = await vaultWith({ 'a.md': 'a0\n' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1\n')
    await run.toolFinished('t')
    expect((await viewRun(vault, run.id))!.unrecorded).toBeUndefined()
    recordingEnded(vault, run.id) // its process is gone
    expect((await viewRun(vault, run.id))!.unrecorded).toBe('failed')
    await run.finish()
    expect((await viewRun(vault, run.id))!.unrecorded).toBeUndefined()
})
