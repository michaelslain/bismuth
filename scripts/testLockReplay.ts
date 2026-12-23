// scripts/testLockReplay.ts
//
// Replays the test lock's history (scripts/testLock.ts) under a different number of runs that may share
// it, to see how long runs would have waited. Each recorded run asks at the time it asked, and does the
// same work it did: its parallel phase, which may share the lock, then its watcher and slow phases,
// which hold it whole. Sharing runs go slower: `slowdown[k]` is how long a parallel phase takes with k
// runs side by side, over its time alone, measured on the history's gates at 4 workers each: 151 s
// alone, 128 s with one other and 180 s with two others beside them (medians).
//
// The history does not say which of a run's minutes were watcher or slow phases, so every run is given
// the most whole time it could have had: the watcher files' durations, plus the slow suites' for a
// `--full` run, capped at what it held. The replay errs towards too much waiting.
//
//   bun scripts/testLockReplay.ts                  # the last 24 hours, slots 1 to 4
//   bun scripts/testLockReplay.ts --since 2026-12-14T00:00 --slowdown 1,1.48,2.29
import { readFileSync } from 'node:fs'
import { WATCHER_TESTS, readTimings, timingsFile } from './fastTests'
import { lockPath, readHistory, type LockRelease } from './testLock'

export type ReplayRun = {
    /** When it asked for the lock, in ms. */
    askedAt: number
    /** Work that may share the lock, in ms at full speed. */
    sharedMs: number
    /** Work that holds the lock whole, after the shared part, in ms. */
    wholeMs: number
}

export type ReplayResult = { waitedMs: number[]; endMs: number }

/**
 * Run `runs` through a lock that `slots` runs may share, one second at a time. A run waits in the order
 * it asked; a run that needs the lock whole holds back everyone after it. `slowdown[k - 1]` is the
 * speed divisor with k runs sharing (the last entry repeats beyond the measured ones). Pure.
 */
export function replay(
    runs: ReplayRun[],
    slots: number,
    slowdown: number[],
    stepMs = 1000,
): ReplayResult {
    type Job = ReplayRun & { i: number; waited: number; phase: 'shared' | 'whole'; left: number }
    const todo: Job[] = runs
        .map((r, i) => ({
            ...r,
            i,
            waited: 0,
            phase: (r.sharedMs > 0 ? 'shared' : 'whole') as Job['phase'],
            left: r.sharedMs > 0 ? r.sharedMs : r.wholeMs,
        }))
        .sort((a, b) => a.askedAt - b.askedAt)
    const waitedMs = new Array<number>(runs.length).fill(0)
    const line: Job[] = []
    let holding: Job[] = []
    let next = 0
    let t = todo.length ? todo[0].askedAt : 0
    const factor = (k: number) => slowdown[Math.min(k, slowdown.length) - 1] ?? 1
    while (next < todo.length || line.length || holding.length) {
        while (next < todo.length && todo[next].askedAt <= t) line.push(todo[next++])
        line.sort((a, b) => a.askedAt - b.askedAt)
        // Admit from the head of the line.
        while (line.length) {
            const head = line[0]
            const wholeHeld = holding.some(j => j.phase === 'whole')
            if (head.phase === 'whole' ? holding.length : wholeHeld || holding.length >= slots) break
            holding.push(line.shift()!)
        }
        for (const j of line) j.waited += stepMs
        const sharing = holding.filter(j => j.phase === 'shared').length
        const speed = sharing > 1 ? 1 / factor(sharing) : 1
        const still: Job[] = []
        for (const j of holding) {
            j.left -= stepMs * (j.phase === 'shared' ? speed : 1)
            if (j.left > 0) still.push(j)
            else if (j.phase === 'shared' && j.wholeMs > 0) {
                // Lets go of its share and asks again for the lock whole, keeping its place.
                j.phase = 'whole'
                j.left = j.wholeMs
                line.push(j)
            } else waitedMs[j.i] = j.waited
        }
        holding = still
        t += stepMs
        if (!line.length && !holding.length && next < todo.length) t = Math.max(t, todo[next].askedAt)
    }
    return { waitedMs, endMs: t }
}

/** History records as replay runs. A record that splits its time into shared and whole gives it;
 *  for the rest, whole time comes from the watcher files (and, for a `--full` run, the slow suites),
 *  capped at what the run held. Pure. */
export function toRuns(
    history: LockRelease[],
    durations: Record<string, number>,
    slowFiles: string[],
): ReplayRun[] {
    const sum = (files: string[]) => files.reduce((s, f) => s + (durations[f] ?? 0), 0)
    const watchers = sum(WATCHER_TESTS)
    const slow = sum(slowFiles)
    return history.map(h => {
        if (h.sharedMs !== undefined && h.wholeMs !== undefined)
            return { askedAt: h.acquiredAt - h.waitedMs, sharedMs: h.sharedMs, wholeMs: h.wholeMs }
        const whole = Math.min(h.heldMs, watchers + (h.label.includes('--full') ? slow : 0))
        return { askedAt: h.acquiredAt - h.waitedMs, sharedMs: h.heldMs - whole, wholeMs: whole }
    })
}

const minutes = (ms: number) => Math.round(ms / 60_000)

if (import.meta.main) {
    const arg = (name: string) => {
        const i = process.argv.indexOf(name)
        return i > 0 ? process.argv[i + 1] : undefined
    }
    const since = arg('--since') ? Date.parse(arg('--since')!) : Date.now() - 24 * 3600_000
    const slowdown = (arg('--slowdown') ?? '1,1,1.2').split(',').map(Number)
    const history = readHistory(lockPath()).filter(h => h.acquiredAt - h.waitedMs >= since)
    const durations = readTimings(timingsFile())
    const slowFiles = Object.keys(durations).filter(f => {
        try {
            return readFileSync(f, 'utf8').includes('slowGate')
        } catch {
            return false
        }
    })
    if (!history.length) {
        console.log(`no runs since ${new Date(since).toLocaleString()}`)
        process.exit(0)
    }
    const runs = toRuns(history, durations, slowFiles)
    const held = history.reduce((s, h) => s + h.heldMs, 0)
    const waited = history.reduce((s, h) => s + h.waitedMs, 0)
    console.log(
        `${history.length} runs since ${new Date(since).toLocaleString()}: ${minutes(held)} min held, ` +
            `${minutes(waited)} min waited as recorded; slowdown ${slowdown.join(', ')}`,
    )
    const meanHeld = held / history.length
    // One slot per measured slowdown: past them the replay would guess.
    for (let slots = 1; slots <= slowdown.length; slots++) {
        const r = replay(runs, slots, slowdown)
        const perHour = Math.round((3600_000 * slots) / (meanHeld * slowdown[slots - 1]))
        const w = [...r.waitedMs].sort((a, b) => a - b)
        const q = (p: number) => Math.round(w[Math.floor(p * (w.length - 1))] / 1000)
        console.log(
            `slots ${slots}: at most ${perHour} runs an hour, ${minutes(w.reduce((a, b) => a + b, 0))} min waited, ` +
                `median ${q(0.5)} s, 90th percentile ${q(0.9)} s, longest ${q(1)} s`,
        )
    }
}
