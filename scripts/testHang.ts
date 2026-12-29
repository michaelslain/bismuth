// scripts/testHang.ts
//
// What ends a stuck test run. A run holds the machine-wide test lock (scripts/testLock.ts), so one
// that never ends keeps every other checkout waiting. A run is stuck when no test has finished for
// HANG_MS of awake time, however long it has been going: a slow run on a busy machine ends by itself.
// Every test that finishes adds a byte to the run's beat file (core/test/setup.ts), which
// scripts/fastTests.ts reads. Then `stopHungRun` saves what the run was doing and kills that run's own
// processes, by pid.
//
// Awake time, not clock time: a laptop that sleeps in the middle of a healthy run wakes up past any
// clock deadline. `awakeDeadline` adds up the gaps between ticks and leaves out the long
// ones, since no tick fires while the machine sleeps.
import {
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'

/** Awake time without a finished test after which a run is stuck. Longer than the 5 minutes that the slowest
 *  tests of the parallel phase may take, so a test's own time limit, which names it, comes first. */
export const HANG_MS = 10 * 60_000
/** The same for the slow suites, one of whose tests may take 15 minutes. */
export const SLOW_HANG_MS = 16 * 60_000
const TICK_MS = 5000

/** The limit for this machine: BISMUTH_TEST_HANG_MINUTES, for one where a single test needs longer. */
export function hangLimit(
    env: Record<string, string | undefined> = process.env,
    usual = HANG_MS,
): number {
    const minutes = Number(env.BISMUTH_TEST_HANG_MINUTES)
    return minutes > 0 ? minutes * 60_000 : usual
}

/** Hang logs kept in a folder; their names sort by time. */
const LOGS_KEPT = 20
const FREEZE_ROUNDS = 10
export const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const SAMPLE_SECONDS = 3
const SAMPLE_TIMEOUT_MS = 30_000

/** The awake part of the gap between two ticks. A gap longer than two ticks is sleep and counts as
 *  nothing: a closed laptop wakes for moments all night, and each wake ends such a gap. Pure. */
export function awakePart(gapMs: number, tickMs = TICK_MS): number {
    return gapMs > 0 && gapMs <= tickMs * 2 ? gapMs : 0
}

/** Bytes in a run's beat file: one for each test that finished. */
export function beats(file: string): number {
    return statSync(file, { throwIfNoEntry: false })?.size ?? 0
}

/** `expired` resolves after `ms` of awake time in which `progress` gave the same number, unless `stop()` comes
 *  first. */
export function awakeDeadline(
    ms: number,
    tickMs = Math.min(TICK_MS, ms),
    progress: () => number = () => 0,
): { expired: Promise<'expired'>; stop: () => void } {
    let awake = 0
    let last = Date.now()
    let seen = progress()
    let timer: ReturnType<typeof setInterval> | undefined
    const expired = new Promise<'expired'>(expire => {
        timer = setInterval(() => {
            const now = Date.now()
            awake += awakePart(now - last, tickMs)
            last = now
            const done = progress()
            if (done !== seen) awake = 0
            seen = done
            if (awake < ms) return
            clearInterval(timer)
            expire('expired')
        }, tickMs)
    })
    return { expired, stop: () => clearInterval(timer) }
}

export type Proc = { pid: number; ppid: number; cpu: number; command: string }

/** Rows of `ps -axo pid=,ppid=,pcpu=,command=`. Pure. */
export function parsePs(text: string): Proc[] {
    const rows: Proc[] = []
    for (const line of text.split('\n')) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/)
        if (m)
            rows.push({
                pid: Number(m[1]),
                ppid: Number(m[2]),
                cpu: Number(m[3]),
                command: m[4],
            })
    }
    return rows
}

/** `root` and every process under it, parents before children. Pure. */
export function processTree(rows: Proc[], root: number): Proc[] {
    const tree = rows.filter(r => r.pid === root)
    for (let i = 0; i < tree.length; i++)
        tree.push(
            ...rows.filter(r => r.ppid === tree[i].pid && !tree.includes(r)),
        )
    return tree
}

async function tool(cmd: string[]): Promise<string> {
    try {
        const p = Bun.spawn(cmd, {
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'ignore',
            // A comma-decimal locale would print `99,8`.
            env: { ...process.env, LC_ALL: 'C' },
            timeout: SAMPLE_TIMEOUT_MS,
            killSignal: 'SIGKILL',
        })
        return await new Response(p.stdout).text()
    } catch {
        return ''
    }
}

const listProcesses = async () =>
    parsePs(await tool(['ps', '-axo', 'pid=,ppid=,pcpu=,command=']))

/** Kill `root` and everything under it without waiting, for a process that is itself exiting. */
export function killTreeNow(root: number): void {
    const r = spawnSync('ps', ['-axo', 'pid=,ppid=,pcpu=,command='], {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
        maxBuffer: 64 * 1024 ** 2,
        timeout: 10_000,
        killSignal: 'SIGKILL',
    })
    for (const pid of pidsToKill(root, [], parsePs(r.stdout ?? '')))
        signal(pid, 'SIGKILL')
}

/** Stack samples of one process (macOS `sample`), or a line saying there are none. */
async function sampleStacks(pid: number, scratch: string): Promise<string> {
    await tool(['sample', String(pid), String(SAMPLE_SECONDS), '-file', scratch])
    try {
        return readFileSync(scratch, 'utf8')
    } catch {
        return '(no stack sample: macOS `sample` gave none)'
    } finally {
        rmSync(scratch, { force: true })
    }
}

/**
 * The pids to kill: `root` (the caller's own live child), everything under it now, and everything
 * that was under it in `before` and is still the same process, with what is under that now: a child
 * whose parent exited has left the tree. Pure.
 */
export function pidsToKill(root: number, before: Proc[], now: Proc[]): number[] {
    const left = before.filter(b =>
        now.some(n => n.pid === b.pid && n.command === b.command),
    )
    const trees = [root, ...left.map(p => p.pid)].flatMap(pid =>
        processTree(now, pid).map(p => p.pid),
    )
    return [...new Set([root, ...trees])]
}

/** Send a signal; false when the process is already gone. */
function signal(pid: number, sig: 'SIGSTOP' | 'SIGKILL'): boolean {
    try {
        process.kill(pid, sig)
        return true
    } catch {
        return false
    }
}

/**
 * Kill a hung run's own processes, `root` and everything under it, and save to `log` what it was
 * doing: its processes, a stack sample of the busiest one, its output so far. The log is best
 * effort; the kill always happens. Returns the pids killed, or undefined when `exited` says the run
 * ended by itself while it was being sampled.
 */
export async function stopHungRun(
    root: number,
    log: string,
    output: () => string,
    exited: () => boolean,
): Promise<number[] | undefined> {
    const before = processTree(await listProcesses(), root)
    const busiest = [...before].sort((a, b) => b.cpu - a.cpu)[0]
    let stacks = ''
    try {
        mkdirSync(dirname(log), { recursive: true })
        if (busiest) stacks = await sampleStacks(busiest.pid, `${log}.sample`)
    } catch {
        // No folder to save in: the write below says so.
    }
    // Frozen before it is killed, until a listing shows nothing new: a running process could start a
    // child between the listing and its own end, and that child would leave the tree.
    const frozen = new Set<number>()
    const kill = () => [...frozen].filter(pid => signal(pid, 'SIGKILL'))
    // A Ctrl-C in here must not leave them suspended.
    const interrupted = () => {
        kill()
        process.exit(130)
    }
    for (const sig of INTERRUPTS) process.once(sig, interrupted)
    process.on('exit', kill)
    for (let round = 0; round < FREEZE_ROUNDS; round++) {
        const found = pidsToKill(root, before, await listProcesses())
        // Only before the first freeze: from then on, an exit is this function's doing.
        if (!frozen.size && exited()) break
        const fresh = found.filter(pid => !frozen.has(pid))
        if (!fresh.length) break
        for (const pid of fresh) {
            signal(pid, 'SIGSTOP')
            frozen.add(pid)
        }
    }
    const killed = kill()
    process.off('exit', kill)
    for (const sig of INTERRUPTS) process.off(sig, interrupted)
    if (!frozen.size) return undefined
    try {
        writeFileSync(
            log,
            [
                `test run hung: pid ${root}, stopped ${new Date().toISOString()}`,
                `killed: ${killed.join(' ')}`,
                '\n── processes (pid, parent, % cpu, command) ──',
                ...before.map(p => `${p.pid} ${p.ppid} ${p.cpu} ${p.command}`),
                `\n── stacks of the busiest, pid ${busiest?.pid ?? 'none'} ──`,
                stacks,
                '\n── output so far ──',
                output() || '(printed by the run itself)',
                '',
            ].join('\n'),
        )
        const dir = dirname(log)
        const logs = readdirSync(dir).filter(f => f.endsWith('.log'))
        for (const old of logs.sort().slice(0, -LOGS_KEPT))
            rmSync(join(dir, old), { force: true })
    } catch (e) {
        process.stdout.write(`[test run hung] no log saved: ${e}\n`)
    }
    return killed
}
