// core/src/chatProviders/opencode/opencodeLocalServers.ts
// The I/O half of the saved local servers (`chat.opencodeServers`): read them from a vault's
// `.settings`. The pure half is ./opencodeConfig.ts.
import { readSettings } from '../../settings'
import { withKeys } from '../../settingsKeys'
import { parseOpencodeServers, type OpencodeSavedServerSetting } from './opencodeConfig'

/** The vault's saved servers, each with its key; `[]` when none, absent, malformed or unreadable. */
export async function readOpencodeServers(
    vault: string,
): Promise<OpencodeSavedServerSetting[]> {
    return read(vault, data => withKeys(vault, data).data)
}

/** The same as `.settings` has them, for writing them back: a key there is only said to be set. */
export const savedOpencodeServers = (vault: string): Promise<OpencodeSavedServerSetting[]> => read(vault, data => data)

async function read(vault: string, keyed: (data: Record<string, unknown>) => Record<string, unknown>): Promise<OpencodeSavedServerSetting[]> {
    try {
        const res = await readSettings(vault)
        const chat = keyed(res?.data ?? {}).chat as { opencodeServers?: unknown } | undefined
        return parseOpencodeServers(chat?.opencodeServers)
    } catch {
        return []
    }
}
