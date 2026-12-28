// core/src/tmpFile.ts
// The temp file beside a file that is replaced, and the rename that puts it in place.
import { createHash, randomBytes } from 'node:crypto'
import { renameSync } from 'node:fs'
import { rename as fsRename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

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

/** Waits without letting anything else in this process run. */
export function sleepSync(ms: number): void {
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

/** Stands for a file's name in its temp file's, whatever case or accent form it is spelled in. */
export function tmpKey(name: string): string {
    return createHash('sha1').update(name.normalize('NFC').toUpperCase()).digest('hex').slice(0, 16)
}

/** Random, so concurrent writes to one file never share a tmp and no script can put a link at the name first.
 *  Dot-prefixed in the destination's directory, so the vault tree walk (which skips dot-entries) never lists a tmp
 *  file. Short whatever the file is called, so a name as long as the disk allows can still be saved. In digits:
 *  `daemonRuns/userWrites.ts` and the doctor know a tmp file by its form. */
export function tmpPath(file: string): string {
    return join(dirname(file), `.${tmpKey(basename(file))}.${process.pid}.${randomBytes(8).readBigUInt64BE()}.tmp`)
}
