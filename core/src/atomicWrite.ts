// core/src/atomicWrite.ts
// The ONE temp-then-rename write. A reader (the daemon, the CLI, a second core) racing the writer
// sees either the old file or the new one, never a torn half. The caller owns `mkdir` of the parent
// dir and any try/catch — this throws on failure, after removing its tmp file.
import { closeSync, constants, copyFileSync, existsSync, fchmodSync, fstatSync, fsyncSync, ftruncateSync, linkSync, lstatSync, openSync, realpathSync, writeFileSync, unlinkSync, type BigIntStats } from 'node:fs'
import { chmod, copyFile, link, lstat, open, stat, unlink } from 'node:fs/promises'
import { createError } from './error'
import { dirname } from 'node:path'
import { atChecked, knowMade, mustMake, openAt, ownsEveryName, takenMeanwhile } from './checkedWrite'
import { renameWithRetry, renameWithRetrySync, tmpPath } from './tmpFile'
import { tellWrite, worksForAgent, type CheckOptions } from './outsideWrite'

export type AtomicWriteOptions = {
    /** File mode, applied when the tmp file is CREATED. The rename moves that same inode onto the
     *  destination, so the mode survives regardless of the destination's prior permissions. */
    mode?: number
    /** Put the bytes on the disk before the rename, and the rename before returning, so writes that
     *  follow each other also survive a power cut in that order. */
    sync?: boolean
    /** How the write is checked in a process that works for an agent (outsideWrite.ts). */
    check?: CheckOptions
}

/** The check of a writer that Bismuth's own files go through too, and whose callers check a path a command names. */
const OWN: CheckOptions = { replaces: true, own: true }

export { renameWithRetry, renameWithRetrySync, tmpKey, tmpPath, type RenameRetryOptions } from './tmpFile'

export function writeFileAtomicSync(
    file: string,
    data: string | Uint8Array,
    opts: AtomicWriteOptions = {},
): void {
    atChecked(file, opts.check ?? OWN, at => replaceHere(at, data, opts))
}

function unlinkTmp(tmp: string): void {
    try {
        unlinkSync(tmp)
    } catch {
        /* never created, or already renamed */
    }
}

/** Writes the tmp file `tmp`, which is not there yet. */
function writeTmpSync(tmp: string, data: string | Uint8Array, { mode, sync }: AtomicWriteOptions): void {
    const fd = openSync(tmp, 'wx', mode)
    try {
        writeFileSync(fd, data)
        if (sync) fsyncSync(fd)
    } finally {
        closeSync(fd)
    }
}

/** Write `name` whole or not at all, by its path or by its name in the folder this process stands in. A link there is
 *  replaced, not followed. A name that nothing had when the write was checked must still be so. */
export function replaceHere(name: string, data: string | Uint8Array, opts: AtomicWriteOptions = {}): void {
    tellWrite(name)
    if (mustMake(name)) {
        if (!createHere(name, data, { mode: opts.mode, whole: true })) throw takenMeanwhile(name)
        return
    }
    const tmp = tmpPath(name)
    try {
        writeTmpSync(tmp, data, opts)
        renameWithRetrySync(tmp, name)
    } catch (e) {
        unlinkTmp(tmp)
        throw e
    }
    if (opts.sync) syncDirSync(name)
}

/** {@link syncDir} without waiting. */
function syncDirSync(file: string): void {
    try {
        const fd = openSync(dirname(file), 'r')
        try {
            fsyncSync(fd)
        } finally {
            closeSync(fd)
        }
    } catch {
        /* some file systems cannot sync a folder */
    }
}

/** {@link createFileAtomic} in the folder this process stands in; a link there counts as taken. `whole`: on a drive
 *  without hard links the name is looked at first and then taken, for a file that must not be read half done. */
export function createHere(name: string, data: string | Uint8Array, { mode, whole = false }: { mode?: number; whole?: boolean } = {}): boolean {
    tellWrite(name)
    const tmp = tmpPath(name)
    try {
        writeTmpSync(tmp, data, { mode, sync: true })
        try {
            linkSync(tmp, name)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw e
            if (whole) {
                if (lstatSync(name, { throwIfNoEntry: false })) return false
                renameWithRetrySync(tmp, name)
                syncDirSync(name)
                return true
            }
            try {
                writeTmpSync(name, data, { mode, sync: true })
            } catch (e) {
                // a full disk leaves part of it, under a name that is there only since this call
                if ((e as NodeJS.ErrnoException).code !== 'EEXIST') unlinkTmp(name)
                throw e
            }
        }
        syncDirSync(name)
        return true
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
        throw e
    } finally {
        unlinkTmp(tmp)
    }
}

/** Whether the file that a write is for is still the one its contents were made from. Given `at`, the entry that is about
 *  to be replaced, that must be it too. */
export type IsStill = (at?: BigIntStats) => boolean

/** {@link replaceFileAtomic} in the folder this process stands in, where a write was checked to land. */
function replaceKeeping(name: string, data: string | Uint8Array, opts: { mustExist?: boolean; mode?: number; isStill?: IsStill }): void {
    const old = lstatSync(name, { throwIfNoEntry: false })
    if (old && mustMake(name)) throw takenMeanwhile(name)
    if (!old) {
        if (opts.mustExist) throw gone()
        return replaceHere(name, data, { sync: true, mode: opts.mode })
    }
    /** Whether `it` has its name here, and is the file that the contents are for. */
    const isStillIt = (it: BigIntStats | undefined): boolean => !opts.isStill || (!!it && isFile(name, it) && opts.isStill(it))
    const overwrite = (at: string, mode?: number) => {
        const fd = openAt(at, true, constants.O_RDWR)
        try {
            if (at === name && !isStillIt(fstatSync(fd, { bigint: true }))) throw changed()
            ftruncateSync(fd)
            writeFileSync(fd, data)
            if (mode !== undefined) fchmodSync(fd, mode)
            fsyncSync(fd)
        } finally {
            closeSync(fd)
        }
    }
    // a second name in the vault keeps the same text; one outside it keeps the old text, and this one gets a file of its own
    if (!old.isFile() || (old.nlink > 1 && ownsEveryName(name))) return overwrite(name)
    const tmp = tmpPath(name)
    const mode = old.mode & 0o7777
    try {
        try {
            if (process.platform === 'darwin') {
                copyFileSync(name, tmp, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL)
                knowMade(tmp)
            } else closeSync(openAt(tmp, true, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode | 0o200))
            const fd = openAt(tmp, true, constants.O_RDONLY)
            try {
                fchmodSync(fd, mode | 0o200)
            } finally {
                closeSync(fd)
            }
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw e
            return overwrite(name)
        }
        overwrite(tmp, mode)
        if (!existsSync(name)) throw gone()
        if (!isStillIt(lstatSync(name, { bigint: true, throwIfNoEntry: false }))) throw changed()
        renameWithRetrySync(tmp, name)
        syncDirSync(name)
    } finally {
        unlinkTmp(tmp)
    }
}

/** Opens a tmp file made here again, and nothing that a script has put in its place: a link is not followed. */
const TMP_AGAIN = constants.O_RDWR | (constants.O_NOFOLLOW ?? 0)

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
        if (again) await fh.truncate() // not a flag of the open: Windows refuses it without O_CREAT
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
    opts: { mode?: number; check?: CheckOptions } = {},
): Promise<boolean> {
    if (worksForAgent()) return atChecked(file, opts.check ?? OWN, at => createHere(at, data, { mode: opts.mode }))
    tellWrite(file)
    const tmp = tmpPath(file)
    try {
        await writeTmp(tmp, data, { ...opts, sync: true })
        await link(tmp, file).catch(async e => {
            if ((e as { code?: string }).code === 'EEXIST') throw e
            const fh = await open(file, 'wx', opts.mode)
            try {
                await fh.writeFile(data)
                await fh.sync()
            } catch (e) {
                // a full disk leaves part of it, under a name that is there only since this call
                await unlink(file).catch(() => {})
                throw e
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
    if (worksForAgent()) return writeFileAtomicSync(file, data, opts)
    tellWrite(file)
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
    { mode, isStill }: { mode?: number; isStill?: IsStill } = {},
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
    opts: { mustExist?: boolean; mode?: number; isStill?: IsStill; check?: CheckOptions } = {},
): Promise<void> {
    if (worksForAgent()) {
        const stood = atChecked(file, opts.check ?? { own: true }, (at, stands) => stands && (replaceKeeping(at, data, opts), true))
        // a place outside every vault, which only the person's own setup names
        if (stood) return
    }
    tellWrite(file)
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
