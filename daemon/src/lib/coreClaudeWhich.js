// Runtime re-export of core's agent-CLI lookup helpers. A plain .js file with a hand-written .d.ts so
// the daemon's stricter tsc (noUncheckedIndexedAccess) does not type-check core's transitive imports.
export { appBundledBinDirs, nvmBinPaths } from '../../../core/src/claudeWhich.ts'
