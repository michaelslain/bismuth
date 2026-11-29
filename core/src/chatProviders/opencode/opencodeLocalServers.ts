// core/src/chatProviders/opencode/opencodeLocalServers.ts
// The I/O half of the saved local servers (`chat.opencodeServers`): read them from a vault's
// `.settings`. The pure half is ./opencodeConfig.ts.
import { readSettings } from '../../settings'
import { parseOpencodeServers, type OpencodeSavedServerSetting } from './opencodeConfig'

/** The vault's saved servers; `[]` when none, absent, malformed or unreadable. */
export async function readOpencodeServers(
    vault: string,
): Promise<OpencodeSavedServerSetting[]> {
    try {
        const res = await readSettings(vault)
        const chat = res?.data.chat as { opencodeServers?: unknown } | undefined
        return parseOpencodeServers(chat?.opencodeServers)
    } catch {
        return []
    }
}
