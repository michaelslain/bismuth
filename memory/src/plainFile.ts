// Reads a file that may have been left in a vault by anything. A named pipe answers only once something writes to it,
// so a plain read of one never ends: here it is an error at once.
import { closeSync, constants, fstatSync, openSync, readFileSync, statSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'

/** Does not wait for the other end of a pipe. Windows has no pipes in a folder, and no such flag. */
export const NO_WAIT = constants.O_NONBLOCK ?? 0

/** The code of the error for something that is neither a file nor a folder: a named pipe, a socket, a device. */
export const NOT_A_FILE = 'ENOTAFILE'

type Kind = { isFile: () => boolean; isDirectory: () => boolean }

/** Whether something of this kind holds no text to read, such as a named pipe. */
export const isNoFile = (at: Kind): boolean => !at.isFile() && !at.isDirectory()

function refuseNoFile(path: string, at: Kind): void {
    if (isNoFile(at)) throw Object.assign(new Error(`"${path}" is a named pipe or a device, not a file`), { code: NOT_A_FILE })
}

/** Throws at once when `path` is neither a file nor a folder, for a caller that reads it in its own way after this.
 *  Something missing passes: the read that follows says so. */
export function checkPlain(path: string): void {
    const at = statSync(path, { throwIfNoEntry: false })
    if (at) refuseNoFile(path, at)
}

/** Opens `path` to read it. Throws at once for something that is neither a file nor a folder. */
export async function openPlain(path: string, flags = 0): Promise<FileHandle> {
    const file = await open(path, constants.O_RDONLY | NO_WAIT | flags)
    try {
        refuseNoFile(path, await file.stat())
        return file
    } catch (e) {
        await file.close()
        throw e
    }
}

/** The bytes of the file at `path`, as `readFile` gives them, a folder's error included. */
export async function readPlainBytes(path: string): Promise<Buffer> {
    const file = await openPlain(path)
    try {
        return await file.readFile()
    } finally {
        await file.close()
    }
}

/** The text of the file at `path`, as `readFile` gives it, a folder's error included. */
export const readPlain = async (path: string): Promise<string> => (await readPlainBytes(path)).toString('utf8')

/** The bytes of the file at `path`, for a caller that cannot wait. */
export function readPlainBytesSync(path: string): Buffer {
    const fd = openSync(path, constants.O_RDONLY | NO_WAIT)
    try {
        refuseNoFile(path, fstatSync(fd))
        return readFileSync(fd)
    } finally {
        closeSync(fd)
    }
}

/** {@link readPlain} for a caller that cannot wait. */
export const readPlainSync = (path: string): string => readPlainBytesSync(path).toString('utf8')
