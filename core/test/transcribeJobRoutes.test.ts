// core/test/transcribeJobRoutes.test.ts — the four /transcribe/job routes against a real server,
// and the in-process (iPad) backend's answers. Engines are faked.
import { afterEach, expect, test } from 'bun:test'
import { copyFileSync, existsSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { createServer } from '../src/server'
import { createLocalBackend } from '../src/localBackend'
import { setTranscribeEngines } from '../src/transcribe'
import { resetTranscribeJobs, transcribeJobSettled } from '../src/transcribeJob'
import { resetTerminalTranscriptions } from '../src/terminalTranscriptions'
import { fileIdOf } from '../src/fileId'
import { readBinary, writeBinaryAtomic } from '../src/files'
import { readRunRecords } from '../src/runRegistry'
import { recordingEnded, recordingStarted, userWritesBetween } from '../src/daemonRuns/userWrites'
import { makeVault, tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-transcribejob-run-')

afterEach(() => {
    resetTranscribeJobs()
    resetTerminalTranscriptions()
    setTranscribeEngines(null)
})

type Api = {
    get: (path: string, restricted?: boolean) => Promise<Response>
    post: (path: string, body: unknown, restricted?: boolean) => Promise<Response>
}

async function withServer(files: Record<string, string>, fn: (api: Api, vault: string) => Promise<void>) {
    const vault = makeVault(files)
    const doc = await PDFDocument.create()
    doc.addPage([100, 100])
    doc.addPage([100, 100])
    writeFileSync(join(vault, 'p.pdf'), await doc.save())
    const server = createServer({ vault, port: 0 })
    try {
        const token = readRunRecords().find(r => r.vault === vault)?.token ?? ''
        const headers = (restricted?: boolean) => ({
            'content-type': 'application/json',
            ...(token && !restricted ? { 'X-Bismuth-Token': token } : {}),
        })
        const url = (p: string) => `http://localhost:${server.port}${p}`
        await fn(
            {
                get: (p, r) => (token && !r ? ownerFetch : agentFetch)(url(p), { headers: headers(r) }),
                post: (p, body, r) =>
                    (token && !r ? ownerFetch : agentFetch)(url(p), { method: 'POST', headers: headers(r), body: JSON.stringify(body) }),
            },
            vault,
        )
    } finally {
        server.stop(true)
    }
}

test('start answers the job at once, GET follows it, the pages land in the transcript', async () => {
    setTranscribeEngines({ onDevice: async (_a, _k, p) => [{ page: p![0], text: `t${p![0]}`, confidence: 0.9 }] })
    await withServer({}, async api => {
        expect((await (await api.get('/transcribe/job?file=p.pdf')).json())).toBeNull()
        const start = await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' })
        expect(start.status).toBe(200)
        expect((await start.json()).state).toBe('running')
        await transcribeJobSettled('p.pdf')
        const job = await (await api.get('/transcribe/job?file=p.pdf')).json()
        expect(job.state).toBe('done')
        expect(job.pages.map((p: { status: string }) => p.status)).toEqual(['done', 'done'])
        const t = await (await api.get('/transcript?file=p.pdf')).json()
        expect(t.pages.map((p: { text: string }) => p.text)).toEqual(['t1', 't2'])
    })
})

test('cancel and math answer the job, and 404 when the file has none', async () => {
    setTranscribeEngines({ onDevice: async (_a, _k, p) => [{ page: p![0], text: 'x = 1\ny = 2\nz > 3', confidence: 0.9 }] })
    await withServer({}, async api => {
        expect((await api.post('/transcribe/job/cancel', { file: 'p.pdf' })).status).toBe(404)
        expect((await api.post('/transcribe/job/math', { file: 'p.pdf', choice: 'fast' })).status).toBe(404)
        await api.post('/transcribe/job', { file: 'p.pdf', engine: 'auto', math: 'ask' })
        await transcribeJobSettled('p.pdf')
        const fast = await (await api.post('/transcribe/job/math', { file: 'p.pdf', choice: 'fast' })).json()
        expect(fast.mathPending).toEqual([])
        expect((await api.post('/transcribe/job/math', { file: 'p.pdf', choice: 'slow' })).status).toBe(400)
        expect((await api.post('/transcribe/job', { file: 'p.pdf', engine: 'auto', math: 'slow' })).status).toBe(400)
        const cancelled = await (await api.post('/transcribe/job/cancel', { file: 'p.pdf' })).json()
        expect(cancelled.file).toBe('p.pdf')
    })
})

test('a bad file or a body without one is refused', async () => {
    await withServer({}, async api => {
        expect((await api.post('/transcribe/job', { file: '../x.pdf' })).status).toBe(400)
        expect((await api.post('/transcribe/job', { file: 'notes.md' })).status).toBe(422)
        expect((await api.get('/transcribe/job')).status).toBeGreaterThanOrEqual(400)
    })
})

test('a hidden file is forbidden to a restricted caller on all four job routes and starts nothing', async () => {
    let reads = 0
    setTranscribeEngines({
        onDevice: async (_a, _k, p) => {
            reads++
            return [{ page: p![0], text: 'x', confidence: 0.9 }]
        },
    })
    await withServer({ 'p.pdf.md': '---\nvisibility: hidden\n---\n' }, async (api, vault) => {
        // control: a restricted caller is not refused on a file that is not hidden
        copyFileSync(join(vault, 'p.pdf'), join(vault, 'q.pdf'))
        expect((await api.get('/transcribe/job?file=q.pdf', true)).status).toBe(200)
        expect((await api.get('/transcribe/job?file=p.pdf', true)).status).toBe(403)
        expect((await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' }, true)).status).toBe(403)
        expect((await api.post('/transcribe/job/cancel', { file: 'p.pdf' }, true)).status).toBe(403)
        expect((await api.post('/transcribe/job/math', { file: 'p.pdf', choice: 'fast' }, true)).status).toBe(403)
        await transcribeJobSettled('p.pdf')
        expect(reads).toBe(0)
        // the owner is not refused
        expect((await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' })).status).toBe(200)
        await transcribeJobSettled('p.pdf')
        expect(reads).toBe(2)
    })
})

test('the jobs list holds what runs now, and leaves a hidden file out for a restricted caller', async () => {
    let release = () => {}
    const held = new Promise<void>(r => (release = r))
    setTranscribeEngines({
        onDevice: async (_a, _k, p) => {
            await held
            return [{ page: p![0], text: 'x', confidence: 0.9 }]
        },
    })
    await withServer({ 'p.pdf.md': '---\nvisibility: hidden\n---\n' }, async (api, vault) => {
        copyFileSync(join(vault, 'p.pdf'), join(vault, 'q.pdf'))
        const files = async (restricted?: boolean) =>
            ((await (await api.get('/transcribe/jobs', restricted)).json()) as { file: string }[]).map(j => j.file)
        expect(await files()).toEqual([])
        await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' })
        await api.post('/transcribe/job', { file: 'q.pdf', engine: 'on-device' })
        expect((await files()).sort()).toEqual(['p.pdf', 'q.pdf'])
        expect(await files(true)).toEqual(['q.pdf'])
        release()
        await transcribeJobSettled('p.pdf')
        await transcribeJobSettled('q.pdf')
        expect(await files()).toEqual([])
    })
})

test('a hidden file moved away while its job runs shows its job to the app alone', async () => {
    let release = () => {}
    const gate = new Promise<void>(r => (release = r))
    const begun = Promise.withResolvers<void>()
    setTranscribeEngines({
        onDevice: async (_a, _k, p) => {
            begun.resolve()
            await gate
            return [{ page: p![0], text: 'x', confidence: 0.9 }]
        },
    })
    await withServer({ 'p.pdf.md': '---\nvisibility: hidden\n---\n' }, async (api, vault) => {
        await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' })
        await begun.promise
        renameSync(join(vault, 'p.pdf'), join(vault, 'moved.pdf'))
        renameSync(join(vault, 'p.pdf.md'), join(vault, 'moved.pdf.md'))
        // the agent asks for the first time now, so no list of its own still names the old path
        expect(await (await api.get('/transcribe/jobs', true)).json()).toEqual([])
        expect((await api.get('/transcribe/job?file=p.pdf', true)).status).toBe(403)
        expect((await api.post('/transcribe/job', { file: 'p.pdf' }, true)).status).toBe(403)
        expect((await api.post('/transcribe/job/math', { file: 'p.pdf', choice: 'fast' }, true)).status).toBe(403)
        expect((await api.post('/transcribe/job/cancel', { file: 'p.pdf' }, true)).status).toBe(403)
        expect((await (await api.get('/transcribe/job?file=p.pdf')).json()).state).toBe('running')
        release()
        await transcribeJobSettled('p.pdf')
    })
})

/** A server whose engine waits for `release()`, with p.pdf hidden, its job begun, and another file since put in its place. */
async function withReplacedFile(fn: (api: Api, o: { release: () => void; vault: string }) => Promise<void>) {
    let release = () => {}
    const gate = new Promise<void>(r => (release = r))
    const begun = Promise.withResolvers<void>()
    setTranscribeEngines({
        onDevice: async (_a, _k, p) => {
            begun.resolve()
            await gate
            return [{ page: p![0], text: 'secret', confidence: 0.9 }]
        },
    })
    await withServer({ 'p.pdf.md': '---\nvisibility: hidden\n---\n' }, async (api, vault) => {
        try {
            await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' })
            await begun.promise
            renameSync(join(vault, 'p.pdf'), join(vault, 'moved.pdf'))
            renameSync(join(vault, 'p.pdf.md'), join(vault, 'moved.pdf.md'))
            const doc = await PDFDocument.create()
            doc.addPage([50, 50])
            writeFileSync(join(vault, 'p.pdf'), await doc.save())
            await fn(api, { release, vault })
        } finally {
            release()
        }
    })
}

test('an agent asking about a file put in a hidden one\'s place learns nothing of the hidden one\'s job', async () => {
    await withReplacedFile(async (api, { release }) => {
        const asked = await api.get('/transcribe/job?file=p.pdf', true)
        expect(asked.status).toBe(200)
        expect(await asked.json()).toBeNull()
        expect(await (await api.get('/transcribe/jobs', true)).json()).toEqual([])
        expect((await api.post('/transcribe/job/cancel', { file: 'p.pdf' }, true)).status).toBe(404)
        expect((await api.post('/transcribe/job/math', { file: 'p.pdf', choice: 'fast' }, true)).status).toBe(404)
        // the person still sees it, and nothing the agent sent stopped it
        expect((await (await api.get('/transcribe/job?file=p.pdf')).json()).state).toBe('running')
        release()
        await transcribeJobSettled('p.pdf')
        // over, it is still not the agent's to see
        expect(await (await api.get('/transcribe/job?file=p.pdf', true)).json()).toBeNull()
        expect((await (await api.get('/transcribe/job?file=p.pdf')).json()).state).toBe('failed')
    })
})

test('an agent\'s job on the new file is its own, the person sees both, and the hidden text lands in neither note', async () => {
    await withReplacedFile(async (api, { release, vault }) => {
        const started = await (await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device', pages: [1] }, true)).json()
        expect(started.pages).toEqual([{ page: 1, status: 'queued' }])
        const listed = async (restricted?: boolean) =>
            ((await (await api.get('/transcribe/jobs', restricted)).json()) as { file: string; pages: unknown[] }[]).map(j => [j.file, j.pages.length])
        expect(await listed()).toEqual([['p.pdf', 2], ['p.pdf', 1]])
        expect(await listed(true)).toEqual([['p.pdf', 1]])
        // the agent stops its own only; the person stops both
        expect((await (await api.post('/transcribe/job/cancel', { file: 'p.pdf' }, true)).json()).pages).toHaveLength(1)
        expect(await listed()).toEqual([['p.pdf', 2]])
        // the person is told of the one that runs, not of the later one that ended
        expect((await (await api.get('/transcribe/job?file=p.pdf')).json()).state).toBe('running')
        // and what they start is of the file there now
        await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device', pages: [1] })
        expect(await listed()).toEqual([['p.pdf', 2], ['p.pdf', 1]])
        await api.post('/transcribe/job/cancel', { file: 'p.pdf' })
        expect(await listed()).toEqual([])
        release()
        await transcribeJobSettled('p.pdf')
        expect(existsSync(join(vault, 'p.pdf.md'))).toBe(false)
    })
})

test('a save that replaces the file leaves an agent its own job, and starts no second one', async () => {
    let release = () => {}
    const gate = new Promise<void>(r => (release = r))
    setTranscribeEngines({
        onDevice: async (_a, _k, p) => {
            await gate
            return [{ page: p![0], text: 'x', confidence: 0.9 }]
        },
    })
    await withServer({}, async (api, vault) => {
        await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' }, true)
        await api.post('/transcribe/running', { run: 'r', pid: process.pid, file: 'p.pdf', fileId: fileIdOf(vault, 'p.pdf'), pages: [], startedAt: 1 })
        const before = fileIdOf(vault, 'p.pdf')
        await writeBinaryAtomic(vault, 'p.pdf', await readBinary(vault, 'p.pdf'))
        expect(fileIdOf(vault, 'p.pdf')).not.toBe(before)
        expect((await (await api.get('/transcribe/job?file=p.pdf', true)).json()).state).toBe('running')
        await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device' }, true)
        expect(await (await api.get('/transcribe/jobs', true)).json()).toHaveLength(2) // the job and the terminal's
        release()
        await transcribeJobSettled('p.pdf')
    })
})

test('the in-process backend answers the posts 503, the get null and an empty list', async () => {
    const be = createLocalBackend({ vault: makeVault({}) } as Parameters<typeof createLocalBackend>[0])
    expect(await be.dispatch('GET', '/transcribe/job?file=p.pdf', undefined)).toBeNull()
    expect(await be.dispatch('GET', '/transcribe/jobs', undefined)).toEqual([])
    for (const path of ['/transcribe/job', '/transcribe/job/cancel', '/transcribe/job/math'])
        await expect(be.dispatch('POST', path, { file: 'p.pdf' })).rejects.toMatchObject({
            code: 'VISION_UNAVAILABLE',
            statusCode: 503,
        })
})

test('only a job the app asked for, or joined, is noted as the person writing the transcript', async () => {
    let release = () => {}
    const reading: (() => void)[] = []
    setTranscribeEngines({
        onDevice: async (_a, _k, p) => {
            reading.shift()?.()
            await new Promise<void>(r => (release = r))
            return [{ page: p![0], text: 't', confidence: 0.9 }]
        },
    })
    await withServer({}, async (api, vault) => {
        recordingStarted(vault, 'r1')
        const noted = () => userWritesBetween(vault, Date.now(), Date.now()).has('p.pdf.md')
        const start = async (restricted: boolean) => {
            const begun = new Promise<void>(r => reading.push(r))
            const res = await api.post('/transcribe/job', { file: 'p.pdf', engine: 'on-device', pages: [1] }, restricted)
            expect(res.status).toBe(200)
            await begun
        }
        try {
            await start(true)
            expect(noted()).toBe(false)
            expect((await api.post('/transcribe/job', { file: 'p.pdf' })).status).toBe(200) // the app joins
            for (let i = 0; i < 100 && !noted(); i++) await Bun.sleep(20)
            expect(noted()).toBe(true)
            release()
            await transcribeJobSettled('p.pdf')
            await start(false)
            expect(noted()).toBe(true)
            release()
            await transcribeJobSettled('p.pdf')
        } finally {
            recordingEnded(vault, 'r1')
        }
    })
})

test('a transcription in a terminal is listed with its pages, once told to the app, until it says it ended', async () => {
    await withServer({ 'h.pdf.md': '---\nvisibility: hidden\n---\n' }, async (api, vault) => {
        copyFileSync(join(vault, 'p.pdf'), join(vault, 'h.pdf'))
        const report = (file: string, over: object = {}) => ({
            run: file,
            pid: process.pid,
            file,
            fileId: fileIdOf(vault, file),
            pages: [{ page: 1, status: 'done' }, { page: 2, status: 'reading' }],
            startedAt: 5,
            ...over,
        })
        const files = async (restricted?: boolean) =>
            ((await (await api.get('/transcribe/jobs', restricted)).json()) as { file: string }[]).map(j => j.file)
        expect((await api.post('/transcribe/running', report('p.pdf'), true)).status).toBe(403)
        expect((await api.post('/transcribe/running', report('../p.pdf'))).status).toBe(400)
        expect((await api.post('/transcribe/running', report('p.pdf', { pages: [{ page: 1, status: 'x' }] }))).status).toBe(400)
        expect(await files()).toEqual([])
        expect((await api.post('/transcribe/running', report('p.pdf'))).status).toBe(200)
        await api.post('/transcribe/running', report('h.pdf'))
        expect((await (await api.get('/transcribe/jobs')).json())[0]).toEqual({
            file: 'p.pdf',
            state: 'running',
            pages: [{ page: 1, status: 'done' }, { page: 2, status: 'reading' }],
            startedAt: 5,
            mathPending: [],
        })
        expect(await files()).toEqual(['p.pdf', 'h.pdf'])
        expect(await files(true)).toEqual(['p.pdf'])
        // the hidden one moved away and another put in its place: the run is still not the agent's to see
        renameSync(join(vault, 'h.pdf'), join(vault, 'moved.pdf'))
        renameSync(join(vault, 'h.pdf.md'), join(vault, 'moved.pdf.md'))
        copyFileSync(join(vault, 'p.pdf'), join(vault, 'h.pdf'))
        expect(await files(true)).toEqual(['p.pdf'])
        expect(await files()).toEqual(['p.pdf', 'h.pdf'])
        await api.post('/transcribe/running', { run: 'p.pdf', ended: true })
        expect(await files()).toEqual(['h.pdf'])
    })
})
