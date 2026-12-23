// Keeps a vault's link fixes coming: with each refresh the daemon runs
// `bismuth links suggest --if-shown --fast --limit 20 --json`, which asks the vault's ai, on the fast
// tier, for fixes to up to 20 problems (one turn): broken links first, untried ones first, only for
// problems a `links` base in the vault shows, never an ignored one or one that has a fix. `--if-shown`
// makes it a no-op for a vault with no such base, so no ai is called. The CLI owns the feature; the
// daemon only schedules it.
import { runVaultCli, type VaultCliDeps } from './vaultCli'

const running = new Set<string>()

export const LINK_REFRESH_ARGS = ['links', 'suggest', '--if-shown', '--fast', '--limit', '20', '--json']

export type LinkFixRefreshDeps = VaultCliDeps

/** Refresh one vault's link fixes; null when there is no CLI or a refresh for the vault is running. */
export async function refreshLinkFixes(root: string, deps: LinkFixRefreshDeps = {}): Promise<string | null> {
    return runVaultCli(LINK_REFRESH_ARGS, running, root, deps)
}
