// A row or a task written from a list read earlier: undo of a deleted row, and task lines that moved.
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { todayISO } from '../../src/dates'
import { getFileAccess, setFileAccess } from '../../src/fileAccess'
import { holdNote, lastHold, lockFileName, NOTE_LOCK_DIR, noteLockName } from '../../src/noteWriteLock'
import { createLocalBackend } from '../../src/localBackend'
import { createServer } from '../../src/server'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-quick-edits-run-')
afterEach(() => setFileAccess(undefined as unknown as Parameters<typeof setFileAccess>[0]))

/** Calls `send` and returns once its request waits behind the hold of `rel` that the caller has
 *  (`waited`), or is answered without asking for the note. A fixed sleep is too short on a busy machine, and the request
 *  then meets the change made next before it ever waits. */
async function untilWaiting(vault: string, rel: string, send: () => Promise<Response>): Promise<{ answer: Promise<Response>; waited: boolean }> {
    const mine = lastHold(vault, rel)
    const answer = send()
    let answered = false
    void answer.finally(() => (answered = true))
    while (!answered && lastHold(vault, rel) === mine) await Bun.sleep(5)
    return { answer, waited: !answered }
}

/** Waits until the server lets an agent read `rels` again: for a moment after they are reset it still
 *  holds them hidden, and would refuse a request before it ever waits. */
async function untilSeen(port: number | undefined, ...rels: string[]) {
    for (const rel of rels)
        while ((await agentFetch(`http://localhost:${port}/file?path=${rel}`, undefined, 'chat')).status !== 200) await Bun.sleep(20)
}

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
                for (const at of [null, 1, {}, { index: '0' }, { index: 0.5 }, { index: 0, above: 1 }, { index: 0, below: {} }, { index: 0, above: 'A' }, { index: 0, row: 1 }])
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
                await untilSeen(server.port, 'n.md')
                let waiting!: Promise<Response>
                await holdNote(vault, 'n.md', async () => {
                    const sent = await untilWaiting(vault, 'n.md', () =>
                        ownerFetch(`http://localhost:${server.port}${path}`, {
                            method: 'POST',
                            headers: { 'content-type': 'application/json', 'X-Bismuth-Channel': 'chat' },
                            body: JSON.stringify({ path: 'n.md', line: 3, raw, ...body }),
                        }),
                    )
                    expect([path, sent.waited]).toEqual([path, true])
                    waiting = sent.answer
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

test('an agent changes no row, card or property of a file that was hidden from it while its write waited', async () => {
    const BASE = base('A', 'B')
    const CARD = '---\ntags: [flashcards]\n---\nq::a\n'
    const files = { 'r.base.jsonl': BASE, 'n.md': CARD, 'in/r.base.jsonl': BASE, '.settings': '' }
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    const HIDDEN = { 'r.base.jsonl': BASE.replace('"type"', '"visibility":"hidden","type"'), 'n.md': CARD.replace('---\n', '---\nvisibility: hidden\n') }
    const FOLDER = 'folderVisibility:\n  in: hidden\n'
    const file = 'r.base.jsonl'
    const writes: [string, Record<string, unknown>, keyof typeof files][] = [
        ['/row/update', { index: 0, note: { title: 'X' } }, file],
        ['/row/update', { index: null, note: { title: 'X' } }, file],
        ['/row/update', { index: null, note: { title: 'X' }, at: { index: 0 } }, file],
        ['/rows/update', { updates: [{ index: 1, note: { title: 'X' } }] }, file],
        ['/row/delete', { index: 0 }, file],
        ['/row/reorder', { from: 0, to: 1 }, file],
        ['/cards/review', { index: 0, response: 'good' }, file],
        ['/cards/review', { id: 'n.md::0::0', response: 'good' }, 'n.md'],
        ['/set-property', { key: 'k', value: 1 }, 'n.md'],
        ['/delete-property', { key: 'tags' }, 'n.md'],
        ['/set-properties', { writes: [{ path: 'n.md', key: 'k', value: 1 }] }, 'n.md'],
        ['/row/update', { index: 0, note: { title: 'X' } }, 'in/r.base.jsonl'],
    ]
    const send = (path: string, body: object, target: string, channel?: string) =>
        ownerFetch(`http://localhost:${server.port}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(channel && { 'X-Bismuth-Channel': channel }) },
            body: JSON.stringify({ ...body, ...(target.endsWith('.jsonl') ? { file: target } : { path: target }) }),
        })
    try {
        for (const [path, body, target] of writes) {
            for (const [rel, text] of Object.entries(files)) writeFileSync(join(vault, rel), text)
            await untilSeen(server.port, target)
            const [by, text] = target === 'in/r.base.jsonl' ? ['.settings', FOLDER] : [target, HIDDEN[target as keyof typeof HIDDEN]]
            let waiting!: Promise<Response>
            await holdNote(vault, target, async () => {
                const sent = await untilWaiting(vault, target, () => send(path, body, target, 'chat'))
                expect([path, sent.waited]).toEqual([path, true])
                waiting = sent.answer
                writeFileSync(join(vault, by!), text!)
            })
            const res = await waiting
            expect([path, res.status, await res.text()]).toEqual([path, 403, expect.not.stringContaining('title')])
            expect([path, readFileSync(join(vault, target), 'utf8')]).toEqual([path, by === target ? text! : files[target]])
            // the person's own goes through, and so does an agent's where nothing is hidden
            expect([path, (await send(path, body, target)).status]).toEqual([path, 200])
            for (const [rel, was] of Object.entries(files)) writeFileSync(join(vault, rel), was)
            if (!target.startsWith('in/')) expect([path, (await send(path, body, target, 'chat')).status]).toEqual([path, 200])
        }
    } finally {
        server.stop(true)
    }
}, 30_000)

test('an agent neither saves nor archives tasks of a note that was hidden from it while its write waited', async () => {
    const TASKS = '- [x] done\nq\n'
    const HIDDEN = `---\nvisibility: hidden\n---\n${TASKS}`
    const vault = makeVault({ 'n.md': TASKS, '.settings': '' })
    const server = createServer({ vault, port: 0 })
    const send = (method: string, path: string, body: object) =>
        ownerFetch(`http://localhost:${server.port}${path}`, { method, headers: { 'content-type': 'application/json', 'X-Bismuth-Channel': 'chat' }, body: JSON.stringify(body) })
    try {
        for (const [method, path, body, answer] of [
            ['PUT', '/file', { path: 'n.md', contents: 'x' }, [403, '']],
            ['PUT', '/file', { path: 'n.md', contents: 'x', baseText: TASKS }, [403, '']],
            ['POST', '/tasks/archive', { path: 'n.md' }, [200, '"removed":0']],
            ['POST', '/tasks/archive', {}, [200, '"removed":0']],
        ] as const) {
            writeFileSync(join(vault, 'n.md'), TASKS)
            await untilSeen(server.port, 'n.md')
            let waiting!: Promise<Response>
            await holdNote(vault, 'n.md', async () => {
                const sent = await untilWaiting(vault, 'n.md', () => send(method, path, body))
                expect([path, sent.waited]).toEqual([path, true])
                waiting = sent.answer
                writeFileSync(join(vault, 'n.md'), HIDDEN)
            })
            const res = await waiting
            expect([path, res.status, await res.text()]).toEqual([path, answer[0], expect.stringContaining(answer[1])])
            expect([path, readFileSync(join(vault, 'n.md'), 'utf8')]).toEqual([path, HIDDEN])
        }
    } finally {
        server.stop(true)
    }
}, 30_000)

test('a task never lands in a note that was hidden from the agent while it waited', async () => {
    const files = { 'n.md': NOTE, 'to.md': 'to\n', 'in/seen.md': 'seen\n', '.settings': '' }
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    const HIDDEN = '---\nvisibility: hidden\n---\nSECRET\n'
    const FOLDER = 'folderVisibility:\n  in: hidden\n'
    const read = (rel: string) => (existsSync(join(vault, rel)) ? readFileSync(join(vault, rel), 'utf8') : null)
    try {
        // hidden by its own text; in a folder hidden meanwhile, the note there already or not
        for (const [to, by, text] of [['to.md', 'to.md', HIDDEN], ['in/seen.md', '.settings', FOLDER], ['in/new.md', '.settings', FOLDER]])
            for (const [path, body] of [['/tasks/move', { path: 'n.md', line: 1, raw: '- [ ] a', to }], ['/tasks/create', { file: to, body: 'mine' }]] as const) {
                for (const [rel, was] of Object.entries(files)) writeFileSync(join(vault, rel), was)
                await untilSeen(server.port, 'to.md', 'in/seen.md')
                const send = () =>
                    ownerFetch(`http://localhost:${server.port}${path}`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', 'X-Bismuth-Channel': 'chat' },
                        body: JSON.stringify(body),
                    })
                let waiting!: Promise<Response>
                await holdNote(vault, to, async () => {
                    const sent = await untilWaiting(vault, to, send)
                    expect([path, to, sent.waited]).toEqual([path, to, true])
                    waiting = sent.answer
                    writeFileSync(join(vault, by), text)
                })
                const before = to === by ? text : read(to)
                expect([path, to, (await waiting).status]).toEqual([path, to, 403])
                expect([read(to), read('n.md')]).toEqual([before, NOTE])
            }
    } finally {
        server.stop(true)
    }
}, 20_000)

test('a move keeps what another program saves to either note while the move is checked', async () => {
    const vault = makeVault({ 'n.md': NOTE, 'to.md': 'to\n' })
    const real = await getFileAccess() // before the server asks for it, whose answer would replace the one set below
    const server = createServer({ vault, port: 0 })
    const put = (rel: string, text: string) => writeFileSync(join(vault, rel), text)
    const read = (rel: string) => readFileSync(join(vault, rel), 'utf8')
    const lock = join(vault, NOTE_LOCK_DIR, `.${lockFileName(noteLockName('n.md'))}.lock`)
    // `at` a read of a note by the move, which holds the source: the first of the destination comes before the check, the third of the source after the task landed
    const move = async (after: () => void, [note, at] = ['to.md', 1]) => {
        let reads = 0
        setFileAccess({
            ...real,
            readNote: async (root, rel) => {
                const text = await real.readNote(root, rel)
                if (rel !== note || !existsSync(lock) || ++reads !== at) return text
                after()
                return at === 1 ? text : real.readNote(root, rel)
            },
        })
        const res = await ownerFetch(`http://localhost:${server.port}/tasks/move`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: 'n.md', line: 1, raw: '- [ ] a', to: 'to.md' }),
        })
        return res.status
    }
    try {
        expect(await move(() => put('to.md', 'to\ntheirs\n'))).toBe(200)
        expect(read('to.md')).toStartWith('to\ntheirs\n- [ ] a\n')
        put('n.md', NOTE)
        put('to.md', 'to\n')
        // the task is on another line by then
        expect(await move(() => put('n.md', `theirs\n${NOTE}`))).toBe(409)
        expect([read('n.md'), read('to.md')]).toEqual([`theirs\n${NOTE}`, 'to\n'])
        // saved after the task landed: no other line is taken out
        put('n.md', NOTE)
        expect(await move(() => put('n.md', `theirs\n${NOTE}`), ['n.md', 3])).toBe(409)
        expect([read('n.md'), read('to.md')]).toEqual([`theirs\n${NOTE}`, 'to\n- [ ] a\n'])
        // so when the hold of the source is lost by then
        put('n.md', NOTE)
        put('to.md', 'to\n')
        expect(await move(() => unlinkSync(lock), ['n.md', 3])).toBe(409)
        expect([read('n.md'), read('to.md')]).toEqual([NOTE, 'to\n- [ ] a\n'])
        // the hold of the source was lost before: the task is not copied
        put('n.md', NOTE)
        put('to.md', 'to\n')
        expect(await move(() => unlinkSync(lock), ['to.md', 2])).toBe(503)
        expect([read('n.md'), read('to.md')]).toEqual([NOTE, 'to\n'])
    } finally {
        server.stop(true)
    }
})
