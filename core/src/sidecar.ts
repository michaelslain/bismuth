// core/src/sidecar.ts
// The entry the desktop app's compiled backend is built from (app/scripts/build-core-sidecar.ts).
// It starts the server without asking `import.meta.main`, which is always false inside a compiled
// binary on Windows: the process would exit at once, silently.
// `bun core/src/server.ts` stays the entry for a run from source.
import { isEmbedWorker } from './embedWorkerBoot'
import { createServer } from './server'
import { runStandalone } from './server/cli'

if (!isEmbedWorker) runStandalone(createServer)
