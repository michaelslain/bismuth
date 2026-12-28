// core/src/daemonFolders.ts
// The folders in `<vault>/.daemon` where the daemon keeps what it goes by, and whether it may write there. A script that
// a session runs can leave a link in place of one, and the daemon works outside every sandbox. So it writes in no folder
// that a link leads out of the vault, unless the person allowed writes there (outsideWriteStore.ts). A `.daemon` that is
// kept elsewhere as a whole is their arrangement, except in a hidden folder of a vault. Core writes in `.daemon/state` too and keeps to the same rule.
import { join } from 'node:path'
import { isAlwaysAllowed } from './outsideWriteStore'
import { standIn } from './standIn'
import { daemonPlaceKind } from './strayLink'
import { leadsTo, normalizeForCompare } from './visibility'

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

/** What the places that a `.daemon` kept elsewhere led to were, when that could last be told. */
const lastKinds = new Map<string, 'own' | 'stray'>()

/** Whether `real` is known to be no hidden folder. While nothing tells what is hidden, as with half a save in another
 *  vault, the last answer holds, so the crons go on; without one nothing is written there. */
function isUnhidden(vault: string, real: string): boolean {
    const key = `${vault}\0${normalizeForCompare(real)}`
    const kind = daemonPlaceKind(vault, real)
    if (kind !== 'unknown') lastKinds.set(key, kind)
    return lastKinds.get(key) === 'own'
}

/** Whether the daemon of `vault` may write in the folder whose real place is `real`. With `isRunThere`, it records a run in
 *  that folder, which it began when the folder was no hidden one. Another process may have another answer by now, and what
 *  it notes for that run goes there all the same. */
export function mayDaemonWriteIn(vault: string, real: string, isRunThere = false): boolean {
    const at = normalizeForCompare(real)
    const isIn = (top: string) => isWithin(at, normalizeForCompare(leadsTo(top)))
    return ((isIn(vault) || isIn(join(vault, '.daemon'))) && (isRunThere || isUnhidden(vault, real))) || isAlwaysAllowed(vault, real)
}

/** Whether `dir`, by its path, is a folder the daemon of `vault` may write in now. */
export const isDaemonFolder = (vault: string, dir: string): boolean => mayDaemonWriteIn(vault, leadsTo(dir))

/** Runs `work` standing in `dir`; undefined, with nothing done, where there is no such folder or {@link isDaemonFolder} is
 *  false. `work` names files by their bare names and waits for nothing. */
export function inDaemonFolder<T>(vault: string, dir: string, work: () => T, isRunThere = false): { result: T } | undefined {
    // judged by where this process stands, since a script can lead `dir` elsewhere at any moment
    return standIn(dir, real => (mayDaemonWriteIn(vault, real, isRunThere) ? { result: work() } : undefined))
}

const NOT_RECORDED = 'What a run changes is not recorded, so it cannot be undone.'
const NO_PROCESS = 'No background process of this vault starts.'

/** What stops while one of these folders leads out, the outer folder before what is in it. */
const STOPS: Record<string, string> = {
    '.daemon': 'No cron, background process or button of this vault runs, and the daemon saves nothing.',
    '.daemon/crons': 'No cron runs in this vault. Runs you asked for wait.',
    '.daemon/processes': NO_PROCESS,
    '.daemon/processes/.pids': NO_PROCESS,
    '.daemon/logs': `No activity is logged, and the output of background processes is not kept. ${NOT_RECORDED}`,
    '.daemon/logs/runs': NOT_RECORDED,
    '.daemon/state': NOT_RECORDED,
    '.daemon/state/recording': NOT_RECORDED,
    '.daemon/pages': 'Nothing you approve in the inbox runs.',
    '.daemon/pages/.state': 'Nothing you approve in the inbox runs.',
    '.daemon/buttons': 'No button you press runs.',
    '.daemon/buttons/.state': 'No button you press runs.',
}

/** What stops while the folder `rel` of the vault leads out. */
export const stopsWithout = (rel: string): string => STOPS[rel] ?? 'What the daemon would save there is left out.'

export const allowCommand = (rel: string): string => `bismuth link-writes allow ${rel}`

/** Whether the folder `rel`, which the daemon does not write in, leads to one of the same vault: a hidden one, or one that
 *  may be while the rules of a vault cannot be read. No yes covers that. */
export const isLedInside = (vault: string, rel: string): boolean =>
    isWithin(normalizeForCompare(leadsTo(join(vault, rel))), normalizeForCompare(leadsTo(vault)))

/** The folders that a link leads out of `vault`, with no yes to it, by their path in the vault. What is in one of them
 *  is not named too. */
export function foldersLedOut(vault: string): string[] {
    const out: string[] = []
    for (const rel of Object.keys(STOPS)) if (!out.some(o => isWithin(rel, o)) && !isDaemonFolder(vault, join(vault, rel))) out.push(rel)
    return out
}
