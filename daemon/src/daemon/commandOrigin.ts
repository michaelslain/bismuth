// Whether a `bismuth` command that looks like the person's was started by a session of the daemon: a script there can take the
// mark of an agent away from what it starts. Judged by what the command said it was started by (core/src/commandWriter.ts),
// since it is over by the time its note is read.
import type { CommandWriter, LineProc } from '../../../core/src/commandWriter.ts'
import { originOfWriter, type Known, type Origin } from './processOrigin.ts'
import type { Noted } from './sessionWatch.ts'

/** Two looks at the start of one process differ by less: the system gives its age in whole seconds. */
const SAME_START_MS = 2_500
/** How many background processes are remembered; one that crashes all the time is started again and again. */
const KEPT = 1_000
/** How many sessions that are over are remembered: their runs are put right and recorded only after that. */
const KEPT_SESSIONS = 100

/** A background process of a vault that a daemon started, with a group of its own. What it writes is the person's. */
export type Background = { pid: number; endedAt?: number }

/** Those that this daemon started, by pid. */
const background = new Map<number, Background>()
const onChange = new Set<() => void>()
const told = () => onChange.forEach(tell => tell())

/** What is known of the processes that ran under each session that is watched now, and under the last that were. */
const watched = new Set<Noted>()
const over: { noted: Noted; at: number }[] = []

/** Returns what to call once it is over. */
export function noteBackground(pid: number): () => void {
    const its: Background = { pid }
    background.delete(pid)
    background.set(pid, its)
    if (background.size > KEPT) background.delete(background.keys().next().value!)
    told()
    return () => {
        its.endedAt = Date.now()
        told()
    }
}

export const backgroundNow = (): Background[] => [...background.values()]

/** Calls `tell` when {@link backgroundNow} is another, until the function it returns is called. */
export function onBackground(tell: () => void): () => void {
    onChange.add(tell)
    return () => void onChange.delete(tell)
}

/** Goes by what `noted` knows too. The function it returns says that the session is over. */
export function goByNoted(noted: Noted): () => void {
    watched.add(noted)
    return () => {
        if (!watched.delete(noted)) return
        over.push({ noted, at: Date.now() })
        if (over.length > KEPT_SESSIONS) over.shift()
    }
}

/** By its pid, which another process can have once it is over, or by its group, for what it left running. No clock is asked
 *  when it started: that can have been set since. */
const isOfBackground = ({ pid, group, startedAt }: LineProc, its: Map<number, Background>): boolean => {
    const same = its.get(pid)
    return (same !== undefined && startedAt < (same.endedAt ?? Infinity) + SAME_START_MS) || (group !== pid && its.has(group))
}

type Judge = {
    /** When the run began: a script that is on its own and older than that is none of its. */
    since: number
    /** The daemon that ran it, where that is not this one, and the background processes it had. */
    daemon?: number
    background?: Background[]
    /** Test seam. */
    originOf?: (writer: CommandWriter, known: Known, daemon: number) => Origin
}

/** Whether a session of the daemon started the command that noted `writer`. Where that cannot be told, it is the person's, but
 *  for a sender that hung up before it could be looked at: a window and a command of the person's do not. */
export function isOfSession(writer: CommandWriter, { since, daemon = process.pid, background: others, originOf = originOfWriter }: Judge): boolean {
    if (writer.isGone) return true
    const { line } = writer
    const isThis = daemon === process.pid
    if (!isThis && others === undefined) return false
    if (line.some(p => isOfBackground(p, isThis ? background : new Map(others!.map(b => [b.pid, b]))))) return false
    // the pid of a daemon that is over can be another process's by now
    const at = line.findIndex(p => p.pid === daemon && (isThis || p.startedAt < since + SAME_START_MS))
    // right under the daemon it is one of the daemon's own, such as the one that writes the summaries
    if (at >= 0) return at > 1
    const isNoted = (is: (noted: Noted) => boolean) => [...watched, ...over.filter(o => o.at >= since).map(o => o.noted)].some(is)
    if (isNoted(n => line.some(p => n.isSessionPid(p.pid, p.startedAt)))) return true
    // The oldest that is as young as the run. What a program from before it starts is that program's: only the system takes in
    // what a session left (as in leftovers.ts)
    const top = line.findLastIndex(p => p.startedAt >= since - SAME_START_MS)
    if (top < 0 || (line[top + 1] && !line[top + 1]!.isSystem)) return false
    if (isNoted(n => n.isOtherPid(line[top]!.group) || line.some(p => n.isOtherPid(p.pid, p.startedAt)))) return false
    const isFromBefore = (pid: number) => !line.slice(0, top + 1).some(p => p.pid === pid)
    return originOf(writer, { isSession: pid => isNoted(n => n.isSessionPid(pid)), isFromBefore }, daemon) === 'daemon'
}
