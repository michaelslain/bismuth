// Puts back what a cron's session did to its own definition and to the process definitions, which the daemon
// runs. A session can leave a link in place of a definition or of the folder that holds it, so nothing here
// reads or writes through a link that was not there before the run: what a link leads to may be the settings,
// a hidden note or another vault's definitions. A run cut off with the daemon is put right when the daemon starts again.
import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { renameWithRetrySync } from '../../../core/src/atomicWrite.ts'
import { beginUserWrite } from '../../../core/src/daemonRuns/userWrites.ts'
import { leadsToProtected } from '../../../core/src/strayLink.ts'
import { leadsTo, normalizeForCompare } from '../../../core/src/visibility.ts'
import { interruptedRuns, rememberHeld, type Remembered } from './heldDefinitions.ts'

/** What was at a path: `link` is what it held when it was a link, `real` where it led. */
type Place = { path: string; kind: 'none' | 'link' | 'folder' | 'file'; link?: string; real: string }

/** `text` is absent for a file that could not be read, or a link that {@link isAstray}. `targetIn` is the number the disk
 *  gives the folder of the file that a link leads to. */
type Definition = Place & { text?: string; mode?: number; targetIn?: number }

/** `definitions`, by file name, is absent when the folder could not be listed or is a link that {@link isAstray}. */
type Processes = { folder: Place; definitions?: Record<string, Definition> }

type Run = { vault: string; cronFile: string; processesDir: string; tag: string }

/** What a run found when it began, as plain data. */
export type Held = Run & {
    /** The folder of the crons, and where the folder that it is in, and the one the processes are in, really are. */
    crons: Place
    parents: { crons: string; processes: string }
    cron: Definition
    processes: Processes
    /** The number the disk gives the folder of each, and the one that folder is in, which tells a drive from the empty
     *  folder that waits for it. */
    inodes: { crons: Inodes; processes: Inodes }
    /** Set once the cron is as it was, while something else still has to be put back. */
    isCronRight?: boolean
    /** What the oldest of the overlapping runs found, which no run under way has changed. */
    first: Processes
}

type Inodes = { folder?: number; parent?: number }

export type GuardedRun = Run & {
    /** Test seam: stands in for the system where another user owns a folder, which takes no change of its mode. */
    chmod?: typeof chmodSync
    /** Test seam: the machine folder that keeps what the run found. */
    machineDir?: string
}

export type DefinitionGuard = {
    /** Never throws: what cannot be put back is logged. `beforeChange` is awaited once, ahead of the changes, when
     *  there are any to make. */
    restore: (beforeChange?: () => Promise<void>) => Promise<void>
}

/** What `look` gives, or `otherwise` where a script left something that cannot be looked at, such as a link through a file. */
function tryLook<T>(look: () => T, otherwise: T): T {
    try {
        return look()
    } catch {
        return otherwise
    }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

function placeOf(path: string): Place {
    const at = lstatSync(path, { throwIfNoEntry: false })
    const real = leadsTo(path)
    if (at === undefined) return { path, kind: 'none', real }
    if (at.isSymbolicLink()) return { path, kind: 'link', link: readlinkSync(path), real }
    return { path, kind: at.isDirectory() ? 'folder' : 'file', real }
}

/** Whether `place` is a link to another place of the vault, or to what decides what is hidden or runs in any vault.
 *  A script may have left it, and what it leads to is no definition: the person may be writing there. A link to a
 *  place of their own outside the vault is their arrangement, and its text is guarded there. */
function isAstray({ path, link, real }: Place, vault: string): boolean {
    if (link === undefined) return false
    const at = normalizeForCompare(real)
    // from the real folder on, so that a `.daemon` kept elsewhere is not itself taken for such a link
    const own = join(leadsTo(dirname(path)), basename(path))
    return leadsToProtected(own, vault) || [vault, join(vault, '.daemon')].map(p => normalizeForCompare(leadsTo(p))).some(top => at === top || at.startsWith(`${top}/`))
}

/** Follows no link at the last name, and waits for no pipe there, on the systems that can be told so. */
const PLAIN_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

/** What the file at `path` holds, one character for each byte, so that it is put back and compared exactly; undefined
 *  when it cannot be read, or is no plain file. Asked of the opened file: a script can swap what is at a path. */
function textOf(path: string): string | undefined {
    try {
        if (!lstatSync(path).isFile()) return undefined
        const fd = openSync(path, PLAIN_READ)
        try {
            return fstatSync(fd).isFile() ? readFileSync(fd, 'latin1') : undefined
        } finally {
            closeSync(fd)
        }
    } catch {
        return undefined
    }
}

const inodeOf = (path: string) => tryLook(() => statSync(path).ino, undefined)

function definitionAt(path: string, vault: string): Definition {
    const place = placeOf(path)
    if (place.kind === 'none' || isAstray(place, vault)) return place
    const text = textOf(place.real)
    return text === undefined ? place : { ...place, text, mode: lstatSync(place.real).mode & 0o777, ...(place.kind === 'link' && { targetIn: inodeOf(dirname(place.real)) }) }
}

function processesAt(path: string, vault: string): Processes {
    const folder = placeOf(path)
    if (folder.kind === 'none') return { folder, definitions: {} }
    if (isAstray(folder, vault)) return { folder }
    try {
        const all = readdirSync(path)
        // the person's drive may not be there yet, which leaves an empty folder where it will be
        if (folder.kind === 'link' && all.length === 0) return { folder }
        const names = all.filter(f => f.endsWith('.md'))
        return { folder, definitions: Object.fromEntries(names.map(f => [f, definitionAt(join(path, f), vault)])) }
    } catch {
        // a folder kept on a drive that is not there now: its definitions are not known, which is not the same as none
        return { folder }
    }
}

const isSamePlace = (a: Place, b: Place) => a.kind === b.kind && a.link === b.link && a.real === b.real
const isSameDefinition = (a: Definition | undefined, b: Definition | undefined) =>
    a === undefined || b === undefined ? a === b : isSamePlace(a, b) && a.text === b.text

/** Make a file or a link at `path` in one step, with `make`, under a name no script can have put something at.
 *  `ahead` runs once that is made and is about to take the place of what is at `path`. */
function replace(path: string, make: (tmp: string) => void, ahead?: () => void): void {
    const tmp = join(dirname(path), `.${randomUUID()}.tmp`)
    try {
        make(tmp)
        ahead?.()
        renameWithRetrySync(tmp, path)
    } catch (e) {
        rmSync(tmp, { force: true })
        throw e
    }
}
/** `text` is of {@link textOf}. */
const writeFile = (path: string, text: string, mode?: number, ahead?: () => void) =>
    replace(path, tmp => writeFileSync(tmp, text, { flag: 'wx', mode, encoding: 'latin1' }), ahead)

/** Ends the name of a copy that stays until the person deletes it (oldCopies.ts goes by the time that ends the others). */
const LASTING = '-keep'
/** Whether the copies made now are such ones: those of a run that was cut off, which may be the person's work since. Set
 *  only while {@link restoreInterrupted} works, which waits for nothing. */
let areCopiesLasting = false

/** What the names beside `path` start with, short enough to be followed by the rest. */
const asidePrefix = (path: string) => `${basename(path).slice(0, 60)}.replaced-`

/** A name beside `path` that is free. */
function asideOf(path: string): string {
    const name = join(dirname(path), `${asidePrefix(path)}${Date.now()}`)
    for (let i = 0; ; i++) {
        const free = `${name}${i === 0 ? '' : `-${i}`}${areCopiesLasting ? LASTING : ''}`
        if (placeOf(free).kind === 'none') return free
    }
}

/** The end of a name the guard gave. The person may have given another, to keep the copy, and that one is theirs. */
const GIVEN = new RegExp(`^\\d{13}(-\\d+)?(${LASTING})?$`)

/** The copies beside `path` that keep `text`, the lasting ones first. */
function copiesOf(path: string, text: string): string[] {
    const dir = dirname(path)
    const prefix = asidePrefix(path)
    const copies = readdirSync(dir).filter(f => f.startsWith(prefix) && GIVEN.test(f.slice(prefix.length)) && textOf(join(dir, f)) === text)
    return copies.sort((a, b) => Number(b.endsWith(LASTING)) - Number(a.endsWith(LASTING))).map(f => join(dir, f))
}

/** Keep `text`, which was at `path`, in a file beside it. One that already holds it gets the time of now in its name,
 *  so that it is kept as long as a new one. */
function keepBeside(path: string, text: string): void {
    const [copy] = copiesOf(path, text)
    if (copy === undefined) writeFile(asideOf(path), text)
    else if (!copy.endsWith(LASTING)) renameSync(copy, asideOf(path))
}

/** Give what is at `file` a name beside `path`, the place it is a definition for, since the person may have edited it
 *  during the run: the file itself and no copy, which a full disk, or a file that cannot be read, would not leave.
 *  Returns the name, or undefined with nothing there. Throws when it can have none, so that it is not written over. */
function nameAside(path: string, file: string): string | undefined {
    let why: unknown
    // the place of a definition that the person keeps elsewhere may be on another disk
    for (const beside of path === file ? [path] : [path, file])
        for (const give of [linkSync, renameSync]) {
            if (placeOf(file).kind === 'none') return undefined
            try {
                const to = asideOf(beside)
                give(file, to)
                return to
            } catch (e) {
                why = e
            }
        }
    throw new Error(`what is there now could not be kept beside it, so it stays: ${message(why)}`)
}

/** Take the name `kept`, of {@link nameAside}, away again where nothing is lost with it: a link, a pipe, a file that has
 *  another name, which may be a hidden note that a script gave this one, and one whose text a lasting copy holds. An
 *  older copy of the same text goes instead, since it would be deleted sooner. */
function dropNeedless(path: string, kept: string): void {
    const at = lstatSync(kept)
    if (!at.isFile() || at.nlink > 1) return unlinkSync(kept)
    const text = textOf(kept)
    if (text === undefined) return
    const dirs = new Set([dirname(path), dirname(kept)])
    const same = [...dirs].flatMap(dir => copiesOf(join(dir, basename(path)), text)).filter(p => p !== kept)
    if (same.some(p => p.endsWith(LASTING))) unlinkSync(kept)
    else for (const p of same) unlinkSync(p)
}

/** Take the definition at `path` away. What only it holds is kept beside it: the person may have made it. */
function takeAway(path: string): void {
    const { kind } = placeOf(path)
    if (kind === 'link') return unlinkSync(path)
    const to = setAside(path)
    if (kind === 'file') dropNeedless(path, to)
}

/** Move a file or folder that stands where a link or a folder belongs to a name beside it, which nothing loads: it
 *  may hold something the person wants. */
function setAside(path: string): string {
    const to = asideOf(path)
    console.warn(`[cron] Guard: ${path} was replaced; what is there now is kept as ${to}`)
    renameSync(path, to)
    return to
}

/** Put a link at `path`, in place of what is there. */
function putLink(path: string, target: string): void {
    const { kind } = placeOf(path)
    if (kind === 'folder' || kind === 'file') setAside(path)
    replace(path, tmp => symlinkSync(target, tmp))
}

/** Have the folder at `path` take writes again: a run can close it against them. One of another user's keeps its mode,
 *  and may take a write all the same. */
function openFolder(path: string, chmod: typeof chmodSync): void {
    const { mode } = lstatSync(path)
    if ((mode & 0o700) === 0o700) return
    try {
        chmod(path, (mode & 0o777) | 0o700)
    } catch {
        // the write says what is wrong
    }
}

const elsewhere = (path: string) => new Error(`${path} leads to another place than before the run`)

/** Have `was`, a folder, at its place again. False when there was none, and none is left. What is there instead stays
 *  and this throws, unless `replaces`: then a link goes, and a file or a folder is set aside. */
function folderBack(was: Place, parent: string, replaces: boolean, chmod: typeof chmodSync): boolean {
    if (leadsTo(dirname(was.path)) !== parent) throw elsewhere(was.path)
    if (placeOf(parent).kind === 'folder') openFolder(parent, chmod)
    const now = placeOf(was.path)
    if (now.kind !== was.kind || now.link !== was.link) {
        if (was.kind === 'none' && now.kind === 'folder') return true
        if (now.kind !== 'none' && !replaces) throw elsewhere(was.path)
        if (now.kind === 'link') unlinkSync(was.path)
        else if (now.kind !== 'none') setAside(was.path)
        if (was.kind === 'none') return false
        if (was.link === undefined) mkdirSync(was.path)
        else putLink(was.path, was.link)
    }
    if (was.kind === 'none') return false
    if (leadsTo(was.path) !== was.real) throw elsewhere(was.path)
    return true
}

/** The folder of `was` is known to be the one it was. */
function definitionBack(was: Definition, tag: string, isLate: boolean): void {
    const now = placeOf(was.path)
    const isLinkBack = was.link !== undefined && now.link !== was.link
    const file = was.link === undefined ? was.path : was.real
    if (isLinkBack) {
        console.warn(`${tag} Guard: ${was.path} was a link and is not that link now — putting it back`)
        putLink(was.path, was.link!)
    }
    if (was.text === undefined) return
    if (was.link !== undefined && leadsTo(was.path) !== was.real) throw elsewhere(was.path)
    const there = placeOf(file)
    if (textOf(file) === was.text) return
    // as for a folder: its drive may not be there yet
    if (isLate && was.link !== undefined && there.kind === 'none' && inodeOf(dirname(file)) !== was.targetIn) throw new Error(`the folder of ${file} is not there, or not the one it was`)
    console.warn(`${tag} Guard: ${was.path} was changed or deleted — putting it back`)
    if (there.kind === 'folder') setAside(file)
    let kept: string | undefined
    // a rename, so that neither a link at the file nor another name of the same file is written through
    writeFile(file, was.text, was.mode, () => {
        if (there.kind === 'file') kept = nameAside(was.path, file)
    })
    if (kept !== undefined) dropNeedless(was.path, kept)
}

/** What each run under way found, by the processes folder. */
const underWay = new Map<string, Set<Held>>()

const inodesOf = (dir: string): Inodes => ({ folder: inodeOf(dir), parent: inodeOf(dirname(dir)) })

/** What is there now of all that a run can change. */
function look({ vault, cronFile, processesDir, tag }: Run): Held {
    const crons = placeOf(dirname(cronFile))
    const processes = processesAt(processesDir, vault)
    return {
        vault,
        cronFile,
        processesDir,
        tag,
        crons,
        inodes: { crons: inodesOf(crons.path), processes: inodesOf(processesDir) },
        parents: { crons: leadsTo(dirname(crons.path)), processes: leadsTo(dirname(processesDir)) },
        cron: isAstray(crons, vault) ? placeOf(cronFile) : definitionAt(cronFile, vault),
        processes,
        first: [...(underWay.get(processesDir) ?? [])][0]?.first ?? processes,
    }
}

/** Remembers the definition of the cron that is about to run and every process definition of `vault`. Other crons
 *  are not held: the person may edit them while this one runs. `tag` starts each log line. The caller calls
 *  `restore` once, however the run ends. Never throws: a run whose definitions cannot be read goes on unguarded. */
export async function guardDefinitions(run: GuardedRun): Promise<DefinitionGuard> {
    try {
        // before it is taken for what was there
        restoreInterrupted(run.vault, run.machineDir, true)
        const held = look(run)
        if (held.processes.definitions === undefined) console.warn(`${run.tag} the definitions in ${run.processesDir} are not guarded: it cannot be listed, or is a link to an empty folder or to another place of the vault`)
        const others = [...(underWay.get(run.processesDir) ?? [])]
        underWay.set(run.processesDir, new Set([...others, held]))
        const { restore } = holding(held, others, { chmod: run.chmod, remembered: remember(held, run.machineDir) })
        return { restore }
    } catch (e) {
        console.error(`${run.tag} its definition and the process definitions are not guarded: ${message(e)}`)
        return { restore: async () => {} }
    }
}

/** Undefined where it cannot be kept: then the run is guarded only as long as this daemon lives. */
function remember(held: Held, machineDir?: string): Remembered | undefined {
    try {
        return rememberHeld(held.vault, held, machineDir)
    } catch (e) {
        console.error(`${held.tag} the definitions are not put back if the daemon stops during the run: ${message(e)}`)
        return undefined
    }
}

/** Puts back what the cron runs of `vault` changed that a daemon before this one was running when it stopped. A definition
 *  that was written after that is the person's, and stays; every other is as the run found it again, with a copy of what
 *  was there. Never throws, and waits for nothing, so that no run begins in between. What could not be put back is tried
 *  again a while later, or with `isNow` at once, but never while a run of this daemon goes on: what that found would come back. */
export function restoreInterrupted(vault: string, machineDir?: string, isNow = false): void {
    if ([...underWay.values()].some(runs => [...runs].some(r => r.vault === vault))) return
    areCopiesLasting = true
    try {
        const runs = interruptedRuns(vault, machineDir, isNow)
        // all of them are judged by what is there now, before the first is put back
        const guards = runs.map(({ held, until, ended }, i) =>
            holding(held, runs.slice(0, i).map(r => r.held), { remembered: { ended }, theirs: changedSince(held, until), isLate: true }),
        )
        for (const { restoreNow } of guards) restoreNow()
    } catch (e) {
        console.error(`[cron] Guard: what an interrupted run changed was not put back: ${message(e)}`)
    } finally {
        areCopiesLasting = false
    }
}

/** The paths, of those a run held, that the person wrote after `until`. A definition that is gone is not one, since nothing
 *  tells who deleted it, unless it has another name now, one that no definition had. */
function changedSince({ vault, cronFile, cron, processesDir, processes, first }: Held, until: number): Set<string> {
    const now = Date.now()
    const isLater = (path: string, isName = false) =>
        tryLook(() => {
            const at = lstatSync(path)
            // The time of the text can be set by a script, and that of the file is new with a mere look at it on some systems.
            return at.ctimeMs > until && (isName || (at.mtimeMs > until && at.mtimeMs <= now))
        }, false)
    const isWritten = (path: string, was: Definition | undefined) =>
        // where a link leads counts only for the person's own link
        isLater(path) || (was?.link !== undefined && tryLook(() => readlinkSync(path) === was.link, false) && isLater(was.real))

    const found = { ...first.definitions, ...processes.definitions }
    const theirs = new Set<string>()
    const lookIn = (dir: string, held: Definition[]) => {
        const names = tryLook(() => readdirSync(dir), []).filter(f => f.endsWith('.md'))
        const isGone = (d: Definition) => tryLook(() => placeOf(d.path).kind === 'none', false)
        for (const path of names.map(f => join(dir, f)).filter(p => !held.some(d => d.path === p))) {
            // renamed: a name of now for a text the run found. The time of the text stays as it was.
            const from = held.filter(d => d.text !== undefined && isGone(d) && d.text === textOf(path))
            if (from.length === 0 || !isLater(path, true)) continue
            for (const p of [path, ...from.map(d => d.path)]) theirs.add(p)
        }
        return names
    }
    if (!tryLook(() => isAstray(placeOf(dirname(cronFile)), vault), true)) lookIn(dirname(cronFile), [cron])
    if (isWritten(cronFile, cron)) theirs.add(cronFile)
    for (const f of new Set([...lookIn(processesDir, Object.values(found)), ...Object.keys(found)])) {
        const path = join(processesDir, f)
        if (isWritten(path, found[f])) theirs.add(path)
    }
    // that of a folder is new with each file in it
    if (tryLook(() => placeOf(processesDir).kind === 'link', false) && isLater(processesDir)) theirs.add(processesDir)
    return theirs
}

type Holding = {
    chmod?: typeof chmodSync
    remembered?: Remembered
    /** The paths known to be changed by the person since. */
    theirs?: ReadonlySet<string>
    /** The run was cut off, and is put right by a later daemon. */
    isLate?: boolean
}

/** `others` are the runs that were under way when that of `held` began, the oldest first. */
function holding(held: Held, others: Held[], { chmod = chmodSync, remembered, theirs = new Set(), isLate = false }: Holding): DefinitionGuard & { restoreNow: () => void } {
    const { vault, cronFile, processesDir, tag, crons, parents, cron, processes: found, first, inodes } = held
    const cronNow = (): Definition => (isAstray(crons, vault) ? placeOf(cronFile) : definitionAt(cronFile, vault))

    // What differs from what a run still under way found is that run's doing or the person's, and nothing tells which.
    // So what any of them found may stand at the end. What none found is this run's own, and gives way to the first.
    const snapshots = [first, ...others.map(o => o.processes), found]
    const folderFound = (): Processes => {
        const now = placeOf(processesDir)
        return snapshots.findLast(s => isSamePlace(s.folder, now)) ?? snapshots[0]!
    }
    // no folder at all is an empty one
    const isVersionOf = (s: Processes, folder: Place) => isSamePlace(s.folder, folder) || (s.folder.kind === 'none' && folder.kind === 'folder')
    const versionsOf = (folder: Place) => snapshots.filter(s => s.definitions !== undefined && isVersionOf(s, folder)).map(s => s.definitions!)

    /** The names of the definitions that hold what no snapshot of `folder` does. */
    const changedIn = (folder: Place): string[] => {
        const versions = versionsOf(folder)
        const there = readdirSync(processesDir).filter(f => f.endsWith('.md'))
        const names = new Set([...versions.flatMap(v => Object.keys(v)), ...there])
        return [...names].filter(f => {
            const path = join(processesDir, f)
            if (isTheirs(path)) return false
            const at = definitionAt(path, vault)
            const now = at.kind === 'none' ? undefined : at
            return !versions.some(v => isSameDefinition(v[f], now))
        })
    }

    /** The folder that was there when `theirs` was gathered is not the one there now. */
    let isSwapped = false
    const isTheirs = (path: string) => theirs.has(path) && !isSwapped

    /** The folder is not the one that was found, and the person made it so. */
    const isTheirFolder = (folder: Place) => theirs.has(processesDir) && !isSamePlace(folder, placeOf(processesDir))

    const isAsFound = () => {
        if (!theirs.has(cronFile) && !isSameDefinition(cron, cronNow())) return false
        const { folder } = folderFound()
        if (isTheirFolder(folder)) return true
        if (!isSamePlace(folder, placeOf(processesDir))) return false
        return folder.kind === 'none' || versionsOf(folder).length === 0 || changedIn(folder).length === 0
    }

    /** One path that cannot be looked at, such as a folder that is now a file, is a change too. */
    const asFound = () => {
        try {
            return isAsFound()
        } catch {
            return false
        }
    }

    let isRight = true
    let isCronRight = false
    const attempt = (what: string, work: () => void) => {
        try {
            work()
        } catch (e) {
            isRight = false
            console.error(`${tag} Guard: ${what} was not put back: ${message(e)}`)
        }
    }

    /** After the run was cut off, `dir` may be behind a link to a drive that is not there now. What is written in the empty
     *  folder that waits for it would be under the drive, and what is on it would stay. `names` are of files that were there.
     *  Asked twice: `isBack` once `dir` is the folder it was, and before that of the folder it is in. */
    const assertDriveThere = (dir: string, was: Inodes, names: string[], isBack: boolean) => {
        if (!isLate || names.length === 0) return
        const now = inodesOf(dir)
        const isBehindLink = (path: string) => leadsTo(path) !== join(leadsTo(vault), relative(vault, path))
        const isOther = (isBehindLink(dirname(dir)) && now.parent !== was.parent) || (isBack && isBehindLink(dir) && now.folder !== was.folder)
        // some disks number their folders anew each time
        if (isOther && !names.some(f => placeOf(join(dir, f)).kind !== 'none'))
            throw new Error('it is behind a link to a folder that is not the one it was, so its drive may not be there yet')
    }

    /** What the run found at a place the person wrote since is only in the file that goes when this is done. */
    const keepText = (path: string, text: string | undefined) => {
        const dir = dirname(path)
        if (text !== undefined && !readdirSync(dir).some(f => f.endsWith('.md') && textOf(join(dir, f)) === text)) keepBeside(path, text)
    }

    const cronBack = () => {
        if (cron.kind === 'none' || held.isCronRight) return
        assertDriveThere(crons.path, inodes.crons, [basename(cronFile)], false)
        if (theirs.has(cronFile)) return keepText(cronFile, cron.text)
        // other crons may be behind a link that is new here, so it stays, and nothing is written through it
        folderBack(crons, parents.crons, false, chmod)
        assertDriveThere(crons.path, inodes.crons, [basename(cronFile)], true)
        if (!isAstray(crons, vault)) openFolder(crons.real, chmod)
        definitionBack(cron, tag, isLate)
    }

    const processesBack = () => {
        const { folder } = folderFound()
        const versions = versionsOf(folder)
        // the definitions in it are as the run left them, and are put right where they are now
        if (isTheirFolder(folder)) return inFolder(folder, versions)
        const checkDrive = (isBack: boolean) => assertDriveThere(processesDir, inodes.processes, Object.keys(versions[0] ?? {}), isBack)
        checkDrive(false)
        // what the person wrote was in the folder that goes
        const now = placeOf(processesDir)
        // with none found, a folder that is there now stays
        if (!isSamePlace(folder, now) && !(folder.kind === 'none' && now.kind === 'folder')) isSwapped = true
        if (!folderBack(folder, parents.processes, true, chmod) || versions.length === 0) return
        checkDrive(true)
        inFolder(folder, versions)
    }

    const inFolder = (folder: Place, versions: Record<string, Definition>[]) => {
        if (versions.length === 0) return
        if (isAstray(placeOf(processesDir), vault)) throw elsewhere(processesDir)
        openFolder(leadsTo(processesDir), chmod)
        for (const f of changedIn(folder)) {
            const path = join(processesDir, f)
            const was = versions[0]![f]
            attempt(path, () => {
                if (was !== undefined) return definitionBack(was, tag, isLate)
                console.warn(`${tag} Guard: ${path} was made during the run — taking it away`)
                takeAway(path)
            })
        }
    }

    /** What was there when this run began may be the person's. It is kept beside its place when it is gone from there,
     *  or when a run still under way will put an older text back. */
    const keepTheirs = () => {
        const isLast = isLastRun()
        const now = placeOf(processesDir)
        // An earlier run may have deleted one before this run began, which then found none and lets none stand. Where the
        // folder is another one by now, hasLost has the text kept.
        if (now.kind !== 'none' && (now.real === first.folder.real || (isTheirFolder(first.folder) && !isAstray(now, vault))))
            for (const [f, { path, text }] of Object.entries(first.definitions ?? {}))
                attempt(path, () => {
                    if (isTheirs(path) || (isLast && found.definitions?.[f] === undefined && placeOf(path).kind === 'none')) keepText(path, text)
                })
        if (found.definitions === undefined || !(isSamePlace(found.folder, placeOf(processesDir)) || isTheirFolder(found.folder))) return
        const before = isVersionOf(first, found.folder) ? first.definitions : undefined
        for (const [f, { path, text }] of Object.entries(found.definitions)) {
            if (isTheirs(path)) attempt(path, () => keepText(path, text))
            if (text === undefined || isTheirs(path)) continue
            const stays = isLast || text === before?.[f]?.text
            if (stays && definitionAt(path, vault).text === text) continue
            openFolder(leadsTo(processesDir), chmod)
            attempt(path, () => keepBeside(path, text))
        }
    }

    /** The paths of what was kept beside a definition, or beside a folder of them. */
    const asides = () =>
        [dirname(cronFile), processesDir, dirname(processesDir)].flatMap(dir => {
            try {
                return readdirSync(dir).filter(f => f.includes('.replaced-')).map(f => join(dir, f))
            } catch {
                return []
            }
        })

    // nothing is awaited in here: a script still running could lead a folder elsewhere between a look at it and the write
    const putBack = () => {
        attempt(cronFile, cronBack)
        isCronRight = isRight
        attempt(processesDir, () => {
            processesBack()
            keepTheirs()
        })
    }

    /** No other run is under way that found the same. */
    const isLastRun = () => (underWay.get(processesDir)?.size ?? 1) === 1

    /** Whether a text that the run found is in none of the definitions there now, and in none of the copies. */
    const hasLost = () => {
        const textsIn = (dir: string) => {
            const files = tryLook(() => readdirSync(dir), []).filter(f => f.endsWith('.md') || f.includes('.replaced-'))
            return new Set(files.map(f => tryLook(() => textOf(leadsTo(join(dir, f))), undefined)))
        }
        const lacks = (dir: string, was: Definition[]) => {
            const texts = textsIn(dir)
            return was.some(d => d.text !== undefined && !texts.has(d.text))
        }
        const processes = [found, ...(isLate || isLastRun() ? [first] : [])].flatMap(p => Object.values(p.definitions ?? {}))
        return lacks(processesDir, processes) || (!held.isCronRight && lacks(dirname(cronFile), [cron]))
    }

    const failed = (e: unknown) => {
        isRight = false
        console.error(`${tag} Guard: the definitions were not put back: ${message(e)}`)
    }

    const finish = (before: string[]) => {
        // noted as no write of the run's: putting the run back must not take the copies away
        try {
            const now = asides()
            const kept = [...now.filter(p => !before.includes(p)), ...before.filter(p => !now.includes(p))]
            if (kept.length > 0) beginUserWrite(vault, kept.map(p => relative(vault, p)))?.()
        } catch (e) {
            console.error(`${tag} Guard: what it kept may be listed as changed by the run: ${message(e)}`)
        }
        const isLost = tryLook(hasLost, true)
        const left = underWay.get(processesDir)
        left?.delete(held)
        if (left?.size === 0) underWay.delete(processesDir)
        remembered?.ended({ isRight, isCronRight, isLost })
    }

    const restore = async (beforeChange: () => Promise<void> = async () => {}) => {
        const before = asides()
        try {
            if (asFound()) return attempt(processesDir, keepTheirs)
            await beforeChange().catch(e => console.error(`${tag} Guard: what it puts back may be listed as changed by the run: ${message(e)}`))
            putBack()
        } catch (e) {
            failed(e)
        } finally {
            finish(before)
        }
    }

    const restoreNow = () => {
        const before = asides()
        try {
            putBack()
        } catch (e) {
            failed(e)
        } finally {
            finish(before)
        }
    }

    return { restore, restoreNow }
}
