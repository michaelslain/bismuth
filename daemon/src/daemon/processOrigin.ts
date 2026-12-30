// Where a process comes from, by what the system keeps of it: neither a group of its own, a clean environment, another folder
// nor the end of its parent changes that. A script that has another service of the system start it is one of that service. macOS keeps the process that is responsible for it,
// which is the app or the service that it goes back to; Linux keeps the service it runs in. Both tell only while the
// daemon runs as a service, as an installed one does.
import { basename } from 'node:path'
import { cgroupOf, responsiblePid, type CommandWriter } from '../../../core/src/commandWriter.ts'
import { BISMUTH_DAEMON_UNIT } from '../../../core/src/serviceUnit.ts'

/** `daemon`: something the daemon runs started it. `other`: it goes back to an app, a terminal or another service. Undefined where
 *  the system does not tell. */
export type Origin = 'daemon' | 'other' | undefined

/** `isSession`: whether a process is one of a session of the daemon. `isFromBefore`: whether it was there before the run. */
export type Known = { isSession: (pid: number) => boolean; isFromBefore: (pid: number) => boolean }

/** The origin of `pid` on macOS. `of` is {@link responsiblePid}. */
export function macOrigin(pid: number, daemon: number, of: (pid: number) => number | undefined, { isSession, isFromBefore }: Known): Origin {
    // started from a terminal, it shares that one with all that the person starts there
    if (of(daemon) !== daemon) return undefined
    const its = of(pid)
    // one that is responsible for itself is an app, or was started so on purpose
    if (its === undefined || its === pid) return undefined
    if (its === daemon || isSession(its)) return 'daemon'
    // a script can start one that answers for itself, and go on under that
    return isFromBefore(its) ? 'other' : undefined
}

/** The place among the services that `cgroup`, the text of a `/proc/<pid>/cgroup`, names. */
const serviceIn = (cgroup: string | undefined): string | undefined => cgroup?.split('\n').map(l => /^\d+:(?:name=systemd)?:(\/.+)$/.exec(l)?.[1]).find(p => p !== undefined)

/** The origin on Linux of the process whose `/proc/<pid>/cgroup` holds `its`, by that of the daemon. */
export function linuxOrigin(its: string | undefined, daemons: string | undefined): Origin {
    const [at, own] = [serviceIn(its), serviceIn(daemons)]
    if (at === undefined || own === undefined || basename(own) !== `${BISMUTH_DAEMON_UNIT.systemdName}.service`) return undefined
    if (at === own || at.startsWith(`${own}/`)) return 'daemon'
    // An app and a terminal have a scope. A service, or a scope of `systemd-run`, may have been started by a script.
    return /\/(?!run-)[^/]+\.scope(\/|$)/.test(at) ? 'other' : undefined
}

export function originOf(pid: number, known: Known): Origin {
    if (process.platform === 'darwin') return macOrigin(pid, process.pid, responsiblePid, known)
    if (process.platform === 'linux') return linuxOrigin(cgroupOf(pid), cgroupOf(process.pid))
    return undefined
}

/** The origin of the command that noted `writer`, which may be over: by what it said of itself then. `daemon` may be over too. */
export function originOfWriter({ line, from }: CommandWriter, known: Known, daemon = process.pid): Origin {
    const own = line[0]!.pid
    if (typeof from === 'number' && daemon !== process.pid) return from === daemon ? 'daemon' : undefined
    if (typeof from === 'number') return macOrigin(own, process.pid, pid => (pid === own ? from : responsiblePid(pid)), known)
    return linuxOrigin(from, cgroupOf(process.pid))
}
