// Work in a folder that cannot be exchanged for another meanwhile. A path is looked up anew by every call, so a script
// that swaps a folder for a link between a check and what follows it has the two reach different places. A process
// that stands in a folder keeps that very folder, whatever its path leads to by then, and the system says where it is.
import { closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { parse, resolve } from 'node:path'
import { renameWithRetrySync, tmpPath } from './atomicWrite'

/** Run `work` with this process standing in `dir`, so that a bare file name there is one in that folder. It is given
 *  the folder's real place. Undefined when `dir` cannot be entered. `work` must not wait for anything: the rest of the
 *  process would stand there too. */
export function standIn<T>(dir: string, work: (real: string) => T): T | undefined {
    const to = resolve(dir)
    let back = parse(to).root
    try {
        back = process.cwd()
    } catch {
        // the folder this process was started in is gone
    }
    try {
        process.chdir(to)
    } catch {
        return undefined
    }
    try {
        // not process.cwd(), which on Windows is the path that was entered, links and all
        return work(realpathSync.native('.'))
    } finally {
        try {
            process.chdir(back)
        } catch {
            process.chdir(parse(to).root)
        }
    }
}

/** How often a read starts over when the file was replaced under it, as each write of a state does. */
const READ_TRIES = 5

/** The text of the file `name` in the folder this process stands in; throws for a link. */
export function readHere(name: string): string {
    for (let i = 0; i < READ_TRIES; i++) {
        const seen = lstatSync(name, { bigint: true })
        if (!seen.isFile()) throw new Error(`${name} is not a file`)
        const fd = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
        try {
            // Windows has no O_NOFOLLOW, so a link put there since shows by the file it leads to
            const open = constants.O_NOFOLLOW ? seen : fstatSync(fd, { bigint: true })
            if (open.ino === seen.ino && open.dev === seen.dev) return readFileSync(fd, 'utf8')
        } finally {
            closeSync(fd)
        }
    }
    throw new Error(`${name} was replaced at each try`)
}

/** Make the file `name` in the folder this process stands in, whole or not at all; false when that name is taken, a
 *  link included. On a drive without hard links the name is looked at
 *  first and then taken, since a file written in place would be read half done. */
export function createHere(name: string, data: string): boolean {
    const isTaken = (e: unknown) => (e as NodeJS.ErrnoException).code === 'EEXIST'
    const tmp = tmpPath(name)
    try {
        writeFileSync(tmp, data, { flag: 'wx' })
        try {
            linkSync(tmp, name)
        } catch (e) {
            if (isTaken(e)) return false
            if (lstatSync(name, { throwIfNoEntry: false })) return false
            renameWithRetrySync(tmp, name)
        }
        return true
    } catch (e) {
        if (isTaken(e)) return false
        throw e
    } finally {
        try {
            unlinkSync(tmp)
        } catch {
            /* never created, or renamed */
        }
    }
}

/** Write `name` in the folder this process stands in, whole or not at all. A link there is replaced, not followed. */
export function replaceHere(name: string, data: string): void {
    const tmp = tmpPath(name)
    try {
        writeFileSync(tmp, data, { flag: 'wx' })
        renameWithRetrySync(tmp, name)
    } catch (e) {
        try {
            unlinkSync(tmp)
        } catch {
            /* never created, or already renamed */
        }
        throw e
    }
}
