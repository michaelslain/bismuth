// core/src/daemonFolders.ts
// The folders in `<vault>/.daemon` where the daemon keeps what it goes by, and whether it may write there. A script that
// a session runs can leave a link in place of one, and the daemon works outside every sandbox. So it writes in no folder
// that a link leads out of the vault or to its notes, unless the person allowed writes there, or everywhere (fullAuto.ts). A
// `.daemon` that is kept elsewhere as a whole is their arrangement. Neither holds for a hidden folder of a vault. Core writes
// in `.daemon/state` too and keeps to the same rule.
import { closeSync, constants, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { atChecked, makeFolderFor, openAt } from './checkedWrite'
import { DAEMON_FOLDERS } from './daemonFolderNames'
import { fullAutoOf } from './fullAuto'
import { hasFullAuto, isAlwaysAllowed, touchesOwnFolder } from './outsideWriteStore'
import { standIn } from './standIn'
import { daemonPlaceKind, isInHiddenFolder } from './strayLink'
import { leadsTo, normalizeForCompare } from './visibility'

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

/** What a place that a `.daemon` kept elsewhere led to was, when that could last be told. */
const lastKinds = new Map<string, 'own' | 'stray'>()

/** Whether `real` is a hidden folder (`stray`). While nothing tells what is hidden, as with half a save in another vault,
 *  the last answer holds, so the crons go on; undefined without one. */
function lastKind(vault: string, real: string): 'own' | 'stray' | undefined {
    const key = `${vault}\0${normalizeForCompare(real)}`
    const kind = daemonPlaceKind(vault, real)
    if (kind !== 'unknown') lastKinds.set(key, kind)
    return lastKinds.get(key)
}

/** The places known to be in a hidden folder when that could last be told. */
const lastHidden = new Set<string>()

/** Whether the allowed `place` is in a hidden folder, by the last answer while nothing tells, as in {@link lastKind}. */
function isHiddenPlace(vault: string, place: string): boolean {
    const key = `${vault}\0${normalizeForCompare(place)}`
    if (isInHiddenFolder(vault, place)) lastHidden.add(key)
    else if (daemonPlaceKind(vault, place) !== 'unknown') lastHidden.delete(key)
    return lastHidden.has(key)
}

/** Whether `real` is known to be no hidden folder. */
const isUnhidden = (vault: string, real: string): boolean => lastKind(vault, real) === 'own'

/** Whether `real`, a real place, is `top` or in it, every link of `top` followed. */
const isIn = (real: string, top: string) => isWithin(normalizeForCompare(real), normalizeForCompare(leadsTo(top)))

/** Whether the person said yes to writes in `real`, and meant it. A yes to a folder around the vault, or around a hidden
 *  folder, was given for something else. No yes covers a hidden folder of the vault itself. */
export function isAllowedPlace(vault: string, real: string): boolean {
    if (isIn(real, vault)) return isAlwaysAllowed(vault, real, place => isIn(place, vault) && !isIn(leadsTo(vault), place)) && isUnhidden(vault, real)
    const isMeant = (place: string) => normalizeForCompare(place) === normalizeForCompare(real) || isHiddenPlace(vault, place)
    return isAlwaysAllowed(vault, real) && (isUnhidden(vault, real) || isAlwaysAllowed(vault, real, isMeant))
}

/** Whether `real` is in the folder of the vault that a link in place of `.daemon/processes` leads to. No script of an agent
 *  can leave a link there, so it is the person's arrangement, unless it leads to the whole vault. */
function isInProcesses(vault: string, real: string): boolean {
    const processes = join(vault, '.daemon', 'processes')
    return isIn(real, vault) && isIn(real, processes) && !isIn(leadsTo(vault), processes)
}

/** Whether the daemon of `vault` may write in the folder whose real place is `real`. With `isRunThere`, it records a run in
 *  that folder, which it began when it might. Another process may have another answer by now, and what it notes for that run
 *  goes there all the same. */
export function mayDaemonWriteIn(vault: string, real: string, isRunThere = false): boolean {
    // where the whole `.daemon` leads, or in the folder of that name, which a link in its place does not change
    const isOwn = () => isIn(real, join(vault, '.daemon')) || isWithin(normalizeForCompare(real), normalizeForCompare(join(leadsTo(vault), '.daemon'))) || isInProcesses(vault, real)
    // full auto opens every place but a hidden folder: that takes a yes to the folder itself. For a run there the note of it
    // on this computer counts, since half a save of `.settings` says nothing of it
    const isFullAuto = () => !touchesOwnFolder(real) && (fullAutoOf(vault) === 'on' || (isRunThere && hasFullAuto(vault)))
    if (isRunThere ? isIn(real, vault) || isOwn() || isFullAuto() : (isOwn() || isFullAuto()) && isUnhidden(vault, real)) return true
    return isRunThere ? isAlwaysAllowed(vault, real) : isAllowedPlace(vault, real)
}

/** Whether a command of the person's may change what is kept in the folder whose real place is `real`, or put a run back
 *  there. A place outside the vault is their arrangement for these; a hidden folder, and another one of the vault, takes a yes. */
export const mayCommandWriteIn = (vault: string, real: string): boolean => (!isIn(real, vault) && isUnhidden(vault, real)) || mayDaemonWriteIn(vault, real)

/** Whether `dir`, by its path, is a folder the daemon of `vault` may write in now. */
export const isDaemonFolder = (vault: string, dir: string): boolean => mayDaemonWriteIn(vault, leadsTo(dir))

/** Runs `work` standing in `dir`; undefined, with nothing done, where there is no such folder or {@link isDaemonFolder} is
 *  false. `work` names files by their bare names and waits for nothing. `isRunThere` is asked standing there too, and says
 *  what it does for {@link mayDaemonWriteIn}. */
export function inDaemonFolder<T>(vault: string, dir: string, work: () => T, isRunThere: () => boolean = () => false): { result: T } | undefined {
    // judged by where this process stands, since a script can lead `dir` elsewhere at any moment
    return standIn(dir, real => (mayDaemonWriteIn(vault, real, isRunThere()) ? { result: work() } : undefined))
}

/** Opens the plain file `name` in the folder this process stands in, to be added to. Throws for a link there. A file with a
 *  second name may be a note that a script gave this one, so it is left as it is and a copy takes its place here. */
export const openLogHere = (name: string): number =>
    openAt(name, true, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND, 0o666, { isAlone: true })

/** Adds `text` to the file `name`, as {@link openLogHere} opens it. */
export function appendHere(name: string, text: string): void {
    const fd = openLogHere(name)
    try {
        writeFileSync(fd, text)
    } finally {
        closeSync(fd)
    }
}

/** Adds `text` to `file`, a record of Bismuth's own in the `.daemon` of `vault`, where the daemon may write. In a process
 *  that works for an agent that is the very folder that was checked. */
export function appendInDaemon(vault: string, file: string, text: string): void {
    makeFolderFor(file, { own: true })
    atChecked(file, { own: true }, (at, stands) => inDaemonFolder(vault, stands ? '.' : dirname(at), () => appendHere(basename(at), text)))
}

const NOT_RECORDED = 'What a run changes is not recorded, so it cannot be undone.'
const NO_PROCESS = 'No background process of this vault starts.'

/** What stops while one of these folders leads elsewhere. */
const STOPS: Record<(typeof DAEMON_FOLDERS)[number], string> = {
    '.daemon': 'No cron, background process or button of this vault runs, and the daemon saves nothing.',
    '.daemon/crons': 'No cron runs in this vault. Runs you asked for wait.',
    '.daemon/processes': NO_PROCESS,
    '.daemon/processes/.pids': NO_PROCESS,
    '.daemon/logs': `No activity is logged, and the output of background processes is not kept. ${NOT_RECORDED}`,
    '.daemon/logs/runs': NOT_RECORDED,
    '.daemon/logs/sessions': 'The transcripts of runs are not kept.',
    '.daemon/state': NOT_RECORDED,
    '.daemon/state/recording': NOT_RECORDED,
    '.daemon/pages': 'Nothing you approve in the inbox runs.',
    '.daemon/pages/.state': 'Nothing you approve in the inbox runs.',
    '.daemon/pages/.email': 'No page of the inbox is sent or answered by email.',
    '.daemon/buttons': 'No button you press runs.',
    '.daemon/buttons/.state': 'No button you press runs.',
}

/** What stops while the folder `rel` of the vault leads elsewhere. */
export const stopsWithout = (rel: string): string => (STOPS as Record<string, string>)[rel] ?? 'What the daemon would save there is left out.'

export const allowCommand = (rel: string): string => `bismuth link-writes allow ${rel}`

/** Where the folder `rel` of the vault, which the daemon does not write in, leads: `out` of the vault, to another folder of its
 *  `notes`, or to a `hidden` one of them, which is also the answer while the rules of a vault cannot be read. `kept` is another
 *  folder of its notes for what the app keeps there too, the pages and buttons, which goes through no link into the vault. */
export function ledTo(vault: string, rel: string): 'out' | 'notes' | 'hidden' | 'kept' {
    const real = leadsTo(join(vault, rel))
    if (!isIn(real, vault)) return 'out'
    if (!isUnhidden(vault, real)) return 'hidden'
    return /^\.daemon\/(pages|buttons)(\/|$)/.test(rel) ? 'kept' : 'notes'
}

/** What the person is to do of a folder that is {@link ledTo} there where no yes covers it; undefined where one does. */
export const fixOf = (to: ReturnType<typeof ledTo>): string | undefined =>
    to === 'hidden' ? 'Remove the link, or repair what cannot be read' : to === 'kept' ? 'Remove the link' : undefined

/** The folders that a link leads out of `vault` or to its notes, with no yes to it, by their path in the vault. What is in one of them
 *  is not named too. */
export function foldersLedOut(vault: string): string[] {
    const out: string[] = []
    for (const rel of DAEMON_FOLDERS) if (!out.some(o => isWithin(rel, o)) && !isDaemonFolder(vault, join(vault, rel))) out.push(rel)
    return out
}
