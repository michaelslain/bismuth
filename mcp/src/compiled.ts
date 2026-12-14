// mcp/src/compiled.ts
// The entry the bismuth-mcp binary is compiled from (app/scripts/build-bismuth-tools.ts). It starts
// the server without asking `import.meta.main`, which is always false inside a compiled binary on
// Windows: the process would exit at once, silently. From source, server.ts is the entry.
import { startMcp } from './server'

startMcp()
