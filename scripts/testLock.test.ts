// The machine-wide test lock (scripts/testLock.ts): where it lives and whose it is.
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    historyPath,
    lockPath,
    ownerAt,
    ownerPid,
    trimHistory,
    waitForTestLock,
    waiters,
    waitingPath,
} from './testLock'

test('ownerPid reads the pid a gate writes, and none from a hand-made owner line', () => {
    expect(ownerPid('gate pid=4242 since 13:02:11 /repo')).toBe(4242)
    expect(ownerPid('main merger row 4 13:02:11')).toBeUndefined()
    expect(ownerPid('')).toBeUndefined()
})

test('ownerAt reads when the lock was taken, and nothing from an owner line without it', () => {
    expect(ownerAt('gate pid=4242 since 13:02:11 at=1793000531000 /repo')).toBe(
        1793000531000,
    )
    expect(ownerAt('gate pid=4242 since 13:02:11 /repo')).toBeUndefined()
})

test('trimHistory keeps the last lines once the history doubles past the limit', () => {
    const lines = (n: number) =>
        Array.from({ length: n }, (_, i) => `{"i":${i}}`).join('\n') + '\n'
    expect(trimHistory(lines(6), 3)).toBe(lines(6))
    expect(trimHistory(lines(7), 3)).toBe('{"i":4}\n{"i":5}\n{"i":6}\n')
})

test('waiters lists live waiting runs oldest first and skips dead pids', () => {
    const lock = join(
        realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-'))),
        'test.lock',
    )
    mkdirSync(waitingPath(lock), { recursive: true })
    const dead = spawnSync('true').pid
    writeFileSync(
        join(waitingPath(lock), String(process.pid)),
        `b pid=${process.pid} at=200 /x\n`,
    )
    writeFileSync(
        join(waitingPath(lock), String(process.ppid)),
        `a pid=${process.ppid} at=100 /y\n`,
    )
    writeFileSync(
        join(waitingPath(lock), String(dead)),
        `c pid=${dead} at=50 /z\n`,
    )
    expect(waiters(lock)).toEqual([
        `a pid=${process.ppid} at=100 /y`,
        `b pid=${process.pid} at=200 /x`,
    ])
})

test('a run that waited takes the lock, clears its waiter file and records the hold on release', async () => {
    const lock = join(
        realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-'))),
        'test.lock',
    )
    // Held by this live process, so the child has to wait until it is removed.
    mkdirSync(lock)
    writeFileSync(
        join(lock, 'owner'),
        `t pid=${process.pid} since 00:00:00 /t\n`,
    )
    const env = { ...process.env }
    delete env.BISMUTH_TEST_LOCK_HELD
    const child = Bun.spawn(
        [
            process.execPath,
            '-e',
            `const { acquireTestLock } = await import(${JSON.stringify(join(import.meta.dir, 'testLock.ts'))})
             acquireTestLock('probe', ${JSON.stringify(lock)})()`,
        ],
        { env, stdout: 'ignore', stderr: 'pipe' },
    )
    const waitFile = join(waitingPath(lock), String(child.pid))
    for (let i = 0; i < 100 && !existsSync(waitFile); i++) Bun.sleepSync(50)
    expect(readFileSync(waitFile, 'utf8')).toContain(
        `probe pid=${child.pid} at=`,
    )
    Bun.spawnSync(['rm', '-rf', lock])
    const code = await child.exited
    expect(code).toBe(0)
    expect(existsSync(waitFile)).toBe(false)
    expect(existsSync(lock)).toBe(false)
    const rec = JSON.parse(readFileSync(historyPath(lock), 'utf8').trim())
    expect(rec.label).toBe('probe')
    expect(rec.heldMs).toBe(rec.releasedAt - rec.acquiredAt)
    expect(rec.waitedMs).toBeGreaterThan(0)
}, 15_000)

/** A process that takes `lock`, notes its name in `order` as it starts and ends, and lets go. */
function runner(
    lock: string,
    name: string,
    order: string,
    turnPolls = 12,
    short = false,
) {
    const env = { ...process.env }
    delete env.BISMUTH_TEST_LOCK_HELD
    return Bun.spawn(
        [
            process.execPath,
            '-e',
            `const { acquireTestLock } = await import(${JSON.stringify(join(import.meta.dir, 'testLock.ts'))})
             const release = acquireTestLock(${JSON.stringify(name)}, ${JSON.stringify(lock)}, { pollMs: 50, turnPolls: ${turnPolls}, short: ${short} })
             const note = s => require('node:fs').appendFileSync(${JSON.stringify(order)}, s)
             note(${JSON.stringify(name + '(')})
             Bun.sleepSync(50)
             note(') ')
             release()`,
        ],
        { env, stdout: 'ignore', stderr: 'inherit' },
    )
}

const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(50)
    expect(check()).toBe(true)
}

test('runs take the lock in the order they asked', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const lock = join(dir, 'test.lock')
    const order = join(dir, 'order')
    mkdirSync(lock)
    writeFileSync(join(lock, 'owner'), `t pid=${process.pid} /t\n`)
    const runs = []
    for (const name of ['first', 'second', 'third', 'fourth']) {
        // No run is passed over for being slow to poll on a busy machine.
        runs.push(runner(lock, name, order, 10_000))
        await waitFor(() => waiters(lock).length === runs.length)
    }
    Bun.spawnSync(['rm', '-rf', lock])
    expect(await Promise.all(runs.map(r => r.exited))).toEqual([0, 0, 0, 0])
    expect(readFileSync(order, 'utf8')).toBe(
        'first() second() third() fourth() ',
    )
}, 30_000)

test('a run ahead that never takes a free lock is passed over, not waited on forever', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const lock = join(dir, 'test.lock')
    const order = join(dir, 'order')
    // This live process asked first and never polls.
    const stuck = join(waitingPath(lock), String(process.pid))
    mkdirSync(waitingPath(lock), { recursive: true })
    writeFileSync(stuck, `stuck pid=${process.pid} at=1 /x\n`)
    const started = Date.now()
    expect(await runner(lock, 'next', order).exited).toBe(0)
    expect(Date.now() - started).toBeGreaterThan(500)
    expect(readFileSync(order, 'utf8')).toBe('next() ')
    expect(existsSync(stuck)).toBe(false)
}, 30_000)

test('runs that all find the same stale lock still take it one at a time', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const lock = join(dir, 'test.lock')
    const order = join(dir, 'order')
    mkdirSync(lock)
    writeFileSync(
        join(lock, 'owner'),
        `gone pid=${spawnSync('true').pid} /x\n`,
    )
    // A guard left by a run killed during a takeover is cleared once it is old.
    mkdirSync(`${lock}.takeover`)
    utimesSync(`${lock}.takeover`, 1, 1)
    const names = ['a', 'b', 'c', 'd', 'e']
    const runs = names.map(n => runner(lock, n, order))
    expect(await Promise.all(runs.map(r => r.exited))).toEqual(
        names.map(() => 0),
    )
    expect(readFileSync(order, 'utf8').trim().split(' ').sort()).toEqual(
        names.map(n => `${n}()`),
    )
    expect(existsSync(lock)).toBe(false)
    expect(existsSync(`${lock}.takeover`)).toBe(false)
}, 30_000)

test('runs that remove the same folder at the same moment all carry on', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const folders = Array.from({ length: 200 }, (_, i) => join(root, `g${i}`))
    for (const f of folders) mkdirSync(f)
    const startAt = Date.now() + 1000
    const runs = Array.from({ length: 5 }, () =>
        Bun.spawn(
            [
                process.execPath,
                '-e',
                `const { removeShared } = await import(${JSON.stringify(join(import.meta.dir, 'testLock.ts'))})
                 for (const [i, f] of ${JSON.stringify(folders)}.entries()) {
                     while (Date.now() < ${startAt} + i * 5);
                     removeShared(f)
                 }`,
            ],
            { stdout: 'ignore', stderr: 'inherit' },
        ),
    )
    expect(await Promise.all(runs.map(r => r.exited))).toEqual(runs.map(() => 0))
    expect(folders.filter(f => existsSync(f))).toEqual([])
}, 30_000)

test('the file a killed run left is removed, and a run never queues behind its own pid', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const lock = join(dir, 'test.lock')
    mkdirSync(waitingPath(lock), { recursive: true })
    const left = join(waitingPath(lock), String(spawnSync('true').pid))
    writeFileSync(left, 'killed pid=1 at=1 /x\n')
    const env = { ...process.env }
    delete env.BISMUTH_TEST_LOCK_HELD
    const child = Bun.spawnSync(
        [
            process.execPath,
            '-e',
            `const { acquireTestLock, waitingPath } = await import(${JSON.stringify(join(import.meta.dir, 'testLock.ts'))})
             const lock = ${JSON.stringify(lock)}
             require('node:fs').writeFileSync(waitingPath(lock) + '/' + process.pid, 'old pid=' + process.pid + ' at=1 /x')
             const started = Date.now()
             acquireTestLock('probe', lock)()
             console.log(Date.now() - started < 3000 ? 'at once' : 'waited')`,
        ],
        { env, stdout: 'pipe', stderr: 'inherit' },
    )
    expect(child.stdout.toString()).toContain('at once')
    expect(existsSync(left)).toBe(false)
}, 30_000)

test('a stale lock is taken over by the first run in line', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const lock = join(dir, 'test.lock')
    const order = join(dir, 'order')
    mkdirSync(lock)
    writeFileSync(
        join(lock, 'owner'),
        `gone pid=${spawnSync('true').pid} /x\n`,
    )
    expect(await runner(lock, 'next', order).exited).toBe(0)
    expect(readFileSync(order, 'utf8')).toBe('next() ')
    expect(existsSync(lock)).toBe(false)
}, 30_000)

test('every worktree of a repo shares the lock under the main checkout', () => {
    const main = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const git = (args: string[], cwd: string) =>
        spawnSync('git', args, { cwd, encoding: 'utf8' })
    git(['init', '-q'], main)
    git(
        [
            '-c',
            'user.email=t@t',
            '-c',
            'user.name=t',
            'commit',
            '-q',
            '--allow-empty',
            '-m',
            'x',
        ],
        main,
    )
    const wt = join(main, '.claude', 'worktrees', 'w')
    mkdirSync(join(main, '.claude', 'worktrees'), { recursive: true })
    git(['worktree', 'add', '-q', '--detach', wt], main)
    const expected = join(main, '.claude', 'coord', 'test.lock')
    expect(lockPath(main)).toBe(expected)
    expect(lockPath(wt)).toBe(expected)
})

/** A lock held by this live process, in a fresh temp dir. */
function heldLock() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    const lock = join(dir, 'test.lock')
    mkdirSync(lock)
    writeFileSync(join(lock, 'owner'), `t pid=${process.pid} /t\n`)
    return { dir, lock, order: join(dir, 'order') }
}

test('a short run goes ahead of a long one that asked first', async () => {
    const { lock, order } = heldLock()
    const long = runner(lock, 'long', order)
    await waitFor(() => existsSync(join(waitingPath(lock), String(long.pid))))
    const short = runner(lock, 'short', order, 12, true)
    await waitFor(() => existsSync(join(waitingPath(lock), String(short.pid))))
    Bun.spawnSync(['rm', '-rf', lock])
    expect(await short.exited).toBe(0)
    expect(await long.exited).toBe(0)
    expect(readFileSync(order, 'utf8')).toBe('short() long() ')
}, 30_000)

test('a short run counts as asking 15 minutes early, so it never passes a run waiting longer', async () => {
    const { lock } = heldLock()
    mkdirSync(waitingPath(lock), { recursive: true })
    // Live processes standing in for waiters that never take the lock, so the short run passes
    // over every run ahead of it and removes that run's file.
    const longAgo = Bun.spawn(['sleep', '60'])
    const lately = Bun.spawn(['sleep', '60'])
    const now = Date.now()
    const fake = (p: { pid: number }, ago: number) =>
        writeFileSync(
            join(waitingPath(lock), String(p.pid)),
            `fake pid=${p.pid} at=${now - ago} /f\n`,
        )
    Bun.spawnSync(['rm', '-rf', lock])
    mkdirSync(waitingPath(lock), { recursive: true })
    fake(longAgo, 20 * 60_000)
    fake(lately, 10 * 60_000)
    const short = runner(lock, 'short', join(lock, '..', 'order'), 2, true)
    expect(await short.exited).toBe(0)
    expect(existsSync(join(waitingPath(lock), String(longAgo.pid)))).toBe(false)
    expect(existsSync(join(waitingPath(lock), String(lately.pid)))).toBe(true)
    longAgo.kill()
    lately.kill()
}, 30_000)

test('a run whose wait is aborted leaves the line without the lock', async () => {
    const { lock } = heldLock()
    let abort = () => {}
    const aborted = new Promise<void>(r => (abort = r))
    const held = process.env.BISMUTH_TEST_LOCK_HELD
    delete process.env.BISMUTH_TEST_LOCK_HELD
    try {
        const got = waitForTestLock('doomed', lock, { pollMs: 20, abort: aborted })
        const mine = join(waitingPath(lock), String(process.pid))
        await waitFor(() => existsSync(mine))
        abort()
        expect(await got).toBeUndefined()
        expect(existsSync(mine)).toBe(false)
        expect(readFileSync(join(lock, 'owner'), 'utf8')).toContain(`pid=${process.pid}`)
        expect(process.env.BISMUTH_TEST_LOCK_HELD).toBeUndefined()
    } finally {
        if (held !== undefined) process.env.BISMUTH_TEST_LOCK_HELD = held
    }
})
