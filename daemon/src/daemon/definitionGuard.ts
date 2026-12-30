// Puts back what a cron's session did to its own definition and to the process definitions, which the daemon
// runs. A session can leave a link in place of a definition or of the folder that holds it, so nothing here
// reads or writes through a link that was not there before the run: what a link leads to may be the settings,
// a hidden note or another vault's definitions. A run cut off with the daemon is put right when the daemon starts again.
import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { renameWithRetrySync } from '../../../core/src/atomicWrite.ts'
import { parseWritten } from '../../../core/src/bases/exactNumbers.ts'
import { beginUserWrite, notePutBack } from '../../../core/src/daemonRuns/userWrites.ts'
import { definitionNotes, isTrashed, stopFollowing, textHash, type DefinitionChange, type SetKey } from '../../../core/src/definitionNotes.ts'
import { deleteFrontmatterKey, setFrontmatterKey } from '../../../core/src/frontmatter.ts'
import { toPosix } from '../../../core/src/posixPath.ts'
import { enabledLine, withEnabled } from '../../../core/src/seededCronSwitch.ts'
import { leadsToProtected } from '../../../core/src/strayLink.ts'
import { leadsTo, normalizeForCompare } from '../../../core/src/visibility.ts'
import { isOfSession, type Background } from './commandOrigin.ts'
import { tellKept } from './keptNotice.ts'
import { guardProcesses, putBackProcesses } from './leftovers.ts'
import { interruptedRuns, isAnyHeld, rememberHeld, type Remembered } from './heldDefinitions.ts'

/** What was at a path: `link` is what it held when it was a link, `real` where it led. */
type Place = { path: string; kind: 'none' | 'link' | 'folder' | 'file'; link?: string; real: string }

/** `text` is absent for a file that could not be read, or a link that {@link isAstray}. `targetIn` is the number the disk
 *  gives the folder of the file that a link leads to. */
type Definition = Place & { text?: string; mode?: number; targetIn?: number }

/** `definitions`, by file name, is absent when the folder could not be listed or is a link that {@link isAstray}. */
/** `displaced`: what was found under a name that the person gave to another definition, or that gave way as the run began. `away`: what the person
 *  moved out of the folder, into the trash or elsewhere, by where it is now. */
type Processes = { folder: Place; definitions?: Record<string, Definition>; taken?: string[]; displaced?: Definition[]; away?: Record<string, Away> }

/** `was`: what it is by the person's doing, their edits there included; null for one that no run had found. `left`: the hash of what it held as
 *  it went, where nothing noted their edits there. */
type Away = { was: Definition | null; left?: string }

type Run = { vault: string; cronFile: string; processesDir: string; tag: string }

/** What a run found when it began, as plain data. */
export type Held = Run & {
    /** The folder of the crons, and where the folder that it is in, and the one the processes are in, really are. */
    crons: Place
    parents: { crons: string; processes: string }
    /** By the path it has now: the person can give it another name. */
    cron: Definition
    /** The cron that the person moved out of the folder of the crons, and where it is now, vault-relative. */
    awayCron?: Away & { at: string }
    /** What the cron was, by the path, where the person put another file while a script had taken it away. */
    displacedCrons?: Definition[]
    /** The paths it had before the person gave it another name, and that they gave to no other file since. */
    leftCrons?: string[]
    /** The ids of the person's changes that are in `cron` by now; those in the processes are with them. */
    taken?: string[]
    processes: Processes
    /** The number the disk gives the folder of each, and the one that folder is in, which tells a drive from the empty
     *  folder that waits for it. */
    inodes: { crons: Inodes; processes: Inodes }
    /** Set once the cron is as it was, while something else still has to be put back. */
    isCronRight?: boolean
    /** The cron was behind a link that an overlapping run may have made, so nothing tells what it is to be: whatever is there stays. */
    isCronUnknown?: boolean
    /** What the oldest of the overlapping runs found, which no run under way has changed. */
    first: Processes
    /** When this run began to be guarded, and when the oldest of them did. */
    since?: number
    firstSince?: number
    /** The pid of the daemon that ran it. */
    daemon?: number
    /** The background processes that this daemon had started, once the run is told from the disk. */
    background?: Background[]
}

type Inodes = { folder?: number; parent?: number }

export type GuardedRun = Run & {
    /** Test seam: stands in for the system where another user owns a folder, which takes no change of its mode. */
    chmod?: typeof chmodSync
    /** Test seam: the machine folder that keeps what the run found. */
    machineDir?: string
}

export type DefinitionGuard = {
    /** Puts back what is not as the run found it, and goes on guarding. Returns whether there was anything. Never throws,
     *  and waits for nothing. */
    check: () => boolean
    /** {@link check}, and whether a process file was, or still is, not as it should be. */
    checkProcesses: () => boolean
    /** The same as `restore`, but goes on guarding by what the run found. */
    putRight: (beforeChange?: () => Promise<void>) => Promise<void>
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

/** Whether `a` and `b` are one file by two spellings, on a disk that takes `A` and `a` for one. */
const isSameFile = (a: string, b: string) => a !== b && a.toLowerCase() === b.toLowerCase() && tryLook(() => lstatSync(a).ino === lstatSync(b).ino, false)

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

/** Make a file or a link at `path` in one step, with `make`, under a name no script can have put something at. */
function replace(path: string, make: (tmp: string) => void): void {
    const tmp = join(dirname(path), `.${randomUUID()}.tmp`)
    try {
        make(tmp)
        renameWithRetrySync(tmp, path)
    } catch (e) {
        rmSync(tmp, { force: true })
        throw e
    }
}
/** `text` is of {@link textOf}. */
const writeFile = (path: string, text: string) => replace(path, tmp => writeFileSync(tmp, text, { flag: 'wx', encoding: 'latin1' }))

/** Gives the file `from` the name `to`, whole at once. False, with nothing done, where something has it already. */
function nameUnlessThere(from: string, to: string): boolean {
    try {
        guardSeams.linkSync(from, to)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST' || placeOf(to).kind !== 'none') return false
        // some disks know no second name for a file. Only there can what comes in this instant be written over
        renameWithRetrySync(from, to)
    }
    return true
}

/** Test seams. */
export const guardSeams = { linkSync }

/** As often as something new is met at a place that a definition is put back at. */
const MAX_MET = 20

/** Have `text` at `file`, the place of the definition `path`. What is there gets a name beside it first, and so does what
 *  comes there meanwhile: the person can save at any moment, and nothing of theirs is written over. */
function putFile(path: string, file: string, text: string, mode?: number): void {
    const tmp = join(dirname(file), `.${randomUUID()}.tmp`)
    const kept: string[] = []
    try {
        writeFileSync(tmp, text, { flag: 'wx', mode, encoding: 'latin1' })
        for (let met = 0; ; met++) {
            if (met === MAX_MET) throw new Error('something new is written there all the time')
            const { kind } = placeOf(file)
            // neither a link at the file nor another name of the same file is written through
            if (kind === 'link') unlinkSync(file)
            else if (kind === 'folder') setAside(file)
            else if (kind === 'file') {
                const to = nameAside(path, file)
                if (to !== undefined) kept.push(to)
            }
            if (nameUnlessThere(tmp, file)) break
        }
    } finally {
        rmSync(tmp, { force: true })
        for (const to of kept) {
            // one copy too many is no reason to call the definition wrong
            const isLeft = placeOf(to).kind !== 'none'
            if (isLeft) tryLook(() => dropNeedless(path, to), undefined)
        }
    }
}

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
    for (const beside of path === file ? [path] : [path, file]) {
        if (placeOf(file).kind === 'none') return undefined
        try {
            const to = asideOf(beside)
            renameWithRetrySync(file, to)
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
    if (!at.isFile()) return unlinkSync(kept)
    if (at.nlink > 1) {
        // an editor can save by giving its new file a second name, and take the first away right after
        const isBeingSaved = readdirSync(dirname(kept)).some(f => !f.endsWith('.md') && join(dirname(kept), f) !== kept && tryLook(() => lstatSync(join(dirname(kept), f)).ino, undefined) === at.ino)
        return isBeingSaved ? undefined : unlinkSync(kept)
    }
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
    renameWithRetrySync(path, to)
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
    putFile(was.path, file, was.text, was.mode)
}

/** What each run under way found, by the processes folder. */
const underWay = new Map<string, Set<Held>>()
const isUnderWay = (vault: string) => [...underWay.values()].some(runs => [...runs].some(r => r.vault === vault))

/** The runs that ended while another went on, which may still delete the copies of what they found, by the processes folder. */
const overBefore = new Map<string, { held: Held; remembered?: Remembered }[]>()

const inodesOf = (dir: string): Inodes => ({ folder: inodeOf(dir), parent: inodeOf(dirname(dir)) })

/** The clock that stamps a file can be this much behind the one that is asked here. */
const CLOCK_MS = 50

/** What a run found, less what a link leads to that `oldest`, a run still under way, did not find: a script of that run may
 *  have made it, to have a file of the person's taken for a definition and written to. There, what that run found counts. */
function lessNewLinks(held: Held, oldest: Held): Held {
    const { first } = oldest
    const firstSince = firstSinceOf(oldest)
    const isNew = (now: Place, was: Place | undefined) => now.kind === 'link' && (was === undefined || !isSamePlace(now, was))
    const hasNewFolder = held.parents.processes !== oldest.parents.processes || isNew(held.processes.folder, first.folder)
    const definitions = Object.entries(held.processes.definitions ?? {}).flatMap(([f, now]): [string, Definition][] => {
        const was = first.definitions?.[f]
        return !isNew(now, was) ? [[f, now]] : was ? [[f, was]] : []
    })
    const hasNewCrons = held.parents.crons !== oldest.parents.crons || isNew(held.crons, oldest.crons)
    // the oldest run did not look at this cron
    const isNewCron = tryLook(() => lstatSync(held.cronFile).isSymbolicLink() && lstatSync(held.cronFile).ctimeMs > firstSince - CLOCK_MS, false)
    return {
        ...held,
        crons: hasNewCrons ? oldest.crons : held.crons,
        parents: oldest.parents,
        inodes: { crons: hasNewCrons ? oldest.inodes.crons : held.inodes.crons, processes: hasNewFolder ? oldest.inodes.processes : held.inodes.processes },
        isCronUnknown: held.isCronUnknown || hasNewCrons || isNewCron,
        cron: hasNewCrons || isNewCron ? { path: held.cronFile, kind: 'none', real: held.cronFile } : held.cron,
        processes: hasNewFolder ? first : { ...held.processes, ...(held.processes.definitions && { definitions: Object.fromEntries(definitions) }) },
        first,
        firstSince,
    }
}

const sinceOf = (run: Held) => run.since ?? Infinity
const firstSinceOf = (run: Held) => run.firstSince ?? sinceOf(run)

/** Counts what the person saved in Bismuth, or let an agent save, since a run began as what that run found, so that it is
 *  not undone when the run ends. `runs` go by the same files. `untils`: when those that were cut off were over. */
function takeSaved(runs: Held[], machineDir?: string, untils = new Map<Held, number>()): void {
    const since = Math.min(...runs.map(firstSinceOf))
    if (runs.length === 0 || since === Infinity) return
    const { vault, processesDir } = runs[0]!
    // Each goes by its own beginning: what a run found later than a save is newer than that. Runs can share what they found.
    const sinces = new Map<Processes, number>()
    for (const run of runs)
        for (const [processes, at] of [[run.first, firstSinceOf(run)], [run.processes, sinceOf(run)]] as const) sinces.set(processes, Math.min(at, sinces.get(processes) ?? Infinity))
    // a script can start a command that looks like the person's
    const isOfRun = ({ at, by }: DefinitionChange) => by !== undefined && runs.some(r => at <= (untils.get(r) ?? Infinity) && isOfSession(by, { since: firstSinceOf(r), daemon: r.daemon, background: r.background }))
    const made = definitionNotes(vault, since, machineDir)
        .flatMap(({ path, changes }) => changes.map(change => ({ path: join(vault, path), change })))
        .filter(({ change }) => !isOfRun(change))
        .sort((a, b) => a.change.at - b.change.at)
    /** Those that came after `from`, each once: a later change can have changed the same setting again. `isIts` is asked of
     *  one when those before it are taken, which may have moved the file. */
    function* newTo(found: { taken?: string[] }, from: number, isIts: (path: string) => boolean) {
        for (const { path, change } of made) {
            if (change.at < from || found.taken?.includes(change.id) || !isIts(path)) continue
            found.taken = [...(found.taken ?? []), change.id]
            yield { path, change }
        }
    }
    for (const run of runs) {
        const dir = dirname(run.cronFile)
        for (const { path, change } of newTo(run, sinceOf(run), p => dirname(p) === dir || p === awayPathOf(run))) takeCron(run, path, change)
    }
    for (const [found, from] of sinces) {
        const { folder, definitions } = found
        if (!definitions) continue
        /** What came from outside the folder, where a run found it, by what the person did to it since: null for one that none
         *  did, undefined for a file that was no definition. */
        const knownAway = (change: DefinitionChange, path: string): Definition | null | undefined => {
            if (change.takenFrom === undefined) return undefined
            const cron = runs.map(r => r.awayCron).find(c => c !== undefined && (c.at === change.takenFrom || join(vault, c.at) === path))
            const known = found.away?.[change.takenFrom] ?? cron
            return known && isAsItWent(change, known) ? known.was : undefined
        }
        // in the order they were made, over all files: one that was renamed is made of what the other name held
        const isAway = (path: string) => found.away !== undefined && Object.hasOwn(found.away, relOf(vault, path))
        for (const { path, change } of newTo(found, from, p => dirname(p) === processesDir || isAway(p))) {
            if (dirname(path) !== processesDir) {
                found.away = awayAfter(found.away!, vault, path, change)
                continue
            }
            const name = basename(path)
            const at = { path, real: join(folder.real, name) }
            const { movedFrom, movedTo } = change
            const was = movedFrom !== undefined ? definitions[basename(movedFrom)] : knownAway(change, path)
            // a script made what got this name, gave it another one before, or wrote to it in the trash: this one is as it was
            if ((movedFrom !== undefined || was !== undefined) && !isKnown(was)) continue
            if (isTampered(change, from) && !was) continue
            if (movedTo !== undefined && dirname(join(vault, movedTo)) !== processesDir) found.away = { ...found.away, [movedTo]: { was: definitions[name] ?? null, ...leftOf(change) } }
            const there = definitions[name]
            // it may be made of one that a script moved on from where the person had put it
            if (change.takenFrom !== undefined && was === undefined) found.displaced = [...(found.displaced ?? []), ...lostIn(vault, found.away)]
            // the name was free, so a script had taken that one away: its text is kept beside the one that has the name now
            if ((was || change.takenFrom !== undefined) && there?.text !== undefined) found.displaced = [...(found.displaced ?? []), there]
            const now = was ? renamed(was, change, at) : changed(there, change, at)
            if (now === undefined || now.kind === 'none') delete definitions[name]
            else definitions[name] = now
        }
    }
}

/** For {@link Away}: only what the note of the person's move says it held tells of a change at a place that is not followed. */
const leftOf = ({ isFollowed, left }: DefinitionChange): Pick<Away, 'left'> => (isFollowed ? {} : { left: left ?? '' })

/** Whether what `change` took from outside the folder is to be what `away` says it was: always in the trash, where the person
 *  writes nothing, and where their edits are noted. Elsewhere they may have worked on it, unless it is just what it was as it went. */
const isAsItWent = ({ takenFrom, text, link }: DefinitionChange, { left }: Away): boolean => left === undefined || isTrashed(takenFrom!) || link !== undefined || left === textHash(text)

/** Those of `away` that are not where the person put them. */
const lostIn = (vault: string, away: Record<string, Away> = {}): Definition[] =>
    Object.entries(away).flatMap(([at, { was }]) => (was?.text !== undefined && tryLook(() => placeOf(join(vault, at)).kind === 'none', false) ? [was] : []))

const relOf = (vault: string, path: string) => toPosix(relative(vault, path))
const awayPathOf = ({ vault, awayCron }: Held) => awayCron && join(vault, awayCron.at)

/** `away`, by place, after the person's `change` of the file at `path`, one of them. */
function awayAfter(away: Record<string, Away>, vault: string, path: string, change: DefinitionChange): Record<string, Away> {
    const { [relOf(vault, path)]: its, ...others } = away
    const { was } = its!
    // to a place outside the folder, or back in it, where the note of that name says what it is by now
    if (change.isMovedAway) return change.movedTo === undefined ? others : { ...others, [change.movedTo]: { ...leftOf(change), ...its! } }
    // another file has the place
    if (change.takenFrom !== undefined) return Object.hasOwn(away, change.takenFrom) ? { ...others, [relOf(vault, path)]: away[change.takenFrom]! } : others
    const now = changed(was ?? undefined, change, { path, real: path })
    if (now?.kind === 'none') return others
    return { ...others, [relOf(vault, path)]: { was: now ?? null } }
}

/** Counts `change`, which the person made to the file at `path` in the folder of the crons, or where they put the cron of
 *  `run`, for that cron. */
function takeCron(run: Held, path: string, change: DefinitionChange): void {
    const { vault, cron } = run
    if (dirname(path) !== dirname(run.cronFile)) {
        const [now] = Object.entries(awayAfter({ [run.awayCron!.at]: run.awayCron! }, vault, path, change))
        run.awayCron = now && { ...now[1], at: now[0] }
        return
    }
    const at = { path, real: join(run.crons.real, basename(path)) }
    const { takenFrom, movedTo } = change
    const { awayCron } = run
    const isBack = awayCron !== undefined && awayCron.at === takenFrom && isAsItWent(change, awayCron)
    const was = isBack ? awayCron.was : takenFrom !== undefined && join(vault, takenFrom) === cron.path && !run.isCronUnknown ? cron : undefined
    if (isKnown(was)) {
        // one that has the name by now, while this one was away, is another file of theirs
        if (cron.path !== path && (was === cron || cron.kind === 'none')) run.leftCrons = [...(run.leftCrons ?? []), cron.path]
        run.leftCrons = run.leftCrons?.filter(p => p !== path)
        run.cron = renamed(was, change, at)
        run.awayCron = undefined
        return
    }
    // another file of theirs has the name now
    if (path !== cron.path) {
        if (change.text !== null || change.link !== undefined) run.leftCrons = run.leftCrons?.filter(p => p !== path)
        return
    }
    if (isTampered(change, sinceOf(run))) return
    if (movedTo !== undefined && dirname(join(vault, movedTo)) !== dirname(path) && isKnown(cron)) run.awayCron = { at: movedTo, was: cron, ...leftOf(change) }
    if (takenFrom !== undefined && awayCron) run.displacedCrons = [...(run.displacedCrons ?? []), ...lostIn(vault, { [awayCron.at]: awayCron })]
    const now = changed(cron, change, at) ?? cron
    if (now !== cron && now.kind !== 'none') run.isCronUnknown = false
    if (change.takenFrom !== undefined && cron.text !== undefined && now.text !== cron.text) run.displacedCrons = [...(run.displacedCrons ?? []), cron]
    run.cron = now
}

/** Whether `change` took a file out of the trash that was written or put there after `from`, when a run was under way. */
const isTampered = ({ takenFrom, fileAt }: DefinitionChange, from: number): boolean => takenFrom !== undefined && isTrashed(takenFrom) && fileAt !== undefined && fileAt > from - CLOCK_MS

/** Whether what `was` holds is known: a text, or where it leads for a link that {@link isAstray}. */
const isKnown = (was: Definition | null | undefined): was is Definition => was?.text !== undefined || was?.link !== undefined

type At = { path: string; real: string }

/** What `now` is with the person's `change`; undefined for none at all. */
function changed(now: Definition | undefined, { text, from, keys, link, takenFrom }: DefinitionChange, at: At): Definition | undefined {
    // a link from elsewhere, of which nothing tells whose it is
    if (link !== undefined) return now
    // a file of theirs, whatever had the name
    if (takenFrom !== undefined) return withText(undefined, text, at)
    if (from === undefined || from.includes(textHash(now?.text))) return withText(now, text, at)
    // made of a text that a script had changed: the person may not have seen that
    return now?.text === undefined || !keys ? now : { ...now, text: keys.reduce(withKey, now.text) }
}

/** What has the new name after the person's rename of `was`. What a script had written there does not come along, nor what it
 *  had put in place of a link. */
function renamed(was: Definition, { text, from }: DefinitionChange, at: At): Definition {
    if (was.link !== undefined) return { ...was, path: at.path }
    return { ...at, kind: 'file', mode: was.mode, text: text !== null && from?.includes(textHash(was.text)) ? text : was.text }
}

/** `text`, of {@link textOf}, with `key` of its settings set to `value`, or taken away with undefined; as it is where its
 *  settings cannot be read. */
function withKey(text: string, { key, value: read, json }: SetKey): string {
    const value = json === undefined ? read : tryLook(() => parseWritten(json), read)
    if (key === 'enabled' && typeof value === 'boolean' && enabledLine(text) !== undefined) return withEnabled(text, value)
    const md = Buffer.from(text, 'latin1').toString('utf8')
    const next = tryLook(() => (value === undefined ? deleteFrontmatterKey(md, key) : setFrontmatterKey(md, key, value)), md)
    return next === md ? text : Buffer.from(next, 'utf8').toString('latin1')
}

/** `was` with `text` in it, or deleted with null. `at` is where it is without a `was`. */
function withText(was: Definition | undefined, text: string | null, at: { path: string; real: string }): Definition {
    // a link of the person's was written through
    if (was?.link !== undefined && was.text !== undefined && text !== null) return { ...was, text }
    return text === null ? { ...at, kind: 'none' } : { ...at, kind: 'file', text, mode: was?.mode }
}

/** What is there now of all that a run can change. */
function look({ vault, cronFile, processesDir, tag }: Run): Held {
    const crons = placeOf(dirname(cronFile))
    const processes = processesAt(processesDir, vault)
    const before = [...(underWay.get(processesDir) ?? [])]
    const oldest = before[0]
    // a script of an earlier run of this cron goes on, and what it wrote is no text of the person's
    const same = before.find(r => r.cron.path === cronFile)
    const now = Date.now()
    const held: Held = {
        vault,
        cronFile,
        processesDir,
        tag,
        crons,
        inodes: { crons: inodesOf(crons.path), processes: inodesOf(processesDir) },
        parents: { crons: leadsTo(dirname(crons.path)), processes: leadsTo(dirname(processesDir)) },
        cron: isAstray(crons, vault) ? placeOf(cronFile) : definitionAt(cronFile, vault),
        processes,
        first: processes,
        since: now,
        firstSince: now,
        daemon: process.pid,
    }
    if (!oldest) return held
    const less = lessNewLinks(held, oldest)
    // what the person moved away during an earlier run can come back during this one
    const away: Record<string, Away> = Object.assign({}, ...before.map(r => r.processes.away))
    if (Object.keys(away).length > 0) less.processes = { ...less.processes, away }
    return same ? { ...less, crons: same.crons, cron: same.cron, awayCron: same.awayCron, leftCrons: same.leftCrons, isCronUnknown: same.isCronUnknown } : less
}

/** Remembers the definition of the cron that is about to run and every process definition of `vault`. Other crons
 *  are not held: the person may edit them while this one runs. `tag` starts each log line. The caller calls
 *  `restore` once, however the run ends. Never throws: a run whose definitions cannot be read goes on unguarded. */
export async function guardDefinitions(run: GuardedRun): Promise<DefinitionGuard> {
    try {
        // before it is taken for what was there
        restoreInterrupted(run.vault, run.machineDir, true)
        if (!isUnderWay(run.vault) && !isAnyHeld(run.vault, run.machineDir)) stopFollowing(run.vault, run.machineDir)
        takeSaved([...(underWay.get(run.processesDir) ?? [])], run.machineDir)
        // Nor is what a script of an earlier run wrote, be that over or still going on: this run would count it as found, and
        // leave it if it were written again once the other is over
        const before = displaceable(run)
        putBackProcesses(run.vault)
        const held = look(run)
        held.processes = withDisplaced(held.processes, before)
        if (held.processes.definitions === undefined) console.warn(`${run.tag} the definitions in ${run.processesDir} are not guarded: it cannot be listed, or is a link to an empty folder or to another place of the vault`)
        const others = [...(underWay.get(run.processesDir) ?? [])]
        underWay.set(run.processesDir, new Set([...others, held]))
        const { restore, putRight, check, checkProcesses } = holding(held, others, { chmod: run.chmod, machineDir: run.machineDir, remembered: remember(held, run.machineDir) })
        // what the run changed is nothing to start a process by while it goes on, either
        const free = guardProcesses(run.vault, checkProcesses)
        return { restore: before => restore(before).finally(free), putRight, check, checkProcesses }
    } catch (e) {
        console.error(`${run.tag} its definition and the process definitions are not guarded: ${message(e)}`)
        return { restore: async () => {}, putRight: async () => {}, check: () => false, checkProcesses: () => false }
    }
}

/** The files among the processes. One that has another name is none, since a script may have given a hidden note this one. */
function displaceable({ processesDir, vault }: Run): Processes {
    const { folder, definitions = {} } = processesAt(processesDir, vault)
    const isPlain = ({ kind, path }: Definition) => kind === 'file' && tryLook(() => lstatSync(path).nlink === 1, false)
    return { folder, definitions: Object.fromEntries(Object.entries(definitions).filter(([, d]) => isPlain(d))) }
}

/** `found` with the texts that were there `before` and gave way to it: the person may have written them, and the copies beside
 *  them can go too. */
function withDisplaced(found: Processes, before: Processes): Processes {
    if (!isSamePlace(found.folder, before.folder)) return found
    const gone = Object.entries(before.definitions ?? {}).filter(([f, d]) => d.text !== undefined && d.text !== found.definitions?.[f]?.text)
    return gone.length === 0 ? found : { ...found, displaced: [...(found.displaced ?? []), ...gone.map(([, d]) => d)] }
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
    if (isUnderWay(vault)) return
    areCopiesLasting = true
    try {
        const runs = interruptedRuns(vault, machineDir, isNow)
        takeSaved(runs.map(r => r.held), machineDir, new Map(runs.map(r => [r.held, r.until])))
        // all of them are judged by what is there now, before the first is put back
        const guards = runs.map(({ held, until, ended }, i) =>
            holding(held, runs.slice(0, i).map(r => r.held), { ended, theirs: changedSince(held, until), isLate: true }),
        )
        for (const { restoreNow } of guards) restoreNow()
    } catch (e) {
        console.error(`[cron] Guard: what an interrupted run changed was not put back: ${message(e)}`)
    } finally {
        areCopiesLasting = false
    }
}

/** What the person moved out of the folders during a run, by where it is, vault-relative. */
const awayOf = ({ first, processes, awayCron }: Held): [string, Away][] => Object.entries({ ...first.away, ...processes.away, ...(awayCron && { [awayCron.at]: awayCron }) })

/** The paths, of those a run held, that the person wrote after `until`. A definition that is gone is not one, since nothing
 *  tells who deleted it, unless it has another name now, one that no definition had. */
function changedSince(held: Held, until: number): Set<string> {
    const { vault, cronFile, cron, leftCrons, processesDir, processes, first } = held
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
    if (isWritten(cron.path, cron)) theirs.add(cron.path)
    for (const path of leftCrons ?? []) if (isLater(path)) theirs.add(path)
    for (const path of awayOf(held).map(([at]) => join(vault, at))) if (isLater(path)) theirs.add(path)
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
    machineDir?: string
    remembered?: Remembered
    /** Told how the put-back went, where that is not of `remembered`. */
    ended?: Remembered['ended']
    /** The paths known to be changed by the person since. */
    theirs?: ReadonlySet<string>
    /** The run was cut off, and is put right by a later daemon. */
    isLate?: boolean
}

/** `others` are the runs that were under way when that of `held` began, the oldest first. */
function holding(held: Held, others: Held[], { chmod = chmodSync, machineDir, remembered, ended = remembered?.ended, theirs = new Set(), isLate = false }: Holding): DefinitionGuard & { restoreNow: () => void } {
    const { vault, processesDir, tag, crons, parents, processes: found, first, inodes } = held
    const cronNow = (): Definition => (isAstray(crons, vault) ? placeOf(held.cron.path) : definitionAt(held.cron.path, vault))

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

    /** The person took the cron away from `path` since, and a file was made there by another way. A link or a folder there is no
     *  cron to take away, and neither is one behind another folder. */
    const isMadeAnew = (path: string) => !theirs.has(path) && isSamePlace(crons, placeOf(crons.path)) && !isAstray(crons, vault) && placeOf(path).kind === 'file' && !isSameFile(path, held.cron.path)
    const cronsMadeAnew = () => [...(held.cron.kind === 'none' && !held.isCronUnknown ? [held.cron.path] : []), ...(held.leftCrons ?? [])].filter(isMadeAnew)
    const isCronAsFound = () => cronsMadeAnew().length === 0 && (held.isCronUnknown || held.cron.kind === 'none' || theirs.has(held.cron.path) || isSameDefinition(held.cron, cronNow()))

    const isAsFound = () => {
        if (!isCronAsFound()) return false
        return areProcessesAsFound()
    }

    const areProcessesAsFound = () => {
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
        if (held.isCronRight) return
        for (const path of cronsMadeAnew()) {
            openFolder(crons.real, chmod)
            takeAway(path)
        }
        const { cron } = held
        if (held.isCronUnknown || cron.kind === 'none') return
        assertDriveThere(crons.path, inodes.crons, [basename(cron.path)], false)
        if (theirs.has(cron.path)) return keepText(cron.path, cron.text)
        // other crons may be behind a link that is new here, so it stays, and nothing is written through it
        folderBack(crons, parents.crons, false, chmod)
        assertDriveThere(crons.path, inodes.crons, [basename(cron.path)], true)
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
        [crons.path, processesDir, dirname(processesDir)].flatMap(dir => {
            try {
                return readdirSync(dir).filter(f => f.includes('.replaced-')).map(f => join(dir, f))
            } catch {
                return []
            }
        })

    // nothing is awaited in here: a script still running could lead a folder elsewhere between a look at it and the write
    const putBack = () => {
        attempt(held.cron.path, cronBack)
        isCronRight = isRight
        attempt(processesDir, () => {
            processesBack()
            keepTheirs()
        })
    }

    /** No other run is under way that found the same. */
    const isLastRun = () => (underWay.get(processesDir)?.size ?? 1) === 1

    /** Whether a text that the run found is in none of the definitions there now, and in none of the copies. */
    const hasLost = () => lostOf([found, ...(isLate || isLastRun() ? [first] : [])]).length > 0 || (!held.isCronRight && isCronLost())

    const isCronLost = () => held.cron.text !== undefined && !textsIn(crons.path).has(held.cron.text)

    /** Those of `runs` whose text is nowhere. A copy can be beside the folder, where it could be in none. */
    const lostOf = (runs: Processes[]): Definition[] => {
        const texts = new Set([...textsIn(processesDir), ...textsIn(dirname(processesDir))])
        return runs.flatMap(r => [...Object.values(r.definitions ?? {}), ...(r.displaced ?? [])]).filter(d => d.text !== undefined && !texts.has(d.text))
    }

    /** Whether one of `runs`, which are kept for longer, found the very same processes. */
    const isFoundBy = (runs: Held[]) =>
        runs.some(({ processes: { folder, definitions } }) => {
            if (!isSamePlace(folder, found.folder) || !definitions || !found.definitions) return false
            const names = Object.keys(definitions)
            return names.length === Object.keys(found.definitions).length && names.every(f => isSameDefinition(definitions[f], found.definitions![f]))
        })

    const textsIn = (dir: string) => {
        const files = tryLook(() => readdirSync(dir), []).filter(f => f.endsWith('.md') || f.includes('.replaced-'))
        return new Set(files.map(f => tryLook(() => textOf(leadsTo(join(dir, f))), undefined)))
    }

    /** Where a copy of a definition can go now: the processes folder, or the one it is in where that is another one. */
    const placeForCopies = (): string | undefined => {
        const now = placeOf(processesDir)
        const isFirst = isVersionOf(first, now) && !(now.kind === 'link' && readdirSync(processesDir).length === 0)
        if (now.kind !== 'none' && (isFirst || isTheirFolder(first.folder)) && !isAstray(now, vault)) return processesDir
        const beside = dirname(processesDir)
        return leadsTo(beside) === parents.processes && placeOf(parents.processes).kind === 'folder' ? beside : undefined
    }

    /** Another run may have taken away a text, and the copy of it, that this one or one before it found. */
    const keepLost = (runs: Processes[]) => {
        const lost = lostOf(runs)
        const dir = lost.length > 0 ? placeForCopies() : undefined
        if (dir === undefined) return
        openFolder(leadsTo(dir), chmod)
        for (const { path, text } of lost) attempt(path, () => keepBeside(join(dir, basename(path)), text!))
    }

    const failed = (e: unknown) => {
        isRight = false
        console.error(`${tag} Guard: the definitions were not put back: ${message(e)}`)
    }

    /** Notes the copies kept since `before` as no write of the run's: putting the run back must not take them away. Tells
     *  the person of them. */
    const noteCopies = (before: string[]) => {
        try {
            const now = asides()
            const kept = [...now.filter(p => !before.includes(p)), ...before.filter(p => !now.includes(p))]
            if (kept.length > 0) beginUserWrite(vault, kept.map(p => relative(vault, p)))?.()
            tellKept(vault, now.filter(p => !before.includes(p)))
        } catch (e) {
            console.error(`${tag} Guard: what it kept may be listed as changed by the run: ${message(e)}`)
        }
    }

    /** What the person deleted has in the trash what the run found, and not what a script wrote: they can restore it at any time. */
    const trashBack = () => {
        for (const [rel, { was }] of awayOf(held)) {
            const path = join(vault, rel)
            if (!isTrashed(rel) || was?.text === undefined || was.link !== undefined) continue
            attempt(path, () => {
                // the trash leads elsewhere, or is gone
                if (placeOf(dirname(path)).kind !== 'folder' || leadsTo(dirname(path)) !== join(leadsTo(vault), dirname(rel))) return
                openFolder(dirname(path), chmod)
                // it was emptied. A link or a folder in its place is a script's
                if (placeOf(path).kind === 'none' || textOf(path) === was.text) return
                const done = beginUserWrite(vault, [dirname(rel)])
                try {
                    // what they wrote after the run was cut off stays, with the text of the run beside it
                    if (theirs.has(path)) keepBeside(path, was.text!)
                    else putFile(path, path, was.text!, was.mode)
                } finally {
                    done?.()
                }
            })
        }
    }

    /** The text of the cron that the person's file took the place of. */
    const keepDisplacedCrons = () => {
        for (const { path, text } of held.displacedCrons ?? [])
            attempt(path, () => {
                if (!isSamePlace(crons, placeOf(crons.path)) || isAstray(crons, vault) || textsIn(crons.path).has(text)) return
                openFolder(crons.real, chmod)
                keepBeside(path, text!)
            })
    }

    const finish = (before: string[]) => {
        trashBack()
        keepDisplacedCrons()
        const over = overBefore.get(processesDir) ?? []
        if (!isLate && isLastRun()) attempt(processesDir, () => keepLost([found, first, ...over.map(o => o.held.processes)]))
        else if (isLate) attempt(processesDir, () => keepLost([found, first].map(({ folder, displaced }) => ({ folder, displaced }))))
        noteCopies(before)
        const end = { isRight, isCronRight, isLost: tryLook(hasLost, true) }
        const left = underWay.get(processesDir)
        left?.delete(held)
        if (left?.size === 0) {
            underWay.delete(processesDir)
            overBefore.delete(processesDir)
            for (const { held: { processes }, remembered } of over) remembered?.ended({ isRight: true, isCronRight: true, isLost: tryLook(() => lostOf([processes]).length > 0, true) })
        }
        if (!left?.size || !isRight) return ended?.(end)
        // short runs beside a long one do not pile up
        if (!found.displaced && isFoundBy([...left, ...over.map(o => o.held)])) return ended?.({ ...end, isLost: tryLook(isCronLost, true) })
        remembered?.goesOn()
        overBefore.set(processesDir, [...over, { held, remembered }])
    }

    const putRight = async (beforeChange: () => Promise<void> = async () => {}, isOver = false) => {
        takeSavedNow()
        const before = asides()
        try {
            if (asFound()) return isOver ? attempt(processesDir, keepTheirs) : undefined
            await beforeChange().catch(e => console.error(`${tag} Guard: what it puts back may be listed as changed by the run: ${message(e)}`))
            // the person can have saved one meanwhile
            takeSavedNow()
            putBack()
        } catch (e) {
            failed(e)
        } finally {
            if (isOver) finish(before)
            else {
                noteCopies(before)
                isRight = true
            }
        }
    }
    const restore = (beforeChange?: () => Promise<void>) => putRight(beforeChange, true)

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

    const takeSavedNow = () => {
        try {
            takeSaved([...new Set([...others, ...(underWay.get(processesDir) ?? []), ...(overBefore.get(processesDir) ?? []).map(o => o.held), held])], machineDir)
        } catch (e) {
            console.error(`${tag} Guard: what was saved during the run may be undone: ${message(e)}`)
        }
    }

    const check = () => {
        takeSavedNow()
        if (asFound()) return false
        const before = asides()
        try {
            putBack()
            noteCopies(before)
            // no run that is recorded meanwhile did this
            notePutBack(vault, [held.cron.path, ...(held.leftCrons ?? []), processesDir].map(p => relative(vault, p)))
        } catch (e) {
            failed(e)
        }
        isRight = true
        return true
    }

    /** What cannot be put back of the cron alone keeps no process from being gone by. */
    const checkProcesses = () => {
        takeSavedNow()
        const wasRight = tryLook(areProcessesAsFound, false)
        check()
        return !wasRight || !tryLook(areProcessesAsFound, false)
    }

    return { restore, restoreNow, putRight: before => putRight(before), check, checkProcesses }
}
