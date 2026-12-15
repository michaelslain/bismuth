// scripts/testLock.ts
//
// One test run at a time on this machine. Parallel suites from several checkouts keep macOS
// `fseventsd` busy and make the vault-watcher tests time out, so every gate and `test:fast` run
// takes this lock first and waits while another run holds it. The lock is a directory,
// `<main checkout>/.claude/coord/test.lock`, shared by every worktree of the repo; `mkdir` is the
// atomic test-and-set. Its `owner` file names the holder:
//
//   gate pid=4242 since 13:02:11 at=1793000531000 /Users/m/Documents/dev/bismuth/.claude/worktrees/x
//
// `at=` is the epoch milliseconds the lock was taken. A run waiting for the lock leaves a file
// `test.lock.waiting/<pid>` beside it (`<label> pid=<pid> at=<its place in line> <cwd>`), removed once
// it takes the lock or exits. Each release appends one JSON line to `test-lock-history.jsonl` in the
// same folder: label, cwd, when the lock was taken and released, and how long it was held and
// waited for. Together they let a tool (the main-merger skill's merge queue) estimate when the lock
// frees up.
//
// Runs take the lock in the order of their `at=`: the epoch milliseconds they asked, less
// SHORT_HEAD_START_MS for a run with only seconds of work (scripts/fastTests.ts decides which those
// are). So a short run goes ahead of every long one that asked up to that much earlier, and a long run
// that has waited longer than that is passed by nobody. Each run writes its waiter file first and
// tries the lock only when no live run is ahead of it. The lock directory stays the only arbiter, so a
// checkout whose copy of this file polls without queueing shares the lock safely. A run ahead that
// leaves a free lock alone for TURN_POLLS polls (a suspended process, a pid reused after a kill) is
// passed over, so it cannot block the line.
//
// A lock whose `pid=` process is gone is stale and is taken over. A hand-made lock (a session's
// `mkdir` with a free-text owner line and no pid) is waited on until it is removed, or until it is
// HAND_LOCK_STALE_MS old, since nothing else can tell that its session ended.
//
// A child of the holder inherits BISMUTH_TEST_LOCK_HELD and does not take the lock again. A session
// that made the lock by hand sets BISMUTH_TEST_LOCK_HELD=1 for the runs inside it.
import { spawnSync } from 'node:child_process'
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const HELD_ENV = 'BISMUTH_TEST_LOCK_HELD'
const POLL_MS = 500
/** Polls a free lock is left to each run ahead. At POLL_MS that is 6 s, three times the 2 s poll of
 *  a checkout that does not queue. */
const TURN_POLLS = 12
/** How much earlier a short run counts as having asked. Replaying the lock's history gives the same
 *  waits for any value from 10 minutes up; this bounds how long short runs can hold a long one back. */
const SHORT_HEAD_START_MS = 15 * 60_000
const REPORT_MS = 30_000
const HAND_LOCK_STALE_MS = 60 * 60_000
/** A takeover lasts milliseconds; a guard this old was left by a run killed in the middle of one. */
const GUARD_STALE_MS = 10_000
/** History lines kept: trimmed back to HISTORY_KEEP once it passes twice that. */
const HISTORY_KEEP = 500

/**
 * The absolute git common dir of the repo containing `cwd`: the main checkout's `.git`, which every
 * worktree of the repo shares. Falls back to `<cwd>/.git` when git cannot answer. The gate's lock,
 * pass cache and timings all live under it.
 */
export function gitCommonDir(cwd: string): string {
    const r = spawnSync('git', ['rev-parse', '--git-common-dir'], {
        cwd,
        encoding: 'utf8',
    })
    const common = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : '.git'
    return resolve(cwd, common)
}

/** The lock directory for the repo containing `cwd`: under the MAIN checkout, so all worktrees share it. */
export function lockPath(cwd = process.cwd()): string {
    return join(dirname(gitCommonDir(cwd)), '.claude', 'coord', 'test.lock')
}

/** The holder's pid from an owner line, or undefined for a hand-made lock. */
export function ownerPid(owner: string): number | undefined {
    const m = owner.match(/\bpid=(\d+)\b/)
    return m ? Number(m[1]) : undefined
}

/** When the holder took the lock (epoch ms), or undefined for an owner line without `at=`. */
export function ownerAt(owner: string): number | undefined {
    const m = owner.match(/\bat=(\d+)\b/)
    return m ? Number(m[1]) : undefined
}

/** The folder of waiter files beside a lock directory. */
export function waitingPath(lock: string): string {
    return `${lock}.waiting`
}

/** The release history beside a lock directory. */
export function historyPath(lock: string): string {
    return join(dirname(lock), 'test-lock-history.jsonl')
}

export type LockRelease = {
    label: string
    cwd: string
    acquiredAt: number
    releasedAt: number
    heldMs: number
    waitedMs: number
}

/** `text` with only its last `keep` lines once it holds more than twice that many. Pure. */
export function trimHistory(text: string, keep = HISTORY_KEEP): string {
    const lines = text.split('\n').filter(Boolean)
    if (lines.length <= keep * 2) return text
    return lines.slice(-keep).join('\n') + '\n'
}

function appendHistory(lock: string, hold: Omit<LockRelease, 'cwd'>): void {
    const file = historyPath(lock)
    try {
        const { label, ...times } = hold
        const rec: LockRelease = { label, cwd: process.cwd(), ...times }
        appendFileSync(file, JSON.stringify(rec) + '\n')
        const text = readFileSync(file, 'utf8')
        const trimmed = trimHistory(text)
        if (trimmed !== text) writeFileSync(file, trimmed)
    } catch {
        // History feeds estimates only; a failed write never fails the run.
    }
}

type Waiter = { pid: number; at: number; line: string }

/** The live runs waiting for a lock, first in line first. */
function waitingRuns(lock: string): Waiter[] {
    const dir = waitingPath(lock)
    let names: string[] = []
    try {
        names = readdirSync(dir)
    } catch {
        return []
    }
    const live: Waiter[] = []
    for (const name of names) {
        const pid = Number(name)
        if (!Number.isInteger(pid)) continue
        if (!alive(pid)) {
            // A killed run leaves its file; a later process reusing its pid would look like a run.
            rmSync(join(dir, name), { force: true })
            continue
        }
        try {
            const line = readFileSync(join(dir, name), 'utf8').trim()
            live.push({ pid, line, at: ownerAt(line) ?? 0 })
        } catch {
            // Removed between the listing and the read: it took the lock.
        }
    }
    return live.sort((a, b) => a.at - b.at || a.pid - b.pid)
}

/** The live runs waiting for a lock: their owner-style lines, first in line first. */
export function waiters(lock: string): string[] {
    return waitingRuns(lock).map(w => w.line)
}

export function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
}

function readOwner(dir: string): string {
    try {
        return readFileSync(join(dir, 'owner'), 'utf8').trim()
    } catch {
        return ''
    }
}

const sleep = (ms: number) => Bun.sleepSync(ms)

function lockAge(dir: string): number {
    try {
        return Date.now() - statSync(dir).mtimeMs
    } catch {
        return 0
    }
}

/** Is a lock with this owner line abandoned: its process gone, or a hand-made one too old? */
function isStale(dir: string, owner: string): boolean {
    const pid = ownerPid(owner)
    return pid === undefined
        ? lockAge(dir) > HAND_LOCK_STALE_MS
        : !alive(pid)
}

function makeDir(dir: string): boolean {
    try {
        mkdirSync(dir)
        return true
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        return false
    }
}

/** Remove a folder another run may be removing too. On macOS the slower of the two gets EPERM, which
 *  `force` does not cover; whatever is left is met again on the next poll. */
export function removeShared(dir: string): void {
    try {
        rmSync(dir, { recursive: true, force: true })
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? ''
        if (!['EPERM', 'ENOENT', 'ENOTEMPTY'].includes(code)) throw e
    }
}

/** Try to take a lock that looks free or stale. */
function tryTake(dir: string): boolean {
    if (!existsSync(dir)) return makeDir(dir)
    // One takeover at a time, judged again inside the guard: otherwise a second run that saw the
    // same stale lock deletes the one the first has just taken.
    const guard = `${dir}.takeover`
    if (!makeDir(guard)) {
        if (lockAge(guard) > GUARD_STALE_MS)
            removeShared(guard)
        return false
    }
    try {
        const owner = readOwner(dir)
        if (!isStale(dir, owner)) return false
        process.stdout.write(
            `\x1b[2m[test lock] taking over a stale lock (${owner || 'no owner file'})\x1b[0m\n`,
        )
        removeShared(dir)
        return makeDir(dir)
    } finally {
        removeShared(guard)
    }
}

export type LineOptions = {
    pollMs?: number
    turnPolls?: number
    /** The run has only seconds of work: it goes ahead of long ones. */
    short?: boolean
}

type Place = {
    /** One look at the lock: the release function once this run has taken it. */
    poll: () => (() => void) | undefined
    /** Leave the line without the lock. */
    leave: () => void
}

/** Join the line for the lock `dir`. */
function joinLine(
    label: string,
    dir: string,
    { turnPolls = TURN_POLLS, short = false }: LineOptions,
): Place {
    const started = Date.now()
    const place = started - (short ? SHORT_HEAD_START_MS : 0)
    const waitFile = join(waitingPath(dir), String(process.pid))
    const unwait = () => rmSync(waitFile, { force: true })
    const queue = () => {
        mkdirSync(waitingPath(dir), { recursive: true })
        writeFileSync(
            waitFile,
            `${label} pid=${process.pid} at=${place} ${process.cwd()}\n`,
        )
    }
    const leave = () => {
        unwait()
        process.off('exit', unwait)
    }
    process.on('exit', unwait)
    // Always written, over any file a dead run with this pid left.
    queue()
    let freePolls = 0
    let lastReport = 0
    const poll = () => {
        // Written again when a run that passed this one over, or a cleanup by hand, removed it.
        if (!existsSync(waitFile)) queue()
        const ahead = waitingRuns(dir).filter(
            w =>
                w.at < place || (w.at === place && w.pid < process.pid),
        )
        const owner = readOwner(dir)
        // Counted in polls, not time: every waiter stops polling while the machine sleeps.
        freePolls = !existsSync(dir) || isStale(dir, owner) ? freePolls + 1 : 0
        if (freePolls > ahead.length * turnPolls && tryTake(dir)) {
            // First, so a run killed from here on leaves a lock that names a dead pid.
            const acquiredAt = Date.now()
            const time = new Date(acquiredAt).toTimeString().slice(0, 8)
            writeFileSync(
                join(dir, 'owner'),
                `${label} pid=${process.pid} since ${time} at=${acquiredAt} ${process.cwd()}\n`,
            )
            for (const w of ahead)
                rmSync(join(waitingPath(dir), String(w.pid)), { force: true })
            leave()
            return holdLock(label, dir, started, acquiredAt)
        }
        if (Date.now() - lastReport >= REPORT_MS) {
            const waited = Math.round((Date.now() - started) / 1000)
            const holderLine = readOwner(dir)
            const holder = !holderLine && lockAge(dir) < REPORT_MS
                ? 'the next run in line to take it'
                : (holderLine || '(no owner file)') +
                  (ownerPid(holderLine) === undefined
                      ? ` (a hand-made lock: if this session made it, rerun with ${HELD_ENV}=1)`
                      : '')
            const line = ahead.length ? `, ${ahead.length} ahead in line` : ''
            process.stdout.write(
                `\x1b[2m[test lock] waiting ${waited}s for: ${holder}${line}\x1b[0m\n`,
            )
            lastReport = Date.now()
        }
        return undefined
    }
    return { poll, leave }
}

/** Mark the lock this process has just taken as held. Returns its release function. */
function holdLock(
    label: string,
    dir: string,
    started: number,
    acquiredAt: number,
): () => void {
    process.env[HELD_ENV] = dir
    let released = false
    const release = () => {
        if (released) return
        released = true
        delete process.env[HELD_ENV]
        if (ownerPid(readOwner(dir)) !== process.pid) return
        rmSync(dir, { recursive: true, force: true })
        const releasedAt = Date.now()
        appendHistory(dir, {
            label,
            acquiredAt,
            releasedAt,
            heldMs: releasedAt - acquiredAt,
            waitedMs: acquiredAt - started,
        })
    }
    process.on('exit', release)
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
        process.once(sig, () => {
            release()
            process.exit(130)
        })
    return release
}

/**
 * Take the lock, waiting while another live run holds it or is ahead in the line. Returns a release
 * function. Re-entrant: inside a holder (BISMUTH_TEST_LOCK_HELD set) it returns a no-op. Sets
 * BISMUTH_TEST_LOCK_HELD in this process so spawned children inherit it. Blocks the event loop.
 */
export function acquireTestLock(
    label: string,
    dir = lockPath(),
    opts: LineOptions = {},
): () => void {
    if (process.env[HELD_ENV]) return () => {}
    const line = joinLine(label, dir, opts)
    for (;;) {
        const release = line.poll()
        if (release) return release
        sleep(opts.pollMs ?? POLL_MS)
    }
}

/**
 * `acquireTestLock` that keeps the event loop running while it waits. Once `abort` resolves, the run
 * leaves the line and the result is undefined.
 */
export async function waitForTestLock(
    label: string,
    dir = lockPath(),
    { abort, ...opts }: LineOptions & { abort?: Promise<unknown> } = {},
): Promise<(() => void) | undefined> {
    if (process.env[HELD_ENV]) return () => {}
    let aborted = false
    void abort?.then(() => (aborted = true))
    const line = joinLine(label, dir, opts)
    for (;;) {
        const release = line.poll()
        if (release) return release
        await Bun.sleep(opts.pollMs ?? POLL_MS)
        if (aborted) {
            line.leave()
            return undefined
        }
    }
}
