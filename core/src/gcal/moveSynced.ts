import { createError } from '../error'
import { checkMove, deleteEntry, LOCK_POLL_MS, LOCK_WAIT_MS, lockedIn, moveEntry, trashPathFor } from '../files'
import { RefusedMove, type BeforeRename } from '../guardedRename'
import { carryFileThemes } from '../settings'
import { carryFolderRules, type CarriedFolderRules } from '../movedFolderRules'
import { withSyncLock } from './lock'
import { readdirSync, realpathSync, statSync, type Dirent, type Stats } from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'
import { checkedMove, holdNote, lockFileName, NOTE_LOCK_DIR, noteLockName, vaultRelative } from '../noteWriteLock'
import {
    movedSyncPairs,
    normaliseBasePath as normalise,
    rekeyPairsUnlocked,
    type RekeyOpts,
} from './manifest'

/** `beforeRename` is a test seam: it runs between the checks and each rename. */
type SyncedOpts = RekeyOpts & { beforeRename?: BeforeRename }

/**
 * Move a vault entry and carry the Google sync state of every synced base under it. With nothing
 * synced under `from` this is a plain `moveEntry` (no lock, no gcal dir). Otherwise the re-key and
 * the move run under ONE sync lock, and a move that fails puts the manifest back exactly.
 * A folder's AI visibility rule, icon and property set move with it (movedFolderRules.ts), the folders under it
 * included; `rules` is the same change for settings held in memory, null when nothing followed.
 * So does a theme a file has of its own, once the move is over; where it cannot, the file shows the app's.
 * Throws RULE_NOT_MOVED, with nothing moved, when a visibility rule cannot follow. Throws SyncLocked while another process syncs, and EEXIST when a destination key is occupied.
 */
export async function moveEntrySynced(
    vault: string,
    from: string,
    to: string,
    opts: SyncedOpts = {},
): Promise<{ rules: CarriedFolderRules['apply'] | null }> {
    const f = normalise(from)
    const t = normalise(to)
    const rules = isFolder(vault, f) ? await carryRules(vault, f, t) : null
    try {
        await moveHeld(vault, f, t, opts)
    } catch (e) {
        if (rules && !takenByAnother(vault, f, t)) await rules.undo()
        await rulesFollow(vault, f, t, e)
        throw e
    }
    // The folder has moved, so a failure here is not the move's: an entry left on the old path hides
    // nothing less.
    await rules?.done().catch(e => console.error('[move] could not clear the old folder entries', e))
    await themesFollow(vault, f, t)
    return { rules: rules && rules.apply }
}

/** Looks only, so a theme that cannot follow stops nothing. */
async function themesFollow(vault: string, from: string, to: string): Promise<void> {
    await carryFileThemes(vault, vaultRelative(vault, from), vaultRelative(vault, to)).catch(e =>
        console.error(`[move] the theme of ${from} did not follow it to ${to}`, e),
    )
}

/** Where a refused move or delete left the entry `from`, vault-relative; undefined when it is where it was, or outside.
 *  A refusal can also be about a file that goes along with it, or about the way back from `to`. */
function leftAt(vault: string, from: string, to: string | undefined, e: unknown): string | undefined {
    if (!(e instanceof RefusedMove)) return undefined
    const isOf = (path: string | undefined) => path !== undefined && e.from === normalise(vaultRelative(vault, path))
    const at = isOf(from) ? e.nowAt : isOf(to) ? (e.nowAt ?? e.from) : undefined
    return at === undefined || isAbsolute(at) ? undefined : at
}

/** Gives the folder that a refused move or delete left under another name the rules it had as `from`. Those stay as
 *  well: another folder may have taken that name, and a rule too many hides nothing less. */
async function rulesFollow(vault: string, from: string, to: string | undefined, e: unknown): Promise<void> {
    const at = leftAt(vault, from, to, e)
    if (at === undefined || !isFolder(vault, at)) return
    await carryFolderRules(vault, vaultRelative(vault, from), at).catch(err => console.error(`[move] ${at} does not have the rules of ${from}`, err))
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

function moveHeld(vault: string, f: string, t: string, opts: SyncedOpts): Promise<void> {
    // The trash too, which takes ink or a companion note left at the new name.
    // Under the note's hold, so a save that read `from` cannot write it back after it left: its write
    // waits, finds the file gone and follows the move (app/src/editor/bufferSaver.ts).
    return holdEntry(vault, f, othersDone => checkedMove(vault, [f, t, trashPathFor(t)], () => moveEntrySyncedNow(vault, f, t, opts, othersDone)))
}

/** What a read-and-write-back can hold: text the app reads and writes whole. A binary is only ever
 *  replaced, so holding each one would buy nothing and cost a lock file and timer apiece. */
const HELD_KIND = /\.(md|base\.jsonl|base|sheet|draw|json|jsonl|txt|canvas)$/i

/** How many entries are looked at through the links in a folder. Each file found is held by a lock file of its own, and a
 *  script can have links lead to one folder thousands of times. */
const MAX_LINKED_ENTRIES = 20_000

/** As many links as a system follows in one name at the most. */
const MAX_LINKS = 64

/** Every file under `rel` (itself, when it is a file) that a writer may hold, vault-relative: all by their own names,
 *  and by those that links in the folder give them, up to {@link MAX_LINKED_ENTRIES}. A link that the name goes through
 *  already is not entered again, nor one to a folder around this one or around the vault. `all` is false when there
 *  were more. */
function filesUnder(vault: string, rel: string): { files: string[]; all: boolean } {
    let start: string
    let root: string
    try {
        if (!statSync(join(vault, rel)).isDirectory()) return { files: [rel], all: true }
        start = realpathSync(join(vault, rel))
        root = realpathSync(vault)
    } catch {
        return { files: [rel], all: true } // gone: the move or delete reports it
    }
    const isAround = (folder: string) => [start, root].some(p => p === folder || p.startsWith(folder.endsWith(sep) ? folder : folder + sep))
    const files: string[] = []
    const links: { name: string; real: string; through: string[] }[] = []
    /** Goes through the folder `real` by the name `top`, which goes through the links `through`, as long as `left`
     *  lasts, and notes the links in it. */
    const walk = (top: string, real: string, through: string[], left: number): number => {
        const folders = [{ name: top, real }]
        for (let at = folders.pop(); at; at = folders.pop())
            for (const entry of entriesOf(at.real)) {
                if (left-- <= 0) return 0
                const name = `${at.name}/${entry.name}`
                const path = join(at.real, entry.name)
                if (entry.isDirectory()) folders.push({ name, real: path })
                else if (entry.isFile()) files.push(name)
                else if (entry.isSymbolicLink() && through.length < MAX_LINKS && !through.includes(path)) {
                    try {
                        const to = statSync(path)
                        if (to.isFile()) files.push(name)
                        else if (to.isDirectory() && !isAround(realpathSync(path))) links.push({ name, real: realpathSync(path), through: [...through, path] })
                    } catch {
                        // it leads nowhere
                    }
                }
            }
        return left
    }
    walk(rel, start, [], Infinity)
    let left = MAX_LINKED_ENTRIES
    // it grows meanwhile
    for (const { name, real, through } of links) if ((left = walk(name, real, through, left)) <= 0) break
    return { files: files.filter(f => HELD_KIND.test(f)), all: left > 0 }
}

function entriesOf(folder: string): Dirent[] {
    try {
        return readdirSync(folder, { withFileTypes: true })
    } catch {
        return [] // gone, or closed to this process
    }
}

const NO_WAIT = async () => {}

/** Stands for a note that every move past {@link MAX_LINKED_ENTRIES} holds, one move at a time. */
const LARGE_MOVE = '.daemon/locks/large-move'

/** Waits until nobody holds a note but by the names `held`. A lock file does not say which note it is for, so where not
 *  every name could be held, each write under way may be one in the folder. */
async function othersDone(vault: string, held: string[]): Promise<void> {
    const own = new Set(held.map(lockFileName))
    const deadline = Date.now() + LOCK_WAIT_MS
    while (lockedIn(vault, NOTE_LOCK_DIR).some(n => !own.has(n))) {
        if (Date.now() > deadline) throw createError('FILE_LOCKED', 'a note is being written: try again in a moment', 503)
        await new Promise(r => setTimeout(r, LOCK_POLL_MS))
    }
}

/** Run `work` holding `rel` and, for a folder, every file under it, so a read-and-write-back of any
 *  of them already under way lands first and none starts until `work` is done. Holds are taken in
 *  one order (by lock name), and a writer holds one note at a time, so two of these never wait on
 *  each other in a circle. `work` awaits what it is given right before it moves anything. */
async function holdEntry<T>(vault: string, path: string, work: (othersDone: () => Promise<void>) => Promise<T>): Promise<T> {
    // an absolute path into the vault is listed and held as the vault-relative one it names
    const rel = vaultRelative(vault, path)
    const byName = new Map<string, string>()
    const { files, all } = filesUnder(vault, rel)
    for (const r of [rel, ...files]) byName.set(noteLockName(r), r)
    const order = [...byName.keys()].sort().map(n => byName.get(n)!)
    if (!all) byName.set(LARGE_MOVE, LARGE_MOVE)
    const wait = all ? NO_WAIT : () => othersDone(vault, [...byName.keys()])
    const step = (i: number): Promise<T> => (i === order.length ? work(wait) : holdNote(vault, order[i], () => step(i + 1), { ordersOnly: true }))
    // before any note: two that wait for everybody else would wait for each other
    return all ? step(0) : holdNote(vault, LARGE_MOVE, () => step(0), { ordersOnly: true })
}

async function moveEntrySyncedNow(vault: string, f: string, t: string, opts: SyncedOpts, othersDone: () => Promise<void>): Promise<void> {
    const pairs = movedSyncPairs(vault, f, t, opts)
    if (pairs.length === 0) {
        await othersDone()
        moveEntry(vault, f, t, opts.beforeRename)
        return
    }
    await withSyncLock(async () => {
        await othersDone()
        withStateMoved(vault, f, t, pairs, opts, () => moveEntry(vault, f, t, opts.beforeRename))
    }, opts.home)
}

/** Re-keys `pairs` and runs `move`, which takes the entry away from `from`. When it throws, the state is back as it was,
 *  or goes where the refused entry is by then: another file may have the old name. The caller holds the sync lock. */
function withStateMoved<T>(vault: string, from: string, to: string | undefined, pairs: Array<[string, string]>, opts: RekeyOpts, move: () => T): T {
    const r = rekeyPairsUnlocked(vault, pairs, opts)
    try {
        return move()
    } catch (e) {
        r.restore()
        const at = leftAt(vault, from, to, e)
        try {
            if (at !== undefined) rekeyPairsUnlocked(vault, movedSyncPairs(vault, from, at, opts), opts)
        } catch (err) {
            console.error(`[move] the Google sync state of ${from} did not follow it to ${at}`, err)
        }
        throw e
    }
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
    opts: SyncedOpts = {},
): Promise<{ trashPath: string }> {
    const p = normalise(path)
    // Under the hold of every file it takes away, as a move is: a write already under way lands
    // first instead of bringing the note back after it went to the trash.
    const gone = await holdEntry(vault, p, othersDone => checkedMove(vault, [p, trashPathFor(p)], () => deleteEntrySyncedNow(vault, p, opts, othersDone)))
    await themesFollow(vault, p, gone.trashPath)
    return gone
}

/** `deleteEntrySynced` for a caller that already holds the file at `path` (`holdNote`): taking the
 *  hold again would wait for the caller's own. */
export async function deleteHeldEntrySynced(vault: string, path: string, opts: SyncedOpts = {}): Promise<{ trashPath: string }> {
    const p = normalise(path)
    const gone = await checkedMove(vault, [p, trashPathFor(p)], () => deleteEntrySyncedNow(vault, p, opts, NO_WAIT))
    await themesFollow(vault, p, gone.trashPath)
    return gone
}

async function deleteEntrySyncedNow(vault: string, p: string, opts: SyncedOpts, othersDone: () => Promise<void>): Promise<{ trashPath: string }> {
    try {
        return await trashEntry(vault, p, opts, othersDone)
    } catch (e) {
        await rulesFollow(vault, p, undefined, e)
        throw e
    }
}

async function trashEntry(vault: string, p: string, opts: SyncedOpts, othersDone: () => Promise<void>): Promise<{ trashPath: string }> {
    const trashPath = trashPathFor(p)
    const pairs = movedSyncPairs(vault, p, trashPath, opts)
    // nothing is re-keyed to the name yet, so a clash may take the next one
    if (pairs.length === 0) {
        await othersDone()
        return deleteEntry(vault, p, undefined, opts.beforeRename)
    }
    return withSyncLock(async () => {
        await othersDone()
        return withStateMoved(vault, p, undefined, pairs, opts, () => deleteEntry(vault, p, trashPath, opts.beforeRename))
    }, opts.home)
}
