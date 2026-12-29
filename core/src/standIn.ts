// Work in a folder that cannot be exchanged for another meanwhile. A path is looked up anew by every call, so a script
// that swaps a folder for a link between a check and what follows it has the two reach different places. A process
// that stands in a folder keeps that very folder, whatever its path leads to by then, and the system says where it is.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync, type BigIntStats } from 'node:fs'
import { dirname, parse, resolve } from 'node:path'
import { NO_WAIT } from '@bismuth/memory'

/** The real place of the folder this process stands in. */
export function whereStood(): string {
    try {
        // not process.cwd(), which on Windows is the path that was entered, links and all
        return realpathSync.native('.')
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EACCES') throw e
        // macOS gives no real place of a folder that cannot be listed. The path is one when no part of it is a link.
        const at = process.cwd()
        const [entry, here] = [lstatSync(at, { bigint: true }), statSync('.', { bigint: true })]
        if (entry.ino !== here.ino || entry.dev !== here.dev || realpathSync.native(dirname(at)) !== dirname(at)) throw e
        return at
    }
}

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
        return work(whereStood())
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
        const fd = openSync(name, constants.O_RDONLY | NO_WAIT | (constants.O_NOFOLLOW ?? 0))
        try {
            const stat = fstatSync(fd, { bigint: true })
            if (!stat.isFile()) continue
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
