// core/test/support/tempHome.ts
// Resolving a confinement makes the state folders of the agent it is for, so a test file that resolves one
// runs with a home of its own and never the person's.
import { afterAll, beforeAll } from 'bun:test'
import { realpathSync } from 'node:fs'
import { tempDir } from '../tempDirs'

/** Variables that move an agent's state, which would otherwise lead back to the real home. */
const MOVES_STATE = [
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'CODEX_HOME', 'GEMINI_CLI_HOME',
    'GOOSE_PATH_ROOT', 'HERMES_HOME', 'CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_DB_DATA_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR',
]

export function useTempHome(): void {
    const before = new Map<string, string | undefined>()
    beforeAll(() => {
        for (const k of ['HOME', ...MOVES_STATE]) before.set(k, process.env[k])
        for (const k of MOVES_STATE) delete process.env[k]
        process.env.HOME = realpathSync(tempDir('agent-home-'))
    })
    afterAll(() => {
        for (const [k, v] of before)
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
    })
}
