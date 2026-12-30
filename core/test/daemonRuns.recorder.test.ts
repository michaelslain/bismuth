// The run recorder: a timeline of tree snapshots, with each interval claimed for the daemon only
// when a tool call was open, could touch the path, and the app did not save it. Real scratch repos.
import { test, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import {
    appendFileSync,
    existsSync,
    readdirSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { commitVault, snapshotTree, snapshotWorkingTree } from '../src/backup'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { gitRaw, readBlob, readRun, writeRun } from '../src/daemonRuns/store'
import {
    beginUserWrite,
    clearRecordings,
    noteUserWrite,
    recordingEnded,
    recordingStarted,
    userWritesBetween,
    writtenCovers,
} from '../src/daemonRuns/userWrites'
import { createMutatingHandler } from '../src/server/mutatingHandler'
import { createServer } from '../src/server'
import { readRunRecords } from '../src/runRegistry'
import type { RunRecord } from '../src/daemonRuns/types'
import { useSpawnBudget } from './spawnBudget'

/** The files of notes in the state folder. */
const notesLeft = (vault: string) => {
    const dir = join(vault, '.daemon', 'state')
    return existsSync(dir) ? readdirSync(dir).filter(n => n.startsWith('user-writes')) : []
}

// Every test here runs real git: 2.4 s idle at most, slower when the Mac is shared, so Bun's 5 s
// default fails tests that work.
useSpawnBudget()

const dec = new TextDecoder()
const blobSha = (data: string | Uint8Array): string => {
    const b = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data)
    return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex')
}

function put(root: string, rel: string, data: string | Uint8Array): void {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), data)
}

/** A committed vault, plus a committed memory repo inside it when asked. */
async function vaultWith(files: Record<string, string>, memory?: Record<string, string>): Promise<string> {
    const vault = tempDir('bismuth-recorder-')
    for (const [rel, text] of Object.entries(files)) put(vault, rel, text)
    await commitVault(vault, 'init')
    if (memory) {
        const mem = join(vault, '.daemon', 'memory')
        for (const [rel, text] of Object.entries(memory)) put(mem, rel, text)
        await commitVault(mem, 'init')
    }
    return vault
}

const paths = (r: RunRecord['files']) => r.map(f => `${f.area}:${f.path}`).sort()
const text = async (vault: string, area: 'vault' | 'memory', sha: string | null) =>
    sha === null ? null : dec.decode(await readBlob(vault, area, sha))

async function runOf(vault: string, id: string): Promise<RunRecord> {
    const r = await readRun(join(vault, '.daemon'), id)
    if (!r) throw new Error('no record')
    return r
}

test('a single edit: one file, one edit with its before and after readable', async () => {
    const vault = await vaultWith({ 'a.md': 'one', 'b.md': 'untouched' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('t1', { paths: ['a.md'] })
    put(vault, 'a.md', 'two')
    await run.toolFinished('t1')
    expect(await run.finish()).toEqual({ run: run.id, files: 1 })
    const r = await runOf(vault, run.id)
    expect(r.endedAt).toBeDefined()
    expect(r.unrecorded).toBeUndefined()
    expect(r.others).toEqual([])
    expect(r.files).toEqual([
        { area: 'vault', path: 'a.md', edits: [{ before: blobSha('one'), after: blobSha('two') }] },
    ])
    expect(await text(vault, 'vault', r.files[0]!.edits[0]!.before)).toBe('one')
    expect(await text(vault, 'vault', r.files[0]!.edits[0]!.after)).toBe('two')
})

test('added, deleted, renamed, odd-named, binary and memory files all record', async () => {
    const bin = new Uint8Array([0, 1, 2, 255, 254, 0, 10])
    const vault = await vaultWith(
        { 'gone.md': 'bye', 'old.md': 'moving', 'keep.md': 'k' },
        { 'brain.md': 'old thought' },
    )
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'all' })
    await run.toolStarted('sh', {}) // a shell call: could touch anything
    put(vault, 'new.md', 'fresh')
    rmSync(join(vault, 'gone.md'))
    renameSync(join(vault, 'old.md'), join(vault, 'moved.md'))
    put(vault, 'café notes 🎉.md', 'emoji')
    put(vault, 'img/pic.bin', bin)
    put(join(vault, '.daemon', 'memory'), 'brain.md', 'new thought')
    await run.toolFinished('sh')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(paths(r.files)).toEqual([
        'memory:brain.md',
        'vault:café notes 🎉.md',
        'vault:gone.md',
        'vault:img/pic.bin',
        'vault:moved.md',
        'vault:new.md',
        'vault:old.md',
    ])
    const by = Object.fromEntries(r.files.map(f => [`${f.area}:${f.path}`, f.edits]))
    expect(by['vault:new.md']).toEqual([{ before: null, after: blobSha('fresh') }])
    expect(by['vault:gone.md']).toEqual([{ before: blobSha('bye'), after: null }])
    expect(by['vault:old.md']).toEqual([{ before: blobSha('moving'), after: null }])
    expect(by['vault:moved.md']).toEqual([{ before: null, after: blobSha('moving') }])
    expect(by['vault:img/pic.bin']).toEqual([{ before: null, after: blobSha(bin) }])
    expect(Array.from(await readBlob(vault, 'vault', blobSha(bin)))).toEqual(Array.from(bin))
    expect(by['memory:brain.md']).toEqual([{ before: blobSha('old thought'), after: blobSha('new thought') }])
    expect(await text(vault, 'memory', by['memory:brain.md']![0]!.after)).toBe('new thought')
})

test('a user edit between two tool calls is never the daemon s: the same file gets two edits', async () => {
    const vault = await vaultWith({ 'f.md': 'a', 'g.md': 'g0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t1', { paths: ['f.md'] })
    put(vault, 'f.md', 'b')
    await run.toolFinished('t1')
    put(vault, 'f.md', 'c') // the person types, no call open
    put(vault, 'g.md', 'g1')
    await run.toolStarted('t2', { paths: ['f.md'] })
    put(vault, 'f.md', 'd')
    await run.toolFinished('t2')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(r.files).toEqual([
        {
            area: 'vault',
            path: 'f.md',
            edits: [
                { before: blobSha('a'), after: blobSha('b') },
                { before: blobSha('c'), after: blobSha('d') },
            ],
        },
    ])
    expect(paths(r.others)).toEqual(['vault:f.md', 'vault:g.md'])
    expect(r.others.find(f => f.path === 'f.md')!.edits).toEqual([{ before: blobSha('b'), after: blobSha('c') }])
})

test('a save through the app while a long shell call is open lands in others', async () => {
    const vault = await vaultWith({ 'note.md': 'words', 'd.md': 'd0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('sh', {})
    put(vault, 'd.md', 'd1') // the shell
    const end = beginUserWrite(vault, ['note.md'])! // the app, mid-call
    put(vault, 'note.md', 'words I typed')
    end()
    await run.toolFinished('sh')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(paths(r.files)).toEqual(['vault:d.md'])
    expect(paths(r.others)).toEqual(['vault:note.md'])
})

test('the app and the daemon both write one file in one interval: it is not put back', async () => {
    const vault = await vaultWith({ 'both.md': 'v0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('sh', {})
    noteUserWrite(vault, ['both.md'])
    put(vault, 'both.md', 'v1')
    await run.toolFinished('sh')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(r.files).toEqual([])
    expect(paths(r.others)).toEqual(['vault:both.md'])
})

test('a save whose note straddles a snapshot is still caught', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('sh', {})
    const end = beginUserWrite(vault, ['a.md'])!
    await run.toolStarted('other', { paths: ['b.md'] }) // snapshot lands mid-save
    put(vault, 'a.md', 'a1')
    end()
    await run.toolFinished('other')
    await run.toolFinished('sh')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(paths(r.files)).not.toContain('vault:a.md')
    expect(paths(r.others)).toEqual(['vault:a.md'])
})

test('a folder the app saved covers what is under it, and unknown paths cover everything', async () => {
    const vault = await vaultWith({ 'dir/a.md': 'a0', 'dir/sub/b.md': 'b0', 'c.md': 'c0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('sh', {})
    noteUserWrite(vault, ['dir']) // e.g. a folder move
    put(vault, 'dir/a.md', 'a1')
    put(vault, 'dir/sub/b.md', 'b1')
    await run.toolFinished('sh')
    await run.toolStarted('sh2', {})
    noteUserWrite(vault, []) // a mutation that does not say what it wrote
    put(vault, 'c.md', 'c1')
    await run.toolFinished('sh2')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(r.files).toEqual([])
    expect(paths(r.others)).toEqual(['vault:c.md', 'vault:dir/a.md', 'vault:dir/sub/b.md'])
})

test('a file tool with paths claims only those paths, absolute or relative', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0', 'c/d.md': 'd0', 'c/e.md': 'e0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', { paths: [join(vault, 'a.md'), 'c'] })
    put(vault, 'a.md', 'a1')
    put(vault, 'b.md', 'b1')
    put(vault, 'c/d.md', 'd1')
    await run.toolFinished('t')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(paths(r.files)).toEqual(['vault:a.md', 'vault:c/d.md'])
    expect(paths(r.others)).toEqual(['vault:b.md'])
})

test('overlapping calls, a finish with no start and a start never finished all end sane', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0', 'c.md': 'c0', 'd.md': 'd0' })
    const run = await startRunRecorder(vault, { kind: 'page', name: 'x' })
    await run.toolStarted('t1', { paths: ['a.md'] })
    await run.toolStarted('t2', { paths: ['b.md'] })
    put(vault, 'a.md', 'a1')
    put(vault, 'b.md', 'b1')
    await run.toolFinished('t1')
    await run.toolFinished('t2')
    put(vault, 'c.md', 'c1')
    await run.toolFinished('ghost', { paths: ['c.md'] }) // its start was never seen
    await run.toolFinished('ghost2') // nothing known about it at all
    await run.toolStarted('never', { paths: ['d.md'] })
    put(vault, 'd.md', 'd1') // the session is killed before this finishes
    const done = await run.finish()
    expect(done?.files).toBe(4)
    const r = await runOf(vault, run.id)
    expect(r.endedAt).toBeDefined()
    expect(paths(r.files)).toEqual(['vault:a.md', 'vault:b.md', 'vault:c.md', 'vault:d.md'])
    expect(r.others).toEqual([])
})

test('a file back at its starting content is not listed', async () => {
    const vault = await vaultWith({ 'a.md': 'start', 'b.md': 'b0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t1', {})
    put(vault, 'a.md', 'middle')
    await run.toolFinished('t1')
    await run.toolStarted('t2', {})
    put(vault, 'a.md', 'start')
    put(vault, 'b.md', 'b1')
    await run.toolFinished('t2')
    expect(await run.finish()).toEqual({ run: run.id, files: 1 })
    expect(paths((await runOf(vault, run.id)).files)).toEqual(['vault:b.md'])
})

test('the record is on disk, pinned, after every changing interval: a killed daemon leaves a usable one', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    const started = await runOf(vault, run.id)
    expect(started.endedAt).toBeUndefined()
    expect(started.files).toEqual([])
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    await run.toolFinished('t')
    // no finish(): the daemon is killed here
    const r = await runOf(vault, run.id)
    expect(r.endedAt).toBeUndefined()
    expect(paths(r.files)).toEqual(['vault:a.md'])
    const refs = dec.decode((await gitRaw(vault, ['for-each-ref', '--format=%(refname)'])).out)
    expect(refs).toContain(`refs/bismuth/run-${run.id}`)
    expect(await text(vault, 'vault', r.files[0]!.edits[0]!.after)).toBe('a1')
    await run.finish()
})

test('git gc --prune=now after a run leaves every before and after readable', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' }, { 'm.md': 'm0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    put(vault, 'new.md', 'brand new')
    put(join(vault, '.daemon', 'memory'), 'm.md', 'm1')
    await run.toolFinished('t')
    await run.finish()
    for (const root of [vault, join(vault, '.daemon', 'memory')])
        await gitRaw(root, ['gc', '--prune=now', '-q'])
    const r = await runOf(vault, run.id)
    expect(r.files.length).toBe(3)
    for (const f of r.files)
        for (const e of f.edits)
            for (const sha of [e.before, e.after]) if (sha) expect(await readBlob(vault, f.area, sha)).toBeDefined()
})

test('the vault s own HEAD, index, branches and exclude file are untouched', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' })
    put(vault, 'staged.md', 'staged') // staged but never committed
    await gitRaw(vault, ['add', 'staged.md'])
    const heads = async () =>
        dec.decode((await gitRaw(vault, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])).out) +
        dec.decode((await gitRaw(vault, ['rev-parse', 'HEAD'])).out)
    const index = readFileSync(join(vault, '.git', 'index'))
    const exclude = readFileSync(join(vault, '.git', 'info', 'exclude'), 'utf8')
    const before = await heads()
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    await run.toolFinished('t')
    await run.finish()
    expect(await heads()).toBe(before)
    expect(readFileSync(join(vault, '.git', 'index')).equals(index)).toBe(true)
    expect(readFileSync(join(vault, '.git', 'info', 'exclude'), 'utf8')).toBe(exclude)
    const status = dec.decode((await gitRaw(vault, ['status', '--porcelain'])).out)
    expect(status).toContain('A  staged.md')
    expect(status).toContain(' M a.md')
})

test('no repo, or a repo with no commit: unrecorded no-repo, and nothing throws', async () => {
    const plain = tempDir('bismuth-recorder-')
    put(plain, 'a.md', 'a0')
    const empty = tempDir('bismuth-recorder-')
    await gitRaw(empty, ['init', '-q'])
    for (const vault of [plain, empty]) {
        const run = await startRunRecorder(vault, { kind: 'button', name: 'x' })
        await run.toolStarted('t', {})
        put(vault, 'a.md', 'a1')
        await run.toolFinished('t')
        expect(await run.finish()).toEqual({ run: run.id, files: 0 })
        const r = await runOf(vault, run.id)
        expect(r.unrecorded).toBe('no-repo')
        expect(r.files).toEqual([])
        expect(r.endedAt).toBeDefined()
        expect(existsSync(join(vault, '.daemon', 'state', 'recording'))).toBe(false)
    }
})

test('memory that leads outside the vault: nothing is written there and the run says some is unrecorded', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const outside = tempDir('bismuth-recorder-outside-')
    put(outside, 'm.md', 'm0')
    await commitVault(outside, 'theirs')
    mkdirSync(join(vault, '.daemon'), { recursive: true })
    symlinkSync(outside, join(vault, '.daemon', 'memory'), process.platform === 'win32' ? 'junction' : 'dir')
    const objects = async () => dec.decode((await gitRaw(outside, ['count-objects', '-v'])).out)
    const before = await objects()
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    put(outside, 'm.md', 'm1')
    await run.toolFinished('t')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(paths(r.files)).toEqual(['vault:a.md'])
    expect(r.unrecorded).toBe('failed')
    expect(await objects()).toBe(before)
    expect(dec.decode((await gitRaw(outside, ['for-each-ref', 'refs/bismuth'])).out)).toBe('')
})

test('only the memory repo missing is not an error', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    mkdirSync(join(vault, '.daemon', 'memory'), { recursive: true })
    put(join(vault, '.daemon', 'memory'), 'm.md', 'm0') // a folder, no repo of its own
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    put(join(vault, '.daemon', 'memory'), 'm.md', 'm1')
    await run.toolFinished('t')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(r.unrecorded).toBeUndefined()
    expect(paths(r.files)).toEqual(['vault:a.md'])
})

test('machinery is never listed, even in a repo that does not ignore it', async () => {
    const vault = tempDir('bismuth-recorder-')
    put(vault, 'a.md', 'a0')
    await gitRaw(vault, ['init', '-q'])
    await gitRaw(vault, ['config', 'user.email', 't@t'])
    await gitRaw(vault, ['config', 'user.name', 't'])
    await gitRaw(vault, ['add', '-A'])
    await gitRaw(vault, ['commit', '-q', '-m', 'init'])
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    put(vault, '.daemon/logs/activity-2026-01-01.jsonl', '{}')
    put(vault, '.daemon/calendar-plan.json', '{}')
    put(vault, '.daemon/crons/.triggers/weekly', 'now')
    // a note is added to what is there, as every process does
    appendFileSync(join(vault, '.daemon/state/user-writes.jsonl'), '{}\n')
    await run.toolFinished('t')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(paths(r.files)).toEqual(['vault:a.md'])
    expect(r.others).toEqual([])
})

test('the app\'s watcher probe file is not a change of the run, nor a change at all', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    put(vault, '.bismuth-watch-probe-123-abc', '')
    put(vault, 'sub/.bismuth-watch-probe-123-abc', '')
    await run.toolFinished('t')
    put(vault, '.bismuth-watch-probe-456-def', '') // between two calls
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(paths(r.files)).toEqual(['vault:a.md'])
    expect(r.others).toEqual([])
})

test('a failing recorder never breaks the run', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    rmSync(join(vault, '.git'), { recursive: true, force: true }) // the repo vanishes mid-run
    put(vault, 'a.md', 'a1')
    await run.toolFinished('t')
    await run.toolFinished('t')
    const done = await run.finish()
    expect(done === undefined || done.run === run.id).toBe(true)
    expect(await run.finish()).toEqual(done) // finishing twice is harmless
})

test('snapshotWorkingTree: the working tree, staged or not, with the real index untouched', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'gone.md': 'g' })
    put(vault, 'a.md', 'a1')
    put(vault, 'staged.md', 's')
    await gitRaw(vault, ['add', 'staged.md'])
    put(vault, 'untracked.md', 'u')
    rmSync(join(vault, 'gone.md'))
    const index = readFileSync(join(vault, '.git', 'index'))
    const tree = await snapshotTree(vault)
    const commit = await snapshotWorkingTree(vault)
    expect(readFileSync(join(vault, '.git', 'index')).equals(index)).toBe(true)
    const ls = async (rev: string) =>
        dec.decode((await gitRaw(vault, ['ls-tree', '-r', '--name-only', rev])).out).split('\n').filter(Boolean)
    expect(await ls(tree!)).toEqual(['a.md', 'staged.md', 'untracked.md'])
    expect(
        dec.decode((await gitRaw(vault, ['rev-parse', `${commit}^{tree}`])).out).trim(),
    ).toBe(tree!)
    expect(dec.decode((await gitRaw(vault, ['cat-file', 'blob', `${tree}:a.md`])).out)).toBe('a1')
    expect(await snapshotTree(tempDir('bismuth-recorder-'))).toBe(null)
})

// ── userWrites ──────────────────────────────────────────────────────────────────────────────

test('noteUserWrite costs one existence check and writes nothing when no run is recording', () => {
    const vault = tempDir('bismuth-recorder-')
    noteUserWrite(vault, ['a.md'])
    expect(beginUserWrite(vault, ['a.md'])).toBeUndefined()
    expect(existsSync(join(vault, '.daemon'))).toBe(false)
    expect(userWritesBetween(vault, 0, Date.now() + 1000).size).toBe(0)
})

test('userWritesBetween: a note counts when its range meets the window; an open write counts until it ends', async () => {
    const vault = tempDir('bismuth-recorder-')
    recordingStarted(vault, 'r1')
    const t0 = Date.now()
    noteUserWrite(vault, ['early.md'])
    await Bun.sleep(15)
    const mid = Date.now()
    const end = beginUserWrite(vault, ['open.md'])!
    await Bun.sleep(15)
    expect([...userWritesBetween(vault, mid + 10, mid + 12)]).toEqual(['open.md'])
    expect(userWritesBetween(vault, t0 - 100, t0 - 50).size).toBe(0)
    end()
    expect(userWritesBetween(vault, Date.now() + 50, Date.now() + 100).size).toBe(0)
    expect([...userWritesBetween(vault, t0, Date.now()).values()].sort()).toEqual(['early.md', 'open.md'])
    recordingEnded(vault, 'r1')
    expect(notesLeft(vault)).toEqual([])
    expect(existsSync(join(vault, '.daemon', 'state', 'recording'))).toBe(false)
})

test('writtenCovers: a path, a folder above it, or the root', () => {
    const w = new Set(['dir', 'x.md'])
    expect(writtenCovers(w, 'dir/a/b.md')).toBe(true)
    expect(writtenCovers(w, 'x.md')).toBe(true)
    expect(writtenCovers(w, 'dirx/a.md')).toBe(false)
    expect(writtenCovers(w, 'y.md')).toBe(false)
    expect(writtenCovers(new Set(['']), 'anything/at/all.md')).toBe(true)
    expect(writtenCovers(new Set(), 'a.md')).toBe(false)
})

test('two runs recording: the notes stay until the last one ends; clearRecordings forgets a dead one', () => {
    const vault = tempDir('bismuth-recorder-')
    recordingStarted(vault, 'r1')
    recordingStarted(vault, 'r2')
    noteUserWrite(vault, ['a.md'])
    recordingEnded(vault, 'r1')
    expect(userWritesBetween(vault, 0, Date.now() + 1000).has('a.md')).toBe(true)
    recordingEnded(vault, 'r2')
    expect(userWritesBetween(vault, 0, Date.now() + 1000).size).toBe(0)
    recordingStarted(vault, 'dead')
    clearRecordings(vault)
    expect(beginUserWrite(vault, ['a.md'])).toBeUndefined()
})

test('createMutatingHandler: notes the write around run(), and works without the new dependency', async () => {
    const calls: string[] = []
    const base = {
        markSelfWritten: () => {},
        rearmSelfWritten: () => {},
        unmarkSelfWritten: () => {},
        invalidate: async () => {},
    }
    const noted = createMutatingHandler({
        ...base,
        userWrite: (_req, p) => {
            calls.push(`begin ${p.join(',')}`)
            return () => calls.push('end')
        },
    })
    const mk = (run: () => Response) => noted(async () => (calls.push('run'), run()), b => b.path)
    const req = () =>
        new Request('http://x/y', { method: 'POST', body: JSON.stringify({ path: 'a.md' }) })
    await mk(() => new Response('ok'))(req(), new URL('http://x/y'), {} as never)
    expect(calls).toEqual(['begin a.md', 'run', 'end'])
    calls.length = 0
    await expect(
        mk(() => {
            throw new Error('boom')
        })(req(), new URL('http://x/y'), {} as never),
    ).rejects.toThrow('boom')
    expect(calls).toEqual(['begin a.md', 'run', 'end']) // the note is closed on a throw too
    const plain = createMutatingHandler(base)
    expect((await plain(async () => new Response('ok'))(req(), new URL('http://x/y'), {} as never)).status).toBe(200)
})

test('the server notes what the OWNER saves, and nothing an agent saves', async () => {
    const vault = await vaultWith({ 'seed.md': 'x' })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    recordingStarted(vault, 'r1')
    try {
        const token = readRunRecords().find(r => r.vault === vault)?.token ?? ''
        const send = (path: string, body: unknown, headers: Record<string, string>) =>
            fetch(`${base}${path}`, {
                method: path === '/file' ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(body),
            })
        const owner = { 'X-Bismuth-Token': token }
        const agent = { ...owner, 'X-Bismuth-Channel': 'chat' }
        expect((await send('/file', { path: 'agent.md', contents: 'a' }, agent)).status).toBe(200)
        expect(userWritesBetween(vault, 0, Date.now() + 1000).size).toBe(0)
        expect((await send('/file', { path: 'typed.md', contents: 'a' }, owner)).status).toBe(200)
        expect((await send('/create', { path: 'made.md' }, owner)).status).toBeLessThan(500)
        expect((await send('/create', { path: 'agent-made.md' }, agent)).status).toBeLessThan(500)
        const noted = userWritesBetween(vault, 0, Date.now() + 1000)
        expect(noted.has('typed.md')).toBe(true)
        expect(noted.has('agent.md')).toBe(false)
        expect(noted.has('agent-made.md')).toBe(false)
        expect(noted.has('made.md')).toBe(true)
    } finally {
        recordingEnded(vault, 'r1')
        server.stop(true)
    }
})

test('writeRun of a record written by the recorder reads back identically', async () => {
    const vault = await vaultWith({ 'a.md': 'a0' })
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t', {})
    put(vault, 'a.md', 'a1')
    await run.toolFinished('t')
    await run.finish()
    const r = await runOf(vault, run.id)
    await writeRun(join(vault, '.daemon'), r)
    expect(await runOf(vault, run.id)).toEqual(r)
})

test('two calls editing one file with nobody in between join into one edit; memory paths claim by absolute path', async () => {
    const vault = await vaultWith({ 'a.md': 'a0', 'b.md': 'b0' }, { 'm.md': 'm0', 'n.md': 'n0' })
    const mem = join(vault, '.daemon', 'memory')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('t1', { paths: ['a.md', join(mem, 'm.md')] })
    put(vault, 'a.md', 'a1')
    put(mem, 'm.md', 'm1')
    put(mem, 'n.md', 'n1') // not this call's
    await run.toolFinished('t1')
    await run.toolStarted('t2', { paths: ['a.md'] })
    put(vault, 'a.md', 'a2')
    await run.toolFinished('t2')
    await run.finish()
    const r = await runOf(vault, run.id)
    expect(r.files.find(f => f.path === 'a.md')!.edits).toEqual([
        { before: blobSha('a0'), after: blobSha('a2') },
    ])
    expect(paths(r.files)).toEqual(['memory:m.md', 'vault:a.md'])
    expect(paths(r.others)).toEqual(['memory:n.md'])
})

test('processes that save at once lose none of their notes', async () => {
    const vault = tempDir('notes-at-once-')
    recordingStarted(vault, 'r1')
    const module = JSON.stringify(join(import.meta.dir, '../src/daemonRuns/userWrites.ts'))
    const from = Date.now()
    // The first saves without a pause for as long as the other needs to find out whose file it would add to.
    const start = (name: string, ms: number) =>
        Bun.spawn(
            [
                process.execPath,
                '-e',
                `const { noteUserWrite } = await import(${module})
                 let i = 0
                 const end = Date.now() + ${ms}
                 const save = () => noteUserWrite(${JSON.stringify(vault)}, ['${name}-' + i++ + '.md'])
                 do save()
                 while (Date.now() < end)
                 console.log(i)`,
            ],
            { stdout: 'pipe', stderr: 'inherit' },
        )
    const first = start('first', 3000)
    for (const end = Date.now() + 15_000; Date.now() < end && notesLeft(vault).length === 0; ) await Bun.sleep(5)
    const second = start('second', 0)
    const counts = await Promise.all([first, second].map(async p => Number(await new Response(p.stdout).text())))
    const noted = [...userWritesBetween(vault, from, Date.now())]
    expect(['first', 'second'].map(name => noted.filter(p => p.startsWith(name)).length)).toEqual(counts)
    recordingEnded(vault, 'r1')
    expect(notesLeft(vault)).toEqual([])
}, 60_000)

test('with .daemon a link to a folder of the vault, what the daemon keeps there is no change of the run', async () => {
    const vault = await vaultWith({ 'a.md': 'a', 'Brain/identity.md': 'me', 'Brain/state.md': 'mine', 'Brain/logs/diary.md': 'mine', 'Brain/state/of-things.md': 'mine', 'logs/mine.md': 'mine' })
    symlinkSync(join(vault, 'Brain'), join(vault, '.daemon'))
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('sh', {})
    for (const rel of ['a.md', 'logs/mine.md', 'Brain/state.md', 'Brain/crons/new.md', 'Brain/logs/diary.md', 'Brain/state/of-things.md', 'Brain/logs/activity-2026-01-01.jsonl', 'Brain/logs/web.stdout.log', 'Brain/crons/.running.json', 'Brain/session-ids']) put(vault, rel, 'by the run')
    noteUserWrite(vault, ['other.md'])
    await run.toolFinished('sh')
    // the marks of ai's lines are written after the step, through `.daemon`: before the link is led elsewhere here
    await run.marked!()
    await run.toolStarted('sh2', {})
    put(vault, 'Brain/state/cron-seen.json', '{}')
    // led elsewhere by the run, it is still what it was when the run began
    rmSync(join(vault, '.daemon'))
    symlinkSync(join(vault, 'logs'), join(vault, '.daemon'))
    put(vault, 'logs/state/x.md', 'by the run')
    await run.toolFinished('sh2')
    rmSync(join(vault, '.daemon'))
    symlinkSync(join(vault, 'Brain'), join(vault, '.daemon'))
    await run.finish()
    const r = await runOf(vault, run.id)
    const all = [...r.files, ...r.others].map(f => f.path).filter(p => p !== '.daemon' && !p.startsWith('logs/logs/')).sort() // the record itself, saved while the link led there
    expect(all).toEqual(['Brain/crons/new.md', 'Brain/logs/diary.md', 'Brain/state.md', 'Brain/state/of-things.md', 'a.md', 'logs/mine.md', 'logs/state/x.md'])
})
