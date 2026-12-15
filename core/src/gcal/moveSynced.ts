import { deleteEntry, moveEntry, trashPathFor } from '../files'
import { withSyncLock } from './lock'
import {
    movedSyncPairs,
    normaliseBasePath as normalise,
    rekeyPairsUnlocked,
    type RekeyOpts,
} from './manifest'

/**
 * Move a vault entry and carry the Google sync state of every synced base under it. With nothing
 * synced under `from` this is a plain `moveEntry` (no lock, no gcal dir). Otherwise the re-key and
 * the move run under ONE sync lock, and a move that fails puts the manifest back exactly.
 * Throws SyncLocked while another process syncs, and EEXIST when a destination key is occupied.
 */
export async function moveEntrySynced(
    vault: string,
    from: string,
    to: string,
    opts: RekeyOpts = {},
): Promise<void> {
    const f = normalise(from)
    const t = normalise(to)
    const pairs = movedSyncPairs(vault, f, t, opts)
    if (pairs.length === 0) {
        moveEntry(vault, f, t)
        return
    }
    await withSyncLock(async () => {
        const r = rekeyPairsUnlocked(vault, pairs, opts)
        try {
            moveEntry(vault, f, t)
        } catch (e) {
            r.restore()
            throw e
        }
    }, opts.home)
}

/**
 * Delete a vault entry to the trash and carry the Google sync state of every synced base under it
 * to its `.trash/` path, so a later restore (`moveEntrySynced(trashPath, to)`) finds the state to
 * re-key to wherever the base ends up. Without this the delete orphans the state at the old path
 * and the restored base syncs as a new one, duplicating its events. With nothing synced under
 * `path` this is a plain `deleteEntry`. Throws SyncLocked while another process syncs.
 */
export async function deleteEntrySynced(
    vault: string,
    path: string,
    opts: RekeyOpts = {},
): Promise<{ trashPath: string }> {
    const p = normalise(path)
    const trashPath = trashPathFor(p)
    const pairs = movedSyncPairs(vault, p, trashPath, opts)
    // nothing is re-keyed to the name yet, so a clash may take the next one
    if (pairs.length === 0) return deleteEntry(vault, p)
    return withSyncLock(async () => {
        const r = rekeyPairsUnlocked(vault, pairs, opts)
        try {
            return deleteEntry(vault, p, trashPath)
        } catch (e) {
            r.restore()
            throw e
        }
    }, opts.home)
}
