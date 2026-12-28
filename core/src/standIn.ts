// Work in a folder that cannot be exchanged for another meanwhile. A path is looked up anew by every call, so a script
// that swaps a folder for a link between a check and what follows it has the two reach different places. A process
// that stands in a folder keeps that very folder, whatever its path leads to by then, and the system says where it is.
import { closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { parse, resolve } from 'node:path'
import { renameWithRetrySync, tmpPath } from './atomicWrite'

/** Run `work` with this process standing in `dir`, so that a bare file name there is one in that folder. It is given
 *  the folder's real place. A bare folder name is one in the folder already stood in, whatever its path leads to by
 *  then; the `work` around it does nothing more after that, since the way back goes by path. Undefined when `dir` cannot be entered. `work` must not wait for anything: the rest of the
 *  process would stand there too. */
export function standIn<T>(dir: string, work: (real: string) => T): T | undefined {
    const top = parse(resolve(dir)).root
    let back = top
    try {
        back = process.cwd()
    } catch {
        // the folder this process was started in is gone
    }
    try {
        process.chdir(dir)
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
            process.chdir(top)
        }
    }
}

/** How often a read starts over when the file was replaced under it, as each write of a state does. */
const READ_TRIES = 5

/** The text of the file `name` in the folder this process stands in; throws for a link. */
export const readHere = (name: string): string => openHere(name).text

export type OpenedHere = {
    text: string
    /** What the system says of the very file that was read. */
    stat: BigIntStats
    /** Whether the file certainly has had no other name since it was opened. False as well for one that changed in the last
     *  moment, which can be asked again. */
    isAlone: () => boolean
}

/** How long ago a file must have changed for a change since to show in its time, which a system may keep in steps. */
export const SETTLED_MS = 100

/** Whether the file `name`, seen as `stat` when it was opened, has had that name alone. A script can take the name away
 *  before the count of names is read, with the file open, and the count is then that of the other name alone. Such a
 *  change of names sets the time of the file, so one that has the name again and an old, unchanged time had none. */
function isStillAlone(name: string, stat: BigIntStats): boolean {
    const now = lstatSync(name, { bigint: true, throwIfNoEntry: false })
    if (!now || now.ino !== stat.ino || now.dev !== stat.dev) return false
    return stat.nlink === 1n && now.nlink === 1n && now.ctimeNs === stat.ctimeNs && Number(now.ctimeMs) < Date.now() - SETTLED_MS
}

/** {@link readHere}, with what tells whose file it is. */
export function openHere(name: string): OpenedHere {
    for (let i = 0; i < READ_TRIES; i++) {
        const seen = lstatSync(name, { bigint: true })
        if (!seen.isFile()) throw new Error(`${name} is not a file`)
        const fd = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
        try {
            const stat = fstatSync(fd, { bigint: true })
            // Windows has no O_NOFOLLOW, so a link put there since shows by the file it leads to
            if (constants.O_NOFOLLOW || (stat.ino === seen.ino && stat.dev === seen.dev)) {
                const text = readFileSync(fd, 'utf8')
                return { text, stat, isAlone: () => isStillAlone(name, stat) }
            }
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
