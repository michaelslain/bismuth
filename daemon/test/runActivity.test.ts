// A cron, an approved page and a pressed button are runs: each logs started/finished carrying its
// run and the files it changed. The real recorder over scratch git vaults; the session is a fake
// `send` that does what the SDK's hooks would (the real session needs the Agent SDK).
import { listDaemonPages } from '../../core/src/daemonPages'
import { test, expect, beforeEach, afterEach } from 'bun:test'
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cronActivityEvent, cronSeams, fireFileChangeCron, loadCronJobs, loadRunning, recoverInterruptedCrons } from '../src/daemon/cron'
import { processPageTriggers } from '../src/daemon/pages'
import { processButtonTriggers } from '../src/daemon/buttons'
import { recorderHooks } from '../src/daemon/runHooks'
import type { SendOptions } from '../src/daemon/session'
import {
    closeInterruptedRuns,
    logActivity,
    parseActivityLines,
    retainActivityLogs,
    type ActivityEvent,
} from '../src/lib/activityLog'
import { vaultPaths, type VaultContext } from '../src/lib/config'
import { commitVault } from '../../core/src/backup'
import { readRun, runsDir, writeRun } from '../../core/src/daemonRuns/store'
import type { RunRecord } from '../../core/src/daemonRuns/types'

const made: string[] = []
const realSeams = { ...cronSeams }
const oldDaemonDir = process.env.BISMUTH_DAEMON_DIR
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = mkdtempSync(join(tmpdir(), 'bismuth-runact-machine-'))
    made.push(process.env.BISMUTH_DAEMON_DIR)
})
afterEach(() => {
    Object.assign(cronSeams, realSeams)
    if (oldDaemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = oldDaemonDir
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const put = (root: string, rel: string, text: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
}

async function setup(extraCron = '') {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-runact-'))
    made.push(root)
    const ctx = vaultPaths(root)
    put(root, 'notes/a.md', 'one\n')
    put(root, '.daemon/crons/t.md', `---\nname: t\non: file-change\nwatch: inbox.md\n${extraCron}---\n\ndo the thing\n`)
    put(root, '.daemon/processes/p.md', '---\nname: p\n---\nrun p\n')
    await commitVault(root, 'init')
    return ctx
}

const events = (ctx: VaultContext): ActivityEvent[] => {
    try {
        return readdirSync(ctx.logsDir)
            .filter(f => f.startsWith('activity-'))
            .flatMap(f => parseActivityLines(readFileSync(join(ctx.logsDir, f), 'utf-8')))
    } catch {
        return []
    }
}

async function until(what: string, ok: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 400; i++) {
        if (await ok()) return
        await new Promise(r => setTimeout(r, 25))
    }
    throw new Error(`never: ${what}`)
}

/** A session that runs each step as a hooked tool call, the way the SDK would. */
type Step = { tool: string; input: Record<string, unknown>; run: () => void }
async function session(opts: SendOptions | undefined, steps: Step[]) {
    if (!opts?.recorder) return
    const h = recorderHooks(opts.recorder) as Record<string, { hooks: ((i: object) => Promise<unknown>)[] }[]>
    let n = 0
    for (const s of steps) {
        const base = { tool_name: s.tool, tool_input: s.input, tool_use_id: `u${n++}` }
        await h.PreToolUse![0]!.hooks[0]!({ hook_event_name: 'PreToolUse', ...base })
        s.run()
        await h.PostToolUse![0]!.hooks[0]!({ hook_event_name: 'PostToolUse', ...base })
    }
}
const write = (root: string, rel: string, text: string): Step => ({
    tool: 'Write',
    input: { file_path: join(root, rel) },
    run: () => put(root, rel, text),
})
const bash = (run: () => void): Step => ({ tool: 'Bash', input: { command: 'sh' }, run })

async function fireCron(ctx: VaultContext) {
    const job = (await loadCronJobs(ctx)).find(j => j.name === 't')
    if (job?.on !== 'file-change') throw new Error('no job')
    await fireFileChangeCron(ctx, job, ['inbox.md'])
    await until('the cron to finish', async () => {
        const fin = events(ctx).some(e => e.kind === 'cron' && e.event === 'finished')
        return fin && Object.keys(await loadRunning(ctx)).length === 0
    })
}
const cronEvents = (ctx: VaultContext) => events(ctx).filter(e => e.kind === 'cron')
const rec = (ctx: VaultContext, id: string) => readRun(ctx.daemonDir, id)
const paths = (r: RunRecord | null) => (r?.files ?? []).map(f => `${f.area}:${f.path}`).sort()

test('cronActivityEvent carries run and files on a finished event only, files only above 0', () => {
    expect(cronActivityEvent('d', { result: 'success', run: 'r1', files: 2 })).toMatchObject({ run: 'r1', files: 2 })
    const none = cronActivityEvent('d', { result: 'success', run: 'r1', files: 0 })
    expect(none.run).toBe('r1')
    expect('files' in none).toBe(false)
    const skipped = cronActivityEvent('d', { result: 'skipped', run: 'r1', files: 2 })
    expect('run' in skipped || 'files' in skipped).toBe(false)
})

test('a cron: started and finished name the run, finished counts the files it changed', async () => {
    const ctx = await setup()
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        await session(opts, [write(ctx.root, 'notes/a.md', 'two\n'), write(ctx.root, 'notes/new.md', 'n\n')])
        return { result: 'did it\n[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    await fireCron(ctx)
    const [started, finished] = cronEvents(ctx)
    expect(started).toMatchObject({ event: 'started' })
    expect(finished).toMatchObject({ event: 'finished', outcome: 'success', files: 2 })
    expect(started!.run).toBeTruthy()
    expect(finished!.run).toBe(started!.run)
    const r = await rec(ctx, started!.run!)
    expect(paths(r)).toEqual(['vault:notes/a.md', 'vault:notes/new.md'])
    expect(r!.endedAt).toBeTruthy()
})

test('a cron that writes an inbox page keeps that page listed', async () => {
    const ctx = await setup()
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        await session(opts, [write(ctx.root, '.daemon/pages/review.md', '---\ntitle: r\n---\nbody\n')])
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    await fireCron(ctx)
    const fin = cronEvents(ctx).find(e => e.event === 'finished')!
    expect(paths(await rec(ctx, fin.run!))).toEqual(['vault:.daemon/pages/review.md'])
})

test('a cron that changes nothing carries run but no files', async () => {
    const ctx = await setup()
    cronSeams.send = (async () => ({ result: '[CRON_RESULT:SUCCESS]', sessionId: 's' })) as typeof cronSeams.send
    await fireCron(ctx)
    const fin = cronEvents(ctx).find(e => e.event === 'finished')!
    expect(fin.run).toBeTruthy()
    expect('files' in fin).toBe(false)
    expect((await rec(ctx, fin.run!))!.files).toEqual([])
})

test('a failed run carries its files', async () => {
    const ctx = await setup()
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        await session(opts, [write(ctx.root, 'notes/a.md', 'half\n')])
        throw new Error('model fell over')
    }) as typeof cronSeams.send
    await fireCron(ctx)
    const fin = cronEvents(ctx).find(e => e.event === 'finished')!
    expect(fin).toMatchObject({ outcome: 'failed', files: 1, detail: 'model fell over' })
    expect(paths(await rec(ctx, fin.run!))).toEqual(['vault:notes/a.md'])
})

test('a killed run carries its files, and a tool still open at the kill is covered', async () => {
    const ctx = await setup()
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        const h = recorderHooks(opts!.recorder!) as Record<string, { hooks: ((i: object) => Promise<unknown>)[] }[]>
        // a Bash call that never finishes: the session is aborted under it
        await h.PreToolUse![0]!.hooks[0]!({
            hook_event_name: 'PreToolUse',
            tool_name: 'Bash',
            tool_input: { command: 'sleep 99' },
            tool_use_id: 'open',
        })
        put(ctx.root, 'notes/a.md', 'cut off\n')
        opts!.abortController!.abort()
        throw new Error('aborted')
    }) as typeof cronSeams.send
    await fireCron(ctx)
    const fin = cronEvents(ctx).find(e => e.event === 'finished')!
    expect(fin).toMatchObject({ outcome: 'killed', files: 1 })
    expect(paths(await rec(ctx, fin.run!))).toEqual(['vault:notes/a.md'])
})

test('the own-file and processes restore still works, and what it reverted is not listed', async () => {
    const ctx = await setup()
    const ownCron = join(ctx.cronsDir, 't.md')
    const ownBefore = readFileSync(ownCron, 'utf-8')
    const procBefore = readFileSync(join(ctx.processesDir, 'p.md'), 'utf-8')
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        await session(opts, [
            bash(() => {
                put(ctx.root, '.daemon/crons/t.md', 'rewritten by the session\n')
                put(ctx.root, '.daemon/processes/p.md', 'also rewritten\n')
                put(ctx.root, '.daemon/processes/new.md', 'created\n')
            }),
            write(ctx.root, 'notes/b.md', 'real work\n'),
        ])
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    await fireCron(ctx)
    expect(readFileSync(ownCron, 'utf-8')).toBe(ownBefore)
    expect(readFileSync(join(ctx.processesDir, 'p.md'), 'utf-8')).toBe(procBefore)
    expect(existsSync(join(ctx.processesDir, 'new.md'))).toBe(false)
    const fin = cronEvents(ctx).find(e => e.event === 'finished')!
    const r = await rec(ctx, fin.run!)
    expect(paths(r)).toEqual(['vault:notes/b.md'])
    // what the restore wrote over is kept, and listed as no change of the run's, so undoing the run leaves it
    const kept = readdirSync(ctx.processesDir).filter(f => f.includes('.replaced-')).sort()
    expect(kept.map(f => [f.split('.replaced-')[0], readFileSync(join(ctx.processesDir, f), 'utf-8')])).toEqual([['new.md', 'created\n'], ['p.md', 'also rewritten\n']])
    const keptCron = readdirSync(ctx.cronsDir).filter(f => f.startsWith('t.md.replaced-'))
    expect(keptCron.map(f => readFileSync(join(ctx.cronsDir, f), 'utf-8'))).toEqual(['rewritten by the session\n'])
    // nor is the page that says where they are
    const pages = listDaemonPages(ctx.root, 30)
    expect(pages.map(p => p.title)).toEqual(['A change to a cron or process file was set aside'])
    for (const f of [`crons/${keptCron[0]}`, ...kept.map(f => `processes/${f}`)]) expect(pages[0]!.body).toContain(`is in \`.daemon/${f}\``)
    expect(r!.others.map(f => f.path).sort()).toEqual([`.daemon/crons/${keptCron[0]}`, pages[0]!.path, ...kept.map(f => `.daemon/processes/${f}`)])
    expect(fin.files).toBe(1)
})

test('a deleted own definition is restored and not listed', async () => {
    const ctx = await setup()
    const ownCron = join(ctx.cronsDir, 't.md')
    const ownBefore = readFileSync(ownCron, 'utf-8')
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        await session(opts, [bash(() => rmSync(ownCron))])
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    await fireCron(ctx)
    expect(readFileSync(ownCron, 'utf-8')).toBe(ownBefore)
    const fin = cronEvents(ctx).find(e => e.event === 'finished')!
    expect((await rec(ctx, fin.run!))!.files).toEqual([])
    expect('files' in fin).toBe(false)
})

test('a skipped run records nothing and writes no record', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-runact-skip-'))
    made.push(root)
    const ctx = vaultPaths(root) // not a git repo: an incremental cron has nothing to diff
    put(root, '.daemon/crons/t.md', '---\nname: t\non: file-change\nwatch: inbox.md\nincremental: true\n---\n\nx\n')
    let started = 0
    cronSeams.startRecorder = (async () => {
        started++
        throw new Error('must not start')
    }) as unknown as typeof cronSeams.startRecorder
    const job = (await loadCronJobs(ctx))[0]!
    if (job.on !== 'file-change') throw new Error('no job')
    await fireFileChangeCron(ctx, job, ['inbox.md'])
    expect(cronEvents(ctx).map(e => e.event)).toEqual(['skipped'])
    expect(started).toBe(0)
    expect(existsSync(runsDir(ctx.daemonDir))).toBe(false)
})

/** What a run left in the log, with the fields that vary taken out. */
const shape = (es: ActivityEvent[]) =>
    es.map(e => ({ event: e.event, outcome: e.outcome, detail: e.detail, summary: e.summary, run: e.run, files: e.files }))

test('a recorder that cannot start leaves the cron exactly as it was', async () => {
    const ctx = await setup()
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        expect(opts!.recorder).toBeUndefined()
        return { result: 'ok\n[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    cronSeams.startRecorder = (async () => {
        throw new Error('no recorder')
    }) as unknown as typeof cronSeams.startRecorder
    await fireCron(ctx)
    expect(shape(cronEvents(ctx))).toEqual([
        { event: 'started', outcome: undefined, detail: expect.any(String), summary: undefined, run: undefined, files: undefined },
        { event: 'finished', outcome: 'success', detail: undefined, summary: 'ok', run: undefined, files: undefined },
    ])
})

test('a recorder that throws at every call leaves the result and the log as they were', async () => {
    const ctx = await setup()
    const boom = async () => {
        throw new Error('recorder down')
    }
    cronSeams.startRecorder = (async () => ({
        id: 'rx',
        toolStarted: boom,
        toolFinished: boom,
        finish: boom,
    })) as unknown as typeof cronSeams.startRecorder
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        await session(opts, [bash(() => put(ctx.root, 'notes/a.md', 'two\n'))])
        return { result: 'ok\n[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    await fireCron(ctx)
    const [started, finished] = cronEvents(ctx)
    expect(finished).toMatchObject({ event: 'finished', outcome: 'success', summary: 'ok' })
    // the run could not be closed, so the finished event names no record
    expect('run' in finished! || 'files' in finished!).toBe(false)
    expect(started!.event).toBe('started')
    expect(readFileSync(join(ctx.root, 'notes/a.md'), 'utf-8')).toBe('two\n')
    expect(Object.keys(await loadRunning(ctx))).toEqual([])
})

// ── waitFor and the running list ────────────────────────────────────────────

/** Fires cron `t` with a session that ends at once and a launched process that ends when told to.
 *  `spend()` uses up the cron's `timeout`. */
async function fireWaiting(cron: string) {
    const ctx = await setup(cron)
    const waiting = { alive: true, looks: 0, budget: 0, stopped: false, spend: () => {} }
    cronSeams.waitPollMs = 5
    cronSeams.send = (async () => ({ result: '[CRON_RESULT:SUCCESS]', sessionId: 's' })) as typeof cronSeams.send
    cronSeams.processRunning = async () => {
        waiting.looks++
        return waiting.alive
    }
    cronSeams.awakeTimeout = (ms, onExpire) => {
        waiting.budget = ms
        waiting.spend = onExpire
        return () => {
            waiting.stopped = true
        }
    }
    const done = fireCron(ctx)
    await until('the wait to begin', () => waiting.looks > 2)
    return { ctx, waiting, done }
}

test('a cron waiting for its process stays running however long the machine slept, until the process ends', async () => {
    const realNow = Date.now
    const { ctx, waiting, done } = await fireWaiting('timeout: 60\nwaitFor: build-it\n')
    try {
        // a night asleep: the wall clock is far past the timeout, the awake time is not
        Date.now = () => realNow() + 9 * 3600_000
        const before = waiting.looks
        await until('more looks after waking', () => waiting.looks > before + 3)
        expect(Object.keys(await loadRunning(ctx))).toEqual(['t'])
        expect(cronEvents(ctx).some(e => e.event === 'finished')).toBe(false)
    } finally {
        Date.now = realNow
        waiting.alive = false
        await done
    }
    expect(waiting).toMatchObject({ budget: 60_000, stopped: true })
})

test('the wait ends when the timeout is used up awake; timeout: 0 never runs out', async () => {
    const { waiting, done } = await fireWaiting('timeout: 60\nwaitFor: build-it\n')
    waiting.spend()
    await done
    expect(waiting.alive).toBe(true)

    const open = await fireWaiting('timeout: 0\nwaitFor: build-it\n')
    expect(open.waiting.budget).toBe(0)
    open.waiting.alive = false
    await open.done
})

test('an error before the session starts leaves the cron neither listed as running nor claimed', async () => {
    const ctx = await setup()
    let sent = 0
    cronSeams.send = (async () => {
        sent++
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    const job = (await loadCronJobs(ctx)).find(j => j.name === 't')!
    if (job.on !== 'file-change') throw new Error('no job')
    let listed: string[] = []
    // the start line reads the model, right after the cron is listed as running
    const broken = Object.defineProperty({ ...job }, 'model', {
        get() {
            listed = Object.keys(JSON.parse(readFileSync(ctx.runningFile, 'utf-8')))
            throw new Error('no start')
        },
    })
    await expect(fireFileChangeCron(ctx, broken, ['inbox.md'])).rejects.toThrow('no start')
    expect(listed).toEqual(['t'])
    expect(await loadRunning(ctx)).toEqual({})
    await fireCron(ctx)
    expect(sent).toBe(1)
})

test('a cron a dead daemon left running, with nothing to do when recovered, is not listed as running', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-runact-stale-'))
    made.push(root)
    const ctx = vaultPaths(root)
    put(root, '.daemon/crons/t.md', '---\nname: t\non: file-change\nwatch: inbox.md\nincremental: true\n---\n\nx\n')
    writeFileSync(ctx.runningFile, JSON.stringify({ t: { startedAt: '2026-10-22T10:00:00.000Z' } }))
    await recoverInterruptedCrons(ctx)
    expect(cronEvents(ctx).map(e => e.event)).toEqual(['skipped'])
    expect(await loadRunning(ctx)).toEqual({})
})

test('a recovery that fails to start keeps the entry, so the next boot runs it', async () => {
    const ctx = await setup()
    let sent = 0
    cronSeams.send = (async () => {
        sent++
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    writeFileSync(ctx.runningFile, JSON.stringify({ t: { startedAt: '2026-10-22T10:00:00.000Z' } }))
    // looked up between the running entry and the session: the start fails there
    const { startRecorder } = cronSeams
    Object.defineProperty(cronSeams, 'startRecorder', {
        configurable: true,
        get() {
            throw new Error('no start')
        },
    })
    try {
        await expect(recoverInterruptedCrons(ctx)).rejects.toThrow('no start')
    } finally {
        Object.defineProperty(cronSeams, 'startRecorder', { value: startRecorder, configurable: true, enumerable: true, writable: true })
    }
    expect(Object.keys(await loadRunning(ctx))).toEqual(['t'])
    await recoverInterruptedCrons(ctx)
    await until('the recovered run to end', async () => Object.keys(await loadRunning(ctx)).length === 0)
    expect(sent).toBe(1)
})

test('a skipped cron leaves the running entry of another cron of the same name', async () => {
    const ctx = await setup()
    put(ctx.root, '.daemon/crons/t2.md', '---\nname: t\non: file-change\nwatch: x.md\nincremental: true\n---\n\nx\n')
    const live = { t: { startedAt: '2026-12-23T10:05:00.000Z' } }
    writeFileSync(ctx.runningFile, JSON.stringify(live))
    rmSync(join(ctx.root, '.git'), { recursive: true }) // nothing to diff: the incremental cron skips
    const job = (await loadCronJobs(ctx)).find(j => j.file === 't2')!
    if (job.on !== 'file-change') throw new Error('no job')
    await fireFileChangeCron(ctx, job, ['x.md'])
    expect(cronEvents(ctx).map(e => e.event)).toEqual(['skipped'])
    expect(await loadRunning(ctx)).toEqual(live)
})

// ── pages and buttons ───────────────────────────────────────────────────────

async function pageSetup() {
    const ctx = await setup()
    put(ctx.root, '.daemon/pages/p1.md', '---\ntitle: p1\n---\nthe draft\n')
    await commitVault(ctx.root, 'page')
    mkdirSync(ctx.pageStateDir, { recursive: true })
    mkdirSync(ctx.pageTriggerDir, { recursive: true })
    writeFileSync(join(ctx.pageStateDir, 'p1.json'), JSON.stringify({ status: 'working', prompt: 'do it' }))
    writeFileSync(join(ctx.pageTriggerDir, 'p1'), '')
    return ctx
}
const pageState = (ctx: VaultContext) => JSON.parse(readFileSync(join(ctx.pageStateDir, 'p1.json'), 'utf-8'))
const owner = async () => true
const only = (ctx: VaultContext, kind: string) => events(ctx).filter(e => e.kind === kind)

test('an approved page logs started and finished with its slug, outcome, duration, run and files', async () => {
    const ctx = await pageSetup()
    await processPageTriggers(ctx, {
        owner,
        send: (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
            await session(opts, [write(ctx.root, 'notes/a.md', 'after the page\n')])
            return { result: 'done', sessionId: 's' }
        }) as never,
    })
    await until('the page to finish', () => pageState(ctx).status !== 'working')
    expect(pageState(ctx).status).toBe('done')
    const [started, finished] = only(ctx, 'page')
    expect(started).toMatchObject({ kind: 'page', name: 'p1', event: 'started' })
    expect(finished).toMatchObject({ kind: 'page', name: 'p1', event: 'finished', outcome: 'success', files: 1 })
    expect(typeof finished!.durationMs).toBe('number')
    expect(finished!.run).toBe(started!.run)
    expect(paths(await rec(ctx, finished!.run!))).toEqual(['vault:notes/a.md'])
    expect(only(ctx, 'cron')).toEqual([])
})

test('a page whose session throws logs a failed finish and the page is marked failed', async () => {
    const ctx = await pageSetup()
    await processPageTriggers(ctx, {
        owner,
        send: (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
            await session(opts, [write(ctx.root, 'notes/a.md', 'half\n')])
            throw new Error('nope')
        }) as never,
    })
    await until('the page to fail', () => pageState(ctx).status !== 'working')
    expect(pageState(ctx)).toMatchObject({ status: 'failed', daemonNote: 'Error: nope' })
    const finished = only(ctx, 'page').find(e => e.event === 'finished')!
    expect(finished).toMatchObject({ outcome: 'failed', files: 1, detail: 'nope' })
})

test('a page with a recorder that throws at every call is done exactly as before', async () => {
    const ctx = await pageSetup()
    await processPageTriggers(ctx, {
        owner,
        startRecorder: (async () => {
            throw new Error('no recorder')
        }) as never,
        send: (async () => ({ result: 'done', sessionId: 's' })) as never,
    })
    await until('the page to finish', () => pageState(ctx).status !== 'working')
    expect(pageState(ctx)).toMatchObject({ status: 'done', daemonNote: 'done' })
    expect(only(ctx, 'page').map(e => [e.event, e.outcome, e.run])).toEqual([
        ['started', undefined, undefined],
        ['finished', 'success', undefined],
    ])
})

test('a pressed button logs started and finished under its label', async () => {
    const ctx = await setup()
    mkdirSync(ctx.buttonStateDir, { recursive: true })
    mkdirSync(ctx.buttonTriggerDir, { recursive: true })
    writeFileSync(
        join(ctx.buttonStateDir, 'k1.json'),
        JSON.stringify({ status: 'working', label: 'tidy up', prompt: 'tidy' }),
    )
    writeFileSync(join(ctx.buttonTriggerDir, 'k1'), '')
    const state = () => JSON.parse(readFileSync(join(ctx.buttonStateDir, 'k1.json'), 'utf-8'))
    await processButtonTriggers(ctx, {
        owner,
        send: (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
            await session(opts, [write(ctx.root, 'notes/a.md', 'tidied\n')])
            return { result: 'ok', sessionId: 's' }
        }) as never,
    })
    await until('the button to finish', () => state().status !== 'working')
    const [started, finished] = only(ctx, 'button')
    expect(started).toMatchObject({ kind: 'button', name: 'tidy up', event: 'started' })
    expect(finished).toMatchObject({ event: 'finished', outcome: 'success', files: 1, run: started!.run })
    expect(paths(await rec(ctx, started!.run!))).toEqual(['vault:notes/a.md'])
})

// ── retention ───────────────────────────────────────────────────────────────

const oldRecord = (id: string, days: number): RunRecord => {
    const at = new Date(Date.now() - days * 86_400_000).toISOString()
    return { v: 1, id, kind: 'cron', name: 'x', startedAt: at, endedAt: at, files: [], others: [] }
}

test('retention prunes old run records with the activity logs, and keepLogs keeps them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-runact-keep-'))
    made.push(root)
    const ctx = vaultPaths(root)
    const dir = ctx.daemonDir
    await writeRun(dir, oldRecord('old-1', 40))
    await writeRun(dir, oldRecord('new-1', 2))
    await retainActivityLogs({ ...ctx, keepLogs: true })
    expect(await readRun(dir, 'old-1')).not.toBeNull()
    await retainActivityLogs(ctx)
    expect(await readRun(dir, 'old-1')).toBeNull()
    expect(await readRun(dir, 'new-1')).not.toBeNull()
})

// ── runs the daemon died in ─────────────────────────────────────────────────


const HOUR = 3_600_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

test('a started with no finished gets one closing row with its run and files, and a second start adds none', async () => {
    const ctx = await setup()
    // a real record with one changed file, left without endedAt like a run the daemon died in
    const rec: RunRecord = {
        v: 1,
        id: 'dead-1',
        kind: 'page',
        name: 'p1',
        startedAt: ago(2 * HOUR),
        files: [{ area: 'vault', path: 'notes/a.md', edits: [{ before: null, after: 'a'.repeat(40) }] }],
        others: [],
    }
    await writeRun(ctx.daemonDir, rec)
    await logActivity(ctx, { ts: ago(2 * HOUR), kind: 'page', name: 'p1', event: 'started', run: 'dead-1' })
    await logActivity(ctx, { ts: ago(2 * HOUR), kind: 'cron', name: 'old', event: 'started', run: 'gone' }) // no record
    await logActivity(ctx, { ts: ago(3 * HOUR), kind: 'button', name: 'b', event: 'started' }) // no run
    // closed the normal way: left alone
    await logActivity(ctx, { ts: ago(3 * HOUR), kind: 'cron', name: 'ok', event: 'started', run: 'fine' })
    await logActivity(ctx, { ts: ago(3 * HOUR), kind: 'cron', name: 'ok', event: 'finished', outcome: 'success', run: 'fine' })
    // not a run
    await logActivity(ctx, { ts: ago(3 * HOUR), kind: 'process', name: 'proc', event: 'started' })

    expect(await closeInterruptedRuns(ctx, Date.now())).toBe(3)
    const closing = events(ctx).filter(e => e.event === 'finished' && e.outcome === 'killed')
    expect(closing.map(e => [e.kind, e.name, e.run, e.files]).sort()).toEqual([
        ['button', 'b', undefined, undefined],
        ['cron', 'old', 'gone', undefined],
        ['page', 'p1', 'dead-1', 1],
    ])
    expect(closing[0]!.detail).toBe('the daemon stopped before this run finished')
    // the record is not rewritten: a run the daemon died in has no endedAt
    expect((await readRun(ctx.daemonDir, 'dead-1'))!.endedAt).toBeUndefined()

    const before = events(ctx).length
    expect(await closeInterruptedRuns(ctx, Date.now())).toBe(0)
    expect(events(ctx).length).toBe(before)
})

test('a run started after boot is never closed by it', async () => {
    const ctx = await setup()
    const boot = Date.now()
    await logActivity(ctx, { ts: new Date(boot - 1000).toISOString(), kind: 'cron', name: 'before', event: 'started' })
    await logActivity(ctx, { ts: new Date(boot + 1000).toISOString(), kind: 'cron', name: 'after', event: 'started', run: 'live-1' })
    expect(await closeInterruptedRuns(ctx, boot)).toBe(1)
    const closed = events(ctx).filter(e => e.event === 'finished')
    expect(closed.map(e => e.name)).toEqual(['before'])
})

test('a recovered cron: the run the daemon died in is closed, the re-fired one is not', async () => {
    const ctx = await setup()
    const boot = Date.now()
    await logActivity(ctx, { ts: ago(HOUR), kind: 'cron', name: 't', event: 'started', run: 'old-run' })
    expect(await closeInterruptedRuns(ctx, boot)).toBe(1)
    // recovery re-fires after the close: its own started stays open
    await logActivity(ctx, { ts: new Date(boot + 5).toISOString(), kind: 'cron', name: 't', event: 'started', run: 'new-run' })
    expect(await closeInterruptedRuns(ctx, boot)).toBe(0)
    expect(events(ctx).filter(e => e.event === 'finished').map(e => e.run)).toEqual(['old-run'])
})

test('a cron that leaves links in place of its definition and the processes has them put back, not followed', async () => {
    const ctx = await setup()
    put(ctx.root, '.settings', 'folderVisibility:\n  Private: hidden\n')
    const other = await setup()
    const cron = readFileSync(join(ctx.cronsDir, 't.md'), 'utf-8')
    cronSeams.send = (async (_m: string, _c: VaultContext, opts?: SendOptions) => {
        await session(opts, [
            bash(() => {
                rmSync(join(ctx.cronsDir, 't.md'))
                symlinkSync(join(ctx.root, '.settings'), join(ctx.cronsDir, 't.md'))
                rmSync(ctx.processesDir, { recursive: true })
                symlinkSync(other.processesDir, ctx.processesDir)
                rmSync(join(other.processesDir, 'p.md'))
                writeFileSync(join(other.processesDir, 'q.md'), 'q\n')
            }),
        ])
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    await fireCron(ctx)
    expect(readFileSync(join(ctx.root, '.settings'), 'utf-8')).toBe('folderVisibility:\n  Private: hidden\n')
    expect(readFileSync(join(ctx.cronsDir, 't.md'), 'utf-8')).toBe(cron)
    expect(lstatSync(join(ctx.cronsDir, 't.md')).isFile()).toBe(true)
    expect(readdirSync(ctx.processesDir)).toEqual(['p.md'])
    expect(readdirSync(other.processesDir)).toEqual(['q.md'])
    const r = await rec(ctx, cronEvents(ctx)[0]!.run!)
    expect(paths(r)).toEqual([])
})
