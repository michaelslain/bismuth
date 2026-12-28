// Ties a server to the process that started it, so it never runs on alone: also when that process is killed, which
// runs no cleanup of its own. The server leads a process group (`detached`), so what it starts in turn goes with it.
//
// A small `sh` in a session of its own waits at the end of a pipe that only the owner holds. The system closes the pipe
// however the owner ends, and the shell then stops the group. It costs nothing while it waits.
//
// Should the shell be killed too, a record in `~/.bismuth/owned-processes/` lets the next start stop what was left.
// Windows has no `sh`: Bun ends its children there together with itself.
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome } from './bismuthHome'
import { pidAlive } from './daemonState'
import { processStart } from './processStart'

/** How long a group has to end by itself before it is killed. */
const GRACE_TENTHS = 30

type Record = { pid: number; start: string; owner: number; ownerStart: string }
type Child = { pid: number; exited: Promise<unknown>; kill: () => void }

export type OwnedGroup = {
    /** Stops the server and what it started. Returns at once; what is still there after the grace is killed. */
    stop: () => void
}

/** Stops the group `pid` leads once its input ends. */
const stopScript = (pid: number): string =>
    [
        'read -r _',
        `kill -TERM -${pid} 2>/dev/null || exit 0`,
        'i=0',
        `while [ $i -lt ${GRACE_TENTHS} ]; do sleep 0.1; kill -0 -${pid} 2>/dev/null || exit 0; i=$((i+1)); done`,
        `kill -KILL -${pid} 2>/dev/null`,
        'exit 0',
    ].join('\n')

/** Kills the group `pid` leads. Its leader is a child of this process, so nothing else has the id meanwhile. */
export function killGroup(pid: number): void {
    try {
        process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL')
    } catch {
        /* it has ended */
    }
}

/** Starts the shell that stops the group of `pid`; the returned function has it do so, or does it itself when the shell
 *  is gone. Null where there is none. */
function startStopper(pid: number): (() => void) | null {
    // `kill` takes a group of 0 or 1 for its own group, or for every process there is
    if (process.platform === 'win32' || !Number.isInteger(pid) || pid < 2) return null
    try {
        const sh = Bun.spawn(['/bin/sh', '-c', stopScript(pid)], {
            stdin: 'pipe',
            stdout: 'ignore',
            stderr: 'ignore',
            // out of reach of a Ctrl-C, or a kill, meant for the owner's group
            detached: true,
        })
        sh.unref()
        return () => {
            if (sh.exitCode === null && sh.signalCode === null) void sh.stdin.end()
            else killGroup(pid)
        }
    } catch {
        return null
    }
}

const recordsDir = () => bismuthHome('owned-processes')
const recordOf = (pid: number) => join(recordsDir(), `${pid}.json`)

let ownStart: Promise<string | null> | undefined

/** Notes who started the server, while it runs. */
async function keepRecord(child: Child, isGone: () => boolean): Promise<void> {
    const [start, ownerStart] = await Promise.all([processStart(child.pid), (ownStart ??= processStart(process.pid))])
    if (!start || !ownerStart || isGone()) return
    try {
        mkdirSync(recordsDir(), { recursive: true, mode: 0o700 })
        const record: Record = { pid: child.pid, start, owner: process.pid, ownerStart }
        writeFileAtomicSync(recordOf(child.pid), JSON.stringify(record), { mode: 0o600 })
    } catch {
        /* no place for it: the shell still stops the server */
    }
}

/** Ties `child`, started with `detached`, to this process. */
export function ownGroup(child: Child): OwnedGroup {
    const letGo = startStopper(child.pid)
    let isGone = false
    const recorded = keepRecord(child, () => isGone)
    let isStopping = false
    const stop = () => {
        if (isStopping) return
        isStopping = true
        if (letGo) letGo()
        else child.kill()
    }
    void child.exited.finally(async () => {
        isGone = true
        stop() // what it started may still run
        await recorded
        rmSync(recordOf(child.pid), { force: true })
    })
    return { stop }
}

function readRecord(file: string): Record | null {
    try {
        const r = JSON.parse(readFileSync(file, 'utf8')) as Partial<Record>
        const isPid = (n: unknown) => Number.isInteger(n) && (n as number) > 1
        return isPid(r.pid) && isPid(r.owner) && typeof r.start === 'string' && typeof r.ownerStart === 'string' ? (r as Record) : null
    } catch {
        return null
    }
}

/** Whether the process `pid` that started at `start` still runs, or the system cannot say when the one of that id did. */
async function mayRun(pid: number, start: string, startOf: typeof processStart): Promise<boolean> {
    const now = await startOf(pid)
    return now === null ? pidAlive(pid) : now === start
}

/** Stops every recorded server whose owner is gone. A process that merely got the id of one is left alone. Returns the
 *  pids it stopped. `startOf` is a test seam. */
export async function stopLeftGroups(startOf = processStart): Promise<number[]> {
    let names: string[]
    try {
        names = readdirSync(recordsDir()).filter(n => n.endsWith('.json'))
    } catch {
        return []
    }
    const stopped: number[] = []
    for (const name of names) {
        const file = join(recordsDir(), name)
        const record = readRecord(file)
        if (record) {
            if (await mayRun(record.owner, record.ownerStart, startOf)) continue
            const start = await startOf(record.pid)
            if (start === null && pidAlive(record.pid)) continue // for a later start to tell
            if (start === record.start) {
                startStopper(record.pid)?.()
                stopped.push(record.pid)
            }
        }
        try {
            rmSync(file, { force: true })
        } catch {
            /* not a record of ours */
        }
    }
    return stopped
}
