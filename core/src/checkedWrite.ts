// core/src/checkedWrite.ts
// The write that follows a check of outsideWrite.ts. The check looks a path up, and so does the write: a script that
// leads a link elsewhere between the two has the write land where nobody checked. So a process that works for an agent
// writes standing in the very folder that was checked, by a bare name, and follows no link there. A process that works
// for the person writes by the path it was given.
import { closeSync, constants, fchmodSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { basename, dirname } from 'node:path'
import { createError } from './error'
import { makeHeld, refuseFileInTheWay, refuseLinkToNothing } from './heldFolder'
import { checkedLanding, madeHere, movedMeanwhile, mustBeNewAt, namesInVaults, tellWrite, type CheckOptions } from './outsideWrite'
import { isSamePlace } from './samePlace'
import { SETTLED_MS, standIn } from './standIn'
import { renameWithRetrySync, sleepSync, tmpPath } from './tmpFile'

/** The name, in the folder this process stands in, that the write of {@link atChecked} must make and not replace. */
let newName: string | undefined

/** Whether the write that runs now was let through only because nothing had this name: it takes no file's place. */
export const mustMake = (name: string): boolean => name === newName

/** The refusal of a write to a name that somebody else has taken since the check. */
export const takenMeanwhile = (name: string) => createError('EEXIST', `refused: "${name}" was made by another program meanwhile, so nothing was written there. Use another name.`, 409)

/** Checks a write to `abs` and has `work` do it, which must not wait for anything. It is given the path to write at.
 *  `stands`: that is a bare name in the folder where the write was checked to land, and a link at it is one that a
 *  script has put there since. */
export function atChecked<T>(abs: string, check: CheckOptions, work: (at: string, stands: boolean) => T): T {
    const landing = checkedLanding(abs, check)
    if (landing === null) {
        tellWrite(abs)
        return work(abs, false)
    }
    const name = basename(landing)
    const done = standIn(dirname(landing), real => {
        if (!isSamePlace(real, dirname(landing))) return undefined
        const outer = newName
        newName = mustBeNewAt(landing) ? name : undefined
        try {
            const result = work(name, true)
            if (result !== false) madeHere(landing, entryAt(name))
            return { result }
        } finally {
            newName = outer
        }
    })
    if (done) return done.result
    // says what is wrong with a folder that cannot be entered
    lstatSync(dirname(landing))
    throw movedMeanwhile(abs)
}

/** `e`, met on the way to the folder `dir`, or an error that names the file in the way. The code stays the system's: a
 *  save without its lock (noteWriteLock.ts) goes by it. */
function blocked(dir: string, e: unknown): unknown {
    const { code } = e as NodeJS.ErrnoException
    if (code !== 'EEXIST' && code !== 'ENOTDIR') return e
    try {
        refuseFileInTheWay(dir, code)
        return e
    } catch (named) {
        return named
    }
}

/** `mkdir -p`, which says which file is in the way. */
function makePath(dir: string): void {
    try {
        mkdirSync(dir, { recursive: true })
    } catch (e) {
        throw blocked(dir, e)
    }
}

/** Makes the folder `dir`, and those above it that are missing, where they are checked to land. */
export function makeFolder(dir: string, check: CheckOptions = {}): void {
    const landing = checkedLanding(dir, { ...check, replaces: false, ahead: true })
    if (landing === null) return makePath(dir)
    refuseLinkToNothing(dir)
    makeHeld(landing, () => movedMeanwhile(dir))
}

/** {@link makeFolder} for the folder of `file`, by the check of a write to that. */
export function makeFolderFor(file: string, check: CheckOptions = {}): void {
    // one that is there needs no check of its own
    try {
        if (statSync(dirname(file), { throwIfNoEntry: false })?.isDirectory()) return
    } catch (e) {
        throw blocked(dirname(file), e)
    }
    const landing = checkedLanding(file, { ...check, ahead: true })
    if (landing === null) return makePath(dirname(file))
    refuseLinkToNothing(dirname(file))
    makeHeld(dirname(landing), () => movedMeanwhile(file))
}

/** Follows no link at the last name, on the systems that can be told so. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

const FLAGS = {
    w: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC,
    wx: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    a: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND,
}

/** Does not wait for the reader of a pipe, which a script can leave at any name. */
const NO_WAIT = constants.O_NONBLOCK ?? 0

/** How often an open starts over when the file was replaced or changed under it. */
const TRIES = 5

const entryAt = (name: string) => lstatSync(name, { bigint: true, throwIfNoEntry: false })
const isSameFile = (a: BigIntStats, b: BigIntStats) => a.ino === b.ino && a.dev === b.dev

/** The files this process found to have no name outside the vaults, or made itself. A script that can write in the vault
 *  alone gives them none later on. */
const known = new Set<string>()
/** The files this process found to have no other name at all, or made itself. */
const knownAlone = new Set<string>()
const keyOf = (file: BigIntStats) => `${file.dev}:${file.ino}:${file.birthtimeNs}`

/** Whether each name of the file `file`, seen at `name` in the folder this process stands in, is in the vaults it works
 *  in. A script can give a file outside the vault a second name in it (a hard link), and what is written there would be
 *  written outside. The count of names is no proof by itself: while a name is taken away, the system still finds the file
 *  by it and already counts it out, and one that moves while the names are looked up is met twice. Each change of names
 *  sets the time of the file, so the count holds for a file that has not changed for a moment. With `isAlone`, whether it
 *  has no other name at all. */
export function ownsEveryName(name: string, file = entryAt(name), isAlone = false): boolean {
    if (!file) return false
    const found = isAlone ? knownAlone : known
    if (found.has(keyOf(file))) return true
    for (let i = 0; i < TRIES; i++) {
        const age = Date.now() - Number(file.ctimeMs)
        if (age <= SETTLED_MS) sleepSync(Math.min(SETTLED_MS, SETTLED_MS - age) + 1)
        const now = entryAt(name)
        if (!now?.isFile() || !isSameFile(now, file)) return false
        const isUnchanged = (at: BigIntStats | undefined) => at !== undefined && isSameFile(at, now) && at.ctimeNs === now.ctimeNs
        const isOwn = isUnchanged(file) && (now.nlink === 1n || (!isAlone && BigInt(namesInVaults(now)) === now.nlink && isUnchanged(entryAt(name))))
        if (isOwn) found.add(keyOf(now))
        if (isOwn || isUnchanged(file)) return isOwn
        file = now
    }
    return false
}

/** Counts the file `name` as one that this process made: right after a copy to a name nobody could know. */
export function knowMade(name: string): void {
    const made = entryAt(name)
    if (made?.isFile() && made.nlink === 1n) known.add(keyOf(made))
}

/** Opens the plain file `name`, seen as `seen`. Undefined when another is there by now. */
function openSeen(name: string, flags: number, seen: BigIntStats): number | undefined {
    let fd: number
    try {
        fd = openSync(name, flags | NO_FOLLOW | NO_WAIT)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw e
    }
    if (isSameFile(fstatSync(fd, { bigint: true }), seen)) return fd
    closeSync(fd)
    return undefined
}

/** Puts a file of its own, with the same text and mode, at `name`: the other names keep the file that was there. */
function separate(name: string, seen: BigIntStats): void {
    const fd = openSeen(name, constants.O_RDONLY, seen)
    if (fd === undefined) return
    let bytes: Buffer
    try {
        bytes = readFileSync(fd)
    } finally {
        closeSync(fd) // Windows replaces no file that is open
    }
    const tmp = tmpPath(name)
    try {
        const mode = Number(seen.mode) & 0o7777
        const own = openSync(tmp, 'wx', mode)
        try {
            writeFileSync(own, bytes)
            if (process.platform !== 'win32') fchmodSync(own, mode)
        } finally {
            closeSync(own)
        }
        renameWithRetrySync(tmp, name)
    } catch (e) {
        try {
            unlinkSync(tmp)
        } catch {
            /* never created */
        }
        throw e
    }
}

/** Opens `at`, given by {@link atChecked}. Where that is a bare name, only a plain file is opened, and one that is opened
 *  for writing has no name outside the vault, or with `isAlone` no other name at all: it gets a file of its own first. */
export function openAt(at: string, stands: boolean, flags: number, mode = 0o666, { isAlone = false }: { isAlone?: boolean } = {}): number {
    if (!stands) return openSync(at, flags, mode)
    const writes = (flags & (constants.O_WRONLY | constants.O_RDWR)) !== 0
    for (let i = 0; i < TRIES; i++) {
        const seen = entryAt(at)
        if (seen && mustMake(at)) throw takenMeanwhile(at)
        if (!seen || flags & constants.O_EXCL) {
            if (!(flags & constants.O_CREAT)) throw createError('ENOENT', `no such file: ${at}`, 404)
            // made by this very call, so it has no other name
            try {
                const fd = openSync(at, flags | constants.O_EXCL | NO_FOLLOW, mode)
                const made = keyOf(fstatSync(fd, { bigint: true }))
                known.add(made)
                knownAlone.add(made)
                return fd
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || flags & constants.O_EXCL) throw e
                continue
            }
        }
        if (seen.isSymbolicLink()) throw movedMeanwhile(at)
        if (!seen.isFile()) throw new Error(`${at} is not a plain file`)
        // emptied only once it is known whose file it is
        const fd = openSeen(at, flags & ~(constants.O_CREAT | constants.O_TRUNC), seen)
        if (fd === undefined) continue
        let isOwn = false
        try {
            isOwn = !writes || ownsEveryName(at, seen, isAlone)
            if (isOwn && flags & constants.O_TRUNC) ftruncateSync(fd)
        } catch (e) {
            closeSync(fd)
            throw e
        }
        if (isOwn) return fd
        closeSync(fd)
        separate(at, seen)
    }
    throw movedMeanwhile(at)
}

/** Deletes the file at `abs` where that was checked to be. A link there goes, and not what it leads to. */
export function removeChecked(abs: string, check: CheckOptions = {}): void {
    atChecked(abs, { ...check, replaces: true }, at => unlinkSync(at))
}

/** `writeFileSync`, or with the flag `a` an append, with the write checked. */
export function writeChecked(abs: string, data: string | Uint8Array, { flag = 'w', ...check }: CheckOptions & { flag?: keyof typeof FLAGS } = {}): void {
    atChecked(abs, check, (at, stands) => {
        const fd = openAt(at, stands, FLAGS[flag])
        try {
            writeFileSync(fd, data)
        } finally {
            closeSync(fd)
        }
    })
}
