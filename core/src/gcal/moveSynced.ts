import { checkMove, deleteEntry, moveEntry, trashPathFor } from '../files'
import { carryFolderRules, type CarriedFolderRules } from '../movedFolderRules'
import { withSyncLock } from './lock'
import { readdirSync, statSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import { holdNote, noteLockName, vaultRelative } from '../noteWriteLock'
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
 * A folder's AI visibility rule, icon and property set move with it (movedFolderRules.ts), the folders under it
 * included; `rules` is the same change for settings held in memory, null when nothing followed.
 * Throws RULE_NOT_MOVED, with nothing moved, when a visibility rule cannot follow. Throws SyncLocked while another process syncs, and EEXIST when a destination key is occupied.
 */
export async function moveEntrySynced(
    vault: string,
    from: string,
    to: string,
    opts: RekeyOpts = {},
): Promise<{ rules: CarriedFolderRules['apply'] | null }> {
    const f = normalise(from)
    const t = normalise(to)
    const rules = isFolder(vault, f) ? await carryRules(vault, f, t) : null
    try {
        await moveHeld(vault, f, t, opts)
    } catch (e) {
        if (rules && !takenByAnother(vault, f, t)) await rules.undo()
        throw e
    }
    // The folder has moved, so a failure here is not the move's: an entry left on the old path hides
    // nothing less.
    await rules?.done().catch(e => console.error('[move] could not clear the old folder entries', e))
    return { rules: rules && rules.apply }
}

/** Whether another move put a folder at `to` first: the rule there is that folder's then. In a rename that
 *  only changes case, `to` opens the folder still at `from`. */
function takenByAnother(vault: string, from: string, to: string): boolean {
    const [a, b] = [entryAt(vault, from), entryAt(vault, to)]
    return !!b && !(a && a.dev === b.dev && a.ino === b.ino)
}

/** What the disk has at `rel`, or null when nothing opens there. */
function entryAt(vault: string, rel: string): Stats | null {
    try {
        return statSync(join(vault, vaultRelative(vault, rel)))
    } catch {
        return null
    }
}

const isFolder = (vault: string, rel: string): boolean => entryAt(vault, rel)?.isDirectory() ?? false

function carryRules(vault: string, f: string, t: string) {
    checkMove(vault, f, t) // a move that cannot happen writes nothing
    return carryFolderRules(vault, vaultRelative(vault, f), vaultRelative(vault, t))
}

function moveHeld(vault: string, f: string, t: string, opts: RekeyOpts): Promise<void> {
    // Under the note's hold, so a save that read `from` cannot write it back after it left: its write
    // waits, finds the file gone and follows the move (app/src/editor/bufferSaver.ts).
    return holdEntry(vault, f, () => moveEntrySyncedNow(vault, f, t, opts))
}

/** What a read-and-write-back can hold: text the app reads and writes whole. A binary is only ever
 *  replaced, so holding each one would buy nothing and cost a lock file and timer apiece. */
const HELD_KIND = /\.(md|base\.jsonl|base|sheet|draw|json|jsonl|txt|canvas)$/i

/** Every file under `rel` (itself, when it is a file) that a writer may hold, vault-relative. */
function filesUnder(vault: string, rel: string): string[] {
    try {
        if (!statSync(join(vault, rel)).isDirectory()) return [rel]
        const names = readdirSync(join(vault, rel), { recursive: true }) as string[]
        return names
            .map(n => `${rel}/${n.replace(/\\/g, '/')}`)
            .filter(r => {
                if (!HELD_KIND.test(r)) return false
                try {
                    return statSync(join(vault, r)).isFile()
                } catch {
                    return false
                }
            })
    } catch {
        return [rel] // gone: the move or delete reports it
    }
}

/** Run `work` holding `rel` and, for a folder, every file under it, so a read-and-write-back of any
 *  of them already under way lands first and none starts until `work` is done. Holds are taken in
 *  one order (by lock name), and a writer holds one note at a time, so two of these never wait on
 *  each other in a circle. */
async function holdEntry<T>(vault: string, path: string, work: () => Promise<T>): Promise<T> {
    // an absolute path into the vault is listed and held as the vault-relative one it names
    const rel = vaultRelative(vault, path)
    const byName = new Map<string, string>()
    for (const r of [rel, ...filesUnder(vault, rel)]) byName.set(noteLockName(r), r)
    const order = [...byName.keys()].sort().map(n => byName.get(n)!)
    const step = (i: number): Promise<T> => (i === order.length ? work() : holdNote(vault, order[i], () => step(i + 1), { ordersOnly: true }))
    return step(0)
}

async function moveEntrySyncedNow(vault: string, f: string, t: string, opts: RekeyOpts): Promise<void> {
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
    // Under the hold of every file it takes away, as a move is: a write already under way lands
    // first instead of bringing the note back after it went to the trash.
    return holdEntry(vault, p, () => deleteEntrySyncedNow(vault, p, opts))
}

/** `deleteEntrySynced` for a caller that already holds the file at `path` (`holdNote`): taking the
 *  hold again would wait for the caller's own. */
export function deleteHeldEntrySynced(vault: string, path: string, opts: RekeyOpts = {}): Promise<{ trashPath: string }> {
    return deleteEntrySyncedNow(vault, normalise(path), opts)
}

async function deleteEntrySyncedNow(vault: string, p: string, opts: RekeyOpts): Promise<{ trashPath: string }> {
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
