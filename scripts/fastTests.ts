// scripts/fastTests.ts
//
// How the test suite runs: in phases, under the machine-wide test lock (scripts/testLock.ts).
//
//   1. parallel: every selected file except the two kinds below, across `testWorkers()` processes,
//      slowest file first (Bun's `--timings`, fed from the durations of earlier runs);
//   2. watchers, one at a time: the files in WATCHER_TESTS. macOS FSEvents drops events when other
//      processes churn files (measured: 36 of 40 writes missed with four busy neighbours), and the
//      parallel workers are that churn, so a watcher test beside them times out waiting for an event
//      that was never delivered;
//   3. slow suites, one at a time, only when the slow suites run (BISMUTH_FAST_TESTS unset): the
//      files that import core/test/slowGate.ts spawn real agent binaries, PTYs and websockets.
//
// The parallel phase shares the lock with other runs' parallel phases while the machine has room;
// phases two and three take it whole (`sharesLock`), keeping the run's place in line.
//
// A run the earlier durations put at a few seconds of work goes ahead of long ones in the line for the
// lock (`isShortRun`).
//
// A run in which no test has finished for HANG_MS of awake time is stopped and fails (scripts/testHang.ts),
// so it cannot keep the other checkouts waiting. One that is only slow ends by itself.
//
// Processes the tests left running are stopped at the end of a run, however it ends (scripts/testLeftovers.ts).
//
// Used by `bun run test:fast`, scripts/gate.ts and scripts/treeGate.ts.
//
//   bun run scripts/fastTests.ts            # the whole fast suite
//   bun run scripts/fastTests.ts core/ cli/ # only these workspace directories
import { cpus, tmpdir, totalmem } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
    awakeDeadline,
    beats,
    HANG_MS,
    hangLimit,
    INTERRUPTS,
    killTreeNow,
    SLOW_HANG_MS,
    stopHungRun,
} from './testHang'
import { giveWay } from './person'
import { clearRun, guardRun } from './testLeftovers'
import {
    appendHistory,
    CORES_PER_WORKER,
    DEFAULT_NEED,
    gitCommonDir,
    LOAD_TARGET,
    type LockRelease,
    lockPath,
    hasCompany,
    MIN_SHARE_WORKERS,
    type Machine,
    machineNow,
    type Release,
    coresInUse,
    reservations,
    type Reservation,
    reserveCores,
    waitForTestLock,
} from './testLock'

/** Test files that wait on real fs.watch events; they run serially in phase two. */
export const WATCHER_TESTS = [
    'core/test/serverWatch.test.ts',
    'core/test/sseRefresh.test.ts',
    'core/test/liveWatchReal.test.ts',
    'core/test/openFolderMemory.test.ts',
    'core/test/memoryFolderReplaced.test.ts',
    'core/test/bases/baseJsonlSurfaces.test.ts',
    'core/test/themesRoute.test.ts',
    'core/test/bootBaseSeed.test.ts',
    'core/test/routes/mods.test.ts',
    'daemon/test/fileWatch.test.ts',
]

/** Memory one parallel worker can use: a worker runs a test file and the processes it spawns. */
const WORKER_MEMORY = 2 * 1024 ** 3

/**
 * Parallel workers for this machine: half the cores (each worker's test file spawns its own
 * processes), capped by memory, at least 2. BISMUTH_TEST_WORKERS overrides it. One run at a time
 * holds the machine (the test lock), so the run can use it.
 */
export function testWorkers(
    env: Record<string, string | undefined> = process.env,
    cores = cpus().length,
    memory = totalmem(),
): number {
    const forced = Number(env.BISMUTH_TEST_WORKERS)
    if (Number.isInteger(forced) && forced > 0) return forced
    return Math.max(
        2,
        Math.min(Math.floor(cores / 2), Math.floor(memory / WORKER_MEMORY)),
    )
}

/** Per-file durations from earlier runs, for `--timings`; shared by every worktree. */
export function timingsFile(cwd = process.cwd()): string {
    return join(gitCommonDir(cwd), 'bismuth-gate', 'timings.json')
}

export function ensureTimings(file: string): void {
    if (existsSync(file)) return
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, files: {} }) + '\n')
}

/** Each file's last duration in milliseconds, from a `--timings` file. */
export function readTimings(file: string): Record<string, number> {
    try {
        return JSON.parse(readFileSync(file, 'utf8')).files ?? {}
    } catch {
        return {}
    }
}

/** A run of at most this much work is short. The commit gates in the lock's history hold it for
 *  under 12 s or over 27 s, with next to nothing between. */
export const SHORT_RUN_MS = 15_000

/** Will these phases take only seconds? A file without a recorded duration (a new one, or one that
 *  runs one at a time) makes the run a long one, as does a phase that names no files. Pure. */
export function isShortRun(
    phases: Phase[],
    durations: Record<string, number>,
): boolean {
    let total = 0
    for (const p of phases) {
        const files = p.args.filter(a => a.startsWith('./'))
        if (!files.length) return false
        const times = files.map(f => durations[f.slice(2)] ?? Infinity)
        const sum = times.reduce((a, b) => a + b, 0)
        const workers = Number(
            p.args.find(a => a.startsWith('--parallel='))?.split('=')[1] ?? 1,
        )
        total += Math.max(sum / workers, ...times)
    }
    return total <= SHORT_RUN_MS
}

export type Phase = { label: string; args: string[] }

/** May this phase share the test lock with other runs? Only the parallel one: the watcher and slow
 *  phases exist because their files fail beside other suites. Pure. */
export function sharesLock(p: Phase): boolean {
    return p.label === PARALLEL
}

const PARALLEL = 'parallel'
const SLOW = 'slow suites, one at a time'

/** A test's time limit in the parallel phase, where other runs, builds and browsers use the same
 *  cores: the limit core/test/spawnBudget.ts gives tests that start a process. Bun's 5 s fails healthy
 *  tests on a full machine; a test that really hangs still fails. */
const PARALLEL_TIMEOUT_MS = 30_000

/** The worktree a merge is checked in before main moves to it, under the main checkout. */
const LANDING_WORKTREE = join('.claude', 'worktrees', 'landing')

/** Is this run, in the folder `cwd`, checking what lands on main? A push runs in the main checkout and a
 *  merge check there or in LANDING_WORKTREE; tickets work in other worktrees. */
export function isLanding(label: string, cwd = process.cwd()): boolean {
    if (!label.startsWith('gate:tree')) return false
    const real = (dir: string) => {
        try {
            return realpathSync(dir)
        } catch {
            return dir // no landing worktree was made here
        }
    }
    const main = real(dirname(gitCommonDir(cwd)))
    return [main, real(join(main, LANDING_WORKTREE))].includes(real(cwd))
}

/**
 * Workers for a parallel phase that starts now: what fits in the cores the machine has free up to
 * LOAD_TARGET, after the cores in use (`coresInUse`: the busy cores, and what the
 * other runs sharing the lock reserved). Never more than `max`, never fewer than MIN_SHARE_WORKERS,
 * the fewest a sharing run joins with. Pure.
 */
export function fitWorkers(
    max: number,
    machine: Machine,
    others: Reservation[],
): number {
    const busy = coresInUse(machine, others)
    const free = machine.cores * LOAD_TARGET - busy
    const fit = Math.floor(free / CORES_PER_WORKER)
    return Math.min(max, Math.max(MIN_SHARE_WORKERS, fit))
}

/** One history record for a run that held the lock in parts: shared for the parallel phase, whole
 *  for the others. Pure. */
export function runRecord(
    holds: Omit<LockRelease, 'cwd'>[],
): Omit<LockRelease, 'cwd'> {
    const sum = (xs: Omit<LockRelease, 'cwd'>[], k: 'heldMs' | 'waitedMs') =>
        xs.reduce((a, h) => a + h[k], 0)
    const shared = holds.filter(h => h.shared)
    const whole = holds.filter(h => !h.shared)
    const cpu = shared.reduce((a, h) => a + (h.cpuMs ?? 0), 0)
    return {
        label: holds[0].label,
        acquiredAt: holds[0].acquiredAt,
        releasedAt: holds.at(-1)!.releasedAt,
        heldMs: sum(holds, 'heldMs'),
        // The wait before the first hold: with acquiredAt it gives when the run asked.
        waitedMs: holds[0].waitedMs,
        shared: shared.length ? Math.max(...shared.map(h => h.shared!)) : undefined,
        cpuMs: cpu || undefined,
        sharedMs: sum(shared, 'heldMs'),
        wholeMs: sum(whole, 'heldMs'),
    }
}

/** The phase with its `--parallel=` count lowered to `workers` (never raised). Pure. */
export function withWorkers(p: Phase, workers: number): Phase {
    return {
        ...p,
        args: p.args.map(a => {
            const n = a.startsWith('--parallel=') ? Number(a.slice(11)) : NaN
            return n > workers ? `--parallel=${workers}` : a
        }),
    }
}

export type PhasePlan = {
    /** Test files to run; `'all'` runs the whole suite (positional dirs narrow it). */
    files: string[] | 'all'
    /** Workspace dirs (`core/`) narrowing an `'all'` run. */
    dirs?: string[]
    /** Files that import core/test/slowGate.ts; they run in phase three when `slow` is set. */
    slowFiles?: string[]
    /** Run the slow suites (BISMUTH_FAST_TESTS unset) as phase three. */
    slow?: boolean
    workers?: number
    timings?: string
}

/** `./`-prefixed, so Bun runs exactly that file instead of matching it as a substring. */
const exact = (f: string) => (f.startsWith('./') ? f : `./${f}`)

/** The `bun test` argument lists for each phase. Pure. */
export function testPhases(plan: PhasePlan): Phase[] {
    const workers = plan.workers ?? testWorkers()
    const timing = plan.timings
        ? [`--timings=${plan.timings}`, '--update-timings']
        : []
    const slowFiles = plan.slow ? (plan.slowFiles ?? []) : []
    const serial = new Set([...WATCHER_TESTS, ...slowFiles])
    const inScope = (f: string) =>
        plan.files === 'all'
            ? !plan.dirs?.length || plan.dirs.some(d => f.startsWith(d))
            : plan.files.includes(f)
    const phases: Phase[] = []
    const parallelArgs = [
        'test',
        `--parallel=${workers}`,
        `--timeout=${PARALLEL_TIMEOUT_MS}`,
        ...timing,
    ]
    if (plan.files === 'all')
        phases.push({
            label: PARALLEL,
            args: [
                ...parallelArgs,
                ...[...serial].map(f => `--path-ignore-patterns=${f}`),
                ...(plan.dirs ?? []),
            ],
        })
    else {
        const rest = plan.files.filter(f => !serial.has(f))
        if (rest.length)
            phases.push({
                label: PARALLEL,
                args: [...parallelArgs, ...rest.map(exact)],
            })
    }
    const watchers = WATCHER_TESTS.filter(inScope)
    if (watchers.length)
        phases.push({
            label: 'watchers, one at a time',
            args: ['test', ...watchers.map(exact)],
        })
    const slow = slowFiles.filter(f => inScope(f) && !WATCHER_TESTS.includes(f))
    if (slow.length)
        phases.push({
            label: SLOW,
            args: ['test', ...slow.map(exact)],
        })
    return phases
}

/** Read a stream as it arrives, so a hung run's output so far can be saved. */
function collect(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder()
    const reader = stream.getReader()
    let text = ''
    const done = (async () => {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) return
            text += decoder.decode(value, { stream: true })
        }
    })()
    /** Wait for the end of the stream, at most `ms`, then stop reading it. */
    const finish = async (ms: number) => {
        const timer = setTimeout(() => void reader.cancel(), ms)
        await done
        clearTimeout(timer)
    }
    return { finish, text: () => text }
}

/** Where hung runs' processes, stacks and output are saved; shared by every worktree. */
const hangDir = () => join(gitCommonDir(process.cwd()), 'bismuth-gate', 'hangs')

/** How long after a phase exits its output pipe is read on. */
const PIPE_GRACE_MS = 5000

export type PhaseResult = { ok: boolean; output: string; seconds: number }

/**
 * Run phases in order under the test lock, stopping at the first failure. `quiet` captures each
 * phase's output (printed by the caller on failure); otherwise it streams. Async, so work started
 * beside it (the typecheck) keeps its event loop. A
 * phase in which no test finishes for `hangMs` is stopped and fails, with no retry.
 */
export async function runPhases(
    phases: Phase[],
    opts: {
        label: string
        slow?: boolean
        quiet?: boolean
        env?: Record<string, string | undefined>
        onPhase?: (p: Phase, r: PhaseResult) => void
        /** Called once the run holds the test lock. */
        onLock?: () => void
        /** Awake time a phase may go without a finished test; hangLimit() of the phase unless a test shortens it. */
        hangMs?: number
        /** Resolves when the run is already lost, as by a failed typecheck: a run still waiting for the
         *  lock leaves the line, a running phase is stopped and no other starts, so the lock goes to
         *  the next run. */
        abort?: Promise<unknown>
        /** The lock to take; the repo's own unless a test passes another. */
        lock?: string
        /** The machine a parallel phase is sized to; machineNow() unless a test passes another. */
        machine?: () => Machine
        /** Is a person using the machine? personHere() unless a test passes another. */
        person?: () => boolean
        /** Where a hung run's log goes; hangDir() unless a test passes another. */
        hangLogs?: string
    },
): Promise<boolean> {
    if (!phases.length) return true
    const lock = opts.lock ?? lockPath()
    const askedAt = Date.now()
    const short = isShortRun(phases, readTimings(timingsFile()))
    const landing = isLanding(opts.label)
    let release: Release | undefined
    let sharing = false
    let cpuMs = 0
    const holds: NonNullable<ReturnType<Release>>[] = []
    /** Let go of the hold, keeping its record for the run's one history line. */
    const letGo = () => {
        const hold = release?.({ cpuMs: sharing ? cpuMs : undefined, defer: true })
        if (hold) holds.push(hold)
        release = undefined
        cpuMs = 0
    }
    /** Hold the lock the way phase `p` needs it, letting go of a hold of the other kind first. */
    const holdFor = async (p: Phase) => {
        const shared = sharesLock(p)
        if (release && shared === sharing) return true
        letGo()
        release = await waitForTestLock(opts.label, lock, {
            short,
            landing,
            abort: opts.abort,
            askedAt,
            shared: shared ? DEFAULT_NEED : undefined,
            person: opts.person,
        })
        sharing = shared
        return !!release
    }
    /** A parallel phase sized to the cores free when it starts, unless BISMUTH_TEST_WORKERS fixes it. */
    const fitPhase = (p: Phase) => {
        const env = opts.env ?? process.env
        if (!sharesLock(p) || env.BISMUTH_TEST_WORKERS) return p
        const max = Number(p.args.find(a => a.startsWith('--parallel='))?.slice(11))
        if (!max) return p
        const others = reservations(lock, process.pid)
        // Beside another run, or with one about to join, this run keeps to its share of the machine.
        const most = hasCompany(lock, undefined, opts.person) ? Math.min(max, MIN_SHARE_WORKERS) : max
        const workers = fitWorkers(most, (opts.machine ?? machineNow)(), others)
        reserveCores(lock, workers * CORES_PER_WORKER)
        if (workers < max && !opts.quiet)
            console.log(`${p.label}: ${workers} workers, not ${max}: the machine is shared`)
        return withWorkers(p, workers)
    }
    if (!(await holdFor(phases[0]))) return false
    opts.onLock?.()
    // One temp folder for the whole run, handed to every phase as TMPDIR and removed at the end. The
    // preload removes what each test file makes, but a worker killed as hung, or a write after its
    // sweep, would leave its folder behind; this catches those (core/test/testTmpdir.test.ts).
    const runTmp = mkdtempSync(join(tmpdir(), 'bp-'))
    const beat = join(runTmp, '.tests-finished')
    const letGuardGo = guardRun(runTmp)
    const clear = () => {
        const left = clearRun(runTmp)
        letGuardGo()
        if (left.length)
            console.error(
                `[test run] stopped ${left.length} process${left.length === 1 ? '' : 'es'} the tests left running:\n` +
                    left.map(p => `  ${p.pid} ${p.command.slice(0, 200)}`).join('\n'),
            )
    }
    // A gate ended by a signal takes its running phase with it: nothing else would stop it.
    let running: number | undefined
    const killRunning = () => {
        if (running !== undefined) killTreeNow(running)
    }
    const interrupted = () => {
        killRunning()
        clear()
        letGo()
        if (holds.length) appendHistory(lock, runRecord(holds))
        holds.length = 0
        process.exit(130)
    }
    // Before the lock's own handlers, so the next run starts only once these tests are gone.
    for (const sig of INTERRUPTS) process.prependListener(sig, interrupted)
    try {
        for (const phase of phases) {
            if (!(await holdFor(phase))) return false
            const p = fitPhase(phase)
            const started = Date.now()
            // `opts.env` replaces the environment rather than adding to it: a sanitized env is
            // defined by the keys it lacks.
            const env: Record<string, string | undefined> = {
                ...(opts.env ?? process.env),
            }
            if (process.env.BISMUTH_TEST_LOCK_HELD)
                env.BISMUTH_TEST_LOCK_HELD = process.env.BISMUTH_TEST_LOCK_HELD
            if (opts.slow) delete env.BISMUTH_FAST_TESTS
            else env.BISMUTH_FAST_TESTS = '1'
            env.TMPDIR = runTmp
            env.BISMUTH_RUN_TMPDIR = runTmp
            env.BISMUTH_TEST_BEAT = beat
            const proc = Bun.spawn(['bun', ...p.args], {
                stdin: 'ignore',
                stdout: opts.quiet ? 'pipe' : 'inherit',
                stderr: opts.quiet ? 'pipe' : 'inherit',
                env: env as Record<string, string>,
            })
            running = proc.pid
            const streams = opts.quiet
                ? [collect(proc.stdout!), collect(proc.stderr!)]
                : []
            const output = () => streams.map(c => c.text()).join('')
            const hangMs = opts.hangMs ?? hangLimit(process.env, phase.label === SLOW ? SLOW_HANG_MS : HANG_MS)
            const deadline = awakeDeadline(hangMs, undefined, () => beats(beat))
            const ended = await Promise.race([
                proc.exited,
                deadline.expired,
                ...(opts.abort ? [opts.abort.then(() => 'aborted' as const)] : []),
            ]).finally(deadline.stop)
            if (ended === 'aborted') {
                killTreeNow(proc.pid)
                await proc.exited
                running = undefined
                return false
            }
            let hung = ''
            if (ended === 'expired') {
                const time = new Date().toISOString().replace(/[:.]/g, '-')
                const log = join(
                    opts.hangLogs ?? hangDir(),
                    `${time}-${process.pid}.log`,
                )
                const killed = await stopHungRun(
                    proc.pid,
                    log,
                    output,
                    () => proc.exitCode !== null || proc.signalCode !== null,
                )
                // Undefined: the phase ended by itself after all, and its own result counts.
                if (killed)
                    hung =
                        `\n[test run hung] no test finished for ${Math.round(hangMs / 60_000)} minutes, so it was stopped ` +
                        `and the next run can go (killed pids: ${killed.join(' ')}).\n` +
                        `${existsSync(log) ? `What it was doing: ${log}` : `No log could be saved in ${dirname(log)}`}\n`
                if (!opts.quiet) process.stdout.write(hung)
            }
            const code = await proc.exited
            running = undefined
            cpuMs += Number(proc.resourceUsage()?.cpuTime.total ?? 0n) / 1000
            // The rest of the output, without waiting on a leaked process that holds the pipe.
            await Promise.all(streams.map(c => c.finish(PIPE_GRACE_MS)))
            const result = {
                ok: !hung && code === 0,
                output: output() + hung,
                seconds: (Date.now() - started) / 1000,
            }
            opts.onPhase?.(p, result)
            if (!result.ok) return false
        }
        return true
    } finally {
        for (const sig of INTERRUPTS) process.off(sig, interrupted)
        clear()
        letGo()
        if (holds.length) appendHistory(lock, runRecord(holds))
    }
}

if (import.meta.main) {
    const timings = timingsFile()
    giveWay()
    ensureTimings(timings)
    const dirs = process.argv.slice(2)
    const phases = testPhases({ files: 'all', dirs, timings })
    const ok = await runPhases(phases, {
        label: 'test:fast',
        onPhase: (p, r) =>
            process.stdout.write(
                `[test:fast] ${p.label}: ${r.ok ? 'ok' : 'FAILED'} (${r.seconds.toFixed(1)}s)\n`,
            ),
    })
    if (!ok) process.exit(1)
}
