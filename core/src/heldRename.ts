// core/src/heldRename.ts
// The rename of an entry of the vault between two folders that are held still. A rename by path looks both ends up anew,
// so a script that puts a link in place of a folder after the checks of a move decides where the entry goes. Here this
// process stands in the one folder and has the other one open, each is looked at once it is held, and the system renames
// between those two (`renameat`): what a path leads to by then changes nothing, and nothing has to be put back.
// Bun has no such call, so it is asked of the system's own library. Where there is none (Windows), guardedRename.ts looks
// at both ends afterwards instead.
import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants as os } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createError } from './error'
import { crossMount, RefusedMove, type BeforeRename } from './guardedRename'
import { standAt } from './heldFolder'
import { isSame } from './protectedCopy'
import { whereStood } from './standIn'
import { isProtectedPath, landsOnProtected } from './strayLink'
import { leadsTo } from './visibility'

type Libc = {
    /** Renames between two open folders; the number of the error, 0 for none. */
    rename: (from: number, name: string, to: number, as: string) => number
    /** The same, and fails with EEXIST where something has the name. Undefined where the system has no such call. */
    renameNew?: Libc['rename']
}

/** Stands for the folder this process stands in, where a call takes an open one. */
const HERE = process.platform === 'darwin' ? -2 : -100

function loadLibc(): Libc | undefined {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return undefined
    const isMac = process.platform === 'darwin'
    try {
        const { dlopen, read } = createRequire(import.meta.url)('bun:ffi') as typeof import('bun:ffi')
        const name = isMac ? 'libSystem.B.dylib' : 'libc.so.6'
        const errnoAt = isMac ? '__error' : '__errno_location'
        const { symbols } = dlopen(name, {
            renameat: { args: ['i32', 'ptr', 'i32', 'ptr'], returns: 'i32' },
            [errnoAt]: { args: [], returns: 'ptr' },
        })
        const text = (s: string) => Buffer.from(`${s}\0`)
        const answer = (code: unknown): number => {
            if (code === 0) return 0
            const at = (symbols[errnoAt] as () => Parameters<typeof read.i32>[0] | null)()
            return (at === null ? 0 : read.i32(at, 0)) || os.errno.EIO
        }
        const plain = symbols.renameat as (...args: unknown[]) => number
        const libc: Libc = { rename: (from, n, to, as) => answer(plain(from, text(n), to, text(as))) }
        try {
            const call = isMac ? 'renameatx_np' : 'renameat2'
            const lib = dlopen(name, { [call]: { args: ['i32', 'ptr', 'i32', 'ptr', 'u32'], returns: 'i32' } })
            const NO_REPLACE = isMac ? 4 : 1
            const only = lib.symbols[call] as (...args: unknown[]) => number
            libc.renameNew = (from, n, to, as) => answer(only(from, text(n), to, text(as), NO_REPLACE))
        } catch {
            // an older system library
        }
        return libc
    } catch {
        return undefined
    }
}

let libc: { found?: Libc } | undefined
let isOff = false

/** Whether this system renames between two folders that are held. */
export const canHoldBoth = (): boolean => !isOff && (libc ??= { found: loadLibc() }).found !== undefined

/** For tests: rename as on a system without that call. */
export function withoutHolding(off: boolean): void {
    isOff = off
}

let isPlain = false

/** For tests: rename as on a disk that cannot tell a new name from a taken one. */
export function withoutNewNames(off: boolean): void {
    isPlain = off
}

/** Where the folders of a move were found to lead when it was checked, by their vault-relative path. */
export type Places = ReadonlyMap<string, string>

/** What a disk answers that cannot tell a new name from a taken one. */
const NO_FLAG = new Set<number>([os.errno.EINVAL, os.errno.ENOSYS, os.errno.ENOTSUP, os.errno.EOPNOTSUPP])

function failure(code: number, from: string, to: string): Error {
    const name = Object.entries(os.errno).find(([, n]) => n === code)?.[0] ?? 'EIO'
    if (name === 'EEXIST' || name === 'ENOTEMPTY') return createError('EEXIST', `already exists: ${to}`, 409)
    return Object.assign(new Error(`${name}: cannot rename ${from} to ${to}`), { code: name, errno: code, syscall: 'rename' })
}

/** Renames `from` to `to`, both plain vault-relative names that the caller has checked, `places` being where it found
 *  their folders. Throws with nothing moved when one of the two is another folder by now, or leads to a protected file.
 *  Once it returns the entry was renamed, whatever something else has done with it since. */
export function renameHeld(root: string, from: string, to: string, { places, beforeRename }: { places?: Places; beforeRename?: BeforeRename } = {}): void {
    root = resolve(root)
    const top = realpathSync.native(root)
    /** Runs `work` standing in the folder of `rel`, once that is known to be the one that was checked. */
    const inFolderOf = <T>(rel: string, work: (name: string) => T): T => {
        const place = places?.get(dirname(rel)) ?? leadsTo(dirname(join(root, rel)))
        const done = standAt(place, real => {
            // the protected files by their own path are the person's to move
            const isOwn = real === join(top, dirname(rel)) || isProtectedPath(rel)
            if (!isOwn && landsOnProtected(root, join(real, basename(rel))))
                throw new RefusedMove(`${dirname(rel)} leads through a link to files that decide what the daemon runs; remove the link first`, from)
            return work(basename(rel))
        })
        if (!done) throw new RefusedMove(`${dirname(rel)} was replaced while ${from} was moved; nothing was moved, so try again`, from)
        return done.result
    }
    const entryOf = (name: string) => lstatSync(name, { bigint: true, throwIfNoEntry: false })

    const target = inFolderOf(to, name => ({ was: entryOf(name), folder: openHere() }))
    try {
        const { rename, renameNew } = libc!.found!
        let afterwards: ReturnType<BeforeRename> | undefined
        let isAsked = false
        /** A folder renamed by the plain call, which would replace a file if it were one by now. */
        let isPlainFolder = false
        /** Does the rename with `call`, onto `claim` where there is one; the number of its error, 0 for none. */
        const renameBy = (call: Libc['rename'], claim?: Claim): number =>
            inFolderOf(from, name => {
                const entry = entryOf(name)
                if (!entry) throw createError('ENOENT', `does not exist: ${from}`, 404)
                // a new spelling of its own name, on a disk that ignores case
                const isItself = isSame(target.was, entry)
                if (target.was && !isItself) throw failure(os.errno.EEXIST, from, to)
                if (!isAsked) afterwards = beforeRename?.(to)
                isAsked = true
                if (claim ? !claim.isEmpty() : isPlainFolder && !entryOf(name)?.isDirectory()) throw failure(os.errno.EEXIST, from, to)
                return (isItself ? rename : call)(HERE, name, target.folder, basename(to))
            })
        let code = renameNew && !isPlain ? renameBy(renameNew) : os.errno.ENOSYS
        if (NO_FLAG.has(code)) {
            // The name is taken first by an empty file of this move's own, so that no other is replaced. A folder needs none:
            // the system puts it in the place of an empty one at the most.
            isPlainFolder = !target.was && inFolderOf(from, name => entryOf(name)?.isDirectory() === true)
            const claim = target.was || isPlainFolder ? undefined : inFolderOf(to, name => claimHere(name, target.folder))
            if (claim === 'moved') throw new RefusedMove(`${dirname(to)} was replaced while ${from} was moved; nothing was moved, so try again`, from)
            if (claim === 'taken') throw failure(os.errno.EEXIST, from, to)
            try {
                code = renameBy(rename, claim)
            } catch (e) {
                claim?.remove()
                throw e
            }
            if (code !== 0) claim?.remove()
        }
        if (code !== 0) throw crossMount(failure(code, from, to))
        afterwards?.()
    } finally {
        closeSync(target.folder)
    }
}

/** Opens the folder this process stands in, also one that may be written to and not listed. */
function openHere(): number {
    try {
        return openSync('.', constants.O_RDONLY | constants.O_DIRECTORY)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EACCES') throw e
        // O_SEARCH on macOS, O_PATH on Linux
        return openSync('.', (process.platform === 'darwin' ? 0x40000000 : 0o10000000) | constants.O_DIRECTORY)
    }
}

type Claim = {
    /** Whether nobody has put anything there yet. */
    isEmpty: () => boolean
    remove: () => void
}

/** Makes the empty file `name` in the folder this process stands in, which must be the open one `folder`. */
function claimHere(name: string, folder: number): Claim | 'taken' | 'moved' {
    if (!isSame(statSync('.', { bigint: true }), fstatSync(folder, { bigint: true }))) return 'moved'
    try {
        closeSync(openSync(name, 'wx'))
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'taken'
        throw e
    }
    const made = lstatSync(name, { bigint: true })
    const at = join(whereStood(), name)
    const isOurs = (path: string) => {
        const now = lstatSync(path, { bigint: true, throwIfNoEntry: false })
        return isSame(now, made) && now!.size === 0n
    }
    const remove = () => {
        if (isOurs(name)) unlinkSync(name)
    }
    return { isEmpty: () => isOurs(at), remove: () => void standAt(dirname(at), remove) }
}
