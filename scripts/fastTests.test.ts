// The suite's phases (scripts/fastTests.ts): which files each one runs, and the worker count.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CORES_PER_WORKER, LOAD_TARGET, MIN_SHARE_WORKERS } from './testLock'
import {
    fitWorkers,
    isLanding,
    isShortRun,
    runPhases,
    runRecord,
    SHORT_RUN_MS,
    testPhases,
    testWorkers,
    WATCHER_TESTS,
    withWorkers,
} from './fastTests'

const ignores = WATCHER_TESTS.map(f => `--path-ignore-patterns=${f}`)
const GB = 1024 ** 3

describe('testPhases', () => {
    test('the whole repo: everything else in parallel, then every watcher file serially', () => {
        expect(testPhases({ files: 'all', workers: 6 })).toEqual([
            { label: 'parallel', args: ['test', '--parallel=6', '--timeout=30000', ...ignores] },
            {
                label: 'watchers, one at a time',
                args: ['test', ...WATCHER_TESTS.map(f => `./${f}`)],
            },
        ])
    })

    test('workspace dirs scope both phases', () => {
        expect(
            testPhases({ files: 'all', dirs: ['daemon/'], workers: 4 }),
        ).toEqual([
            {
                label: 'parallel',
                args: ['test', '--parallel=4', '--timeout=30000', ...ignores, 'daemon/'],
            },
            {
                label: 'watchers, one at a time',
                args: ['test', './daemon/test/fileWatch.test.ts'],
            },
        ])
    })

    test('a selection runs exactly its files, ./-prefixed so Bun does not substring-match them', () => {
        const phases = testPhases({
            files: ['app/src/a.test.ts', 'core/test/serverWatch.test.ts'],
            workers: 3,
        })
        expect(phases).toEqual([
            {
                label: 'parallel',
                args: ['test', '--parallel=3', '--timeout=30000', './app/src/a.test.ts'],
            },
            {
                label: 'watchers, one at a time',
                args: ['test', './core/test/serverWatch.test.ts'],
            },
        ])
    })

    test('a selection with no watcher file gets no second phase, and an empty one gets none at all', () => {
        expect(
            testPhases({ files: ['cli/test/a.test.ts'], workers: 2 }).map(
                p => p.label,
            ),
        ).toEqual(['parallel'])
        expect(testPhases({ files: [], workers: 2 })).toEqual([])
    })

    test('slow files run serially in a third phase only when the slow suites run', () => {
        const plan = {
            files: ['cli/test/a.test.ts', 'core/test/slow.test.ts'],
            slowFiles: ['core/test/slow.test.ts'],
            workers: 2,
        }
        expect(testPhases(plan).map(p => p.args.at(-1))).toEqual([
            './core/test/slow.test.ts',
        ])
        expect(testPhases({ ...plan, slow: true })).toEqual([
            {
                label: 'parallel',
                args: ['test', '--parallel=2', '--timeout=30000', './cli/test/a.test.ts'],
            },
            {
                label: 'slow suites, one at a time',
                args: ['test', './core/test/slow.test.ts'],
            },
        ])
    })

    test('a timings file schedules the parallel phase slowest-first and refreshes the durations', () => {
        const [parallel] = testPhases({
            files: 'all',
            workers: 2,
            timings: '/t.json',
        })
        expect(parallel.args.slice(0, 5)).toEqual([
            'test',
            '--parallel=2',
            '--timeout=30000',
            '--timings=/t.json',
            '--update-timings',
        ])
    })
})

describe('testWorkers', () => {
    test('half the cores, capped by memory, at least 2', () => {
        expect(testWorkers({}, 16, 64 * GB)).toBe(8)
        expect(testWorkers({}, 16, 8 * GB)).toBe(4)
        expect(testWorkers({}, 2, 64 * GB)).toBe(2)
    })

    test('BISMUTH_TEST_WORKERS overrides it; a non-number is ignored', () => {
        expect(testWorkers({ BISMUTH_TEST_WORKERS: '3' }, 16, 64 * GB)).toBe(3)
        expect(testWorkers({ BISMUTH_TEST_WORKERS: 'x' }, 16, 64 * GB)).toBe(8)
    })
})

test('only a tree check in the main checkout or the landing worktree is a landing', () => {
    const main = mkdtempSync(join(tmpdir(), 'bismuth-landing-'))
    const git = (...args: string[]) => {
        const r = Bun.spawnSync(['git', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
            cwd: main,
            // a commit hook's own GIT_DIR would point these at this repo
            env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
        })
        if (r.exitCode !== 0) throw new Error(r.stderr.toString())
    }
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const worktree = (name: string) => {
        const dir = join(main, '.claude/worktrees', name)
        git('worktree', 'add', '-q', '--detach', dir)
        return dir
    }
    const landing = worktree('landing')
    for (const dir of [main, landing]) {
        expect(isLanding('gate:tree', dir)).toBe(true)
        expect(isLanding('gate:tree --full', dir)).toBe(true)
        expect(isLanding('gate', dir)).toBe(false)
    }
    expect(isLanding('gate:tree', worktree('ticket'))).toBe(false)
    mkdirSync(join(main, 'scripts'))
    expect(isLanding('gate:tree', join(main, 'scripts'))).toBe(false)
})

test('a run takes 4 workers beside another that shares the lock, and all of them alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bismuth-fit-'))
    const lock = join(dir, 'test.lock')
    const held = process.env.BISMUTH_TEST_LOCK_HELD
    delete process.env.BISMUTH_TEST_LOCK_HELD
    const workers = async () => {
        let args: string[] = []
        await runPhases([{ label: 'parallel', args: ['-e', '0', '--parallel=7'] }], {
            label: 'probe',
            quiet: true,
            lock,
            env: { ...process.env, BISMUTH_TEST_WORKERS: undefined },
            machine: () => ({ cores: 15, busy: 0, freeMemory: 64 * GB, load: 13 }),
            person: () => false,
            onPhase: p => (args = p.args),
        })
        return args.at(-1)
    }
    const other = Bun.spawn(['sleep', '30'])
    try {
        expect(await workers()).toBe('--parallel=7')
        // Another run, next in line to share.
        const line = `gate pid=${other.pid} at=${Date.now() + 60_000} /x\n`
        for (const d of ['waiting', 'shared']) {
            mkdirSync(`${lock}.${d}`, { recursive: true })
            writeFileSync(join(`${lock}.${d}`, String(other.pid)), line)
        }
        expect(await workers()).toBe('--parallel=4')
    } finally {
        other.kill()
        if (held !== undefined) process.env.BISMUTH_TEST_LOCK_HELD = held
    }
}, 30_000)

describe('fitWorkers', () => {
    const idle = { cores: 15, busy: 0, freeMemory: 64 * GB, load: 0 }
    const fits = (busy: number) => Math.floor((15 * LOAD_TARGET - busy) / CORES_PER_WORKER)

    test('an idle machine keeps the planned count', () => {
        expect(fitWorkers(7, idle, [])).toBe(Math.min(7, fits(0)))
    })

    test('cores already busy take workers away', () => {
        expect(fitWorkers(7, { ...idle, busy: 9 }, [])).toBe(
            Math.min(7, Math.max(MIN_SHARE_WORKERS, fits(9))),
        )
    })

    test('a run that just joined counts before its workers start', () => {
        expect(fitWorkers(7, idle, [{ cores: 8, young: true }])).toBe(Math.min(7, Math.max(MIN_SHARE_WORKERS, fits(8))))
    })

    test('a full machine still gets the fewest a run shares with, or the planned count if lower', () => {
        expect(fitWorkers(7, { ...idle, busy: 40 }, [{ cores: 8, young: false }])).toBe(MIN_SHARE_WORKERS)
        expect(fitWorkers(2, { ...idle, busy: 40 }, [{ cores: 8, young: false }])).toBe(2)
    })
})

describe('runRecord', () => {
    const base = { label: 'gate', acquiredAt: 0, releasedAt: 0, heldMs: 0, waitedMs: 0 }

    test('one hold still records its split', () => {
        expect(runRecord([{ ...base, heldMs: 5 }])).toEqual({
            ...base,
            heldMs: 5,
            shared: undefined,
            cpuMs: undefined,
            sharedMs: 0,
            wholeMs: 5,
        })
    })

    test('a shared hold then a whole one make one record with the split', () => {
        const r = runRecord([
            { ...base, acquiredAt: 10, releasedAt: 70, heldMs: 60, waitedMs: 5, shared: 2, cpuMs: 480 },
            { ...base, acquiredAt: 80, releasedAt: 90, heldMs: 10, waitedMs: 10 },
        ])
        expect(r).toEqual({
            ...base,
            acquiredAt: 10,
            releasedAt: 90,
            heldMs: 70,
            waitedMs: 5,
            shared: 2,
            cpuMs: 480,
            sharedMs: 60,
            wholeMs: 10,
        })
    })
})

describe('withWorkers', () => {
    const p = { label: 'parallel', args: ['test', '--parallel=7', 'cli/'] }

    test('lowers the count', () => {
        expect(withWorkers(p, 3).args).toEqual(['test', '--parallel=3', 'cli/'])
    })

    test('never raises it', () => {
        expect(withWorkers(p, 9).args).toEqual(p.args)
    })
})

test('every listed watcher file exists', () => {
    const root = join(import.meta.dir, '..')
    expect(WATCHER_TESTS.filter(f => !existsSync(join(root, f)))).toEqual([])
})

describe('isShortRun', () => {
    const phase = (files: string[], workers = 4) => ({
        label: 'parallel',
        args: ['test', `--parallel=${workers}`, ...files.map(f => `./${f}`)],
    })

    test('a run whose files the timings put at a few seconds is short', () => {
        expect(isShortRun([phase(['a.test.ts', 'b.test.ts'])], { 'a.test.ts': 2000, 'b.test.ts': 3000 })).toBe(true)
    })

    test('its slowest file bounds it from below, however many workers share the rest', () => {
        expect(isShortRun([phase(['a.test.ts'], 8)], { 'a.test.ts': SHORT_RUN_MS + 1 })).toBe(false)
    })

    test('a file without a recorded time, or a phase naming no files, makes it long', () => {
        expect(isShortRun([phase(['new.test.ts'])], {})).toBe(false)
        expect(isShortRun([{ label: 'all', args: ['test'] }], {})).toBe(false)
    })
})
