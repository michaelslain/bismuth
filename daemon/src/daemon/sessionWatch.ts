// Notes what runs under a cron's session while it goes on. A script it leaves behind can have a group of its own, a clean
// environment and another folder, and then nothing tells whose it was once its parents are gone (leftovers.ts).
import { goByNoted } from './commandOrigin.ts'
import { leftoverSeams, linesOf, type Proc } from './leftovers.ts'

/** How often it looks. A look is one `ps`. */
const LOOK_MS = 2_000
/** A process this many seconds old has the variables it was started with, and not those of the daemon that is starting it. */
const SETTLED_S = 5

/** `session`: a session of the daemon in this vault started it. `other`: it is known that none did. */
type Kind = 'session' | 'other'

export type Noted = {
    kindOf: (p: Proc) => Kind | undefined
    /** Whether `pid`, which may be over, was one of a session. With `startedAt`, only the one that started then. */
    isSessionPid: (pid: number, startedAt?: number) => boolean
    /** Whether `pid`, which may be over, was one of something else. */
    isOtherPid: (pid: number, startedAt?: number) => boolean
    note: (p: Proc, kind: Kind) => void
}

/** `now` is for tests. */
export function notedProcesses(now: () => number = Date.now): Noted {
    const noted = new Map<number, { startedAt: number; kind: Kind }>()
    const startOf = (p: Proc) => now() - p.age * 1000
    // the system gives the age in whole seconds, and the number of a process that is over to another one
    const atTime = (pid: number, startedAt?: number) => {
        const n = noted.get(pid)
        return n && (startedAt === undefined || Math.abs(n.startedAt - startedAt) < 2_500) ? n : undefined
    }
    const at = (p: Proc) => atTime(p.pid, startOf(p))
    return {
        kindOf: p => at(p)?.kind,
        isSessionPid: (pid, startedAt) => atTime(pid, startedAt)?.kind === 'session',
        isOtherPid: (pid, startedAt) => atTime(pid, startedAt)?.kind === 'other',
        note: (p, kind) => {
            // the first look at one is the closest to its start
            if (at(p)?.kind !== kind) noted.set(p.pid, { startedAt: startOf(p), kind })
        },
    }
}

/** Notes in `noted` what runs now, for a run in `vault` that began `seconds` ago. */
export async function noteNow(vault: string, seconds: number, noted: Noted): Promise<void> {
    const listed = await leftoverSeams.processes()
    if (listed === undefined) return
    const { lineOf, topOf, isRecent, isAdopted } = linesOf(listed, seconds)
    for (const p of listed) {
        if (p.pid === process.pid || noted.kindOf(p) === 'session') continue
        const line = lineOf(p)
        if (line.some(a => noted.kindOf(a) === 'session')) {
            noted.note(p, 'session')
            continue
        }
        const daemon = line.findIndex(a => a.pid === process.pid)
        if (daemon > 0) {
            const between = line.slice(0, daemon)
            const kinds: (Kind | undefined)[] = []
            // from the one the daemon itself started: on a Mac nothing shows the variables of a shell that a session is behind
            for (const a of between.toReversed()) {
                kinds.push(noted.kindOf(a) ?? (await kindByVariables(a, vault)))
                if (kinds.at(-1) === 'session') break
            }
            if (kinds.at(-1) === 'session') for (const a of between) noted.note(a, 'session')
            else if (!kinds.includes(undefined)) noted.note(p, 'other')
        } else if (isRecent(p) && (line.some(a => a.isTyped) || !isAdopted(line))) {
            // a script can have a terminal of its own
            const origin = leftoverSeams.originOf(topOf(line).pid, { isSession: pid => noted.isSessionPid(pid), isFromBefore: () => true })
            if (origin !== 'daemon') noted.note(p, 'other')
        }
    }
}

async function kindByVariables(p: Proc, vault: string): Promise<Kind | undefined> {
    const session = await leftoverSeams.sessionOf(p.pid, vault)
    if (session === 'own') return 'session'
    return session === 'other' || p.age >= SETTLED_S ? 'other' : undefined
}

export type SessionWatch = { noted: Noted; stop: () => void }

/** Notes what runs under the session of a run in `vault`, and under what that leaves behind, from now until `stop`. */
export function watchSession(vault: string, lookMs = LOOK_MS): SessionWatch {
    const noted = notedProcesses()
    const startedAt = Date.now()
    let isOver = process.platform === 'win32'
    const look = async () => {
        if (isOver) return
        try {
            await noteNow(vault, (Date.now() - startedAt) / 1000, noted)
        } catch (e) {
            console.error(`[cron] what a session runs could not be noted: ${e instanceof Error ? e.message : String(e)}`)
        }
        if (!isOver) setTimeout(look, lookMs).unref?.()
    }
    void look()
    const isDone = goByNoted(noted)
    return {
        noted,
        stop: () => {
            isOver = true
            isDone()
        },
    }
}
