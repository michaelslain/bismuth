/** Mirrors appBundledBinDirs in core/src/claudeWhich.ts: agent-CLI dirs inside desktop apps. */
export function appBundledBinDirs(home?: string): string[]

/** Mirrors nvmBinPaths in core/src/claudeWhich.ts: nvm node bin dirs, default alias first. */
export function nvmBinPaths(env?: Record<string, string | undefined>): string[]
