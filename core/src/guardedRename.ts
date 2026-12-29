// core/src/guardedRename.ts
// The rename of an entry of the vault. A script an agent runs may write in the vault but not in `.settings` or
// `.daemon/processes`, and it can put a link in place of a folder between the checks of a move and the rename, which
// then takes a protected file away, or puts the entry in place of one. Where the system can hold both folders still,
// heldRename.ts does it. This is for the others: it looks at both ends once the rename is done, and puts back what should
// not have moved: for that it stands in the folder that gets it.
import { linkSync, lstatSync, mkdirSync, readdirSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { renameWithRetrySync } from './atomicWrite'
import { AppError, createError } from './error'
import { toPosix } from './posixPath'
import { copyInside, copyOf, entryAt, freshName, isSame, linkText, setAsideIf, type Entry, type ProtectedCopy } from './protectedCopy'
import { standIn } from './standIn'
import { allProtectedPlaces, isProtectedPath, isProtectedPlace, keptFolders, landsOnProtected, leadsToProtected, protectedFiles } from './strayLink'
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

/** The error to throw for `e` of a rename. In the sandbox of an agent's shell on Linux, a folder that holds a hidden note
 *  is a mount of its own (`sessionAllowWrite`), and nothing can be renamed out of it or into it. */
export function crossMount(e: unknown): unknown {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV' || !process.env.SANDBOX_RUNTIME) return e
    return createError(
        'EXDEV',
        'this shell is sandboxed because the vault hides notes, so it cannot move files between these folders; call the bismuth_cli MCP tool with the same arguments',
        409,
    )
}

function renameEntry(fromAbs: string, toAbs: string): void {
    try {
        renameWithRetrySync(fromAbs, toAbs)
    } catch (e) {
        throw crossMount(e)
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

const isPlace = (real: string, place: string): boolean => normalizeForCompare(real) === normalizeForCompare(place)

type IntoFolder = {
    /** Tells the folder that is meant, by its real place. This process stands in it. */
    isRight: (real: string) => boolean
    /** Tells the entry that is meant. */
    isIt: (at: string) => boolean
    /** Whether `isIt` knows it from every other entry, as one that this move took. Any other is not taken from a
     *  protected place, where it may always have been. */
    isTaken: boolean
    root: string
}

/** Whether an entry has no second name that could be taken for it. */
const isAlone = (at: string): boolean => {
    const entry = lstatSync(at, { throwIfNoEntry: false })
    return !!entry && (entry.isDirectory() || (entry.isFile() && entry.nlink === 1))
}

/** Puts the entry at `from`, an absolute path, into the folder `dir` by the `name` that is free there. In its own
 *  folder, held still, it first gets a name that no other entry has: no script can put one by that name among the
 *  protected files, so none of those can be taken in its place, wherever a script leads the folder. `twice` when a
 *  script has that name of it out of reach. Otherwise it has its own name in its folder again, and `at` is where that
 *  is now. With neither it was not touched, and with `held` a script has taken it away while it had that name. */
function putInto(from: string, dir: string, name: string, { isRight, isIt, isTaken, root }: IntoFolder): 'done' | 'twice' | { at?: string; held?: string } {
    const base = basename(from)
    const held = freshName('moving')
    const folder = folderAt(dirname(from))
    const isHeld = standIn(dirname(from), real => {
        // another folder may have another name of the same file
        if (!isSame(folderAt('.'), folder) || !isIt(base)) return false
        if (!isTaken && landsOnProtected(root, join(real, base))) return false
        renameWithRetrySync(base, held)
        return true
    })
    if (!isHeld) return {}
    const away = join(dirname(from), held)
    let isMoved = false
    try {
        const done = standIn(dir, (real): 'done' | 'linked' | undefined => {
            if (!isRight(real)) return undefined
            const entry = lstatSync(away)
            if (entry.isFile() || entry.isSymbolicLink()) {
                try {
                    // some systems give a second name to what a link leads to, not to the link
                    if (entry.isSymbolicLink()) symlinkSync(linkText(away), name)
                    else linkSync(away, name)
                    if (isIt(name)) return 'linked'
                    unlinkSync(name)
                    return undefined
                } catch (e) {
                    if (!NO_SECOND_NAME.has((e as NodeJS.ErrnoException).code ?? '')) throw e
                }
            }
            // looked at by the name that nothing reads, before it has its own
            renameWithRetrySync(away, held)
            isMoved = true
            if (!isIt(held)) return undefined
            putBack(held, name)
            return 'done'
        })
        if (done === 'done') return 'done'
        if (done === 'linked') return withHeld(root, away, isIt, unlinkHeld) ? 'done' : 'twice'
    } catch {
        // it gets its own name again below
    }
    const restore = (real: string) => {
        // what a script put in this folder by its name stays
        const free = entryAt(base) ? `${crypto.randomUUID().slice(0, 8)}-${base}` : base
        putBack(held, free)
        return join(real, free)
    }
    const at = withHeld(root, isMoved ? join(dir, held) : away, isIt, restore)
    return at === undefined ? { held } : { at }
}

/** Removes the name that this process stands beside, unless a script has removed every other. */
function unlinkHeld(real: string, held: string): string | undefined {
    const now = lstatSync(held, { bigint: true })
    if (now.nlink === 1n && !now.isSymbolicLink()) return undefined
    unlinkSync(held)
    return real
}

/** Runs `work` standing in the folder of the entry called as `away` is, also when a script has moved that folder to
 *  another place of the vault. */
function withHeld(root: string, away: string, isIt: (at: string) => boolean, work: (real: string, held: string) => string | undefined): string | undefined {
    const held = basename(away)
    for (let i = 0; i < HELD_TRIES; i++) {
        const at = i % 2 === 0 ? away : findIn(leadsTo(root), held, isIt)
        if (at === undefined) continue
        try {
            const done = standIn(dirname(at), real => (isIt(held) ? work(real, held) : undefined))
            if (done !== undefined) return done
        } catch {
            // gone in this moment, or its name was taken
        }
    }
    return undefined
}

/** How often an entry is looked for: a search misses a folder that a script renames meanwhile. */
const HELD_TRIES = 20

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
    // the way back stands in other folders
    root = resolve(root)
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
    /** {@link testFor} for the entry `was`, which must be the one at `path`. */
    const testOf = (path: string, was: Entry) => {
        const now = lstatSync(path, { bigint: true })
        if (!isSame(now, was)) throw createError('ESTALE', `${path} was replaced`, 409)
        return testFor(path, now)
    }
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

    /** A place as a message says it: vault-relative, or absolute outside the vault. */
    const told = (at: string): string => {
        const rel = relative(top, at)
        return rel !== '..' && !rel.startsWith(`..${sep}`) ? toPosix(rel) : at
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
        const back = (at: string, home: string, was: Entry, isTaken: boolean): never => {
            const folder = dirname(home)
            const own = folderAt(folder)
            try {
                const isRight = (real: string) => isPlace(real, folder) && isSame(folderAt('.'), own)
                const done = putInto(at, folder, basename(home), { root, isRight, isIt: testOf(at, was), isTaken })
                if (done === 'done') throw swapped()
                if (done === 'twice') throw swapped(`${home} is at its place, and still has a second name in the folder that ${dirname(at)} led to`)
                if (done.held) throw swapped(`${home} is in the folder that ${dirname(at)} led to, called ${done.held}`)
                if (done.at) at = done.at
            } catch (e) {
                if (e instanceof RefusedMove) throw e
            }
            throw swapped(`${home} is now ${at}`)
        }
        for (const { at, was, copy, heal } of others) {
            const now = entryAt(at)
            if (isSame(now, was)) continue
            const isIt = (p: string) => isSame(entryAt(p), was)
            const spot = spots.find(isIt)
            if (heal) {
                if (now) continue
                let done: ReturnType<typeof putInto> = {}
                let away = spot
                for (let i = 0; i < HELD_TRIES && done !== 'done'; i++) {
                    // a script may have the folder it went to in another place by now
                    away = [...spots, ...kept.map(at => join(at, name))].find(isIt) ?? findIn(top, name, isIt)
                    try {
                        if (away) done = putInto(away, dirname(at), basename(at), { root, isRight: real => isPlace(real, dirname(at)), isIt, isTaken: isAlone(away) })
                    } catch {
                        // what decides something is written again below
                    }
                    if (typeof done === 'object' && done.held) break
                }
                const missing = heal()
                if (missing.length > 0) throw swapped(missing.join(' and '))
                if (done === 'done') throw swapped()
                const where = typeof done === 'object' && done.held ? `, called ${done.held}` : away ? ` and is now ${told(leadsTo(away))}` : ''
                throw swapped(`${at} was taken away${where}; the files that decide what the daemon runs were written again at its place`)
            } else if (copy && !now) {
                // a script may have given the file a second name while it was away, so it is made anew
                if (copy.heal()) {
                    if (spot) discard(spot, was)
                } else if (spot && entryAt(spot)?.nlink === 1n) back(spot, at, was, true)
                else if (spot) throw swapped(`${at} is now ${setAsideIf(spot)}, and could not be written again`)
                else throw swapped(`${at} is gone, and could not be written again`)
                throw swapped()
            } else if (spot) back(spot, at, was, isAlone(spot))
        }
        // whatever is in a protected place now comes out of it below, also when a script swapped the file
        if (landed) return
        const there = entryAt(toAbs)
        if (isThere || !there || spots.some(isAt)) return
        // the folder was led there after the rename, and this was there before
        const isInPlace = isFolder(dirname(toAbs), target)
        if (!isInPlace && isProtected(join(leadsTo(dirname(toAbs)), name))) return
        const isTaken = isInPlace && isAlone(toAbs)
        const home = leadsTo(dirname(fromAbs))
        // nothing gets the place of a definition, but a folder that holds a vault goes back to where it was
        const isOpen = !isProtected(join(home, basename(from))) || (isInPlace && !kept.some(at => isPlace(home, at)) && !isProtectedPlace(root, home))
        if (!isFolder(home, source) && isOpen) back(toAbs, join(home, basename(from)), there, isTaken)
        // where it came from is not known, so neither is whether it was hidden there: the trash hides it if so
        if (!isFolder(home, source) || isAt(fromAbs)) throw swapped(`another file of that name is now ${isToTrash ? to : (toTrash(toAbs, name, there, isTaken) ?? to)}`)
        // the folder is the one it was, and a save gave the file a new entry in the last moment
    }

    /** Moves the entry `was`, which is at `at`, to the trash and says where it is then; undefined when it was not
     *  touched, or when the trash is a link. */
    function toTrash(at: string, name: string, was: Entry, isTaken: boolean): string | undefined {
        const trash = join(top, '.trash')
        try {
            const isIt = testOf(at, was)
            mkdirSync(trash, { recursive: true })
            if (leadsTo(trash) !== trash) return undefined
            const rel = trashName(name)
            const done = putInto(at, trash, basename(rel), { root, isRight: real => isPlace(real, trash), isIt, isTaken })
            if (typeof done === 'object' && done.held) return `in the folder that ${dirname(to)} led to, called ${done.held}`
            if (typeof done === 'object' && done.at) return told(done.at)
            return done === 'done' ? rel : undefined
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
        let now = join(leadsTo(dirname(at)), basename(at))
        try {
            const back = entryAt(fromAbs) ? freeName(from) : from
            const done = putInto(now, dirname(fromAbs), basename(back), { root, isRight: () => isSame(folderAt('.'), source), isIt: isAt, isTaken: isOne })
            const nowAt = back === from ? undefined : back
            if (done === 'twice') throw new RefusedMove(swapped(`${from} is ${back === from ? 'at its place' : `now ${back}`}, and still has a second name in the folder that ${dirname(to)} led to`), from, nowAt)
            if (done === 'done') throw new RefusedMove(swapped(back === from ? 'nothing was moved, so try again' : `it is now ${back}`), from, nowAt)
            if (done.held) throw new RefusedMove(swapped(`${from} is in the folder that ${dirname(to)} led to, called ${done.held}`), from)
            if (done.at) now = done.at
        } catch (e) {
            if (e instanceof RefusedMove) throw e
        }
        const last = isAt(now) ? now : isOne ? findIn(top, name, isAt) : undefined
        if (last === undefined) throw new RefusedMove(swapped(`where ${from} is now cannot be told`), from)
        throw new RefusedMove(swapped(`it is now ${told(last)}`), from, told(last))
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
        throw new RefusedMove(
            `${isToTrash ? 'the trash of this vault' : dirname(to)} was a link to files that decide what the daemon runs; ${from} is now ${aside}`,
            from,
            told(aside),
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
