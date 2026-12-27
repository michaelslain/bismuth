// app/src/chat/providerVersion.ts — what ProviderBar shows for a provider, as plain functions.
import type { ProviderStatus } from '../../../core/src/agentBackends/providerUpdates'

/** `2.1.290 → 2.1.316` when a newer version exists, else the installed one. */
export function versionText(s: ProviderStatus): string {
    if (!s.installed) return 'not installed'
    const version = s.version ?? 'unknown version'
    return s.newer && s.latest ? `${version} → ${s.latest}` : version
}

/** The version's tooltip: whether it is the newest. */
export function versionNote(s: ProviderStatus, checked: boolean): string | undefined {
    if (!s.installed || s.updating) return undefined
    if (!checked) return 'checking for a newer version'
    if (!s.latest) return 'could not check for a newer version'
    return s.newer ? `${s.latest} is out` : 'the newest version'
}

/** A path with the home folder written `~`. */
export function shortPath(path: string): string {
    return path.replace(/^(?:\/(?:Users|home)\/[^/]+|[A-Z]:\\Users\\[^\\]+)(?=[/\\])/, '~')
}
