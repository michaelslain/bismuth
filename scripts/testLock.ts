// scripts/testLock.ts
//
// The machine's test runs take turns through this lock. Watcher tests time out when other suites churn
// files beside them (macOS `fseventsd` drops events), so a phase that runs them, or the slow suites,
// holds the lock alone. The parallel phase of a run can share it: several runs hold it at once while
// the machine has room for one more (`hasRoom`: free cores and memory against what a run of that
// kind has used, up to BISMUTH_TEST_SLOTS runs). While a person uses the machine or it runs on its
// battery (scripts/person.ts), only one of them may be a long run. The lock is a directory,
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
// A shared lock is the same directory, so a checkout whose copy of this file knows only whole locks
// waits on it as before. Its runs are listed in `test.lock/members/<pid>` (owner-style lines), and the
// `owner` file names one live member: a member that leaves while others stay hands it to one of them.
// A waiter that can share also leaves an empty `test.lock.shared/<pid>`. A run that can share joins
// a shared lock only when no run that needs it whole is ahead of it in line, so whole runs are never
// held back by a stream of shared ones.
//
// Runs take the lock in the order of their `at=`: the epoch milliseconds they asked, less
// SHORT_HEAD_START_MS for a run with only seconds of work (scripts/fastTests.ts decides which those
// are). So a short run goes ahead of every long one that asked up to that much earlier, and a long run
// that has waited longer than that is passed only by a landing (`isLanding` in scripts/fastTests.ts), whose head
// start is LANDING_HEAD_START_MS. Each run writes its waiter file first and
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
import { cpus, freemem, loadavg, platform } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { personHere } from './person.ts'

const HELD_ENV = 'BISMUTH_TEST_LOCK_HELD'
const POLL_MS = 500
/** Polls a free lock is left to each run ahead. At POLL_MS that is 6 s, three times the 2 s poll of
 *  a checkout that does not queue. */
const TURN_POLLS = 12
/** How much earlier a short run counts as having asked. Replaying the lock's history gives the same
 *  waits for any value from 10 minutes up; this bounds how long short runs can hold a long one back. */
const SHORT_HEAD_START_MS = 15 * 60_000
/** How much earlier a landing counts as having asked: every ticket waits for it, so it goes ahead of
 *  any run that has not waited an hour. */
const LANDING_HEAD_START_MS = 60 * 60_000
const REPORT_MS = 30_000
const HAND_LOCK_STALE_MS = 60 * 60_000
/** A takeover lasts milliseconds; a guard this old was left by a run killed in the middle of one. */
const GUARD_STALE_MS = 10_000
/*
 * Measured 2026-12-14 on this 15-core, 24 GB Mac: one parallel phase (cli/, scripts/, daemon/) run
 * alone at 4, 7, 10, 14 and 20 workers finished 1169, 1945, 2202, 2378 and 2370 tests a minute; two
 * runs side by side at 5 and 7 workers each (10 and 14 in all) finished 2452 and 2610. A worker keeps
 * about 1.1 cores busy (7 workers used 385 s of CPU in 47 s), so the gain stops where the workers fill
 * the cores, and no run failed at any count. A run alone at 7 workers took 47 s and at 4 took 79 s:
 * fewer than 4 workers now is slower than waiting 47 s for 7.
 */
/** What one run's parallel phase uses at the default worker count: the cores measured above, and the peak memory of a gate's process tree sampled the same day. */
export const DEFAULT_NEED: Need = { cores: 8, memory: 2.5 * 1024 ** 3 }
/** Cores one parallel worker keeps busy. */
export const CORES_PER_WORKER = 8 / 7
/** Busy cores the test runs fill the machine to, as a share of its cores: past them the throughput
 *  stops rising. */
export const LOAD_TARGET = 1
/** The workers of a run that shares the machine; with fewer it is quicker to wait. */
export const MIN_SHARE_WORKERS = 4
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
    /** Runs sharing the lock, this one included, when it took it; absent for a whole hold. */
    shared?: number
    /** CPU time the shared phases used, children included. */
    cpuMs?: number
    /** Of heldMs, the time held shared and the time held whole, for a run that held it both ways. */
    sharedMs?: number
    wholeMs?: number
}

/** What a run needs from the machine to share it: cores and bytes of memory. */
export type Need = { cores: number; memory: number }

/** `text` with only its last `keep` lines once it holds more than twice that many. Pure. */
export function trimHistory(text: string, keep = HISTORY_KEEP): string {
    const lines = text.split('\n').filter(Boolean)
    if (lines.length <= keep * 2) return text
    return lines.slice(-keep).join('\n') + '\n'
}

export function appendHistory(lock: string, hold: Omit<LockRelease, 'cwd'>): void {
    const file = historyPath(lock)
    try {
        const { label, ...times } = hold
        const rec: LockRelease = { label, cwd: process.cwd(), ...times }
        if (rec.shared === undefined) delete rec.shared
        if (rec.cpuMs === undefined) delete rec.cpuMs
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

/** Is a lock with this owner line abandoned: its process gone and no member of a shared lock left,
 *  or a hand-made one too old? */
function isStale(dir: string, owner: string): boolean {
    const pid = ownerPid(owner)
    if (pid === undefined) return lockAge(dir) > HAND_LOCK_STALE_MS
    return !alive(pid) && !members(dir).length
}

/** The folder of a shared lock's member files. */
export function membersPath(lock: string): string {
    return join(lock, 'members')
}

/** What the marker of a waiting run with only seconds of work holds; a long run's is empty. */
const SHORT = 'short'

/** The folder of markers for waiting runs that can share. */
export function sharedWaitingPath(lock: string): string {
    return `${lock}.shared`
}

/** The live members of a shared lock, by pid, with their owner-style lines; dead ones are removed. */
function members(lock: string): { pid: number; line: string }[] {
    const dir = membersPath(lock)
    let names: string[] = []
    try {
        names = readdirSync(dir)
    } catch {
        return []
    }
    const live: { pid: number; line: string }[] = []
    for (const name of names) {
        const pid = Number(name)
        if (!Number.isInteger(pid)) continue
        if (!alive(pid)) {
            rmSync(join(dir, name), { force: true })
            rmSync(join(reservedPath(lock), name), { force: true })
            rmSync(join(shortPath(lock), name), { force: true })
            continue
        }
        try {
            live.push({ pid, line: readFileSync(join(dir, name), 'utf8').trim() })
        } catch {
            // Left between the listing and the read.
        }
    }
    return live.sort((a, b) => a.pid - b.pid)
}

/** The folder of markers for members with only seconds of work. */
export function shortPath(lock: string): string {
    return join(lock, 'short')
}

/** Is a long run among the members of a shared lock, other than `except`? One from a checkout that
 *  leaves no marker counts as long. */
export function longMember(lock: string, except?: number): boolean {
    return members(lock).some(
        m => m.pid !== except && !existsSync(join(shortPath(lock), String(m.pid))),
    )
}

/** Does this run share the lock with another, or is one about to join it? A waiter behind a run that
 *  needs the lock whole cannot join, with a `cap` of 1 none can, and with a `person` at the machine a
 *  long one cannot. */
export function hasCompany(lock: string, cap = slotCap(), person = personHere): boolean {
    const pids = members(lock).map(m => m.pid)
    if (!pids.includes(process.pid) || cap <= 1) return false
    if (pids.length > 1) return true
    const next = waitingRuns(lock)[0]
    if (!next) return false
    try {
        const kind = readFileSync(join(sharedWaitingPath(lock), String(next.pid)), 'utf8')
        return kind === SHORT || !longMember(lock) || !person()
    } catch {
        // No marker: it needs the lock whole.
        return false
    }
}

/** Runs sharing the lock now; 0 when it is free or held whole. */
export function sharedCount(lock: string): number {
    return members(lock).length
}

/** The folder where each member of a shared lock writes the cores it counts for, by pid. */
export function reservedPath(lock: string): string {
    return join(lock, 'cores')
}

/** Claim `cores` for this run in a shared lock it is a member of. */
export function reserveCores(lock: string, cores: number): void {
    try {
        mkdirSync(reservedPath(lock), { recursive: true })
        writeFileSync(join(reservedPath(lock), String(process.pid)), `${cores}\n`)
    } catch {
        // The lock went away under it: there is nothing left to count against.
    }
}

/** How long a member's reserved cores count on top of the busy cores after it joins or sizes its
 *  workers: until then its workers may not have started, so the CPU sample and the load average miss
 *  them. Measured 2026-12-14: a 7-worker phase's CPU showed in the sample 0.3 to 1.3 s after it
 *  spawned (10 to 13 cores); 5 s leaves room for a slow start. */
export const RAMP_MS = 5_000

/** The cores one member of a shared lock counts for, and whether its workers may not show in the
 *  CPU sample yet. */
export type Reservation = { cores: number; young: boolean }

/**
 * The cores each live member of a shared lock counts for, other than `except`: what it reserved, or
 * DEFAULT_NEED's cores (a member from a checkout that does not reserve). Young for RAMP_MS after the
 * reservation was written.
 */
export function reservations(lock: string, except?: number, now = Date.now()): Reservation[] {
    return members(lock)
        .filter(m => m.pid !== except)
        .map(m => {
            for (const file of [join(reservedPath(lock), String(m.pid)), join(membersPath(lock), String(m.pid))]) {
                try {
                    const young = now - statSync(file).mtimeMs < RAMP_MS
                    const n = Number(readFileSync(file, 'utf8'))
                    return { cores: Number.isFinite(n) && n > 0 ? n : DEFAULT_NEED.cores, young }
                } catch {
                    // No reservation: fall back to the member file's age.
                }
            }
            return { cores: DEFAULT_NEED.cores, young: false }
        })
}

/**
 * The cores in use, counting what is about to be: the busy cores or the reserved cores of members
 * whose workers have had time to show, whichever is more, plus the reserved cores of members that
 * joined or sized their workers within RAMP_MS. The load average is not a count of cores: one run
 * alone on 15 cores reads a load of 11 to 13 with 4 to 10 of them busy (2026-12-23). Pure.
 */
export function coresInUse(machine: Machine, reserved: Reservation[]): number {
    const sum = (rs: Reservation[]) => rs.reduce((a, r) => a + r.cores, 0)
    return (
        Math.max(machine.busy, sum(reserved.filter(r => !r.young))) +
        sum(reserved.filter(r => r.young))
    )
}

export type Machine = {
    cores: number
    /** Cores busy now, other sessions' work included. */
    busy: number
    /** Bytes the system can hand out without swapping. */
    freeMemory: number
    /** The 1-minute load average: runnable and waiting processes, which the busy cores miss. */
    load: number
}

/**
 * May one more run share the lock whose members hold `reserved`? The cores in use (`coresInUse`: a
 * member that joined seconds ago has not started its workers, so the CPU sample misses it) have to
 * leave room under LOAD_TARGET for MIN_SHARE_WORKERS workers, and the memory has to hold one more
 * run. There is no fixed number of runs: how many fit follows the machine (three runs of 4 workers on
 * this Mac's 15 cores). `cap` is only BISMUTH_TEST_SLOTS. `machine` is read only past the cap check,
 * since reading it takes a moment.
 */
export function hasRoom(
    machineNow: () => Machine,
    reserved: Reservation[],
    need: Need,
    cap = Infinity,
): boolean {
    const holding = reserved.length
    if (holding === 0) return true
    if (holding >= cap) return false
    const machine = machineNow()
    const busy = coresInUse(machine, reserved)
    return (
        machine.cores * LOAD_TARGET - busy >= MIN_SHARE_WORKERS * CORES_PER_WORKER &&
        // A run that joined seconds ago has not taken its memory yet, as with its cores.
        machine.freeMemory >= need.memory * (1 + reserved.filter(r => r.young).length)
    )
}

/** A cap on the runs sharing the lock: BISMUTH_TEST_SLOTS, or none (the machine decides). 1 turns
 *  sharing off. */
export function slotCap(
    env: Record<string, string | undefined> = process.env,
): number {
    const n = Number(env.BISMUTH_TEST_SLOTS)
    return Number.isInteger(n) && n > 0 ? n : Infinity
}

/** Memory free for new work. On macOS `os.freemem()` counts only untouched pages, so the inactive,
 *  speculative and purgeable pages `vm_stat` lists are added: the system reclaims them at once. */
export function availableMemory(): number {
    if (platform() !== 'darwin') return freemem()
    const r = spawnSync('vm_stat', { encoding: 'utf8' })
    if (r.status !== 0) return freemem()
    const page = Number(r.stdout.match(/page size of (\d+)/)?.[1] ?? 16384)
    const pages = (name: string) =>
        Number(r.stdout.match(new RegExp(`Pages ${name}:\\s+(\\d+)`))?.[1] ?? 0)
    return (
        (pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) *
        page
    )
}

/** Idle and total CPU time across the cores since boot, in ms. */
function cpuTimes(): { idle: number; total: number } {
    let idle = 0
    let total = 0
    for (const { times: t } of cpus()) {
        idle += t.idle
        total += t.user + t.nice + t.sys + t.idle + t.irq
    }
    return { idle, total }
}

/** Cores busy over the next `ms`, from the CPU time the cores spent idle. The load average is no use
 *  for this: on macOS it reads 17 to 20 while 2 to 12 cores are busy, and it lags a minute. */
export function busyCores(ms = 250): number {
    const a = cpuTimes()
    sleep(ms)
    const b = cpuTimes()
    const total = b.total - a.total
    return total > 0 ? cpus().length * (1 - (b.idle - a.idle) / total) : 0
}

/** The machine as it is now: cores, busy cores, memory free for new work. */
export function machineNow(): Machine {
    return {
        cores: cpus().length,
        busy: busyCores(),
        freeMemory: availableMemory(),
        load: loadavg()[0],
    }
}

/** The lock's history, oldest first; empty when it cannot be read. */
export function readHistory(lock: string): LockRelease[] {
    try {
        return readFileSync(historyPath(lock), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(l => JSON.parse(l))
    } catch {
        return []
    }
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

/** Run `fn` inside the takeover guard; undefined when another run holds the guard. */
function guarded<T>(dir: string, fn: () => T): T | undefined {
    const guard = `${dir}.takeover`
    if (!makeDir(guard)) {
        if (lockAge(guard) > GUARD_STALE_MS) removeShared(guard)
        return undefined
    }
    try {
        return fn()
    } finally {
        removeShared(guard)
    }
}

/** Does the owner line name a live process? An empty line or one without a pid names none. */
function ownerAlive(owner: string): boolean {
    const pid = ownerPid(owner)
    return pid !== undefined && alive(pid)
}

/** The owner line a run writes when it takes the lock. */
function ownerLine(label: string, acquiredAt: number): string {
    const time = new Date(acquiredAt).toTimeString().slice(0, 8)
    return `${label} pid=${process.pid} since ${time} at=${acquiredAt} ${process.cwd()}\n`
}

/**
 * Join the lock as a sharing run: take it when free or stale, or add this run to a shared lock with
 * room. Returns the runs holding it with this one, or 0 when it could not join.
 */
function tryJoin(
    dir: string,
    label: string,
    acquiredAt: number,
    need: Need,
    cap: number,
    machine: () => Machine,
    short: boolean,
    person: () => boolean,
): number {
    return (
        guarded(dir, () => {
            const line = ownerLine(label, acquiredAt)
            const enter = () => {
                mkdirSync(membersPath(dir), { recursive: true })
                writeFileSync(join(membersPath(dir), String(process.pid)), line)
                // Counted at a full run's cores until its parallel phase sizes its workers.
                reserveCores(dir, DEFAULT_NEED.cores)
                if (short) {
                    mkdirSync(shortPath(dir), { recursive: true })
                    writeFileSync(join(shortPath(dir), String(process.pid)), '')
                }
            }
            if (!existsSync(dir) || isStale(dir, readOwner(dir))) {
                if (existsSync(dir)) {
                    process.stdout.write(
                        `\x1b[2m[test lock] taking over a stale lock (${readOwner(dir) || 'no owner file'})\x1b[0m\n`,
                    )
                    removeShared(dir)
                }
                if (!makeDir(dir)) return 0
                // Member first: an owner line names a member, never a run the folder does not list.
                enter()
                writeFileSync(join(dir, 'owner'), line)
                return 1
            }
            const live = reservations(dir)
            // Held whole: by an older checkout, a whole run or a hand-made lock.
            if (!live.length) return 0
            if (!short && longMember(dir) && person()) return 0
            if (!hasRoom(machine, live, need, cap)) return 0
            enter()
            if (!ownerAlive(readOwner(dir)))
                writeFileSync(join(dir, 'owner'), line)
            return live.length + 1
        }) ?? 0
    )
}

/** Leave a shared lock: hand the owner line to a member still in it, or remove the lock when this
 *  was the last. Waits for the guard, since a lock left half-handed would stop every run. */
function leaveShared(dir: string): void {
    for (let i = 0; ; i++) {
        const done = guarded(dir, () => {
            rmSync(join(membersPath(dir), String(process.pid)), { force: true })
            rmSync(join(reservedPath(dir), String(process.pid)), { force: true })
            rmSync(join(shortPath(dir), String(process.pid)), { force: true })
            const owner = readOwner(dir)
            const rest = members(dir)
            if (!rest.length) {
                const pid = ownerPid(owner)
                if (pid === process.pid || (pid !== undefined && !alive(pid)))
                    removeShared(dir)
            } else if (ownerPid(owner) === process.pid || !ownerAlive(owner))
                writeFileSync(join(dir, 'owner'), rest[0].line + '\n')
            return true
        })
        // Past GUARD_STALE_MS a guard left by a killed run is broken, so this always gets through.
        if (done || i * 25 > 3 * GUARD_STALE_MS) return
        sleep(25)
    }
}

export type LineOptions = {
    pollMs?: number
    turnPolls?: number
    /** The run has only seconds of work: it goes ahead of long ones. */
    short?: boolean
    /** The run checks what lands on main: it goes ahead of the tickets' own runs. */
    landing?: boolean
    /** The run may share the lock, needing this much of the machine; absent, it takes it whole. */
    shared?: Need
    /** When the run first asked (epoch ms): a run taking the lock again keeps its place in line. */
    askedAt?: number
    /** Runs that may share the lock at most; slotCap() unless a test passes another. */
    cap?: number
    /** Reads the machine's load; machineNow() unless a test passes another. */
    machine?: () => Machine
    /** Is a person using the machine? personHere() unless a test passes another. */
    person?: () => boolean
}

type Place = {
    /** One look at the lock: the release function once this run has taken it. */
    poll: () => Release | undefined
    /** Leave the line without the lock. */
    leave: () => void
}

/** Join the line for the lock `dir`. */
function joinLine(
    label: string,
    dir: string,
    {
        turnPolls = TURN_POLLS,
        short = false,
        landing = false,
        shared,
        askedAt,
        cap = slotCap(),
        machine = machineNow,
        person = personHere,
    }: LineOptions,
): Place {
    const started = Date.now()
    const headStart = landing ? LANDING_HEAD_START_MS : short ? SHORT_HEAD_START_MS : 0
    const place = (askedAt ?? started) - headStart
    const waitFile = join(waitingPath(dir), String(process.pid))
    const sharedFile = join(sharedWaitingPath(dir), String(process.pid))
    const unwait = () => {
        rmSync(waitFile, { force: true })
        rmSync(sharedFile, { force: true })
    }
    const queue = () => {
        // The marker first: a waiter file without one reads as a run that needs the lock whole.
        if (shared) {
            mkdirSync(sharedWaitingPath(dir), { recursive: true })
            writeFileSync(sharedFile, short ? SHORT : '')
        } else rmSync(sharedFile, { force: true })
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
        const free = !existsSync(dir) || isStale(dir, owner)
        const holding = free ? 0 : sharedCount(dir)
        if (holding && !ownerAlive(owner)) repairOwner(dir)
        // A sharing run joins a shared lock only behind other sharing runs: one that needs the lock
        // whole, once ahead, holds back everyone after it until the lock is free.
        const wholeAhead = ahead.some(
            w => !existsSync(join(sharedWaitingPath(dir), String(w.pid))),
        )
        const canEnter =
            free ||
            (!!shared &&
                holding > 0 &&
                !wholeAhead &&
                (short || !longMember(dir) || !person()) &&
                hasRoom(machine, reservations(dir), shared, cap))
        // Counted in polls, not time: every waiter stops polling while the machine sleeps.
        freePolls = canEnter ? freePolls + 1 : 0
        if (freePolls > ahead.length * turnPolls) {
            // First, so a run killed from here on leaves a lock that names a dead pid.
            const acquiredAt = Date.now()
            const held = shared
                ? tryJoin(dir, label, acquiredAt, shared, cap, machine, short, person)
                : tryTake(dir)
                  ? 1
                  : 0
            if (held) {
                if (!shared)
                    writeFileSync(join(dir, 'owner'), ownerLine(label, acquiredAt))
                for (const w of ahead) {
                    rmSync(join(waitingPath(dir), String(w.pid)), { force: true })
                    rmSync(join(sharedWaitingPath(dir), String(w.pid)), { force: true })
                }
                leave()
                return holdLock(label, dir, started, acquiredAt, shared ? held : 0)
            }
        }
        if (Date.now() - lastReport >= REPORT_MS) {
            const waited = Math.round((Date.now() - started) / 1000)
            const holderLine = readOwner(dir)
            const holder = !holderLine && lockAge(dir) < REPORT_MS
                ? 'the next run in line to take it'
                : (holderLine || '(no owner file)') +
                  (ownerPid(holderLine) === undefined
                      ? ` (a hand-made lock: if this session made it, rerun with ${HELD_ENV}=1)`
                      : '') +
                  (holding > 1 ? ` and ${holding - 1} more sharing it` : '')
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

/** Point the owner line of a shared lock whose named member died at a live member, so a checkout
 *  that reads only the owner line never takes it for stale. */
function repairOwner(dir: string): void {
    guarded(dir, () => {
        const live = members(dir)
        if (live.length && !ownerAlive(readOwner(dir)))
            writeFileSync(join(dir, 'owner'), live[0].line + '\n')
    })
}

/** Let go of the lock. `cpuMs` is what the hold's phases used; `defer` returns the hold's history
 *  record instead of writing it, for a run that writes one record for all its holds. */
export type Release = (usage?: {
    cpuMs?: number
    defer?: boolean
}) => Omit<LockRelease, 'cwd'> | undefined

/** Mark the lock this process has just taken as held, whole (`shared` 0) or as one of `shared` runs
 *  sharing it. Returns its release function. */
function holdLock(
    label: string,
    dir: string,
    started: number,
    acquiredAt: number,
    shared: number,
): Release {
    process.env[HELD_ENV] = dir
    let released = false
    const onSignal = () => {
        release()
        process.exit(130)
    }
    // A member that dies without letting go leaves the owner line naming a dead pid, which an older
    // checkout reads as a stale lock: the members still running rename the owner every second.
    const repair = shared
        ? setInterval(() => {
              try {
                  repairOwner(dir)
              } catch {
                  // The lock went away under it (removed by hand or taken over): nothing to repair.
              }
          }, 1000)
        : undefined
    repair?.unref()
    const release: Release = (usage = {}) => {
        if (released) return
        released = true
        clearInterval(repair)
        delete process.env[HELD_ENV]
        process.off('exit', onExit)
        for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
            process.off(sig, onSignal)
        if (shared) leaveShared(dir)
        else if (ownerPid(readOwner(dir)) !== process.pid) return
        else rmSync(dir, { recursive: true, force: true })
        const releasedAt = Date.now()
        const hold = {
            label,
            acquiredAt,
            releasedAt,
            heldMs: releasedAt - acquiredAt,
            waitedMs: acquiredAt - started,
            shared: shared || undefined,
            cpuMs: usage.cpuMs,
        }
        if (usage.defer) return hold
        appendHistory(dir, hold)
    }
    const onExit = () => release()
    process.on('exit', onExit)
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
        process.once(sig, onSignal)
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
): Release {
    if (process.env[HELD_ENV]) return () => undefined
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
): Promise<Release | undefined> {
    if (process.env[HELD_ENV]) return () => undefined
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
