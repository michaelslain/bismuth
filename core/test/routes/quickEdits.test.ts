// A row or a task written from a list read earlier: undo of a deleted row, and task lines that moved.
import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { todayISO } from '../../src/dates'
import { setFileAccess } from '../../src/fileAccess'
import { holdNote } from '../../src/noteWriteLock'
import { createLocalBackend } from '../../src/localBackend'
import { createServer } from '../../src/server'
import { makeVault, tempDir } from '../helpers'
import { ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-quick-edits-run-')
afterEach(() => setFileAccess(undefined as unknown as Parameters<typeof setFileAccess>[0]))

const HEAD = '{"type":"base","view":"table"}\n'
const lines = (...titles: string[]) => titles.map(t => `{"title":"${t}"}\n`).join('')
const base = (...titles: string[]) => HEAD + lines(...titles)

type Post = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>
async function onServer(files: Record<string, string>, run: (post: Post, read: (rel: string) => string) => Promise<void>) {
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    try {
        await run(
            async (path, body) => {
                const res = await ownerFetch(`http://localhost:${server.port}${path}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(body),
                })
                return { status: res.status, body: await res.json().catch(() => null) }
            },
            rel => readFileSync(join(vault, rel), 'utf8'),
        )
    } finally {
        server.stop(true)
    }
}
async function inProcess(files: Record<string, string>, run: (post: Post, read: (rel: string) => string) => Promise<void>) {
    const vault = makeVault(files)
    const be = createLocalBackend({ vault })
    await run(
        async (path, body) => {
            try {
                return { status: 200, body: await be.dispatch('POST', path, body) }
            } catch (e) {
                return { status: (e as { statusCode?: number }).statusCode ?? 500, body: null }
            }
        },
        rel => readFileSync(join(vault, rel), 'utf8'),
    )
}

for (const [name, on] of Object.entries({ 'the server': onServer, 'the in-process backend': inProcess })) {
    describe(`undo of a deleted row on ${name}`, () => {
        test('goes back between its neighbours after another writer added a row on top', () =>
            on({ 'r.base.jsonl': base('A', 'B', 'C') }, async (post, read) => {
                const file = 'r.base.jsonl'
                const gone = await post('/row/delete', { file, index: 1, was: { title: 'B' } })
                expect(gone.status).toBe(200)
                const { place } = gone.body as { place: { index: number } }
                expect(place.index).toBe(1)
                await post('/row/update', { file, index: null, note: { title: 'X' }, at: { index: 0 } })
                expect(read(file)).toBe(base('X', 'A', 'C'))
                expect((await post('/row/update', { file, index: null, note: { title: 'B' }, at: place })).status).toBe(200)
                expect(read(file)).toBe(base('X', 'A', 'B', 'C'))
            }))

        test('is refused with a place that is none, and never creates the base again', () =>
            on({ 'r.base.jsonl': base('A') }, async (post, read) => {
                for (const at of [null, 1, {}, { index: '0' }, { index: 0.5 }, { index: 0, above: 1 }, { index: 0, below: {} }])
                    expect([at, (await post('/row/update', { file: 'r.base.jsonl', index: null, note: { title: 'B' }, at })).status]).toEqual([at, 400])
                expect(read('r.base.jsonl')).toBe(base('A'))
                const lost = await post('/row/update', { file: 'gone.base.jsonl', index: null, note: { title: 'B' }, at: { index: 0 } })
                expect(lost.status).toBeGreaterThanOrEqual(400)
                expect(() => read('gone.base.jsonl')).toThrow()
            }))
    })
}

const NOTE = '- [ ] new\n- [ ] a\n- [ ] b\n'
const WRITES: [path: string, body: object, after: string][] = [
    ['/tasks/toggle', {}, `- [ ] new\n- [ ] b\n- [x] a [done ${todayISO()}]\n`],
    ['/tasks/update', { patch: { description: 'renamed' } }, '- [ ] new\n- [ ] renamed\n- [ ] b\n'],
    ['/tasks/reschedule', { field: 'due', date: '2026-02-02' }, '- [ ] new\n- [ ] a [due 2026-02-02]\n- [ ] b\n'],
    ['/tasks/delete', {}, '- [ ] new\n- [ ] b\n'],
]
describe('a task named by its line and what the line reads', () => {
    for (const [path, body, after] of WRITES)
        test(`${path} refuses a line that reads something else by now`, () =>
            onServer({ 'n.md': NOTE }, async (post, read) => {
                for (const line of [0, 2, 9, -1]) {
                    expect([line, (await post(path, { path: 'n.md', line, raw: '- [ ] a', ...body })).status]).toEqual([line, 409])
                    expect(read('n.md')).toBe(NOTE)
                }
                expect((await post(path, { path: 'n.md', line: 1, raw: '- [ ] a', ...body })).status).toBe(200)
                expect(read('n.md')).toBe(after)
            }))

    test('the in-process toggle refuses it too', () =>
        inProcess({ 'n.md': NOTE }, async (post, read) => {
            expect((await post('/tasks/toggle', { path: 'n.md', line: 0, raw: '- [ ] a' })).status).toBe(409)
            expect(read('n.md')).toBe(NOTE)
            expect((await post('/tasks/toggle', { path: 'n.md', line: 1, raw: '- [ ] a' })).status).toBe(200)
            expect(read('n.md')).toContain('- [x] a')
        }))

    test('without what it reads, the line alone names it', () =>
        onServer({ 'n.md': NOTE }, async (post, read) => {
            expect((await post('/tasks/delete', { path: 'n.md', line: 0 })).status).toBe(200)
            expect(read('n.md')).toBe('- [ ] a\n- [ ] b\n')
        }))
})

test('an agent whose note is hidden while its write waits learns nothing of the line and changes nothing', async () => {
    const vault = makeVault({ 'n.md': NOTE })
    const server = createServer({ vault, port: 0 })
    const hidden = '---\nvisibility: hidden\n---\n- [ ] SECRET\n'
    try {
        const statuses: number[] = []
        for (const [path, body] of WRITES)
            for (const raw of ['- [ ] SECRET', '- [ ] guess']) {
                writeFileSync(join(vault, 'n.md'), NOTE)
                let waiting!: Promise<Response>
                await holdNote(vault, 'n.md', async () => {
                    waiting = ownerFetch(`http://localhost:${server.port}${path}`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', 'X-Bismuth-Channel': 'chat' },
                        body: JSON.stringify({ path: 'n.md', line: 3, raw, ...body }),
                    })
                    await Bun.sleep(100)
                    writeFileSync(join(vault, 'n.md'), hidden)
                })
                statuses.push((await waiting).status)
                expect(readFileSync(join(vault, 'n.md'), 'utf8')).toBe(hidden)
            }
        expect(statuses).toEqual(Array(8).fill(403))
    } finally {
        server.stop(true)
    }
})
