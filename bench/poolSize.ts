// bench/poolSize.ts — how many concurrent Chrome targets a sweep should run.
//
// THE ONE PLACE THAT ANSWERS THIS. Three sweeps pool (invariants, playCheck, storyAudit) and each
// used to answer it separately: two hardcoded `6`, one not pooling at all. A constant is tuned for
// whichever machine the author had — it starves a 16-core box and thrashes a 4-core one — and the
// symptom of the first case is the one a human notices from outside: a long run at single-digit CPU.
// storyAudit measured 172 stories in 3m02s at 13% CPU before it pooled.
//
// TWO BUDGETS, SMALLER WINS.
//   CPU — one worker per core less one, so the pool does not fight the browser's own compositor.
//   MEM — a headless target costs roughly TAB_MB, and we spend at most half of what is currently
//         FREE (not total), so a sweep can never push the machine into swap. Swapping is slower than
//         staying serial, so the memory term is a floor on correctness, not just on politeness.
//
// WHY THE CEILING IS NOT JUST "ALL THE CORES". invariants.ts's original comment records a real
// failure this guards against, and it is worth preserving rather than rediscovering: a story starved
// of CPU mounts LATER, and a late mount is exactly the condition that produced mid-mount captures in
// the snapshot gate. So the pool stays modest by default even on a large machine. `--concurrency`
// overrides for anyone who wants to push it.
//
// ALSO THE ONE PLACE THAT RUNS THE POOL. The four story sweeps (invariants, playCheck, storyAudit,
// cssBaseline) each hand-rolled the same claim-the-next-index worker loop and drifted: two recycled
// a tab every 40 navigations, one never did, one recovered dead targets. `runPool` is that loop once,
// with each behaviour an option, and `beacon` is the progress file bench/watch.sh reads.
import { rmSync, writeFileSync } from 'node:fs'
import { cpus, freemem } from 'node:os'

/** Rough resident cost of one headless Chrome target, in bytes. */
const TAB_BYTES = 120e6

/**
 * Concurrency for a browser-target pool, derived from this machine.
 *
 * @param max ceiling. Defaults to 8 — above that, targets contend on CDP round-trips and on the
 *            mid-mount hazard above more than the extra parallelism returns. storyAudit passes a
 *            higher ceiling because it navigates and screenshots rather than waiting on a play()
 *            function, so a late mount costs it a settle loop rather than a wrong capture.
 */
export function poolSize(max = 8): number {
    const cpuBudget = Math.max(2, cpus().length - 1)
    const memBudget = Math.max(2, Math.floor((freemem() * 0.5) / TAB_BYTES))
    return Math.max(2, Math.min(max, cpuBudget, memBudget))
}

export type RunPoolOptions<P> = {
    /** Every item to handle, in claim order. */
    ids: string[]
    /** Targets to open: `min(size, ids.length)`, at least one. Take it from `poolSize()`. */
    size: number
    /** Opens one target (a tab). Called once per worker, and again per recycle or recovery. */
    prepare: () => Promise<P>
    /** Handles one item on one target. Swallow an item's own failure into the sweep's result; a throw
     *  that reaches the pool is fatal (or goes to `recover`). */
    handle: (page: P, id: string) => Promise<void>
    /** Replace a worker's target after this many items. One tab driven through hundreds of story loads
     *  accumulates renderer memory until Chrome stops answering CDP. The old target is closed before
     *  its replacement opens, so a sweep never holds more than `size` tabs; a replacement that will not
     *  open is fatal. Omit for no recycling. */
    recycleEvery?: number
    /** Closes a target the pool is done with: one it recycled, or one `recover` replaced. Without it a
     *  long sweep keeps every tab it ever opened, each one a live renderer. */
    close: (page: P) => Promise<void>
    /** `handle` threw. Return a replacement target and the item is retried ONCE on it; return `null`
     *  to decline, which makes the error fatal; throw to make the thrown error fatal as-is. Omit and
     *  every throw out of `handle` is fatal. */
    recover?: (page: P, id: string, error: unknown) => Promise<P | null>
    /** Turns a fatal error into the one thrown from `runPool`, given the item and the count done so
     *  far. Defaults to the error itself. */
    fail?: (error: unknown, id: string, done: number) => Error
    /** Called after every handled item, as it lands. */
    onProgress?: (done: number, total: number, id: string) => void
}

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)))

/**
 * Handle every id across a pool of targets, N at a time, each worker claiming the next index.
 *
 * A fatal error drains the pool: every worker checks it before claiming its next item, so nothing is
 * left running unobserved, and it is thrown once after all workers settle. The finished targets are
 * not returned: a sweep that needs one afterwards (the serial re-check of its slow items) keeps the
 * targets `prepare` and `recover` hand out.
 */
export async function runPool<P>(opts: RunPoolOptions<P>): Promise<void> {
    const { ids, prepare, handle, recycleEvery, close, recover, onProgress } = opts
    const fail = opts.fail ?? asError
    const total = ids.length
    if (!total) return
    const pages = await Promise.all(
        Array.from({ length: Math.max(1, Math.min(opts.size, total)) }, () => prepare()),
    )
    let next = 0
    let done = 0
    let fatal: Error | null = null
    const worker = async (initial: P) => {
        let page = initial
        let handled = 0
        for (;;) {
            if (fatal) return
            const i = next++
            if (i >= total) return
            const id = ids[i]!
            if (recycleEvery && handled >= recycleEvery) {
                try {
                    await close(page)
                    page = await prepare()
                    handled = 0
                } catch (e) {
                    fatal = fail(e, id, done)
                    return
                }
            }
            handled++
            try {
                await handle(page, id)
            } catch (e) {
                if (!recover) {
                    fatal = fail(e, id, done)
                    return
                }
                let replacement: P | null
                try {
                    replacement = await recover(page, id, e)
                } catch (r) {
                    fatal = asError(r)
                    return
                }
                if (replacement === null) {
                    fatal = fail(e, id, done)
                    return
                }
                try {
                    await close(page)
                    page = replacement
                    await handle(page, id)
                } catch (e2) {
                    fatal = fail(e2, id, done)
                    return
                }
            }
            done++
            onProgress?.(done, total, id)
        }
    }
    await Promise.all(pages.map(worker))
    if (fatal) throw fatal
}

/** The progress file bench/watch.sh reads: `<label> <done> <total> <startEpochMs>`. The start time
 *  lets a reader derive an ETA from MEASURED throughput rather than a per-story guess: throughput is
 *  not constant (a story mounting Univer costs many times one drawing a dot), so done/elapsed
 *  self-corrects as the run proceeds. */
const BEACON_START = Date.now()
/** This run's own beacon, so two sweeps at once do not overwrite each other. */
export const BEACON_FILE = `/tmp/bismuth-bench.${process.pid}.progress`
/** The newest beacon from any run: the fixed path bench/watch.sh watches. */
const BEACON_LATEST = '/tmp/bismuth-bench.progress'

let beaconHooked = false
export const beacon = (label: string, n: number, total: number) => {
    if (!beaconHooked) {
        beaconHooked = true
        // The per-run file is this run's alone, so it goes when the run does.
        process.on('exit', () => rmSync(BEACON_FILE, { force: true }))
    }
    const line = `${label} ${n} ${total} ${BEACON_START}`
    try {
        writeFileSync(BEACON_FILE, line)
        writeFileSync(BEACON_LATEST, line)
    } catch {
        /* a status line is a nicety; never let it break a run */
    }
}
