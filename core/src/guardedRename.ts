// core/src/guardedRename.ts
// The rename of an entry of the vault. A script an agent runs may write in the vault but not in `.settings` or
// `.daemon/processes`, and it can put a link in place of a folder between the checks of a move and the rename, which
// then takes a protected file away, or puts the entry in place of one. No system call that Bun has holds a folder
// still, so this looks at both ends once the rename is done, and puts back what should not have moved.
import { linkSync, lstatSync, mkdirSync, readdirSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { renameWithRetrySync } from './atomicWrite'
import { AppError, createError } from './error'
import { toPosix } from './posixPath'
import { copyInside, copyOf, entryAt, freshName, isSame, linkText, setAsideIf, type Entry, type ProtectedCopy } from './protectedCopy'
import { allProtectedPlaces, isProtectedPath, keptFolders, landsOnProtected, leadsToProtected, protectedFiles } from './strayLink'
import { leadsTo, normalizeForCompare } from './visibility'

/** A move or delete that was refused after its rename. `nowAt` is where the entry is, when that is not where it was:
 *  vault-relative, or absolute outside the vault. */
export class RefusedMove extends AppError {
    constructor(
        message: string,
        /** The entry that was refused, vault-relative: what goes along with a file is refused on its own. */
        readonly from: string,
        readonly nowAt?: string,
    ) {
        super('EINVAL', message, 409)
        Object.setPrototypeOf(this, RefusedMove.prototype)
    }
}

/** Which folder is at a path, links followed. */
function folderAt(path: string): Entry | undefined {
    try {
        return statSync(path, { bigint: true })
    } catch {
        return undefined
    }
}

/** In the sandbox of an agent's shell on Linux, a folder that holds a hidden note is a mount of its own
 *  (`sessionAllowWrite`), and nothing can be renamed out of it or into it. */
function renameEntry(fromAbs: string, toAbs: string): void {
    try {
        renameWithRetrySync(fromAbs, toAbs)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV' || !process.env.SANDBOX_RUNTIME) throw e
        throw createError(
            'EXDEV',
            'this shell is sandboxed because the vault hides notes, so it cannot move files between these folders; call the bismuth_cli MCP tool with the same arguments',
            409,
        )
    }
}

/** The entry has its place again by now, so a second name that cannot be removed is no failure. */
function unlinkIf(path: string): void {
    try {
        unlinkSync(path)
    } catch {
        // led elsewhere, or gone
    }
}

/** Removes `path` when it is the entry `was`. It gets a name of its own first: a script can lead its folder elsewhere. */
function discard(path: string, was: Entry): void {
    if (!isSame(entryAt(path), was)) return
    const gone = join(dirname(path), freshName('gone'))
    try {
        renameWithRetrySync(path, gone)
        if (isSame(entryAt(gone), was)) unlinkSync(gone)
        else putBack(gone, path)
    } catch {
        // it is only one more copy, which nothing loads
    }
}

/** What a disk without hard links answers, or a system that lets this process make no link. */
const NO_SECOND_NAME = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK', 'EXDEV', 'EINVAL', 'UNKNOWN'])

/** Renames `from` to `to`, where nothing is. A file that got there meanwhile stays: a rename would replace it. */
function putBack(from: string, to: string): void {
    const entry = lstatSync(from)
    if (entry.isFile() || entry.isSymbolicLink()) {
        try {
            // some systems give a second name to what a link leads to, not to the link
            if (entry.isSymbolicLink()) symlinkSync(linkText(from), to)
            else linkSync(from, to)
            unlinkIf(from)
            return
        } catch (e) {
            // any other failure is no reason to rename, which could replace what a script leads the folder to
            if (!NO_SECOND_NAME.has((e as NodeJS.ErrnoException).code ?? '')) throw e
        }
    }
    if (entryAt(to)) throw createError('EEXIST', `already exists: ${to}`, 409)
    renameWithRetrySync(from, to)
}

/** How often an entry is put back before it is left aside: each time a script has to swap its folder in the same instant. */
const PUT_BACK_TRIES = 5

/** Test seam: runs between the checks and each rename, with the name that the entry is about to get. What it returns runs
 *  right after that rename. */
export type BeforeRename = (to: string) => void | (() => void)

export type GuardedRename = {
    /** A free name for an entry that comes back while another has taken its own. Vault-relative, as `rel` is. */
    freeName: (rel: string) => string
    /** A free name in the trash for an entry called `name`. Vault-relative. */
    trashName: (name: string) => string
    /** Says that the trash led to protected files; `moved` says where the entry is when it is not where it was. */
    trashRefusal: (moved?: string) => string
    beforeRename?: BeforeRename
}

/** Renames `from` to `to`, both plain vault-relative names that the caller has checked. Throws with everything where it
 *  was when a script led either folder elsewhere meanwhile: no protected file, nor another file than the one that was at
 *  `from`, is taken away, and none is replaced. */
export function renameGuarded(root: string, from: string, to: string, { freeName, trashName, trashRefusal, beforeRename }: GuardedRename): void {
    const fromAbs = join(root, from)
    const toAbs = join(root, to)
    const name = basename(to)
    const entry = lstatSync(fromAbs, { bigint: true })
    /** A test for the entry at `path`. A link is put back as a new one that leads to the same place. */
    const testFor = (path: string, was = lstatSync(path, { bigint: true })) => {
        const link = was.isSymbolicLink() ? linkText(path) : undefined
        return (at: string): boolean => {
            try {
                if (link !== undefined && lstatSync(at).isSymbolicLink()) return linkText(at).equals(link)
                return isSame(entryAt(at), was)
            } catch {
                return false
            }
        }
    }
    const isAt = testFor(fromAbs, entry)
    const top = leadsTo(resolve(root))
    const kept = keptFolders(root)
    const places = allProtectedPlaces(root)
    const isProtected = (at: string) => landsOnProtected(root, at, () => places)

    /** Which folder `rel` is in, and its real place. Throws when a link has led it to a protected file since the checks. The protected files
     *  by their own path are the person's to move. */
    const folderOf = (rel: string): { real: string; folder: Entry | undefined } => {
        const real = leadsTo(dirname(join(root, rel)))
        const isOwn = real === join(top, dirname(rel)) || isProtectedPath(rel)
        if (!isOwn && isProtected(join(real, basename(rel))))
            throw new RefusedMove(`${dirname(rel)} leads through a link to files that decide what the daemon runs; remove the link first`, from)
        const folder = lstatSync(real, { bigint: true, throwIfNoEntry: false })
        // the real place was no link a moment ago
        if (folder?.isSymbolicLink()) throw new RefusedMove(`${dirname(rel)} was replaced while ${from} was moved; nothing was moved`, from)
        return { real, folder }
    }
    const { real: sourceAt, folder: source } = folderOf(from)
    const { folder: target } = folderOf(to)
    const isFolder = (path: string, folder: Entry | undefined) => isSame(folderAt(path), folder)
    // a rename that only changes case, and one onto another name of the same file
    const isThere = isAt(toAbs)

    /** What the folders that `from` could be led to have by its name. */
    const others = kept.filter(at => !isFolder(at, source)).flatMap(folder => {
        const at = join(folder, basename(from))
        const was = entryAt(at)
        if (!was) return []
        if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) return { at, was, heal: copyInside(at, protectedFiles(root)) }
        return { at, was, copy: isProtected(at) ? copyOf(at) : undefined }
    })
    // the folder was led elsewhere already when the entry was looked at; a file with a second name may be both
    if ((entry.nlink === 1n || entry.isDirectory()) && others.some(o => isSame(o.was, entry)))
        throw new RefusedMove(`${dirname(from)} was replaced while ${from} was moved; nothing was moved`, from)
    /** The folders where an entry by the name `as` would be a protected file. */
    const closedTo = (as: string, own: Entry | undefined): string[] => kept.filter(at => !isFolder(at, own) && isProtected(join(at, as)))
    /** Runs `rename`, which has an entry called `as` in `folder`, and gives the place among `closed`, or the protected
     *  one that `folder` leads to, that it is in then. Such a place takes nothing but what this rename puts there, so any
     *  new entry counts: a script can swap the file as well. `had` are those that held a second name of it before. */
    const landsIn = (as: string, folder: string, closed: string[], own: Entry | undefined, isIt: (at: string) => boolean, rename: () => void) => {
        const spots = () => [...closed, ...protectedPlace(root, folder)].filter(at => !isFolder(at, own))
        const before = new Map(spots().map(at => [at, entryAt(join(at, as))]))
        const had = [...before.keys()].filter(at => isIt(join(at, as)))
        const isNew = (at: string) => {
            const now = entryAt(join(at, as))
            return !!now && !isSame(now, before.get(at))
        }
        try {
            rename()
        } catch (e) {
            // it may have failed halfway
            const at = spots().find(at => isNew(at) && isIt(join(at, as)))
            if (at === undefined) throw e
            return { at, had }
        }
        return { at: spots().find(at => (before.has(at) ? isNew(at) : isIt(join(at, as)))), had }
    }

    const isToTrash = to.startsWith('.trash/')
    const refusal = (moved?: string): string =>
        isToTrash
            ? trashRefusal(moved)
            : `${dirname(to)} was led to files that decide what the daemon runs while ${from} was moved there; ${moved ?? 'nothing was moved'}`

    const closed = closedTo(name, target)
    const copies: ProtectedCopy[] = []
    /** Has every protected file at its place again, and gives those that could not be written. */
    const heal = () => copies.filter(c => !c.heal() || c.place === stuck)
    /** Where the entry could not be taken out of: it is in the place of a protected file then. */
    let stuck: string | undefined
    // the folder that the person moves a protected file of their own out of; a disk may take `Mail.md` for `mail.md`
    const isOwnFile = isProtected(join(sourceAt, basename(from)))
    const leaving = closed.filter(at => {
        const isSameName = name === basename(from) || (normalizeForCompare(name) === normalizeForCompare(basename(from)) && isSame(entryAt(join(at, name)), entry))
        return isOwnFile && isSameName && isFolder(at, source)
    })
    let failure: { error: unknown } | undefined
    try {
        for (const at of closed.filter(at => !leaving.includes(at))) copies.push(...[copyOf(join(at, name), { onDisk: true }) ?? []].flat())
        const afterwards = beforeRename?.(to)
        const { at, had: holders } = landsIn(name, dirname(toAbs), closed, target, isAt, () => {
            renameEntry(fromAbs, toAbs)
            afterwards?.()
        })
        const had = holders.filter(at => !leaving.includes(at))
        let landed = at
        putStolenBack(landed)
        // a script can put the name there first, as a second one of the same file, and then only the folder tells
        if (!landed && had.length > 0 && !(isAt(toAbs) && protectedPlace(root, dirname(toAbs)).length === 0)) {
            // two names of one file: the rename did nothing
            if (isAt(fromAbs)) throw new RefusedMove(refusal(), from)
            landed = had.at(-1)
        }
        if (landed) comeBack(landed)
        // a folder that holds a second name of the file: again the rename did nothing
        if (!isThere && isAt(fromAbs))
            throw new RefusedMove(`${dirname(to)} was replaced while ${from} was on its way there; nothing was moved, so try again`, from)
        if (!landed && !isThere) bringBackAstray()
    } catch (error) {
        failure = { error }
    }
    const missing = heal()
    for (const c of copies) if (!missing.includes(c)) c.drop()
    if (missing.length > 0) {
        const lost = missing.map(c => `${c.place} could not be written again${c.keptAt() ? `, and its text is in ${c.keptAt()}` : ''}`).join('; ')
        const told = failure ? `${(failure.error as Error).message}; ` : ''
        throw new RefusedMove(told + lost, from, failure ? (failure.error as RefusedMove).nowAt : to)
    }
    if (failure) throw failure.error

    /** Puts back an entry that is not the one that was at `from`, or that was taken from a protected place. */
    function putStolenBack(landed: string | undefined): void {
        const spots = [toAbs, ...closed.map(at => join(at, name))]
        const swapped = (moved = 'nothing was moved') => new RefusedMove(`${dirname(from)} was replaced while ${from} was moved; ${moved}`, from)
        const back = (at: string, home: string): never => {
            try {
                putBack(at, home)
            } catch {
                throw swapped(`${home} is now ${at}`)
            }
            throw swapped()
        }
        for (const { at, was, copy, heal } of others) {
            const now = entryAt(at)
            if (isSame(now, was)) continue
            const spot = spots.find(p => isSame(entryAt(p), was))
            if (heal) {
                if (now) continue
                let isBack = false
                try {
                    if (spot) {
                        putBack(spot, at)
                        isBack = true
                    }
                } catch {
                    // what decides something is written again below
                }
                const missing = heal()
                if (missing.length > 0) throw swapped(missing.join(' and '))
                throw swapped(isBack ? undefined : `${at} was taken away, and of what it held only the files that decide what the daemon runs were written again`)
            } else if (copy && !now) {
                // a script may have given the file a second name while it was away, so it is made anew
                if (copy.heal()) {
                    if (spot) discard(spot, was)
                } else if (spot && entryAt(spot)?.nlink === 1n) back(spot, at)
                else if (spot) throw swapped(`${at} is now ${setAsideIf(spot)}, and could not be written again`)
                else throw swapped(`${at} is gone, and could not be written again`)
                throw swapped()
            } else if (spot) back(spot, at)
        }
        // whatever is in a protected place now comes out of it below, also when a script swapped the file
        if (landed) return
        const there = entryAt(toAbs)
        if (isThere || !there || spots.some(isAt)) return
        const home = leadsTo(dirname(fromAbs))
        if (!isFolder(home, source) && !isProtected(join(home, basename(from)))) back(toAbs, join(home, basename(from)))
        // where it came from is not known, so neither is whether it was hidden there: the trash hides it if so
        if (!isFolder(home, source) || isAt(fromAbs)) throw swapped(`another file of that name is now ${isToTrash ? to : (toTrash(toAbs, name) ?? to)}`)
        // the folder is the one it was, and a save gave the file a new entry in the last moment
    }

    /** Moves what is at `at` to the trash and gives its name there; undefined when it cannot, or when the trash is a link. */
    function toTrash(at: string, name: string): string | undefined {
        const trash = join(top, '.trash')
        const was = entryAt(at)
        try {
            mkdirSync(trash, { recursive: true })
            if (leadsTo(trash) !== trash) return undefined
            const rel = trashName(name)
            putBack(at, join(top, rel))
            return isSame(entryAt(join(top, rel)), was) && leadsTo(trash) === trash ? rel : undefined
        } catch {
            return undefined
        }
    }

    /** Puts the entry back when it is not in the folder that was checked: a script led that one to another folder for
     *  the rename, where the entry may be seen by whom it is hidden from, or hidden from whom it is not. */
    function bringBackAstray(): void {
        const isInPlace = isFolder(dirname(toAbs), target)
        // in its place, or a save gave it a new entry in the last moment
        if (isInPlace && entryAt(toAbs)) return
        // one that has a second name, or is a link, cannot be told from another in the vault
        const isOne = entry.isDirectory() || (entry.isFile() && entry.nlink === 1n)
        const at = isAt(toAbs) ? toAbs : isOne ? findIn(top, name, isAt) : undefined
        const swapped = (moved: string) => `${dirname(to)} was replaced while ${from} was on its way there; ${moved}`
        if (at === undefined) throw new RefusedMove(swapped(`${from} is in the folder that ${dirname(to)} led to`), from)
        // the folder's real place, and the entry in it: what a link leads to is not what moved
        const now = join(leadsTo(dirname(at)), basename(at))
        try {
            if (!isFolder(dirname(fromAbs), source)) throw undefined
            const back = entryAt(fromAbs) ? freeName(from) : from
            const backAbs = join(root, back)
            putBack(now, backAbs)
            if (isAt(backAbs)) throw new RefusedMove(swapped(back === from ? 'nothing was moved, so try again' : `it is now ${back}`), from, back === from ? undefined : back)
            // a script led that folder elsewhere too, and this is another file, which may have been hidden there
            if (entryAt(backAbs)) toTrash(backAbs, basename(back))
        } catch (e) {
            if (e instanceof RefusedMove) throw e
        }
        const rel = relative(top, now)
        const isInside = rel !== '..' && !rel.startsWith(`..${sep}`)
        throw new RefusedMove(swapped(`it is now ${isInside ? toPosix(rel) : now}`), from, isInside ? toPosix(rel) : now)
    }

    /** Takes the entry out of `landed`, where it would be a protected file, and throws. */
    function comeBack(landed: string): never {
        // the daemon runs no file by this name, whatever happens to the folder that the entry goes back to
        let aside = setAsideIf(join(landed, name))
        heal()
        for (let i = 0; i < PUT_BACK_TRIES; i++) {
            const back = freeName(from)
            const backAbs = join(root, back)
            const afterwards = beforeRename?.(back)
            let astray: string | undefined
            try {
                // a definition that the person moves goes back among them
                astray = landsIn(basename(back), dirname(backAbs), [landed, ...closedTo(basename(back), source)], source, testFor(aside), () => {
                    putBack(aside, backAbs)
                    afterwards?.()
                }).at
            } catch {
                continue // the name was taken in this moment, or the folder is gone
            }
            // a name that could not be removed
            if (!astray && entryAt(aside)) stuck = aside
            if (!astray) throw back === from ? new RefusedMove(refusal(), from) : new RefusedMove(refusal(`${from} is now ${back}`), from, back)
            aside = setAsideIf(join(astray, basename(back)))
        }
        stuck = aside
        const at = relative(top, aside)
        const isInside = at !== '..' && !at.startsWith(`..${sep}`)
        throw new RefusedMove(
            `${isToTrash ? 'the trash of this vault' : dirname(to)} was a link to files that decide what the daemon runs; ${from} is now ${aside}`,
            from,
            isInside ? toPosix(at) : aside,
        )
    }
}

/** The place `folder` leads to, when that is a protected one of any vault. */
function protectedPlace(root: string, folder: string): string[] {
    try {
        return leadsToProtected(folder, root) ? [leadsTo(folder)] : []
    } catch {
        return []
    }
}

/** The entry called `name` under `folder` that `isIt` knows, through no link. */
function findIn(folder: string, name: string, isIt: (at: string) => boolean): string | undefined {
    const folders = [folder]
    for (let at = folders.pop(); at !== undefined; at = folders.pop()) {
        if (isIt(join(at, name))) return join(at, name)
        try {
            for (const entry of readdirSync(at, { withFileTypes: true })) if (entry.isDirectory()) folders.push(join(at, entry.name))
        } catch {
            // gone, or closed to this process
        }
    }
    return undefined
}
