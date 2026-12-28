// Puts back what a cron's session did to its own definition and to the process definitions, which the daemon
// runs. A session can leave a link in place of a definition or of the folder that holds it, so nothing here
// reads or writes through a link that was not there before the run: what a link leads to may be the settings,
// a hidden note or another vault's definitions.
import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { renameWithRetrySync } from '../../../core/src/atomicWrite.ts'
import { leadsToProtected } from '../../../core/src/strayLink.ts'
import { leadsTo, normalizeForCompare } from '../../../core/src/visibility.ts'

/** What was at a path: `link` is what it held when it was a link, `real` where it led. */
type Place = { path: string; kind: 'none' | 'link' | 'folder' | 'file'; link?: string; real: string }

/** `text` is absent for a file that could not be read, or a link that {@link isAstray}. */
type Definition = Place & { text?: string; mode?: number }

/** `definitions`, by file name, is absent when the folder could not be listed or is a link that {@link isAstray}. */
type Processes = { folder: Place; definitions?: Map<string, Definition> }

/** `first` is what the oldest of the overlapping runs found, which no run under way has changed. */
type Snapshot = Processes & { first: Processes }

export type GuardedRun = { vault: string; cronFile: string; processesDir: string; tag: string }

export type DefinitionGuard = {
    /** Never throws: what cannot be put back is logged. `beforeChange` is awaited once, ahead of the changes, when
     *  there are any to make. */
    restore: (beforeChange?: () => Promise<void>) => Promise<void>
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

/** The text of the file at `path`, no link followed; undefined when it cannot be read. A pipe or a device is not
 *  opened: reading one can wait for ever. */
function textOf(path: string): string | undefined {
    try {
        return lstatSync(path).isFile() ? readFileSync(path, 'utf-8') : undefined
    } catch {
        return undefined
    }
}

function definitionAt(path: string, vault: string): Definition {
    const place = placeOf(path)
    if (place.kind === 'none' || isAstray(place, vault)) return place
    const text = textOf(place.real)
    return text === undefined ? place : { ...place, text, mode: lstatSync(place.real).mode & 0o777 }
}

function processesAt(path: string, vault: string): Processes {
    const folder = placeOf(path)
    if (folder.kind === 'none') return { folder, definitions: new Map() }
    if (isAstray(folder, vault)) return { folder }
    try {
        const all = readdirSync(path)
        // the person's drive may not be there yet, which leaves an empty folder where it will be
        if (folder.kind === 'link' && all.length === 0) return { folder }
        const names = all.filter(f => f.endsWith('.md'))
        return { folder, definitions: new Map(names.map(f => [f, definitionAt(join(path, f), vault)])) }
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
const writeFile = (path: string, text: string, mode?: number) => replace(path, tmp => writeFileSync(tmp, text, { flag: 'wx', mode }))

/** What the names beside `path` start with, short enough to be followed by the rest. */
const asidePrefix = (path: string) => `${basename(path).slice(0, 60)}.replaced-`

/** A name beside `path` that is free. */
function asideOf(path: string): string {
    const name = join(dirname(path), `${asidePrefix(path)}${Date.now()}`)
    for (let i = 0; ; i++) {
        const free = i === 0 ? name : `${name}-${i}`
        if (placeOf(free).kind === 'none') return free
    }
}

/** Keep `text`, which was at `path`, in a file beside it, unless one already holds it. */
function keepBeside(path: string, text: string): void {
    const dir = dirname(path)
    const isKept = readdirSync(dir).some(f => f.startsWith(asidePrefix(path)) && textOf(join(dir, f)) === text)
    if (!isKept) writeFile(asideOf(path), text)
}

/** Move a file or folder that stands where a link or a folder belongs to a name beside it, which nothing loads: it
 *  may hold something the person wants. */
function setAside(path: string): void {
    const to = asideOf(path)
    console.warn(`[cron] Guard: ${path} was replaced; what is there now is kept as ${to}`)
    renameSync(path, to)
}

/** Put a link at `path`, in place of what is there. */
function putLink(path: string, target: string): void {
    const { kind } = placeOf(path)
    if (kind === 'folder' || kind === 'file') setAside(path)
    replace(path, tmp => symlinkSync(target, tmp))
}

/** Have the folder at `path` take writes again: a run can close it against them. */
function openFolder(path: string): void {
    const { mode } = lstatSync(path)
    if ((mode & 0o700) !== 0o700) chmodSync(path, (mode & 0o777) | 0o700)
}

const elsewhere = (path: string) => new Error(`${path} leads to another place than before the run`)

/** Have `was`, a folder, at its place again. False when there was none, and none is left. What is there instead stays
 *  and this throws, unless `replaces`: then a link goes, and a file or a folder is set aside. */
function folderBack(was: Place, parent: string, replaces: boolean): boolean {
    if (leadsTo(dirname(was.path)) !== parent) throw elsewhere(was.path)
    if (placeOf(parent).kind === 'folder') openFolder(parent)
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
function definitionBack(was: Definition, tag: string): void {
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
    console.warn(`${tag} Guard: ${was.path} was changed or deleted — putting it back`)
    if (there.kind === 'folder') setAside(file)
    // a rename, so that neither a link at the file nor another name of the same file is written through
    writeFile(file, was.text, was.mode)
}

/** What each run under way found in the processes folder, by folder. */
const underWay = new Map<string, Set<Snapshot>>()

/** Remembers the definition of the cron that is about to run and every process definition of `vault`. Other crons
 *  are not held: the person may edit them while this one runs. `tag` starts each log line. The caller calls
 *  `restore` once, however the run ends. Never throws: a run whose definitions cannot be read goes on unguarded. */
export async function guardDefinitions(run: GuardedRun): Promise<DefinitionGuard> {
    try {
        return hold(run)
    } catch (e) {
        console.error(`${run.tag} its definition and the process definitions are not guarded: ${message(e)}`)
        return { restore: async () => {} }
    }
}

function hold({ vault, cronFile, processesDir, tag }: GuardedRun): DefinitionGuard {
    const crons = placeOf(dirname(cronFile))
    const daemonDirs = { crons: leadsTo(dirname(crons.path)), processes: leadsTo(dirname(processesDir)) }
    const cronNow = (): Definition => (isAstray(crons, vault) ? placeOf(cronFile) : definitionAt(cronFile, vault))
    const cron = cronNow()
    const others = [...(underWay.get(processesDir) ?? [])]
    const processes = processesAt(processesDir, vault)
    const found: Snapshot = { ...processes, first: others[0]?.first ?? processes }

    if (found.definitions === undefined) console.warn(`${tag} the definitions in ${processesDir} are not guarded: it cannot be listed, or is a link to an empty folder or to another place of the vault`)
    underWay.set(processesDir, new Set([...others, found]))

    // What differs from what a run still under way found is that run's doing or the person's, and nothing tells which.
    // So what any of them found may stand at the end. What none found is this run's own, and gives way to the first.
    const snapshots = [found.first, ...others, found]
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
        const names = new Set([...versions.flatMap(v => [...v.keys()]), ...there])
        return [...names].filter(f => {
            const at = definitionAt(join(processesDir, f), vault)
            const now = at.kind === 'none' ? undefined : at
            return !versions.some(v => isSameDefinition(v.get(f), now))
        })
    }

    const isAsFound = () => {
        if (!isSameDefinition(cron, cronNow())) return false
        const { folder } = folderFound()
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

    const attempt = (what: string, work: () => void) => {
        try {
            work()
        } catch (e) {
            console.error(`${tag} Guard: ${what} was not put back: ${message(e)}`)
        }
    }

    const processesBack = () => {
        const { folder } = folderFound()
        const versions = versionsOf(folder)
        if (!folderBack(folder, daemonDirs.processes, true) || versions.length === 0) return
        openFolder(folder.real)
        for (const f of changedIn(folder)) {
            const path = join(processesDir, f)
            const was = versions[0]!.get(f)
            attempt(path, () => {
                if (was !== undefined) return definitionBack(was, tag)
                console.warn(`${tag} Guard: ${path} was made by the run — removing it`)
                unlinkSync(path)
            })
        }
    }

    /** What was there when this run began may be the person's. It is kept beside its place when it is gone from there,
     *  or when a run still under way will put an older text back. */
    const keepTheirs = () => {
        if (found.definitions === undefined || !isSamePlace(found.folder, placeOf(processesDir))) return
        const before = isVersionOf(found.first, found.folder) ? found.first.definitions : undefined
        const isLast = underWay.get(processesDir)!.size === 1
        for (const [f, { path, text }] of found.definitions) {
            if (text === undefined) continue
            const stays = isLast || text === before?.get(f)?.text
            if (stays && definitionAt(path, vault).text === text) continue
            openFolder(found.folder.real)
            attempt(path, () => keepBeside(path, text))
        }
    }

    const restore = async (beforeChange: () => Promise<void> = async () => {}) => {
        try {
            if (asFound()) return attempt(processesDir, keepTheirs)
            await beforeChange().catch(e => console.error(`${tag} Guard: what it puts back may be listed as changed by the run: ${message(e)}`))
            // nothing is awaited from here on: a script still running could lead a folder elsewhere between a look at it
            // and the write
            attempt(cronFile, () => {
                if (cron.kind === 'none') return
                // other crons may be behind a link that is new here, so it stays, and nothing is written through it
                folderBack(crons, daemonDirs.crons, false)
                if (!isAstray(crons, vault)) openFolder(crons.real)
                definitionBack(cron, tag)
            })
            attempt(processesDir, processesBack)
            attempt(processesDir, keepTheirs)
        } catch (e) {
            console.error(`${tag} Guard: the definitions were not put back: ${message(e)}`)
        } finally {
            const left = underWay.get(processesDir)
            left?.delete(found)
            if (left?.size === 0) underWay.delete(processesDir)
        }
    }
    return { restore }
}
