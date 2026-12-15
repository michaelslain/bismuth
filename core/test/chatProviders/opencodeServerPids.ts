// Stops the opencode servers a test started, by their pids and nothing else: the pids the server
// module recorded when it spawned them, never a name or command pattern.
import {
    runningOpencodeServerPids,
    stopAllOpencodeServers,
} from '../../src/chatProviders/opencode/opencodeServer'
import { pidAlive } from '../support/acpFakeAgentProcess'

async function waitGone(pids: number[], ms: number): Promise<number[]> {
    const until = Date.now() + ms
    let left = pids.filter(p => pidAlive(p))
    while (left.length && Date.now() < until) {
        await Bun.sleep(50)
        left = left.filter(p => pidAlive(p))
    }
    return left
}

/** Signals each recorded server pid, forgets the slots, checks with `ps -p` a moment later and
 *  SIGKILLs any still alive. Returns the pids it stopped, every one confirmed gone. */
export async function stopOpencodeServersByPid(graceMs = 3000): Promise<number[]> {
    const pids = [...runningOpencodeServerPids()]
    for (const pid of pids) {
        try {
            process.kill(pid)
        } catch {
            /* already gone */
        }
    }
    stopAllOpencodeServers()
    const stubborn = await waitGone(pids, graceMs)
    for (const pid of stubborn) {
        try {
            process.kill(pid, 'SIGKILL')
        } catch {
            /* exited since the check */
        }
    }
    const left = await waitGone(stubborn, 2000)
    if (left.length) throw new Error(`opencode server pid(s) ${left.join(', ')} survived SIGKILL`)
    return pids
}
