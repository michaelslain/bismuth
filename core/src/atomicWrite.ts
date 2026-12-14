// core/src/atomicWrite.ts
// The ONE temp-then-rename write. A reader (the daemon, the CLI, a second core) racing the writer
// sees either the old file or the new one, never a torn half. The caller owns `mkdir` of the parent
// dir and any try/catch — this throws on failure, after removing its tmp file.
import { writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { link, open, rename as fsRename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export type AtomicWriteOptions = {
    /** File mode, applied when the tmp file is CREATED. The rename moves that same inode onto the
     *  destination, so the mode survives regardless of the destination's prior permissions. */
    mode?: number
    /** Put the bytes on the disk before the rename, and the rename before returning, so writes that
     *  follow each other also survive a power cut in that order. */
    sync?: boolean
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

async function writeTmp(tmp: string, data: string | Uint8Array, opts: AtomicWriteOptions): Promise<void> {
    const fh = await open(tmp, 'w', opts.mode)
    try {
        await fh.writeFile(data)
        if (opts.sync) await fh.sync()
    } finally {
        await fh.close()
    }
}

/** Put the entries of `file`'s folder on the disk. Best effort: some file systems cannot sync a folder. */
async function syncDir(file: string): Promise<void> {
    const fh = await open(dirname(file), 'r').catch(() => null)
    await fh?.sync().catch(() => {})
    await fh?.close()
}

/** Create `file` with `data`, whole or not at all; false when there is one already. A drive without hard
 *  links (exFAT, some network shares) gets it written in place, so a reader there may see part of it. */
export async function createFileAtomic(file: string, data: string | Uint8Array): Promise<boolean> {
    const tmp = tmpPath(file)
    try {
        await writeTmp(tmp, data, { sync: true })
        await link(tmp, file).catch(async e => {
            if ((e as { code?: string }).code === 'EEXIST') throw e
            const fh = await open(file, 'wx')
            try {
                await fh.writeFile(data)
                await fh.sync()
            } finally {
                await fh.close()
            }
        })
        await syncDir(file)
        return true
    } catch (e) {
        if ((e as { code?: string }).code === 'EEXIST') return false
        throw e
    } finally {
        await unlink(tmp).catch(() => {})
    }
}

export async function writeFileAtomic(
    file: string,
    data: string | Uint8Array,
    opts: AtomicWriteOptions = {},
): Promise<void> {
    const tmp = tmpPath(file)
    try {
        await writeTmp(tmp, data, opts)
        await renameWithRetry(tmp, file)
        if (opts.sync) await syncDir(file)
    } catch (e) {
        await unlink(tmp).catch(() => {})
        throw e
    }
}
