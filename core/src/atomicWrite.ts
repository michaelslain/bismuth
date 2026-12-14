// core/src/atomicWrite.ts
// The ONE temp-then-rename write. A reader (the daemon, the CLI, a second core) racing the writer
// sees either the old file or the new one, never a torn half. The caller owns `mkdir` of the parent
// dir and any try/catch — this throws on failure, after removing its tmp file.
import { writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { writeFile, rename as fsRename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export type AtomicWriteOptions = {
    /** File mode, applied when the tmp file is CREATED. The rename moves that same inode onto the
     *  destination, so the mode survives regardless of the destination's prior permissions. */
    mode?: number
}

let seq = 0

// Windows refuses a rename over a file another process holds open, for a moment: a virus scanner,
// the search indexer, a reader mid-read. It reports EPERM (sometimes EACCES or EBUSY). The hold is
// short, so retry briefly with backoff, then fail with the original error. Elsewhere a rename over
// an open file succeeds, so those platforms never retry and never wait.
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320]

export type RenameRetryOptions = {
    platform?: NodeJS.Platform
    delaysMs?: number[]
}

const retryable = (e: unknown, platform: NodeJS.Platform): boolean =>
    platform === 'win32' && RENAME_RETRY_CODES.has((e as NodeJS.ErrnoException)?.code ?? '')

function sleepSync(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function renameWithRetrySync(
    from: string,
    to: string,
    rename: (from: string, to: string) => void = renameSync,
    opts: RenameRetryOptions = {},
): void {
    const platform = opts.platform ?? process.platform
    const delays = opts.delaysMs ?? RENAME_RETRY_DELAYS_MS
    for (let i = 0; ; i++) {
        try {
            return rename(from, to)
        } catch (e) {
            const delay = delays[i]
            if (delay === undefined || !retryable(e, platform)) throw e
            sleepSync(delay)
        }
    }
}

export async function renameWithRetry(
    from: string,
    to: string,
    rename: (from: string, to: string) => Promise<void> = fsRename,
    opts: RenameRetryOptions = {},
): Promise<void> {
    const platform = opts.platform ?? process.platform
    const delays = opts.delaysMs ?? RENAME_RETRY_DELAYS_MS
    for (let i = 0; ; i++) {
        try {
            return await rename(from, to)
        } catch (e) {
            const delay = delays[i]
            if (delay === undefined || !retryable(e, platform)) throw e
            await new Promise(r => setTimeout(r, delay))
        }
    }
}

/** Unique per pid + call, so concurrent writes to one file in one process never share a tmp. Dot-prefixed in
 *  the destination's directory, so the vault tree walk (which skips dot-entries) never lists a tmp file. */
function tmpPath(file: string): string {
    return join(dirname(file), `.${basename(file)}.${process.pid}.${seq++}.tmp`)
}

export function writeFileAtomicSync(
    file: string,
    data: string | Uint8Array,
    opts: AtomicWriteOptions = {},
): void {
    const tmp = tmpPath(file)
    try {
        writeFileSync(
            tmp,
            data,
            opts.mode === undefined ? undefined : { mode: opts.mode },
        )
        renameWithRetrySync(tmp, file)
    } catch (e) {
        try {
            unlinkSync(tmp)
        } catch {
            /* never created, or already renamed */
        }
        throw e
    }
}

export async function writeFileAtomic(
    file: string,
    data: string | Uint8Array,
    opts: AtomicWriteOptions = {},
): Promise<void> {
    const tmp = tmpPath(file)
    try {
        await writeFile(
            tmp,
            data,
            opts.mode === undefined ? undefined : { mode: opts.mode },
        )
        await renameWithRetry(tmp, file)
    } catch (e) {
        await unlink(tmp).catch(() => {})
        throw e
    }
}
