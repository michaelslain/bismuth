// core/src/noteWriteLock.ts
// One note's writes, one at a time, across every process that writes the vault: a save checks the
// note and then replaces it, a task toggle reads the note and writes it back, and a jot appended in
// between would be lost. The app's server, the `bismuth` CLI and the daemon are separate processes,
// so a hold is two locks: a queue within this process, then a lock file the other processes see
// (`FileAccess.lock`, a file under `.daemon/locks/`). The iPad's backend runs in the app's own
// process and has no lock file; the queue alone covers it.
//
// Every writer that reads a note and writes it back whole runs its read and its write inside one
// `holdNote`. A holder never takes the same note again: the second hold would wait for the first.
//
// No static import of node or Bun here: the iPad's in-process backend loads this module.

import { AppError } from './error'
import { getFileAccess } from './fileAccess'

/** Where the lock files live, vault-relative. `.daemon/*` is outside the backup and the watcher. */
export const NOTE_LOCK_DIR = '.daemon/locks'

/** How often a running holder renews its lock file, well inside the 10 s after which another
 *  process takes a lock over as its holder's. A machine asleep renews nothing, which is the case
 *  the takeover is for. */
const RENEW_MS = 3_000

const held = new Map<string, Promise<unknown>>()

/** The holds that run right now in this process, by note, each with its `stillHeld`. */
const running = new Map<string, () => boolean>()

const holdKey = (root: string, rel: string) => `${root.replace(/[\\/]+$/, '')}\0${noteLockName(vaultRelative(root, rel))}`

/** The code of the error a write gets when its hold was taken over. */
export const HOLD_LOST = 'HOLD_LOST'

/** Throws when this process holds the note and another took the hold over: it stalled for over 10 s (the machine slept),
 *  so what it read may be out of date. `writeNote` asks this before every write. A note nobody here holds passes. */
export function checkHoldKept(root: string, rel: string): void {
    if (running.size === 0 || running.get(holdKey(root, rel))?.() !== false) return
    throw new AppError(HOLD_LOST, `${rel} may have been changed by another writer while this one was stopped, so nothing was saved; try again`, 503)
}

/** The newest hold of the note asked for in this process, settled once it is over; undefined with none
 *  left. It changes when another asks, so a test can tell that a request has got as far as waiting. */
export const lastHold = (root: string, rel: string): Promise<unknown> | undefined => held.get(holdKey(root, rel))

/** `rel` as one spelling per note: forward slashes, no `.` or empty segments, `..` resolved, Unicode
 *  composed and lower-cased. A disk that tells case apart then has two notes share one hold, which
 *  only orders their writes; never one note under two holds. */
export function noteLockName(rel: string): string {
    const parts: string[] = []
    for (const seg of rel.split(/[\\/]+/)) {
        if (seg === '' || seg === '.') continue
        if (seg === '..') parts.pop()
        else parts.push(seg)
    }
    return parts.join('/').normalize('NFC').toLowerCase()
}

/** `rel` inside `root` when it is an absolute path into the vault (the CLI takes either), else
 *  `rel` as given: both spellings of a note name one hold. */
export function vaultRelative(root: string, rel: string): string {
    // only an absolute path is made relative: a relative one is the vault's own already
    if (!/^([\\/]|[A-Za-z]:[\\/])/.test(rel)) return rel
    const r = root.replace(/[\\/]+$/, '')
    if (!r) return rel
    const fold = (s: string) => s.replace(/\\/g, '/').normalize('NFC').toLowerCase()
    const fr = fold(r)
    if (!fold(rel).startsWith(`${fr}/`)) return rel
    // the names as given: a disk may tell case apart
    return rel.split(/[\\/]/).slice(fr.split('/').length).join('/')
}

/** Two 32-bit FNV-1a hashes of `s` (different seeds) as 16 hex digits: a lock file name with no
 *  path in it, the same in every process. A collision only has two notes share a lock. */
export function lockFileName(s: string): string {
    let a = 0x811c9dc5
    let b = 0x01000193 ^ 0x5bd1e995
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        a = Math.imul(a ^ c, 0x01000193)
        b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15)
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

/** A lock that could not even be made (a vault folder that cannot hold `.daemon`, a read-only
 *  disk) is skipped, so a note there behaves as it did before locks: the queue still orders this
 *  process's writes. A lock held by another process past the wait is an error the caller sees. */
function lockUnavailable(e: unknown): boolean {
    const code = (e as { code?: unknown })?.code
    return code === 'ENOENT' || code === 'EROFS' || code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR'
}

/** Holds the note's lock file while `work` runs, renewing it; runs `work` without one where there
 *  is no lock file to take. */
async function underFileLock<T>(root: string, key: string, work: (stillHeld: () => boolean) => Promise<T>): Promise<T> {
    const files = await getFileAccess()
    if (!files.lock) return work(() => true)
    let started = false
    try {
        return await files.lock(root, `${NOTE_LOCK_DIR}/${lockFileName(key)}`, async stillHeld => {
            started = true
            const renew = setInterval(() => void stillHeld(), RENEW_MS)
            const at = `${root.replace(/[\\/]+$/, '')}\0${key}`
            running.set(at, stillHeld)
            try {
                return await work(stillHeld)
            } finally {
                clearInterval(renew)
                if (running.get(at) === stillHeld) running.delete(at)
            }
        })
    } catch (e) {
        if (started || !lockUnavailable(e)) throw e
        return work(() => true)
    }
}

/** Throws for a path that may not be written, or renamed or deleted for `moves`. What it returns is called once that is
 *  done. */
type CheckHold = (root: string, rel: string, opts: { moves: boolean }) => Promise<(() => void) | void>

let checkHold: CheckHold | undefined

/** Have this process run `check` on every note it holds to write, once it holds it and before any work on it. What `check`
 *  throws, the caller of {@link holdNote} gets. An agent's `bismuth` refuses a note this way (linkedWrite.ts). Undefined for
 *  no check, as in a process that works for the person. */
export function checkEveryHold(check: CheckHold | undefined): void {
    checkHold = check
}

/** Runs each of `checks` before a command writes anything, so that the person is asked once about every place it needs
 *  their yes for: a refusal for want of one is thrown when all of them ran, any other at once. */
export async function askTogether(checks: (() => unknown)[]): Promise<void> {
    let refused: { error: unknown } | undefined
    for (const check of checks)
        try {
            await check()
        } catch (error) {
            if ((error as { code?: unknown } | null)?.code !== 'OUTSIDE_VAULT') throw error
            refused ??= { error }
        }
    if (refused) throw refused.error
}

/** The checks, for {@link askTogether}, of the notes `rels` that a command is about to hold one after another. None in a
 *  process that works for the person. */
export function holdChecks(root: string, rels: string[]): (() => Promise<void>)[] {
    const check = checkHold
    return check ? rels.map(rel => async () => (await check(root, rel, { moves: false }))?.()) : []
}

/** Run `work`, which renames or deletes the entries `rels`, or with `moves` false makes or replaces them, once each passed the check of {@link checkEveryHold}. */
export async function checkedMove<T>(root: string, rels: string[], work: () => T | Promise<T>, { moves = true } = {}): Promise<T> {
    const releases: ((() => void) | void)[] = []
    try {
        if (checkHold) for (const rel of rels) releases.push(await checkHold(root, rel, { moves }))
        return await work()
    } finally {
        for (const release of releases) release?.()
    }
}

/** Run `work` once every earlier holder of this note, in this process and in any other, is done.
 *  `stillHeld()` answers whether this process still has the note's lock file; it is false only after
 *  this process stalled over 10 s (the machine slept) and another took the lock over. `writeNote` then
 *  refuses the note by itself ({@link checkHoldKept}); a holder that writes in another way asks. */
export function holdNote<T>(
    root: string,
    rel: string,
    work: (stillHeld: () => boolean) => Promise<T>,
    /** `work` does not write through `rel`: the hold only keeps others from it meanwhile. */
    { ordersOnly = false }: { ordersOnly?: boolean } = {},
): Promise<T> {
    const name = noteLockName(vaultRelative(root, rel))
    const key = holdKey(root, rel)
    const check = ordersOnly ? undefined : checkHold
    const lock = () =>
        underFileLock(root, name, async stillHeld => {
            const release = await check?.(root, rel, { moves: false })
            try {
                return await work(stillHeld)
            } finally {
                release?.()
            }
        })
    // before the lock, which makes a file, and again under it: a link can be led elsewhere during the wait
    const locked = check
        ? async () => {
              const release = await check(root, rel, { moves: false })
              release?.()
              return lock()
          }
        : lock
    const run = (held.get(key) ?? Promise.resolve()).then(locked, locked)
    const settled = run.catch(() => {})
    held.set(key, settled)
    void settled.then(() => {
        if (held.get(key) === settled) held.delete(key)
    })
    return run
}
