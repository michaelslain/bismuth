// core/src/agentBackends/agentsMdSync.ts
// Keeps `AGENTS.md` to what the settings of the vault ask for now (agentsMd.ts). A Codex session writes Bismuth's block when it
// starts, and none does after a switch to another agent, so the app looks when it starts and at each change of the settings.
import { readVaultSettingsDoc } from '@bismuth/memory'
import { beginUserWrite } from '../daemonRuns/userWrites'
import { isOfDaemon, isOurs, removeAgentsMdBlock } from './agentsMd'

type Doc = { codex?: { writeAgentsMd?: unknown }; daemon?: { enabled?: unknown; backend?: unknown } }

/** Takes Bismuth's block out where `codex.writeAgentsMd` is off, and what the daemon wrote there of itself where it does not run
 *  on Codex. Settings that nobody can read, such as half a save, change nothing. */
export async function followAgentsMd(vault: string): Promise<void> {
    const doc = (await readVaultSettingsDoc(vault, { strict: true }).catch(() => undefined)) as Doc | null | undefined
    if (doc === undefined) return
    const writes = doc?.codex?.writeAgentsMd === true
    if (writes && doc?.daemon?.enabled === true && String(doc.daemon.backend).trim() === 'codex') return
    removeAgentsMdBlock(vault, writes ? isOfDaemon : isOurs, () => beginUserWrite(vault, ['AGENTS.md']))
}
