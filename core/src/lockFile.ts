// core/src/lockFile.ts
// A lock as a file: who may take it, when its holder counts as dead, and how a dead one is taken over so that no two
// processes hold it. `withFileLock` (files.ts) holds one in a vault for async work; `withLockSync` holds one in the
// machine folder for work that waits for nothing.
import { linkSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { renameWithRetrySync } from './atomicWrite'

const LOCK_STALE_MS = 10_000

/** Whether a refused create of the lock file means it is busy. Besides an existing lock (EEXIST),
 *  Windows refuses a create with EPERM or EACCES while a released lock is still being deleted or a
 *  scanner holds it open: the lock is about to be free, so the caller waits as for a held one. */
export function lockCreateBusy(e: unknown, platform: NodeJS.Platform = process.platform): boolean {
    const code = (e as NodeJS.ErrnoException)?.code
    return code === 'EEXIST' || (platform === 'win32' && (code === 'EPERM' || code === 'EACCES'))
}

/** A lock whose holder is taken for dead: last touched over 10 s ago, or dated over 10 s ahead (the
 *  clock was set back since). Throws when the file is gone. */
export const lockIsStale = (path: string): boolean => Math.abs(Date.now() - statSync(path).mtimeMs) > LOCK_STALE_MS

/** Deletes the lock at `path` only when `mine` holds for the very file removed: it is renamed to a
 *  unique name first, which one process alone can do, and checked there. A file that fails the check
 *  (another process swapped in a new lock since the caller looked) is put back, unless a third has
 *  locked in between. Returns whether a lock was deleted. */
export function removeLock(path: string, mine: (aside: string) => boolean): boolean {
    const aside = `${path}.${crypto.randomUUID()}`
    try {
        // retried on Windows, where a scanner or indexer holding the lock file refuses the rename for
        // a moment; a refusal left the lock to go stale, and every waiter waited the 10 s
        renameWithRetrySync(path, aside)
    } catch {
        return false // released or taken over meanwhile
    }
    const ok = mine(aside)
    if (!ok) {
        try {
            linkSync(aside, path)
        } catch {
            /* a third process holds the lock now: the displaced holder's stillHeld says so */
        }
    }
    try {
        unlinkSync(aside)
    } catch {
        /* a leftover under a name nobody looks for */
    }
    return ok
}

/** Removes the stale lock at `path`; false when it is not stale, or another process is doing this.
 *  Waiters meet a stale lock together, so one at a time may remove it, under a guard file, and looks
 *  again once it has the guard: a lock a faster waiter just took is fresh and stays. */
export function takeOverLock(path: string, beforeRemove?: () => void): boolean {
    const guard = `${path}.takeover`
    try {
        writeFileSync(guard, '', { flag: 'wx' })
    } catch {
        try {
            // left by a process that died holding it
            if (lockIsStale(guard)) removeLock(guard, lockIsStale)
        } catch {
            /* gone meanwhile */
        }
        return false
    }
    try {
        if (!lockIsStale(path)) return false
        beforeRemove?.()
        return removeLock(path, lockIsStale)
    } catch {
        return false // released meanwhile
    } finally {
        rmSync(guard, { force: true })
    }
}

/** Runs `work` while this process alone holds the lock file `path`, whose folder is there. `isHeld` says whether the lock
 *  is still ours: one that stalls past the stale time loses it, so `work` asks right before it writes over anything.
 *  Undefined, and `work` never ran, when the lock cannot be had within `waitMs`; the thread is held up that long. */
export function withLockSync<T>(path: string, waitMs: number, work: (isHeld: () => boolean) => T): { result: T } | undefined {
    const token = `${process.pid} ${crypto.randomUUID()}`
    const textOf = (file: string): string | undefined => {
        try {
            return readFileSync(file, 'utf8')
        } catch {
            return undefined // gone
        }
    }
    const isOurs = (file: string): boolean => textOf(file) === token
    const until = Date.now() + waitMs
    for (;;) {
        try {
            writeFileSync(path, token, { flag: 'wx', mode: 0o600 })
            break
        } catch (e) {
            if (!lockCreateBusy(e)) {
                // the folder takes no file, or a full disk took this one and not its text: it is empty then, and ours
                removeLock(path, at => isOurs(at) || token.startsWith(textOf(at) ?? '-'))
                return undefined
            }
        }
        let isStale = false
        try {
            isStale = lockIsStale(path)
        } catch {
            /* released meanwhile */
        }
        if (isStale && takeOverLock(path)) continue
        if (Date.now() > until) return undefined
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
    try {
        return { result: work(() => isOurs(path)) }
    } finally {
        if (isOurs(path)) removeLock(path, isOurs)
    }
}
