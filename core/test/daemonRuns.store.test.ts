// The record store of daemon runs: atomic JSON records, blobs kept in the area's own repo and
// pinned by a ref so `git gc` cannot drop them. Real scratch repos, no mocks.
import { test, expect } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { commitVault, gitEnv } from '../src/backup'
import {
    areaRepoReady,
    areaRoot,
    gitRaw,
    newRunId,
    pinRun,
    pruneRuns,
    readBlob,
    readFileBlob,
    readRun,
    runsDir,
    writeBlob,
    writeRun,
} from '../src/daemonRuns/store'
import { recordingEnded, recordingStarted } from '../src/daemonRuns/userWrites'
import type { RunRecord } from '../src/daemonRuns/types'

const dec = new TextDecoder()
const enc = new TextEncoder()

const rec = (id: string, over: Partial<RunRecord> = {}): RunRecord => ({
    v: 1,
    id,
    kind: 'cron',
    name: 'weekly',
    startedAt: new Date().toISOString(),
    files: [],
    others: [],
    ...over,
})

async function repoVault(files: Record<string, string> = { 'a.md': 'hello' }): Promise<string> {
    const vault = tempDir('bismuth-runstore-')
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(join(vault, rel, '..'), { recursive: true })
        writeFileSync(join(vault, rel), text)
    }
    await commitVault(vault, 'init')
    return vault
}

test('newRunId: sortable by time, only [a-z0-9-]', async () => {
    const a = newRunId()
    await Bun.sleep(3)
    const b = newRunId()
    expect(a).toMatch(/^[a-z0-9-]+$/)
    expect(a < b).toBe(true)
    expect(new Set(Array.from({ length: 200 }, newRunId)).size).toBe(200)
})

test('writeRun + readRun round trip, leaving no temp file behind', async () => {
    const dir = tempDir('bismuth-runstore-')
    const r = rec(newRunId(), {
        files: [{ area: 'vault', path: 'a.md', edits: [{ before: null, after: 'a'.repeat(40) }] }],
    })
    await writeRun(dir, r)
    await writeRun(dir, { ...r, endedAt: '2026-01-01T00:00:00.000Z' })
    expect((await readRun(dir, r.id))?.endedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(readdirSync(runsDir(dir))).toEqual([`${r.id}.json`])
})

test('readRun: null for a bad id, a missing file and a malformed one', async () => {
    const dir = tempDir('bismuth-runstore-')
    expect(await readRun(dir, 'nope')).toBe(null)
    expect(await readRun(dir, '../x')).toBe(null)
    expect(await readRun(dir, '')).toBe(null)
    mkdirSync(runsDir(dir), { recursive: true })
    writeFileSync(join(runsDir(dir), 'bad.json'), '{not json')
    writeFileSync(join(runsDir(dir), 'old.json'), JSON.stringify({ v: 0, id: 'old' }))
    writeFileSync(join(runsDir(dir), 'shape.json'), JSON.stringify({ v: 1, id: 'shape', name: 'x' }))
    expect(await readRun(dir, 'bad')).toBe(null)
    expect(await readRun(dir, 'old')).toBe(null)
    expect(await readRun(dir, 'shape')).toBe(null)
})

test('writeBlob / readBlob keep any bytes, binary included', async () => {
    const vault = await repoVault()
    const bin = new Uint8Array([0, 255, 1, 0, 10, 13, 200])
    const sha = await writeBlob(vault, 'vault', bin)
    expect(Array.from(await readBlob(vault, 'vault', sha))).toEqual(Array.from(bin))
    const text = await writeBlob(vault, 'vault', enc.encode('héllo 🎉'))
    expect(dec.decode(await readBlob(vault, 'vault', text))).toBe('héllo 🎉')
    await expect(readBlob(vault, 'vault', '--all')).rejects.toThrow()
    await expect(readBlob(vault, 'vault', 'a'.repeat(40))).rejects.toThrow()
})

test('areaRepoReady: needs the area its own repo with a commit', async () => {
    const empty = tempDir('bismuth-runstore-')
    expect(await areaRepoReady(empty, 'vault')).toBe(false)
    await gitRaw(empty, ['init', '-q'])
    expect(await areaRepoReady(empty, 'vault')).toBe(false) // no commit yet
    const vault = await repoVault()
    expect(await areaRepoReady(vault, 'vault')).toBe(true)
    // a memory folder inside a repo, but with no repo of its own, is not ready
    mkdirSync(areaRoot(vault, 'memory'), { recursive: true })
    expect(await areaRepoReady(vault, 'memory')).toBe(false)
    writeFileSync(join(areaRoot(vault, 'memory'), 'm.md'), 'brain')
    await commitVault(areaRoot(vault, 'memory'), 'init')
    expect(await areaRepoReady(vault, 'memory')).toBe(true)
})

test('pinRun: blobs survive git gc --prune=now, and HEAD and the index are untouched', async () => {
    const vault = await repoVault()
    const loose = await writeBlob(vault, 'vault', enc.encode('written by a run, never committed'))
    const unpinned = await writeBlob(vault, 'vault', enc.encode('nobody keeps this'))
    const mem = areaRoot(vault, 'memory')
    mkdirSync(mem, { recursive: true })
    writeFileSync(join(mem, 'm.md'), 'brain')
    await commitVault(mem, 'init')
    const memBlob = await writeBlob(vault, 'memory', enc.encode('memory edit'))
    const id = newRunId()
    const r = rec(id, {
        files: [
            { area: 'vault', path: 'a.md', edits: [{ before: null, after: loose }] },
            { area: 'memory', path: 'm.md', edits: [{ before: null, after: memBlob }] },
        ],
    })
    const head = (await gitRaw(vault, ['rev-parse', 'HEAD'])).out
    const index = readFileSync(join(vault, '.git', 'index'))
    await pinRun(vault, r)
    await pinRun(vault, r) // a second pin replaces the first
    for (const root of [vault, mem]) await gitRaw(root, ['gc', '--prune=now', '-q'])
    expect(dec.decode(await readBlob(vault, 'vault', loose))).toBe('written by a run, never committed')
    expect(dec.decode(await readBlob(vault, 'memory', memBlob))).toBe('memory edit')
    await expect(readBlob(vault, 'vault', unpinned)).rejects.toThrow()
    const refs = dec.decode((await gitRaw(vault, ['for-each-ref', '--format=%(refname)'])).out)
    expect(refs).toContain(`refs/bismuth/run-${id}`)
    expect(Array.from((await gitRaw(vault, ['rev-parse', 'HEAD'])).out)).toEqual(Array.from(head))
    expect(readFileSync(join(vault, '.git', 'index')).equals(index)).toBe(true)
    expect(dec.decode((await gitRaw(vault, ['status', '--porcelain'])).out)).toBe('')
})

test('pruneRuns: removes old records and their pins, keeps recent and live ones', async () => {
    const vault = await repoVault()
    const daemon = join(vault, '.daemon')
    const day = 86_400_000
    const idAt = (ms: number, tail: string) => `${ms.toString(36).padStart(9, '0')}-${tail}`
    const old = idAt(Date.now() - 40 * day, 'old1')
    const recent = idAt(Date.now() - 2 * day, 'new1')
    const live = idAt(Date.now() - 40 * day, 'live')
    const blob = await writeBlob(vault, 'vault', enc.encode('x'))
    for (const [id, ended] of [
        [old, true],
        [recent, true],
        [live, false],
    ] as const) {
        const r = rec(id, {
            startedAt: new Date(Number.parseInt(id.slice(0, 9), 36)).toISOString(),
            files: [{ area: 'vault', path: 'a.md', edits: [{ before: null, after: blob }] }],
        })
        if (ended) r.endedAt = r.startedAt
        await writeRun(daemon, r)
        await pinRun(vault, r)
    }
    recordingStarted(vault, live)
    await pruneRuns(vault, 30)
    recordingEnded(vault, live)
    expect(await readRun(daemon, old)).toBe(null)
    expect(await readRun(daemon, recent)).not.toBe(null)
    expect(await readRun(daemon, live)).not.toBe(null)
    const refs = dec.decode((await gitRaw(vault, ['for-each-ref', '--format=%(refname)'])).out)
    expect(refs).not.toContain(`run-${old}`)
    expect(refs).toContain(`run-${recent}`)
    expect(refs).toContain(`run-${live}`)
    expect(existsSync(join(runsDir(daemon), `${old}.json`))).toBe(false)
})

test('git env leaking in from a hook does not redirect the store', async () => {
    const vault = await repoVault()
    const other = await repoVault({ 'z.md': 'other' })
    const before = process.env.GIT_DIR
    process.env.GIT_DIR = join(other, '.git')
    try {
        expect(gitEnv().GIT_DIR).toBeUndefined()
        const sha = await writeBlob(vault, 'vault', enc.encode('stays in vault'))
        expect(dec.decode(await readBlob(vault, 'vault', sha))).toBe('stays in vault')
        await expect(readBlob(other, 'vault', sha)).rejects.toThrow()
    } finally {
        if (before === undefined) delete process.env.GIT_DIR
        else process.env.GIT_DIR = before
    }
})

test('pinRun leaves out a blob the repo does not have and still pins the rest', async () => {
    const vault = await repoVault()
    const sha = await writeBlob(vault, 'vault', enc.encode('kept'))
    const r = rec(newRunId(), { files: [{ area: 'vault', path: 'a.md', edits: [{ before: 'a'.repeat(40), after: sha }] }] })
    await pinRun(vault, r)
    const names = dec.decode((await gitRaw(vault, ['ls-tree', '--name-only', `refs/bismuth/run-${r.id}`])).out).trim()
    expect(names).toBe(sha)
    await pinRun(vault, rec(newRunId(), { files: [{ area: 'vault', path: 'a.md', edits: [{ before: null, after: 'b'.repeat(40) }] }] }))
})

test('a blob reads the same whatever core.autocrlf says', async () => {
    const vault = await repoVault()
    const sha = await writeBlob(vault, 'vault', enc.encode('one\ntwo\n'))
    await gitRaw(vault, ['config', 'core.autocrlf', 'true'])
    expect(dec.decode(await readBlob(vault, 'vault', sha))).toBe('one\ntwo\n')
    expect(dec.decode(await readFileBlob(vault, 'vault', 'a.md', sha))).toBe('one\ntwo\n')
    await expect(readFileBlob(vault, 'vault', 'a.md', 'a'.repeat(40))).rejects.toThrow()
})
