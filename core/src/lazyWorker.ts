import { join } from 'node:path'

/** The life of a model child process, shared by the embedder, the reranker and speech to text: how
 *  it is launched, loaded on first use, run one request at a time, unloaded when idle and backed off
 *  after failures. Imports no model package. */

export const DEFAULT_IDLE_MS = 10 * 60 * 1000
const FAILURE_BACKOFF_MS = 30_000
const FAILURE_BACKOFF_CAP_MS = 60 * 60 * 1000
/** 30 s, 60 s, 120 s ... capped at 1 h, for the nth consecutive failure (n >= 1). */
export const backoffFor = (consecutive: number) =>
    Math.min(FAILURE_BACKOFF_MS * 2 ** Math.max(0, consecutive - 1), FAILURE_BACKOFF_CAP_MS)

export const insideCompiledBinary = () => /\$bunfs|~BUN/.test(import.meta.dir)

/** A worker's argv: this binary re-executed with `arg` when compiled, else `bun run <script>`. */
export const workerCommandFor = (script: string, arg: string): string[] =>
    insideCompiledBinary() ? [process.execPath, arg] : [process.execPath, 'run', join(import.meta.dir, script), arg]

/** `BISMUTH_RECALL_IDLE_MS` when it is a positive number, else `DEFAULT_IDLE_MS`. */
export function recallIdleMs(): number {
    const env = Number(process.env.BISMUTH_RECALL_IDLE_MS)
    return Number.isFinite(env) && env > 0 ? env : DEFAULT_IDLE_MS
}

/** How long one of a child's two ends (its exit, the end of its output) waits for the other. They come
 *  together unless something else still holds the pipe, or the child closed its output and runs on. */
const OTHER_END_MS = 1000

/** Resolves once a worker child is over and everything it wrote has been read: its exit code, or null
 *  when it closed its output and did not exit. The exit can be seen before the last lines are read, and
 *  those lines hold why it ended (`{ready:false, error}`), so nobody may call it dead on the exit alone. */
export async function whenEnded(exited: Promise<number>, allRead: Promise<void>, waitMs = OTHER_END_MS): Promise<number | null> {
    await Promise.race([exited, allRead])
    let timer: ReturnType<typeof setTimeout> | undefined
    const waited = new Promise<void>(resolve => {
        timer = setTimeout(resolve, waitMs)
        // a child's end never keeps core alive
        ;(timer as { unref?: () => void }).unref?.()
    })
    await Promise.race([Promise.all([exited, allRead]), waited])
    clearTimeout(timer)
    return Promise.race([exited, Promise.resolve(null)])
}

type Loaded = {
    dispose(): Promise<void> | void
    /** False once the backing process died: it is then dropped and respawned. */
    alive?(): boolean
}

export type LazyWorker<W> = {
    /** Run `fn` on the loaded worker, after every earlier call has settled. */
    use<T>(fn: (worker: W) => Promise<T>): Promise<T>
    loaded(): boolean
    dispose(): void
}

export function lazyWorker<W extends Loaded>(o: {
    /** Names the worker in the backoff error. */
    name: string
    load: () => Promise<W>
    idleMs: number
    /** The clock the failure backoff reads. */
    now?: () => number
}): LazyWorker<W> {
    const now = o.now ?? Date.now
    let worker: W | null = null
    let loading: Promise<W> | null = null
    let idle: ReturnType<typeof setTimeout> | null = null
    let failedAt = 0
    let failures = 0 // consecutive, drives the exponential backoff
    let crashes = 0
    // One request at a time: ort threads are the machine cost, and nothing here is latency-critical
    // enough to deserve a second concurrent run.
    let chain: Promise<unknown> = Promise.resolve()

    const arm = () => {
        if (idle) clearTimeout(idle)
        idle = setTimeout(() => dispose(), o.idleMs)
        // A pending idle timer must never keep core alive.
        ;(idle as { unref?: () => void }).unref?.()
    }

    const ensure = async (): Promise<W> => {
        if (worker) return worker
        // After a failed load (offline, first run) do not hammer the network on every prompt.
        if (failedAt && now() - failedAt < backoffFor(failures))
            throw new Error(`${o.name} load failed recently`)
        loading ??= o.load().then(
            w => {
                worker = w
                failedAt = 0
                loading = null
                return w
            },
            err => {
                loading = null
                failedAt = now()
                failures++
                throw err
            },
        )
        return loading
    }

    function dispose() {
        if (idle) clearTimeout(idle)
        idle = null
        const w = worker
        worker = null
        if (w) void Promise.resolve(w.dispose()).catch(() => {})
    }

    return {
        loaded: () => worker !== null,
        dispose,
        use<T>(fn: (worker: W) => Promise<T>): Promise<T> {
            const run = async () => {
                const w = await ensure()
                // The idle clock only runs between calls: a long batch must not be unloaded under itself.
                if (idle) clearTimeout(idle)
                idle = null
                try {
                    const out = await fn(w)
                    crashes = 0
                    failures = 0
                    failedAt = 0
                    return out
                } catch (err) {
                    // A dead child cannot be reused: forget it so the next request respawns. A second
                    // death in a row is not retried at once, so a child that crashes on load costs one
                    // spawn per backoff window, not one per prompt.
                    if (w.alive?.() === false) {
                        if (worker === w) worker = null
                        if (++crashes >= 2) {
                            failedAt = now()
                            failures++
                        }
                    }
                    throw err
                } finally {
                    arm()
                }
            }
            const p = chain.then(run, run)
            chain = p.catch(() => {})
            return p
        },
    }
}
