// The daemon run routes against a real server and real recorded runs: view, put back, redo, cron
// templates. Owner-only; an agent channel reaches none of them.
import { test, expect, beforeAll, afterAll } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { tempDir } from './helpers'
import { commitVault } from '../src/backup'
import { definitionNotes } from '../src/definitionNotes'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { undoHooks } from '../src/daemonRuns/undo'
import { readRun, writeRun } from '../src/daemonRuns/store'
import { recordingEnded, recordingStarted, userWritesBetween } from '../src/daemonRuns/userWrites'
import type { RunView, UndoResult } from '../src/daemonRuns/types'

const TOKEN = 'daemon-run-routes-token'
const prev = process.env.BISMUTH_OWNER_TOKEN
const prevGcal = process.env.BISMUTH_GCAL_DIR
const prevDaemon = process.env.BISMUTH_DAEMON_DIR
beforeAll(() => {
    process.env.BISMUTH_OWNER_TOKEN = TOKEN
    process.env.BISMUTH_GCAL_DIR = tempDir('bismuth-routes-gcal-')
    process.env.BISMUTH_DAEMON_DIR = tempDir('bismuth-routes-daemon-')
})
afterAll(() => {
    for (const [k, v] of [
        ['BISMUTH_OWNER_TOKEN', prev],
        ['BISMUTH_GCAL_DIR', prevGcal],
        ['BISMUTH_DAEMON_DIR', prevDaemon],
    ] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
})

async function recordedVault(): Promise<{ vault: string; id: string }> {
    const vault = tempDir('bismuth-run-routes-')
    writeFileSync(join(vault, 'plan.md'), 'one\ntwo\nthree\n')
    writeFileSync(join(vault, 'gone.md'), 'bye\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run.toolStarted('t', {})
    writeFileSync(join(vault, 'plan.md'), 'one\nTWO\nthree\n')
    writeFileSync(join(vault, 'new.md'), 'made by the run\n')
    await Bun.$`rm ${join(vault, 'gone.md')}`
    await run.toolFinished('t')
    await run.finish()
    return { vault, id: run.id }
}

async function withServer<T>(
    vault: string,
    f: (call: (method: string, path: string, body?: unknown, owner?: boolean) => Promise<Response>) => Promise<T>,
): Promise<T> {
    const server = createServer({ vault, port: 0 })
    try {
        return await f((method, path, body, owner = true) =>
            fetch(`http://localhost:${server.port}${path}`, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    'X-Bismuth-Token': TOKEN,
                    ...(owner ? {} : { 'X-Bismuth-Channel': 'chat' }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            }),
        )
    } finally {
        server.stop(true)
    }
}

test('every run route and the template route answer 403 to an agent', async () => {
    const { vault, id } = await recordedVault()
    await withServer(vault, async call => {
        expect((await call('GET', `/daemon/run?id=${id}`, undefined, false)).status).toBe(403)
        expect((await call('POST', '/daemon/run/undo', { id }, false)).status).toBe(403)
        expect((await call('POST', '/daemon/run/redo', { id }, false)).status).toBe(403)
        expect((await call('POST', '/daemon/cron/template', { id: 'weekly-review' }, false)).status).toBe(403)
        // and nothing was touched
        expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\nTWO\nthree\n')
        expect(existsSync(join(vault, '.daemon', 'crons', 'weekly-review.md'))).toBe(false)
    })
})

test('a missing id is 400, an unknown run is 404', async () => {
    const { vault } = await recordedVault()
    await withServer(vault, async call => {
        expect((await call('GET', '/daemon/run')).status).toBe(400)
        expect((await call('GET', '/daemon/run?id=nope')).status).toBe(404)
        expect((await call('GET', '/daemon/run?id=../x')).status).toBe(404)
        expect((await call('POST', '/daemon/run/undo', {})).status).toBe(400)
        expect((await call('POST', '/daemon/run/undo', { id: 7 })).status).toBe(400)
        expect((await call('POST', '/daemon/run/undo', { id: 'nope' })).status).toBe(404)
        expect((await call('POST', '/daemon/run/redo', { id: 'nope' })).status).toBe(404)
        expect((await call('POST', '/daemon/run/undo', { id: '../x' })).status).toBe(404)
    })
})

test('view, put back, redo over http restore and bring back every file', async () => {
    const { vault, id } = await recordedVault()
    await withServer(vault, async call => {
        const view = (await (await call('GET', `/daemon/run?id=${id}`)).json()) as RunView
        expect(view.files.map(f => `${f.path}:${f.change}`).sort()).toEqual([
            'gone.md:deleted',
            'new.md:added',
            'plan.md:edited',
        ])

        // redo with nothing put back, and undo twice: 409
        expect((await call('POST', '/daemon/run/redo', { id })).status).toBe(409)
        const undone = await call('POST', '/daemon/run/undo', { id })
        expect(undone.status).toBe(200)
        const result = (await undone.json()) as UndoResult
        expect(result.left).toEqual([])
        expect([...result.changed].sort()).toEqual(['gone.md', 'new.md', 'plan.md'])
        expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\ntwo\nthree\n')
        expect(readFileSync(join(vault, 'gone.md'), 'utf8')).toBe('bye\n')
        expect(existsSync(join(vault, 'new.md'))).toBe(false)
        expect((await call('POST', '/daemon/run/undo', { id })).status).toBe(409)
        expect(((await (await call('GET', `/daemon/run?id=${id}`)).json()) as RunView).undoneAt).toBeTruthy()

        const redone = await call('POST', '/daemon/run/redo', { id })
        expect(redone.status).toBe(200)
        expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe('one\nTWO\nthree\n')
        expect(readFileSync(join(vault, 'new.md'), 'utf8')).toBe('made by the run\n')
        expect(existsSync(join(vault, 'gone.md'))).toBe(false)
    })
})

test('a put back made while another run records is noted as the person writing every path, trash included', async () => {
    const { vault, id } = await recordedVault()
    recordingStarted(vault, 'other-run')
    try {
        await withServer(vault, async call => {
            const before = Date.now() - 1
            expect((await call('POST', '/daemon/run/undo', { id })).status).toBe(200)
            const noted = userWritesBetween(vault, before, Date.now() + 1000)
            for (const p of ['plan.md', 'new.md', 'gone.md', '.trash']) expect(noted.has(p)).toBe(true)
        })
    } finally {
        recordingEnded(vault, 'other-run')
    }
})

test('a put back cut short does not show as put back in the view, and undo can be called again', async () => {
    const { vault, id } = await recordedVault()
    const dir = join(vault, '.daemon')
    const r = (await readRun(dir, id))!
    await writeRun(dir, { ...r, undone: { at: new Date().toISOString(), files: [], applying: true } })
    await withServer(vault, async call => {
        const view = (await (await call('GET', `/daemon/run?id=${id}`)).json()) as RunView
        expect(view.undoneAt).toBeUndefined()
        const res = await call('POST', '/daemon/run/undo', { id })
        expect(res.status).not.toBe(403)
        expect(res.status).not.toBe(400)
    })
})

test('POST /daemon/cron/template adds the template switched on; unknown id 404, twice 409', async () => {
    const vault = tempDir('bismuth-run-routes-cron-')
    mkdirSync(join(vault, '.daemon'), { recursive: true })
    await withServer(vault, async call => {
        expect((await call('POST', '/daemon/cron/template', {})).status).toBe(400)
        expect((await call('POST', '/daemon/cron/template', { id: 'no-such' })).status).toBe(404)
        const res = await call('POST', '/daemon/cron/template', { id: 'weekly-review' })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ file: 'weekly-review', name: expect.any(String) })
        expect(readFileSync(join(vault, '.daemon', 'crons', 'weekly-review.md'), 'utf8')).toContain('enabled: true')
        expect((await call('POST', '/daemon/cron/template', { id: 'weekly-review' })).status).toBe(409)
    })
})

test('a definition that a put back leaves as it is, since it was edited, is not noted as saved by the person', async () => {
    const vault = tempDir('bismuth-run-routes-')
    const [cron, note] = [join(vault, '.daemon/crons/c.md'), join(vault, 'n.md')]
    mkdirSync(join(vault, '.daemon/crons'), { recursive: true })
    writeFileSync(note, 'one\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run.toolStarted('t', { paths: [cron, note] })
    writeFileSync(cron, 'by the run\n')
    writeFileSync(note, 'two\n')
    await run.toolFinished('t')
    await run.finish()
    writeFileSync(cron, 'by a script\n')
    await withServer(vault, async call => {
        const { left } = (await (await call('POST', '/daemon/run/undo', { id: run.id })).json()) as UndoResult
        expect(left.map(l => l.path)).toEqual(['.daemon/crons/c.md'])
        expect(definitionNotes(vault, 0)).toEqual([])
    })
})

test('a definition is noted as the text that was put back, also when a script writes it again at once', async () => {
    const vault = tempDir('bismuth-run-routes-')
    const process = join(vault, '.daemon/processes/p.md')
    mkdirSync(join(vault, '.daemon/processes'), { recursive: true })
    writeFileSync(process, 'mine\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run.toolStarted('t', { paths: [process] })
    writeFileSync(process, 'by the run\n')
    await run.toolFinished('t')
    await run.finish()
    undoHooks.afterFile = async () => writeFileSync(process, 'by a script\n')
    try {
        await withServer(vault, async call => {
            expect((await call('POST', '/daemon/run/undo', { id: run.id })).status).toBe(200)
        })
    } finally {
        undoHooks.afterFile = undefined
    }
    expect(definitionNotes(vault, 0).map(n => n.changes)).toMatchObject([[{ text: 'mine\n' }]])
})

test('a rename that cannot be put back whole notes nothing as deleted', async () => {
    const vault = tempDir('bismuth-run-routes-')
    const [x, y] = ['x', 'y'].map(n => join(vault, `.daemon/crons/${n}.md`)) as [string, string]
    mkdirSync(join(vault, '.daemon/crons'), { recursive: true })
    const text = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('')
    writeFileSync(x, text)
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run.toolStarted('t', { paths: [x, y] })
    renameSync(x, y)
    writeFileSync(y, `${text}more\n`)
    await run.toolFinished('t')
    await run.finish()
    rmSync(join(vault, '.trash'), { recursive: true, force: true })
    writeFileSync(join(vault, '.trash'), 'no folder')
    await withServer(vault, async call => {
        const { changed } = (await (await call('POST', '/daemon/run/undo', { id: run.id })).json()) as UndoResult
        expect(changed).toEqual([])
    })
    expect(definitionNotes(vault, 0)).toEqual([])
})
