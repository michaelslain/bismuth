// scripts/typecheck.ts
//
// `bun run typecheck`: `tsc --noEmit` in every workspace at once, the same check the gates run
// (scripts/treeGate.ts owns the workspace list). Prints each failing workspace's output and exits 1.
import { join } from 'node:path'
import { startTypecheck } from './treeGate'

// startTypecheck spawns each tsc in `<workspace>` relative to the working directory.
process.chdir(join(import.meta.dir, '..'))

const r = await startTypecheck().wait()
if (!r.ok) {
    process.stdout.write(r.output.trimEnd() + '\n')
    process.exit(1)
}
