import { bismuthHome } from './bismuthHome'
import { lazyWorker, recallIdleMs, workerCommandFor, DEFAULT_IDLE_MS } from './lazyWorker'
import { loadWorkerExtractor, workerAvailable } from './memoryEmbed'
import type { Extractor } from './memoryEmbed'
import { RERANK_MODEL, RERANK_WORKER_ARG } from './rerankWorker'

/** The cross-encoder behind recall's relevance gate: ms-marco MiniLM in its own idle-exiting child
 *  process (the embedder's pattern: lazy, failure backoff, `workerAvailable()` gate). THIS FILE MUST
 *  NOT STATICALLY IMPORT THE MODEL PACKAGES; `memoryEmbed.test.ts` pins core boot's import graph. */

export { RERANK_MODEL, RERANK_WORKER_ARG }
/** A slower answer means today's rules for that request (the load/run keeps going in the background). */
export const RERANK_TIMEOUT_MS = 700
const RERANK_RUN_TIMEOUT_MS = 30_000

export type Reranker = {
    /** One raw logit per passage, same order. Rejects on failure. */
    rerank(query: string, passages: string[]): Promise<number[]>
    dispose(): void
}

export type RerankerOptions = {
    /** transformers.js model cache (`bismuthHome('models')` in production). */
    cacheDir: string
    idleMs?: number
    /** Test seam: replaces the child-process load. */
    load?: (cacheDir: string) => Promise<Extractor>
    /** Test seam: the child's argv (default: this binary re-executed, or `bun run rerankWorker.ts`). */
    workerCommand?: string[]
    runTimeoutMs?: number
    /** Test seam: the clock the failure backoff reads. */
    now?: () => number
}

const defaultWorkerCommand = () => workerCommandFor('rerankWorker.ts', RERANK_WORKER_ARG)

export default function createReranker(opts: RerankerOptions): Reranker {
    const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS
    const load =
        opts.load ??
        ((dir: string) =>
            loadWorkerExtractor(dir, {
                command: opts.workerCommand ?? defaultWorkerCommand(),
                runTimeoutMs: opts.runTimeoutMs ?? RERANK_RUN_TIMEOUT_MS,
            }))
    const worker = lazyWorker({
        name: 'reranker',
        load: () => load(opts.cacheDir),
        idleMs,
        ...(opts.now ? { now: opts.now } : {}),
    })

    return {
        dispose: worker.dispose,
        rerank(query, passages) {
            if (!passages.length) return Promise.resolve([])
            return worker.use(async e => {
                const { data, dims } = await e.run([query, ...passages])
                if (data.length !== passages.length || dims[0] !== passages.length)
                    throw new Error('reranker returned an unexpected shape')
                return Array.from(data)
            })
        },
    }
}

let shared: Reranker | null = null
/** The process-wide reranker, created on first use so core boot allocates nothing. null where the
 *  child cannot run (the compiled CLI), exactly like the embedder: recall keeps today's rules. */
export function sharedReranker(): Reranker | null {
    if (!workerAvailable()) return null
    return (shared ??= createReranker({ cacheDir: bismuthHome('models'), idleMs: recallIdleMs() }))
}
