// core/src/fileLock.ts
// One change at a time, in any process, of a small file that Bismuth keeps on this machine: the app, the `bismuth` CLI and
// the daemon each read it, change it and write it back. For a caller that cannot wait for a promise; the notes of a vault
// have a lock of their own (noteWriteLock.ts).
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const WAIT_MS = 5_000
/** A lock older than this was left by a process that is gone: a change takes milliseconds. */
const STALE_MS = 10_000

const ownerOf = (lock: string): string | undefined => {
    try {
        return readFileSync(lock, 'utf8')
    } catch {
        return undefined
    }
}

const isStale = (lock: string): boolean => {
    const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs
    return made !== undefined && Date.now() - made > STALE_MS
}

/** Makes `lock` hold `owner`; false when there is one. */
function take(lock: string, owner: string): boolean {
    try {
        writeFileSync(lock, owner, { flag: 'wx', mode: 0o600 })
        return true
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        return false
    }
}

/** Removes a stale `lock`. One process at a time looks and removes, so none removes the lock that another took since. */
function clearStale(lock: string, owner: string): void {
    const clearing = `${lock}.clearing`
    if (!take(clearing, owner)) {
        if (isStale(clearing)) rmSync(clearing, { force: true, recursive: true })
        return
    }
    try {
        if (isStale(lock)) rmSync(lock, { force: true, recursive: true })
    } finally {
        if (ownerOf(clearing) === owner) rmSync(clearing, { force: true })
    }
}

/** Runs `work` as the only one that changes `file`. Throws `held` when the lock cannot be had. */
export function withFileLock<T>(file: string, held: string, work: () => T): T {
    const lock = `${file}.lock`
    const owner = randomUUID()
    mkdirSync(dirname(lock), { recursive: true, mode: 0o700 })
    const until = Date.now() + WAIT_MS
    while (!take(lock, owner)) {
        if (isStale(lock)) clearStale(lock, owner)
        if (Date.now() > until) throw new Error(held)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
    try {
        return work()
    } finally {
        if (ownerOf(lock) === owner) rmSync(lock, { force: true })
    }
}
