// The vault's `chat.provider` setting, as written: undefined when `.settings` names none.
import { readSettings } from './settings'

export async function chatProviderOf(vault: string): Promise<unknown> {
    return ((await readSettings(vault))?.data?.chat as { provider?: unknown } | undefined)?.provider
}
