// The vaults this machine knows: the list in `<daemon folder>/vaults.json`. daemon.ts writes it; what only reads it
// imports this module, which needs nothing of the daemon's.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isLink } from '@bismuth/memory'
import { bismuthHome } from './bismuthHome'

/** The daemon's machine-level identity dir: BISMUTH_DAEMON_DIR env, else ~/.bismuth/daemon. */
export function daemonMachineDir(): string {
    return (
        process.env.BISMUTH_DAEMON_DIR || bismuthHome('daemon')
    )
}

/** One parsed `vaults.json` array element: the vault root, plus a stamp ONLY when the element
 *  carried one inline. `lastSeenISO` is "" for the canonical plain-string shape — the only shape
 *  daemon.ts ever WRITES. */
export interface VaultRegistryEntry {
    path: string
    lastSeenISO: string
}

/**
 * Normalize one raw `vaults.json` array element, tolerating a `{path,lastSeenISO}` object
 * alongside the canonical plain string. Returns null for anything else (malformed) so the caller
 * can drop it — never throws.
 *
 * The object shape is READ-ONLY LEGACY: a pre-release build of the stamp feature briefly wrote it
 * before it was moved to the sidecar (see `vaultsSeenFile`, daemon.ts). Accepting it lets any machine
 * that ran such a build migrate back to strings on the next boot, carrying its stamps into the
 * sidecar instead of dropping them. Nothing writes it again.
 */
export function normalizeVaultEntry(raw: unknown): VaultRegistryEntry | null {
    if (typeof raw === 'string')
        return raw ? { path: raw, lastSeenISO: '' } : null
    if (raw && typeof raw === 'object') {
        const path = (raw as Record<string, unknown>).path
        const lastSeenISO = (raw as Record<string, unknown>).lastSeenISO
        if (typeof path === 'string' && path) {
            return {
                path,
                lastSeenISO: typeof lastSeenISO === 'string' ? lastSeenISO : '',
            }
        }
    }
    return null
}

/** Every vault root in the machine-level `vaults.json` registry, in file order. Empty when the file is absent. Throws
 *  when it is there and cannot be read whole, or is a link to nothing, for a check that must not miss a vault. */
export function readRegisteredVaultRoots(home: string = daemonMachineDir()): string[] {
    let text: string
    try {
        text = readFileSync(join(home, 'vaults.json'), 'utf8')
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT' && !isLink(join(home, 'vaults.json'))) return []
        throw e
    }
    const parsed: unknown = JSON.parse(text)
    const entries = Array.isArray(parsed) ? parsed.map(normalizeVaultEntry) : [null]
    if (entries.includes(null)) throw new Error('vaults.json does not hold a list of vaults')
    return [...new Set(entries.map(e => e!.path))]
}

/** {@link readRegisteredVaultRoots}, with what can be read of a malformed file, or nothing. Never throws. */
export function registeredVaultRoots(home: string = daemonMachineDir()): string[] {
    try {
        const parsed = JSON.parse(readFileSync(join(home, 'vaults.json'), 'utf8'))
        if (!Array.isArray(parsed)) return []
        return [
            ...new Set(
                parsed
                    .map(normalizeVaultEntry)
                    .filter((e): e is VaultRegistryEntry => e !== null)
                    .map(e => e.path),
            ),
        ]
    } catch {
        return []
    }
}
