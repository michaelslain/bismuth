// When a test run counts as stuck (scripts/testHang.ts) and how such a run ends (runPhases).
import { afterAll, expect, test } from 'bun:test'
import {
    existsSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPhases, type PhaseResult } from './fastTests'
import {
    awakeDeadline,
    awakePart,
    HANG_MS,
    hangLimit,
    parsePs,
    pidsToKill,
    processTree,
    SLOW_HANG_MS,
    stopHungRun,
} from './testHang'
import { historyPath } from './testLock'

const dirs: string[] = []
const tempDir = () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-hang-')))
    dirs.push(d)
    return d
}
afterAll(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

const alive = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test('awakePart counts a late tick and drops the time a laptop slept', () => {
    expect(awakePart(5000, 5000)).toBe(5000)
    expect(awakePart(8000, 5000)).toBe(8000)
    expect(awakePart(15 * 60_000, 5000)).toBe(0)
    expect(awakePart(-100, 5000)).toBe(0)
})

test('awakeDeadline expires once its awake time is used up, and never after stop()', async () => {
    const started = Date.now()
    const stopped = awakeDeadline(40, 10)
    stopped.stop()
    await awakeDeadline(100, 10).expired
    expect(Date.now() - started).toBeGreaterThanOrEqual(95)
    expect(
        await Promise.race([stopped.expired, Bun.sleep(50).then(() => 'no')]),
    ).toBe('no')
})

test('awakeDeadline starts over whenever there is progress', async () => {
    const started = Date.now()
    let done = 0
    const working = setInterval(() => {
        if (++done === 10) clearInterval(working)
    }, 40)
    await awakeDeadline(200, 10, () => done).expired
    expect(done).toBe(10)
    expect(Date.now() - started).toBeGreaterThanOrEqual(550)
})

test('BISMUTH_TEST_HANG_MINUTES moves the limit, and a bad value keeps it', () => {
    expect(hangLimit({})).toBe(HANG_MS)
    expect(hangLimit({}, SLOW_HANG_MS)).toBe(SLOW_HANG_MS)
    expect(hangLimit({ BISMUTH_TEST_HANG_MINUTES: '40' }, SLOW_HANG_MS)).toBe(40 * 60_000)
    expect(hangLimit({ BISMUTH_TEST_HANG_MINUTES: '40' })).toBe(40 * 60_000)
    expect(hangLimit({ BISMUTH_TEST_HANG_MINUTES: 'no' })).toBe(HANG_MS)
})

test('processTree is the root and everything under it, and nothing beside it', () => {
    const rows = parsePs(
        [
            '  10     1   0.0 bun scripts/gate.ts',
            '  11    10   1.5 bun test --parallel=7',
            '  12    11  99.8 bun worker',
            '  13    12   0.0 git status',
            '  20     1  50.0 bun test other checkout',
        ].join('\n'),
    )
    expect(processTree(rows, 11).map(p => p.pid)).toEqual([11, 12, 13])
    expect(processTree(rows, 11)[1]).toEqual({
        pid: 12,
        ppid: 11,
        cpu: 99.8,
        command: 'bun worker',
    })
    expect(processTree(rows, 99)).toEqual([])
})

test('pidsToKill keeps a child whose parent exited, and drops a pid another process took', () => {
    const p = (pid: number, ppid: number, command: string) => ({
        pid,
        ppid,
        cpu: 0,
        command,
    })
    const before = [p(11, 10, 'run'), p(12, 11, 'worker'), p(13, 12, 'git')]
    const now = [
        p(12, 1, 'worker'),
        p(13, 1, 'mail'),
        p(15, 12, 'started since'),
        p(20, 1, 'other'),
    ]
    expect(pidsToKill(11, before, now)).toEqual([11, 12, 15])
    // `ps` gave nothing: the run itself is still killed.
    expect(pidsToKill(11, [], [])).toEqual([11])
})

/** `runPhases` on its own lock, as a run that does not already hold one. */
async function runArgs(
    args: string[],
    lock: string,
    results: PhaseResult[],
    hangMs: number,
): Promise<boolean> {
    const held = process.env.BISMUTH_TEST_LOCK_HELD
    delete process.env.BISMUTH_TEST_LOCK_HELD
    try {
        return await runPhases(
            [
                { label: 'probe', args },
                { label: 'second', args: ['--version'] },
            ],
            {
                label: 'probe',
                quiet: true,
                hangMs,
                lock,
                hangLogs: `${lock}.hangs`,
                onPhase: (_, r) => results.push(r),
            },
        )
    } finally {
        if (held) process.env.BISMUTH_TEST_LOCK_HELD = held
    }
}

const runScript = (script: string, lock: string, results: PhaseResult[], hangMs: number) =>
    runArgs([script], lock, results, hangMs)

test('a run that ends by itself while it is being looked at is not killed or called hung', async () => {
    const log = join(tempDir(), 'x.log')
    const bystander = Bun.spawn(['sleep', '30'])
    const stopped = await stopHungRun(bystander.pid, log, () => '', () => true)
    expect(stopped).toBeUndefined()
    expect(alive(bystander.pid)).toBe(true)
    expect(existsSync(log)).toBe(false)
    bystander.kill()
}, 60_000)

test('a run that exits while a leaked child holds its output is over, not hung', async () => {
    const dir = tempDir()
    const script = join(dir, 'leak.ts')
    writeFileSync(
        script,
        `const c = Bun.spawn(['sleep', '20'], { stdout: 'inherit' })
         c.unref()
         console.log('all passed')
         process.exit(0)`,
    )
    const results: PhaseResult[] = []
    const lock = join(dir, 'test.lock')
    expect(await runScript(script, lock, results, 30_000)).toBe(true)
    expect(results).toHaveLength(2)
    expect(results[0].output).toBe('all passed\n')
}, 60_000)

test('a gate process ends as soon as its runs do, even with a child leaked into its output', async () => {
    const dir = tempDir()
    const leak = join(dir, 'leak.ts')
    writeFileSync(
        leak,
        `Bun.spawn(['sleep', '40'], { stdout: 'inherit' }).unref()
         process.exit(0)`,
    )
    const env = { ...process.env }
    delete env.BISMUTH_TEST_LOCK_HELD
    const timed = async (args: string[]) => {
        const started = Date.now()
        const gate = Bun.spawn(
            [
                process.execPath,
                '-e',
                `const { runPhases } = await import(${JSON.stringify(join(import.meta.dir, 'fastTests.ts'))})
                 await runPhases([{ label: 'x', args: ${JSON.stringify(args)} }], { label: 'x', quiet: true, lock: ${JSON.stringify(join(dir, 'test.lock'))} })`,
            ],
            { env, stdout: 'ignore', stderr: 'inherit' },
        )
        expect(await gate.exited).toBe(0)
        return Date.now() - started
    }
    // The leaked run waits out the pipe's grace period (5 s); the clean one does not.
    const clean = await timed(['--version'])
    const leaked = await timed([leak])
    expect(clean).toBeLessThan(leaked - 1000)
    expect(leaked).toBeLessThan(30_000)
}, 60_000)

test.each([
    ['', undefined],
    [' inside a lock its session holds', '1'],
])('a gate that is told to stop takes its running tests with it%s', async (_, held) => {
    const dir = tempDir()
    const pids = join(dir, 'pids')
    const script = join(dir, 'spin.ts')
    writeFileSync(
        script,
        `const c = Bun.spawn(['sleep', '600'])
         require('fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid)
         for (;;) {}`,
    )
    const env = { ...process.env, BISMUTH_TEST_LOCK_HELD: held }
    if (!held) delete env.BISMUTH_TEST_LOCK_HELD
    const gate = Bun.spawn(
        [
            process.execPath,
            '-e',
            `const { runPhases } = await import(${JSON.stringify(join(import.meta.dir, 'fastTests.ts'))})
             await runPhases([{ label: 'x', args: [${JSON.stringify(script)}] }], { label: 'x', quiet: true, lock: ${JSON.stringify(join(dir, 'test.lock'))} })`,
        ],
        { env, stdout: 'ignore', stderr: 'inherit' },
    )
    const read = () =>
        existsSync(pids)
            ? readFileSync(pids, 'utf8').split(' ').map(Number)
            : []
    for (let i = 0; i < 400 && read().length < 2; i++) await Bun.sleep(50)
    const [run, child] = read()
    gate.kill('SIGTERM')
    expect(await gate.exited).toBe(130)
    for (let i = 0; i < 100 && (alive(run) || alive(child)); i++)
        await Bun.sleep(50)
    expect([alive(run), alive(child)]).toEqual([false, false])
}, 60_000)

test('an aborted run stops its running phase with its children, starts no other, and unlocks', async () => {
    const dir = tempDir()
    const lock = join(dir, 'test.lock')
    const pids = join(dir, 'pids')
    const script = join(dir, 'spin.ts')
    writeFileSync(
        script,
        `const c = Bun.spawn(['sleep', '600'], { stdout: 'inherit' })
         require('fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid)
         for (;;) {}`,
    )
    const read = () =>
        existsSync(pids)
            ? readFileSync(pids, 'utf8').split(' ').map(Number)
            : []
    const started = (async () => {
        while (read().length < 2) await Bun.sleep(50)
    })()
    const results: PhaseResult[] = []
    const held = process.env.BISMUTH_TEST_LOCK_HELD
    delete process.env.BISMUTH_TEST_LOCK_HELD
    try {
        const phase = { label: 'x', args: [script] }
        const ok = await runPhases([phase, phase], {
            label: 'probe',
            quiet: true,
            lock,
            abort: started,
            onPhase: (_, r) => results.push(r),
        })
        expect(ok).toBe(false)
    } finally {
        if (held !== undefined) process.env.BISMUTH_TEST_LOCK_HELD = held
    }
    expect(results).toHaveLength(0)
    const [run, child] = read()
    for (let i = 0; i < 100 && (alive(run) || alive(child)); i++)
        await Bun.sleep(50)
    expect([alive(run), alive(child)]).toEqual([false, false])
    expect(existsSync(lock)).toBe(false)
}, 60_000)

test('a run that goes on for longer than the limit ends by itself while its tests finish', async () => {
    const dir = tempDir()
    // Bun finds the preload that counts the tests through the bunfig.toml of the folder it runs in: the repo.
    const slow = join(dir, 'slow.test.ts')
    writeFileSync(
        slow,
        `import { test } from 'bun:test'
         for (let i = 0; i < 12; i++) test('t' + i, () => Bun.sleep(1000))`,
    )
    const results: PhaseResult[] = []
    const lock = join(dir, 'test.lock')
    expect(await runArgs(['test', slow], lock, results, 5000)).toBe(true)
    expect(results[0].output).toContain('12 pass')
    expect(results[0].seconds).toBeGreaterThan(12)
}, 60_000)

test('a run past its limit is stopped with its children, saved, failed and unlocked', async () => {
    const dir = tempDir()
    const lock = join(dir, 'test.lock')
    const pids = join(dir, 'pids')
    const script = join(dir, 'hang.ts')
    // A run that prints, starts a child holding the same output pipe, and spins.
    writeFileSync(
        script,
        `const c = Bun.spawn(['sleep', '600'], { stdout: 'inherit' })
         require('fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid)
         console.log('reached the stuck test')
         for (;;) {}`,
    )
    const results: PhaseResult[] = []
    const ok = await runScript(script, lock, results, 10_000)
    expect(ok).toBe(false)
    expect(results).toHaveLength(1)
    expect(results[0].output).toContain('reached the stuck test')
    expect(results[0].output).toContain('[test run hung]')
    const log = results[0].output.match(/What it was doing: (.*)/)![1]
    const text = readFileSync(log, 'utf8')
    expect(text).toContain(script)
    expect(text).toContain('reached the stuck test')
    const [run, child] = readFileSync(pids, 'utf8').split(' ').map(Number)
    expect(text).toContain(`killed: ${run} ${child}`)
    for (let i = 0; i < 100 && (alive(run) || alive(child)); i++)
        await Bun.sleep(50)
    expect([alive(run), alive(child)]).toEqual([false, false])
    expect(existsSync(lock)).toBe(false)
    expect(readFileSync(historyPath(lock), 'utf8')).toContain('"label":"probe"')
}, 60_000)

test('a run removes the temp folder its phases wrote into, even what a phase left behind', async () => {
    const dir = tempDir()
    const script = join(dir, 'leave.ts')
    const seen = join(dir, 'seen.txt')
    writeFileSync(
        script,
        `import { mkdtempSync, writeFileSync } from 'node:fs'
         import { tmpdir } from 'node:os'
         import { join } from 'node:path'
         const left = mkdtempSync(join(tmpdir(), 'left-'))
         writeFileSync(join(left, 'note.md'), 'left behind')
         writeFileSync(${JSON.stringify(seen)}, process.env.TMPDIR + '\\n' + left)`,
    )
    const ok = await runScript(script, join(dir, 'test.lock'), [], 60_000)
    expect(ok).toBe(true)
    const [runTmp, left] = readFileSync(seen, 'utf8').split('\n')
    expect(left!.startsWith(runTmp!)).toBe(true)
    expect(existsSync(runTmp!)).toBe(false)
}, 60_000)

// A test that starts a server of its own, which nothing stops: in a session of its own, so no signal to the run's group
// and no walk down the run's tree reaches it.
const LEAVES_A_SERVER = (pids: string, then: string) =>
    `const c = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', detached: true })
     c.unref()
     await Bun.sleep(200)
     require('fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid + ' ' + process.env.BISMUTH_RUN_TMPDIR)
     ${then}`

const readRun = (pids: string) => {
    const [run, server, runTmp] = existsSync(pids) ? readFileSync(pids, 'utf8').split(' ') : []
    return { run: Number(run), server: Number(server), runTmp }
}

test('a run stops the servers its tests left running', async () => {
    const dir = tempDir()
    const pids = join(dir, 'pids')
    const script = join(dir, 'leave.ts')
    writeFileSync(script, LEAVES_A_SERVER(pids, 'process.exit(0)'))
    expect(await runScript(script, join(dir, 'test.lock'), [], 60_000)).toBe(true)
    const { server, runTmp } = readRun(pids)
    for (let i = 0; i < 100 && alive(server); i++) await Bun.sleep(50)
    expect(alive(server)).toBe(false)
    expect(existsSync(runTmp!)).toBe(false)
}, 60_000)

test.each(['SIGTERM', 'SIGKILL'] as const)('a gate stopped by %s leaves nothing its tests started', async signal => {
    const dir = tempDir()
    const pids = join(dir, 'pids')
    const script = join(dir, 'leave.ts')
    writeFileSync(script, LEAVES_A_SERVER(pids, 'for (;;) {}'))
    const gate = Bun.spawn(
        [
            process.execPath,
            '-e',
            `const { runPhases } = await import(${JSON.stringify(join(import.meta.dir, 'fastTests.ts'))})
             await runPhases([{ label: 'x', args: [${JSON.stringify(script)}] }], { label: 'x', quiet: true, lock: ${JSON.stringify(join(dir, 'test.lock'))} })`,
        ],
        { stdout: 'ignore', stderr: 'ignore' },
    )
    for (let i = 0; i < 400 && !existsSync(pids); i++) await Bun.sleep(50)
    await Bun.sleep(100)
    const { run, server, runTmp } = readRun(pids)
    expect([alive(run), alive(server)]).toEqual([true, true])
    gate.kill(signal)
    await gate.exited
    for (let i = 0; i < 200 && (alive(run) || alive(server) || existsSync(runTmp!)); i++) await Bun.sleep(50)
    expect([alive(run), alive(server), existsSync(runTmp!)]).toEqual([false, false, false])
}, 60_000)
