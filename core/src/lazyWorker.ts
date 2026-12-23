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
