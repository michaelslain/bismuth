// core/src/atomicWrite.ts
// The ONE temp-then-rename write. A reader (the daemon, the CLI, a second core) racing the writer
// sees either the old file or the new one, never a torn half. The caller owns `mkdir` of the parent
// dir and any try/catch — this throws on failure, after removing its tmp file.
import { constants, existsSync, lstatSync, realpathSync, writeFileSync, renameSync, unlinkSync, type BigIntStats } from 'node:fs'
import { chmod, copyFile, link, lstat, open, rename as fsRename, stat, unlink } from 'node:fs/promises'
import { createError } from './error'
import { basename, dirname, join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { checkOutsideWrite } from './outsideWrite'

export type AtomicWriteOptions = {
    /** File mode, applied when the tmp file is CREATED. The rename moves that same inode onto the
     *  destination, so the mode survives regardless of the destination's prior permissions. */
    mode?: number
    /** Put the bytes on the disk before the rename, and the rename before returning, so writes that
     *  follow each other also survive a power cut in that order. */
    sync?: boolean
}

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

export function writeFileAtomicSync(
    file: string,
    data: string | Uint8Array,
    opts: AtomicWriteOptions = {},
): void {
    checkOutsideWrite(file, { replaces: true, own: true })
    const tmp = tmpPath(file)
    try {
        writeFileSync(tmp, data, { mode: opts.mode, flag: 'wx' })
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

/** Opens a tmp file made here again, and nothing that a script has put in its place: a link is not followed. */
const TMP_AGAIN = constants.O_WRONLY | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0)

/** Sets the mode of a tmp file made here, no link followed. Windows changes it by name. */
async function chmodTmp(tmp: string, mode: number): Promise<void> {
    if (process.platform === 'win32') return chmod(tmp, mode)
    const fh = await open(tmp, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
        await fh.chmod(mode)
    } finally {
        await fh.close()
    }
}

/** `again`: the tmp file is there already, and gets this mode once it is written. */
async function writeTmp(tmp: string, data: string | Uint8Array, opts: AtomicWriteOptions, again?: { mode: number }): Promise<BigIntStats> {
    const fh = await open(tmp, again ? TMP_AGAIN : 'wx', opts.mode)
    try {
        await fh.writeFile(data)
        if (again) await (process.platform === 'win32' ? chmod(tmp, again.mode) : fh.chmod(again.mode))
        if (opts.sync) await fh.sync()
        return await fh.stat({ bigint: true })
    } finally {
        await fh.close()
    }
}

/** Whether the entry at `path`, no link followed, is the file `was`. */
function isFile(path: string, was: BigIntStats): boolean {
    const now = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    return !!now && now.dev === was.dev && now.ino === was.ino
}

/** Put the entries of `file`'s folder on the disk. Best effort: some file systems cannot sync a folder. */
async function syncDir(file: string): Promise<void> {
    const fh = await open(dirname(file), 'r').catch(() => null)
    await fh?.sync().catch(() => {})
    await fh?.close()
}

/** Create `file` with `data`, whole or not at all; false when there is one already. A drive without hard
 *  links (exFAT, some network shares) gets it written in place, so a reader there may see part of it. */
export async function createFileAtomic(
    file: string,
    data: string | Uint8Array,
    opts: { mode?: number } = {},
): Promise<boolean> {
    checkOutsideWrite(file, { replaces: true, own: true })
    const tmp = tmpPath(file)
    try {
        await writeTmp(tmp, data, { ...opts, sync: true })
        await link(tmp, file).catch(async e => {
            if ((e as { code?: string }).code === 'EEXIST') throw e
            const fh = await open(file, 'wx', opts.mode)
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
    checkOutsideWrite(file, { replaces: true, own: true })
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

/** `r+` for a file that is there, so one renamed meanwhile is not made again (ENOENT). */
async function writeInPlace(
    file: string,
    data: string | Uint8Array,
    flag: 'w' | 'r+',
    { mode, isStill }: { mode?: number; isStill?: () => boolean } = {},
): Promise<void> {
    const fh = await open(file, flag, mode)
    try {
        // what was opened is the file that was asked about, whatever a script leads its folder to
        if (isStill && !(isFile(file, await fh.stat({ bigint: true })) && isStill())) throw changed()
        await fh.truncate()
        await fh.writeFile(data)
        await fh.sync()
    } finally {
        await fh.close()
    }
}

const gone = () => createError('ENOENT', 'moved or deleted while it was being saved')
const changed = () => createError('ESTALE', 'changed or replaced while it was being saved', 409)

/** Give a person's file new contents, the old ones whole until the new ones are: a full disk, a crash or a
 *  power cut in the middle leaves the old file. The file keeps its name as the disk spells it, its mode and, on
 *  a Mac, its Finder tags and creation date; a symlink keeps pointing at the file that gets the contents.
 *
 *  Written in place, as an editor without this would, where a replacement would cost more than it protects: a
 *  file with a second hard link (the other name would keep the old contents), a folder that takes no temp file,
 *  and a Mac disk that cannot clone (the tags would be lost at every save).
 *
 *  Fails with ENOENT, and writes nothing, when the file loses its name while the new contents are written, or
 *  with `mustExist` has none to start with. `mode` is for a file this makes; one that is there keeps its own.
 *
 *  `isStill` is asked in the last moment whether `file` is the one the contents are for; it must be a real path. On
 *  false, or when a script has led its folder elsewhere since, this fails with ESTALE and writes nothing. */
export async function replaceFileAtomic(
    file: string,
    data: string | Uint8Array,
    opts: { mustExist?: boolean; mode?: number; isStill?: () => boolean } = {},
): Promise<void> {
    checkOutsideWrite(file, { own: true })
    const old = await stat(file).catch(e => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
    })
    if (!old) {
        if (opts.mustExist) throw gone()
        // a symlink to nothing is written through, which makes the file it names
        if (await lstat(file).catch(() => null)) return writeInPlace(file, data, 'w', { mode: opts.mode })
        return writeFileAtomic(file, data, { sync: true, mode: opts.mode })
    }
    const { isStill } = opts
    const real = realpathSync.native(file)
    if (isStill && real !== file) throw changed()
    if (old.nlink > 1) return writeInPlace(real, data, 'r+', { isStill })
    const tmp = tmpPath(real)
    const mode = old.mode & 0o7777
    try {
        try {
            if (process.platform === 'darwin') await copyFile(real, tmp, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL)
            else await (await open(tmp, 'wx', mode | 0o200)).close()
            // a copy of a read-only file cannot be written yet, and a disk that refuses any mode is told apart here
            await chmodTmp(tmp, mode | 0o200)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw e
            return await writeInPlace(real, data, 'r+', { isStill })
        }
        const written = await writeTmp(tmp, data, { sync: true }, { mode })
        // Renamed or deleted since: taking its name now would leave two notes, each with half of the work.
        // Both sync: a hop to another thread between them is long enough for a rename to land there.
        if (!existsSync(real)) throw gone()
        // The new contents lie beside the file they are for, so a folder swapped after this has none to rename.
        if (isStill && !(isStill() && isFile(tmp, written))) throw changed()
        renameWithRetrySync(tmp, real)
        await syncDir(real)
    } finally {
        await unlink(tmp).catch(() => {})
    }
}
