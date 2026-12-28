// A whole-note writer reads the note and writes it back; a jot appended in between would be lost.
// Each writer family runs under the note's hold (noteWriteLock.ts), so a writer started while a
// jot holds the note waits for it and then reads what the jot left.
import { describe, expect, test } from 'bun:test'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { todayISO } from '../src/dates'
import { appendJot } from '../src/jot'
import { holdNote } from '../src/noteWriteLock'
import { createServer } from '../src/server'
import { applyReview, collectCards } from '../src/srs/cards'
import { replaceInVault } from '../src/replace'
import { appendTaskLine } from '../src/taskCreate'
import { describeImage, imageDescribeDeps } from '../src/imageDescribe'
import { markTranscript } from '../src/transcribe'
import { writeApprovedCheck, writeTranscript, writeTranscriptPage } from '../src/transcript'
import { acceptLinkFix, undoLinkFix } from '../src/linkFix/service'
import { linkProblemId } from '../src/linkFix/problems'
import { makeVault, tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-note-writers-run-')

const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')

/**
 * Start `writer` while a jot holds `rel` and has not yet appended. The writer must not touch the
 * note meanwhile; once the jot is in, it must finish with the jot kept. Resolves to what `writer`
 * settled with.
 */
async function writerBesideJot<T>(
    vault: string,
    rel: string,
    writer: () => Promise<T>,
    jot: string | ((vault: string, rel: string) => void) = 'the jot',
): Promise<PromiseSettledResult<T>> {
    const before = read(vault, rel)
    let release!: () => void
    const held = holdNote(vault, rel, async () => {
        await new Promise<void>(r => (release = r))
        if (typeof jot === 'string') appendJot(vault, rel, jot)
        else jot(vault, rel)
    })
    const started = writer()
    const settled = Promise.allSettled([started]).then(([r]) => r)
    await Bun.sleep(100)
    expect(read(vault, rel)).toBe(before)
    release()
    await held
    return await settled
}

async function withServer<T>(files: Record<string, string>, run: (vault: string, post: (path: string, body: unknown, method?: string) => Promise<Response>) => Promise<T>): Promise<T> {
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    try {
        return await run(vault, (path, body, method = 'POST') =>
            ownerFetch(`http://localhost:${server.port}${path}`, {
                method,
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
            }),
        )
    } finally {
        server.stop(true)
    }
}

describe('routes', () => {
    const cases: Array<{
        name: string
        files: Record<string, string>
        rel?: string
        call: [path: string, body: unknown]
        expects: string[]
    }> = [
        { name: 'POST /tasks/toggle', files: { 'n.md': '- [ ] a\n' }, call: ['/tasks/toggle', { path: 'n.md', line: 0 }], expects: ['- [x] a', '- the jot'] },
        { name: 'POST /tasks/reschedule', files: { 'n.md': '- [ ] a [due 2026-01-01]\n' }, call: ['/tasks/reschedule', { path: 'n.md', line: 0, field: 'due', date: '2026-02-02' }], expects: ['2026-02-02', '- the jot'] },
        { name: 'POST /tasks/update', files: { 'n.md': '- [ ] a\n' }, call: ['/tasks/update', { path: 'n.md', line: 0, patch: { description: 'renamed' } }], expects: ['renamed', '- the jot'] },
        { name: 'POST /tasks/delete', files: { 'n.md': '- [ ] a\n- [ ] b\n' }, call: ['/tasks/delete', { path: 'n.md', line: 0 }], expects: ['- [ ] b', '- the jot'] },
        { name: 'POST /tasks/archive', files: { 'n.md': '- [x] a\n- [ ] b\n' }, call: ['/tasks/archive', { path: 'n.md' }], expects: ['- [ ] b', '- the jot'] },
        { name: 'POST /tasks/create', files: { 'n.md': '- [ ] a\n' }, call: ['/tasks/create', { file: 'n.md', body: 'new one' }], expects: ['- [ ] new one', '- the jot'] },
        { name: 'POST /set-property', files: { 'n.md': '---\na: 1\n---\nbody\n' }, call: ['/set-property', { path: 'n.md', key: 'b', value: 2 }], expects: ['b: 2', '- the jot'] },
        { name: 'POST /set-properties', files: { 'n.md': '---\na: 1\n---\nbody\n' }, call: ['/set-properties', { writes: [{ path: 'n.md', key: 'b', value: 2 }] }], expects: ['b: 2', '- the jot'] },
        { name: 'POST /delete-property', files: { 'n.md': '---\na: 1\nb: 2\n---\nbody\n' }, call: ['/delete-property', { path: 'n.md', key: 'b' }], expects: ['a: 1', '- the jot'] },
        {
            name: 'POST /row/update',
            files: { 'c.base.jsonl': '{"type":"base","view":"table"}\n{"name":"a"}\n' },
            rel: 'c.base.jsonl',
            call: ['/row/update', { file: 'c.base.jsonl', index: null, note: { name: 'b' } }],
            expects: ['"name":"b"', '"name":"the jot"'],
        },
        {
            name: 'POST /rows/update',
            files: { 'c.base.jsonl': '{"type":"base","view":"table"}\n{"name":"a"}\n' },
            rel: 'c.base.jsonl',
            call: ['/rows/update', { file: 'c.base.jsonl', updates: [{ index: null, note: { name: 'b' } }] }],
            expects: ['"name":"b"', '"name":"the jot"'],
        },
        {
            name: 'POST /row/delete',
            files: { 'c.base.jsonl': '{"type":"base","view":"table"}\n{"name":"a"}\n{"name":"b"}\n' },
            rel: 'c.base.jsonl',
            call: ['/row/delete', { file: 'c.base.jsonl', index: 0 }],
            expects: ['"name":"b"', '"name":"the jot"'],
        },
        {
            name: 'POST /row/reorder',
            files: { 'c.base.jsonl': '{"type":"base","view":"table"}\n{"name":"a"}\n{"name":"b"}\n' },
            rel: 'c.base.jsonl',
            call: ['/row/reorder', { file: 'c.base.jsonl', from: 0, to: 1 }],
            expects: ['"name":"a"', '"name":"b"', '"name":"the jot"'],
        },
        {
            name: 'POST /cards/review (a row)',
            files: { 'c.base.jsonl': '{"type":"base","view":"flashcards"}\n{"front":"q","back":"a"}\n' },
            rel: 'c.base.jsonl',
            call: ['/cards/review', { file: 'c.base.jsonl', index: 0, response: 'good' }],
            expects: ['"due"', '"name":"the jot"'],
        },
        {
            name: 'POST /links/accept',
            files: { 'n.md': 'a [[Gone]]\n' },
            call: ['/links/accept', { id: linkProblemId('n.md', 'Gone'), path: 'n.md', fix: { kind: 'unlink' } }],
            expects: ['- the jot'],
        },
    ]
    for (const c of cases) {
        test(`${c.name} waits for a jot holding the note and keeps it`, () =>
            withServer(c.files, async (vault, post) => {
                const rel = c.rel ?? 'n.md'
                const jot = rel.endsWith('.jsonl') ? (v: string, r: string) => appendFileSync(join(v, r), '{"name":"the jot"}\n') : undefined
                const res = await writerBesideJot(vault, rel, () => post(...c.call), jot)
                expect(res.status).toBe('fulfilled')
                const text = read(vault, rel)
                for (const want of c.expects) expect(text).toContain(want)
            }))
    }

    test('POST /tasks/move holds each note in turn, and the other note is not held while this one is', () =>
        withServer({ 'a.md': '- [ ] one\n', 'b.md': '- [ ] two\n' }, async (vault, post) => {
            const res = await writerBesideJot(vault, 'a.md', () => post('/tasks/move', { path: 'a.md', line: 0, to: 'b' }))
            expect(res.status).toBe('fulfilled')
            expect(read(vault, 'a.md')).toBe('- the jot\n')
            expect(read(vault, 'b.md')).toBe('- [ ] two\n- [ ] one\n')
            // and the destination: a jot holding it delays the append, and is kept
            writeFileSync(join(vault, 'c.md'), '- [ ] three\n')
            const dest = await writerBesideJot(vault, 'b.md', () => post('/tasks/move', { path: 'c.md', line: 0, to: 'b' }))
            expect(dest.status).toBe('fulfilled')
            expect(read(vault, 'b.md')).toBe('- [ ] two\n- [ ] one\n- the jot\n- [ ] three\n')
        }))

    test('POST /tasks/move refuses a line that no longer reads what was picked', () =>
        withServer({ 'a.md': 'new\n- [ ] a\n- [ ] b\n', 'b.md': '' }, async (vault, post) => {
            expect((await post('/tasks/move', { path: 'a.md', line: 1, to: 'b', raw: '- [ ] b' })).status).toBe(409)
            expect(read(vault, 'a.md')).toBe('new\n- [ ] a\n- [ ] b\n')
            expect(read(vault, 'b.md')).toBe('')
            await post('/tasks/move', { path: 'a.md', line: 2, to: 'b', raw: '- [ ] b' })
            expect(read(vault, 'b.md')).toBe('- [ ] b\n')
        }))

    test('POST /daily-note finds the note a jot just made instead of replacing it', () =>
        withServer({ '.settings': 'dailyNotes:\n  - id: d\n    label: D\n    folder: Journal\n    fileName: "{{date}} journal"\n' }, async (vault, post) => {
            const rel = `Journal/${todayISO()} journal.md`
            const jotted = holdNote(vault, rel, async () => {
                await Bun.sleep(100)
                appendJot(vault, rel, 'first thing')
            })
            const res = await post('/daily-note', { id: 'd' })
            await jotted
            expect(await res.json()).toEqual({ path: rel, created: false })
            expect(read(vault, rel)).toBe('- first thing\n')
        }))
})

describe('functions', () => {
    test('applyReview keeps the jot', async () => {
        const vault = makeVault({ 'n.md': '#flashcards\n\n2+2::4\n\n' })
        const [card] = await collectCards(vault)
        const res = await writerBesideJot(vault, 'n.md', () => applyReview(vault, card.id, 'good', '2026-05-27'))
        expect(res.status).toBe('fulfilled')
        expect(read(vault, 'n.md')).toContain('<!--SR:')
        expect(read(vault, 'n.md')).toContain('- the jot')
    })

    test('replaceInVault keeps the jot', async () => {
        const vault = makeVault({ 'n.md': 'apple\n' })
        const opts = { caseSensitive: false, wholeWord: false, regex: false }
        const res = await writerBesideJot(vault, 'n.md', () => replaceInVault(vault, 'apple', 'pear', opts, 'n.md'))
        expect(res.status).toBe('fulfilled')
        expect(read(vault, 'n.md')).toBe('pear\n- the jot\n')
    })

    test('appendTaskLine keeps the jot', async () => {
        const vault = makeVault({ 'n.md': '- [ ] a\n' })
        const res = await writerBesideJot(vault, 'n.md', () => appendTaskLine(vault, 'n.md', 'b'))
        expect(res.status).toBe('fulfilled')
        expect(read(vault, 'n.md')).toBe('- [ ] a\n- the jot\n- [ ] b\n')
    })

    test('the transcript writers keep the jot', async () => {
        const vault = makeVault({ 'p.png.md': '---\ntranscribed: ai\n---\nmy own text\n' })
        const rel = 'p.png.md'
        let res: PromiseSettledResult<unknown> = await writerBesideJot(vault, rel, () => writeTranscript(vault, rel, [{ page: 1, text: 'hello world' }], 'ai', 'image'))
        expect(res.status).toBe('fulfilled')
        expect(read(vault, rel)).toContain('hello world')
        expect(read(vault, rel)).toContain('- the jot')

        res = await writerBesideJot(vault, rel, () => writeTranscriptPage(vault, rel, 1, 'hello there', 'image'), 'a second jot')
        expect(res.status).toBe('fulfilled')
        expect(read(vault, rel)).toContain('hello there')
        expect(read(vault, rel)).toContain('- a second jot')

        res = await writerBesideJot(vault, rel, () => markTranscript(vault, { file: 'p.png', page: 1, add: ['hello'] }), 'a third jot')
        expect(res.status).toBe('fulfilled')
        expect(read(vault, rel)).toContain('==hello==')
        expect(read(vault, rel)).toContain('- a third jot')

        const checked = await writerBesideJot(vault, rel, () => writeApprovedCheck(vault, rel, 1, '', 'image'), 'a fourth jot')
        expect(checked.status).toBe('fulfilled')
        expect(read(vault, rel)).toContain('- a fourth jot')
    })

    test('describeImage keeps the jot', async () => {
        const vault = makeVault({ 'board.png.md': '---\ntags: [a]\n---\nmy own text\n' })
        writeFileSync(join(vault, 'board.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
        const original = { ...imageDescribeDeps }
        imageDescribeDeps.describe = async () => 'a whiteboard'
        try {
            const res = await writerBesideJot(vault, 'board.png.md', () => describeImage(vault, 'board.png'))
            expect(res.status).toBe('fulfilled')
            expect(read(vault, 'board.png.md')).toContain('description: a whiteboard')
            expect(read(vault, 'board.png.md')).toContain('- the jot')
        } finally {
            Object.assign(imageDescribeDeps, original)
        }
    })

    test('a link fix and its undo never write over a jot that landed first', async () => {
        const vault = makeVault({ 'n.md': 'a [[Gone]]\n' })
        const id = linkProblemId('n.md', 'Gone')
        // the note the fix read has been appended to by the time it writes: refused, jot kept
        const refused = await writerBesideJot(vault, 'n.md', () => acceptLinkFix(vault, { id, path: 'n.md', fix: { kind: 'unlink' } }))
        expect(refused.status).toBe('rejected')
        expect(read(vault, 'n.md')).toBe('a [[Gone]]\n- the jot\n')

        const done = await acceptLinkFix(vault, { id, path: 'n.md', fix: { kind: 'unlink' } })
        const undone = await writerBesideJot(vault, 'n.md', () => undoLinkFix(vault, done.undo), 'a second jot')
        expect(undone.status).toBe('rejected')
        expect(read(vault, 'n.md')).toContain('- a second jot')
    })
})

describe('holds do not wait on themselves', () => {
    const within = <T>(p: Promise<T>, ms = 5000): Promise<T> =>
        Promise.race([p, Bun.sleep(ms).then(() => Promise.reject(new Error(`no answer in ${ms} ms: a hold waits on itself`)))])

    test('a save of a companion note, a transcript write and a mark run together', async () => {
        const vault = makeVault({ 'p.pdf': 'not a real pdf' })
        await writeTranscript(vault, 'p.pdf.md', [{ page: 1, text: 'hello world' }], 'ai', 'pdf')
        await within(
            Promise.all([
                writeTranscriptPage(vault, 'p.pdf.md', 1, 'hello again', 'pdf'),
                markTranscript(vault, { file: 'p.pdf', page: 1, add: ['hello'] }),
                holdNote(vault, 'p.pdf.md', async () => appendJot(vault, 'p.pdf.md', 'jot')),
            ]),
        )
        expect(read(vault, 'p.pdf.md')).toContain('- jot')
    })

    test('two moves the opposite way finish', () =>
        withServer({ 'a.md': '- [ ] one\n', 'b.md': '- [ ] two\n' }, async (vault, post) => {
            const [x, y] = await within(
                Promise.all([
                    post('/tasks/move', { path: 'a.md', line: 0, to: 'b' }),
                    post('/tasks/move', { path: 'b.md', line: 0, to: 'a' }),
                ]),
            )
            expect([x.status, y.status]).toEqual([200, 200])
            expect(read(vault, 'a.md') + read(vault, 'b.md')).toContain('one')
        }))

    test('a save through PUT /file and a task toggle of the same note finish', () =>
        withServer({ 'n.md': '- [ ] a\n' }, async (vault, post) => {
            const [save, toggle] = await within(
                Promise.all([
                    post('/file', { path: 'n.md', contents: '- [ ] a\n- [ ] b\n', baseText: '- [ ] a\n' }, 'PUT'),
                    post('/tasks/toggle', { path: 'n.md', line: 0 }),
                ]),
            )
            expect(save.status === 200 || save.status === 409).toBe(true)
            expect(toggle.status).toBe(200)
            expect(read(vault, 'n.md')).toContain('[x] a')
        }))
})
