// A `bismuth move` of a file open in a running app's tab: the app learns of the move before the file
// moves, so it saves pending edits to the old path and repoints the tab, as its own rename does.
// Without this the app sees only a delete and a create.
import { relative } from 'node:path'
import { resolveRunRegistryBase } from '../../core/src/runRegistry'
import { resolveInVault } from '../../core/src/files'
import { normaliseBasePath } from '../../core/src/gcal/manifest'
import { DEFAULT_COMMAND_TIMEOUT_MS } from '../../core/src/uiControl'
import { tryCall } from './http'

/** The vault-relative path the move itself acts on, the way the app's tabs hold it: an absolute
 *  path inside the vault, `./`, `..` segments and backslashes resolve exactly as the move does. */
export const tabPath = (vault: string, p: string): string =>
    relative(vault, resolveInVault(vault, normaliseBasePath(p))).replace(/\\/g, '/')

/**
 * Tell every window of the app running on `vault` that `from` is moving to `to`, and wait for each to
 * save and repoint its tabs. Silent and quick when no app runs on this vault (only a run record for
 * this exact vault counts, never a guess at another core). Resolves false when a window did not
 * confirm, so the caller can warn that its unsaved edits may land at the old path.
 */
export async function tellAppMoved(vault: string, from: string, to: string): Promise<boolean> {
    const base = resolveRunRegistryBase(vault)
    if (!base) return true
    const windows = await tryCall(base, 'GET', '/ui/windows', undefined, 1500)
    // No core listening means no app to tell; a core that is up but does not list its windows
    // may hold unsaved edits.
    if ('unreachable' in windows) return true
    if (!('value' in windows) || !Array.isArray(windows.value)) return false
    // Core gives a window DEFAULT_COMMAND_TIMEOUT_MS to answer; wait past it so core's own answer
    // (ok or not) arrives rather than a client-side timeout.
    const answers = await Promise.all(
        (windows.value as { id?: unknown }[])
            .filter(w => typeof w.id === 'string')
            .map(w =>
                tryCall(base, 'POST', '/ui/command', {
                    windowId: w.id,
                    action: 'path-moved',
                    args: { from: tabPath(vault, from), to: tabPath(vault, to) },
                }, DEFAULT_COMMAND_TIMEOUT_MS + 2000),
            ),
    )
    return answers.every(a => 'value' in a && (a.value as { ok?: unknown } | null)?.ok !== false)
}
