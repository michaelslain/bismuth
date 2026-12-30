// cli/src/settingsByApp.ts
// A setting that a sandboxed shell changes: the system keeps such a shell from writing `.settings`, so the running app does it.
import { resolve } from 'node:path'
import { inAgentSandbox } from '../../core/src/visibility'
import { cliIsAgentHand } from '../../core/src/visibilityCliGate'
import { fail } from './args'
import { askApp } from './http'

/** How long the app may take to write one setting. */
const WRITE_MS = 15_000

const THROUGH_MCP = 'run the same command through the bismuth_cli tool, which runs outside the sandbox'

/** A sandboxed shell cannot write `.settings`, so the app writes `change` for it, refusing what an agent may not change.
 *  False where this process writes the file itself. */
export async function writtenByApp(vault: string, change: Record<string, unknown>): Promise<boolean> {
    if (!cliIsAgentHand() || !inAgentSandbox()) return false
    const r = await askApp('/agent/settings', { vault: resolve(vault), ...change }, WRITE_MS)
    if (r && 'value' in r) return true
    // 403 is the answer to a change that is not an agent's to make, which no other way in makes either
    if (r && 'error' in r) fail(r.error === 403 && r.message ? r.message : `the app could not write the setting (${r.message || r.error}): ${THROUGH_MCP}`)
    return fail(`this shell is sandboxed, so it cannot write the settings, and it cannot reach the app: ${THROUGH_MCP}`)
}
