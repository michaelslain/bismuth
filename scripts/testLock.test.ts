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
    coresInUse,
    hasRoom,
    historyPath,
    lockPath,
    membersPath,
    hasCompany,
    ownerAt,
    ownerPid,
    trimHistory,
    waitForTestLock,
    waiters,
    waitingPath,
    sharedWaitingPath,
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

test('a landing goes ahead of ticket runs, short ones too, that asked first', async () => {
    const { lock } = heldLock()
    Bun.spawnSync(['rm', '-rf', lock])
    mkdirSync(waitingPath(lock), { recursive: true })
    const waiting = Bun.spawn(['sleep', '60'])
    // A short run that asked 20 minutes ago.
    writeFileSync(
        join(waitingPath(lock), String(waiting.pid)),
        `gate pid=${waiting.pid} at=${Date.now() - 35 * 60_000} /f\n`,
    )
    const release = await waitForTestLock('gate:tree', lock, { landing: true, pollMs: 20 })
    // Taken without passing the other over, which would have removed its file.
    expect(existsSync(join(waitingPath(lock), String(waiting.pid)))).toBe(true)
    release?.()
    waiting.kill()
})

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

test('coresInUse adds what young members reserved to the sample or the rest, whichever is more', () => {
    // The load average is no count of cores: a gate alone reads 13 with a few cores busy.
    const m = { cores: 15, busy: 3, freeMemory: 1e12, load: 13 }
    expect(coresInUse(m, [])).toBe(3)
    expect(coresInUse(m, [{ cores: 8, young: false }])).toBe(8)
    expect(coresInUse(m, [{ cores: 8, young: true }])).toBe(11)
    expect(coresInUse({ ...m, busy: 12 }, [{ cores: 8, young: false }, { cores: 6, young: true }])).toBe(18)
})

test('hasRoom lets one more run share while the cores and memory have room, up to the cap', () => {
    const need = { cores: 8, memory: 2e9 }
    const r = (cores: number, young = false) => ({ cores, young })
    // One run's 8 cores busy on 15: 7 left, room for 4 workers.
    const oneRun = { cores: 15, busy: 8, freeMemory: 10e9, load: 0 }
    expect(hasRoom(() => oneRun, [], need)).toBe(true)
    expect(hasRoom(() => oneRun, [r(8)], need)).toBe(true)
    expect(hasRoom(() => oneRun, [r(8)], need, 1)).toBe(false)
    // No fixed number of runs: a bigger machine fits more.
    expect(hasRoom(() => ({ ...oneRun, cores: 64, busy: 24 }), [r(8), r(8), r(8)], need)).toBe(true)
    // A member whose load has not shown in the average yet still counts.
    expect(hasRoom(() => ({ ...oneRun, busy: 0 }), [r(8)], need)).toBe(true)
    expect(hasRoom(() => ({ ...oneRun, busy: 0 }), [r(8), r(8)], need, 10)).toBe(false)
    // Other sessions' load, or too little memory, leave no room for a second.
    expect(hasRoom(() => ({ ...oneRun, busy: 12 }), [r(8)], need)).toBe(false)
    expect(hasRoom(() => ({ ...oneRun, freeMemory: 1e9 }), [r(8)], need)).toBe(false)
    // Nor does memory a run that joined seconds ago is about to take.
    const small = { ...oneRun, busy: 0, freeMemory: 3e9 }
    expect(hasRoom(() => small, [r(4.6)], need)).toBe(true)
    expect(hasRoom(() => small, [r(4.6, true)], need)).toBe(false)
    // Three runs of 4 workers fit on 15 cores, a fourth does not, whatever the load average says.
    const quiet = { ...oneRun, busy: 0, load: 13 }
    expect(hasRoom(() => quiet, [r(4.6), r(4.6)], need)).toBe(true)
    expect(hasRoom(() => quiet, [r(4.6), r(4.6), r(4.6)], need)).toBe(false)
    // A member that joined seconds ago counts on top of the sample, which has not seen it.
    expect(hasRoom(() => oneRun, [r(8, true)], need)).toBe(false)
})

test('hasCompany: a run sharing the lock with another, or with one next in line that can join', () => {
    const { lock } = freshLock()
    const [a, b] = [Bun.spawn(['sleep', '30']), Bun.spawn(['sleep', '30'])]
    for (const d of [waitingPath(lock), sharedWaitingPath(lock)]) mkdirSync(d, { recursive: true })
    const put = (dir: string, pid: number, at = 1) =>
        writeFileSync(join(dir, String(pid)), `t pid=${pid} at=${at} /t\n`)
    put(waitingPath(lock), b.pid, 2)
    put(sharedWaitingPath(lock), b.pid)
    // Not a member: a lock held by hand or whole has no room to give.
    expect(hasCompany(lock)).toBe(false)
    mkdirSync(membersPath(lock), { recursive: true })
    put(membersPath(lock), process.pid)
    const [away, here] = [() => false, () => true]
    expect(hasCompany(lock, 9, away)).toBe(true)
    expect(hasCompany(lock, 1, away)).toBe(false)
    // With a person at the machine a second long run stays out, and a short one joins.
    writeFileSync(join(sharedWaitingPath(lock), String(b.pid)), '')
    expect(hasCompany(lock, 9, here)).toBe(false)
    writeFileSync(join(sharedWaitingPath(lock), String(b.pid)), 'short')
    expect(hasCompany(lock, 9, here)).toBe(true)
    // A run that needs the lock whole stands before it, so nobody joins.
    put(waitingPath(lock), a.pid, 1)
    expect(hasCompany(lock)).toBe(false)
    put(membersPath(lock), a.pid)
    expect(hasCompany(lock)).toBe(true)
    a.kill()
    b.kill()
})

/** A process that takes `lock` sharing (or whole), notes when it starts and ends, holding it `holdMs`. */
function sharer(
    lock: string,
    name: string,
    order: string,
    { shared = true, holdMs = 600, cap = 3, cores = 100, busy = 0, short = false, person = false } = {},
) {
    const env = { ...process.env }
    delete env.BISMUTH_TEST_LOCK_HELD
    // A made-up machine, idle by default so the cap alone decides, however busy the machine running
    // the test is.
    const opts = `{ pollMs: 50, turnPolls: 10_000, cap: ${cap}, short: ${short}, person: () => ${person}, machine: () => ({ cores: ${cores}, busy: ${busy}, freeMemory: 1e12, load: 0 })${shared ? ', shared: { cores: 1, memory: 1 }' : ''} }`
    return Bun.spawn(
        [
            process.execPath,
            '-e',
            `const { acquireTestLock } = await import(${JSON.stringify(join(import.meta.dir, 'testLock.ts'))})
             const release = acquireTestLock(${JSON.stringify(name)}, ${JSON.stringify(lock)}, ${opts})
             const note = s => require('node:fs').appendFileSync(${JSON.stringify(order)}, s)
             note(${JSON.stringify(name + '( ')})
             Bun.sleepSync(${holdMs})
             note(${JSON.stringify(name + ') ')})
             release()`,
        ],
        { env, stdout: 'ignore', stderr: 'inherit' },
    )
}

const freshLock = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-lock-')))
    return { lock: join(dir, 'test.lock'), order: join(dir, 'order') }
}

test('sharing runs hold the lock together, and the last one out removes it', async () => {
    const { lock, order } = freshLock()
    const runs = ['a', 'b', 'c'].map(n => sharer(lock, n, order, { holdMs: 1500 }))
    expect(await Promise.all(runs.map(r => r.exited))).toEqual([0, 0, 0])
    const events = readFileSync(order, 'utf8').trim().split(' ')
    // Every run started before any ended.
    expect(events.slice(0, 3).every(e => e.endsWith('('))).toBe(true)
    expect(existsSync(lock)).toBe(false)
    const recs = readFileSync(historyPath(lock), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(Math.max(...recs.map(r => r.shared))).toBeGreaterThan(1)
}, 30_000)

test('no more runs share the lock than the cap allows', async () => {
    const { lock, order } = freshLock()
    const runs = ['a', 'b', 'c'].map(n => sharer(lock, n, order, { holdMs: 800, cap: 2 }))
    expect(await Promise.all(runs.map(r => r.exited))).toEqual([0, 0, 0])
    let open = 0
    let most = 0
    for (const e of readFileSync(order, 'utf8').trim().split(' ')) {
        open += e.endsWith('(') ? 1 : -1
        most = Math.max(most, open)
    }
    expect(most).toBe(2)
}, 30_000)

test('with a person at the machine long runs hold the lock one at a time, and a short one joins', async () => {
    const { lock, order } = freshLock()
    const first = sharer(lock, 'a', order, { holdMs: 1500, person: true })
    await waitFor(() => existsSync(order))
    const second = sharer(lock, 'b', order, { holdMs: 300, person: true })
    await waitFor(() => waiters(lock).length === 1)
    const short = sharer(lock, 's', order, { holdMs: 100, person: true, short: true })
    expect(await Promise.all([first, second, short].map(r => r.exited))).toEqual([0, 0, 0])
    expect(readFileSync(order, 'utf8').trim()).toBe('a( s( s) a) b( b)')
}, 30_000)

test('two runs arrive 2 s apart on a busy machine: the second waits, though its CPU sample shows room', async () => {
    const { lock, order } = freshLock()
    // Another session keeps 8 of 15 cores busy. The first run's workers have not started, so the
    // sample still says 8, but its reservation counts on top: 16, no room for a second.
    const machine = { cap: 10, cores: 15, busy: 8 }
    const first = sharer(lock, 'a', order, { ...machine, holdMs: 3000 })
    await waitFor(() => existsSync(order))
    Bun.sleepSync(2000)
    const second = sharer(lock, 'b', order, { ...machine, holdMs: 200 })
    expect(await Promise.all([first.exited, second.exited])).toEqual([0, 0])
    expect(readFileSync(order, 'utf8').trim()).toBe('a( a) b( b)')
}, 30_000)

test('a lock held whole, as an older checkout holds it, keeps sharing runs out', async () => {
    const { lock, order } = freshLock()
    mkdirSync(lock)
    writeFileSync(join(lock, 'owner'), `gate pid=${process.pid} since 00:00:00 at=1 /old\n`)
    const run = sharer(lock, 'a', order)
    await waitFor(() => waiters(lock).length === 1)
    Bun.sleepSync(300)
    expect(existsSync(order)).toBe(false)
    Bun.spawnSync(['rm', '-rf', lock])
    expect(await run.exited).toBe(0)
}, 30_000)

test('a run that needs the lock whole waits for the sharers, and sharers after it wait for it', async () => {
    const { lock, order } = freshLock()
    const first = sharer(lock, 'a', order, { holdMs: 1500 })
    await waitFor(() => existsSync(order))
    const whole = sharer(lock, 'W', order, { shared: false, holdMs: 300 })
    await waitFor(() => waiters(lock).length === 1)
    const late = sharer(lock, 'b', order, { holdMs: 300 })
    expect(await Promise.all([first, whole, late].map(r => r.exited))).toEqual([0, 0, 0])
    expect(readFileSync(order, 'utf8')).toBe('a( a) W( W) b( b) ')
}, 30_000)

test('a sharer that leaves first hands the owner line to one still holding the lock', async () => {
    const { lock, order } = freshLock()
    const first = sharer(lock, 'a', order, { holdMs: 400 })
    await waitFor(() => existsSync(order))
    const second = sharer(lock, 'b', order, { holdMs: 2500 })
    await waitFor(() => readFileSync(order, 'utf8').includes('b('))
    expect(await first.exited).toBe(0)
    const owner = readFileSync(join(lock, 'owner'), 'utf8')
    expect(owner).toContain(`b pid=${second.pid} `)
    expect(existsSync(join(membersPath(lock), String(first.pid)))).toBe(false)
    expect(await second.exited).toBe(0)
    expect(existsSync(lock)).toBe(false)
}, 30_000)
