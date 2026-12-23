// Housekeeping for the per-vault Codex homes, `~/.bismuth/daemon/codex/<id>/` (codexHomeDir in
// daemon/codexSession.ts): the homes of vaults the machine no longer knows are deleted, and a login
// kept inside a vault, where an older build put the home, is deleted.
import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { VAULT_REGISTRY_TTL_MS } from '../../../core/src/daemonState.ts'

/** The directory name codexHomeDir gives a home; anything else in the folder is not ours. */
const HOME_ID = /^[0-9a-f]{16}$/

/** Newest modification time of `dir` and everything in it, symlinks not followed. Throws when any
 *  part cannot be read, so a home that cannot be judged is kept. */
async function newestChange(dir: string): Promise<number> {
    let newest = (await lstat(dir)).mtimeMs
    for (const e of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, e.name)
        newest = Math.max(
            newest,
            e.isDirectory()
                ? await newestChange(path)
                : (await lstat(path)).mtimeMs,
        )
    }
    return newest
}

/**
 * Delete the Codex homes of removed vaults. `known` holds the ids of every registered vault, or is
 * null when the registry could not be read, which deletes nothing. A home holds that vault's Codex
 * sessions, so one no registered vault owns still stays until nothing in it has changed for as long
 * as the registry itself keeps an unused vault. Returns the ids it deleted. Never throws.
 */
export async function pruneCodexHomes(
    codexDir: string,
    known: ReadonlySet<string> | null,
    now: number = Date.now(),
): Promise<string[]> {
    if (known === null) return []
    const removed: string[] = []
    const entries = await readdir(codexDir, { withFileTypes: true }).catch(
        () => [],
    )
    for (const e of entries) {
        if (!e.isDirectory() || !HOME_ID.test(e.name) || known.has(e.name))
            continue
        const home = join(codexDir, e.name)
        try {
            if (now - (await newestChange(home)) < VAULT_REGISTRY_TTL_MS)
                continue
            await rm(home, { recursive: true }) // removes the auth.json link, never its target
            removed.push(e.name)
        } catch (err) {
            console.warn(`Could not prune the Codex home ${home}: ${err}`)
        }
    }
    return removed
}

/**
 * Delete the login in `<vault>/.daemon/codex`, where people sync and snapshot it. It is never taken
 * over: a vault can come from someone else, and a planted login would send that vault's prompts to
 * their account. The daemon reads the login `codex login` makes. The rest of the folder (old Codex
 * sessions) stays. A `.daemon` or `codex` that is a link points at files that are not the vault's
 * and is left alone. Returns whether there was a login; throws only when it is still there.
 */
export async function clearVaultCodexLogin(
    daemonDir: string,
): Promise<boolean> {
    const old = join(daemonDir, 'codex')
    for (const dir of [daemonDir, old]) {
        const st = await lstat(dir).catch(() => null)
        if (!st?.isDirectory()) return false
    }
    const login = join(old, 'auth.json')
    const st = await lstat(login).catch(() => null)
    if (!st || st.isDirectory()) return false
    await rm(login)
    await rmdir(old).catch(() => {}) // only when nothing else is in it
    return true
}
