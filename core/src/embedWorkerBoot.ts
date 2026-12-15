import { WORKER_ARG, runEmbedWorker } from './embedWorker'
import { RERANK_WORKER_ARG, loadReranker } from './rerankWorker'
import { SPEECH_WORKER_ARG, runSpeechWorker } from './voice/speechWorker'

/** FIRST import of server.ts. The compiled sidecar has one entrypoint, so a model child is the
 *  same binary re-executed with `WORKER_ARG` (embedder), `RERANK_WORKER_ARG` (reranker) or `SPEECH_WORKER_ARG` (speech to
 *  text); this
 *  turns that process into the worker instead of a second core. (In dev the child is
 *  `bun run embedWorker.ts` / `rerankWorker.ts` / `voice/speechWorker.ts` and never goes through here.) The rest of
 *  server.ts's import graph still evaluates, but its `import.meta.main` block checks
 *  `isEmbedWorker` and never starts a server. None of these imports reaches a model package statically. */
const embedding = Bun.argv.includes(WORKER_ARG)
const reranking = Bun.argv.includes(RERANK_WORKER_ARG)
const speaking = Bun.argv.includes(SPEECH_WORKER_ARG)
export const isEmbedWorker = embedding || reranking || speaking
if (embedding) void runEmbedWorker()
else if (reranking) void runEmbedWorker(loadReranker)
else if (speaking) void runSpeechWorker()
