// The name a chat goes under before and after its session exists: the daemon's name, else the
// provider's own persona (chatSession resolves the same chain), never a hardwired Claude.
import { providerPersona, type ChatProviderChoice } from './chatProvider'

export function personaLabel(
    daemonName: string | null | undefined,
    provider: ChatProviderChoice,
): string {
    return daemonName ?? providerPersona(provider)
}
