import { appBundledBinDirs, extraBinDirMap } from './childEnv.ts'
import { nvmBinPaths } from './coreClaudeWhich.js'

// Locate the user's installed `claude` CLI for the Agent SDK. The compiled daemon binary does NOT
// bundle the SDK's native CLI, and runs under launchd/systemd with a minimal PATH, so sessions
// MUST be pointed at the real binary via the SDK's pathToClaudeCodeExecutable option. The lookup
// PATH below is the daemon's own (it differs from core/src/claudeWhich.ts's claudeLookupPath, see
// claudeWhich.test.ts); the nvm and app-bundled dir scans are core's.

// nvm bin dirs (where an `npm i -g @anthropic-ai/claude-code` lands) are core's nvmBinPaths.
export { nvmBinPaths }

// PATH augmented with common install dirs so `claude` resolves even from a minimal launchd PATH.
export function claudeLookupPath(
    env: Record<string, string | undefined> = process.env,
): string {
    // Lookup order is homebrew BEFORE /usr/local and has no ~/.bismuth/bin, so pick the entries by
    // name rather than splat extraBinDirs() (whose order is pinned in childEnv.test.ts).
    const { usrLocal, homebrew, bun, local } = extraBinDirMap()
    return [
        env.PATH,
        homebrew,
        usrLocal,
        bun,
        local,
        ...nvmBinPaths(env),
        ...appBundledBinDirs(),
    ]
        .filter(Boolean)
        .join(':')
}

/** The real `claude` binary against the augmented PATH, or null when not found. */
export function whichClaude(): string | null {
    return Bun.which('claude', { PATH: claudeLookupPath() })
}

/** Resolve any binary by name against the same augmented PATH (see claudeLookupPath), or null when
 *  not found. Same shape as core/src/claudeWhich.ts's whichBinary, over the daemon's own lookup
 *  PATH. Used by codexSession.ts to locate `codex`. */
export function whichBinary(name: string): string | null {
    return Bun.which(name, { PATH: claudeLookupPath() })
}
