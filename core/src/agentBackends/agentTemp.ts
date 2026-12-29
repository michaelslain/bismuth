// core/src/agentBackends/agentTemp.ts
// The temp and cache folders a confined agent writes in, and their removal once no agent needs them.
// Every turn asks for its folders again, which marks them as used and makes them anew when they are gone,
// so one that has not been asked for in a while can go: its vault hides other files by now, or was a
// folder made for a single turn. An agent that runs on between turns keeps its own (`keepWhileRunning`).
import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, renameSync, unlinkSync, utimesSync } from 'node:fs'
import { chmod, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { envPath, realOr, type AgentEnv } from '../visibility'

/** How long a folder stays after its last turn. */
export const KEEP_MS = 3 * 24 * 60 * 60 * 1000
/** How long an app that stays open waits between two looks. */
const SWEEP_EVERY_MS = 60 * 60 * 1000

/** The folders made here, `-c` for a cache, and `.old-…` for one that is being removed. */
const OWN = /^bh-[0-9a-f]{8}(?:-c)?(\.old-[0-9a-f]{8})?$/

/** Windows has no users here: every file says 0. */
const ownUid = process.getuid?.() ?? 0

const shortHash = (...parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 8)

const rootOf = (env: AgentEnv) => realOr(envPath(env, 'TMPDIR') ?? tmpdir())

/** The agent's own temp and cache. The temp belongs to one profile, so a server an agent left in it under
 *  an older hidden set is out of reach of the next one. Nothing outside a profile uses either. The names
 *  are short because a unix socket's path may hold only 104 characters. */
export function ownFolders(vaultRoot: string, id: string, hidden: string, env: AgentEnv): { temp: string; cache: string } {
    const root = rootOf(env)
    const temp = join(root, `bh-${shortHash(vaultRoot, id, hidden)}`)
    const cache = join(root, `bh-${shortHash(vaultRoot, id)}-c`)
    for (const d of [temp, cache]) {
        // An agent whose folder was removed while it ran can still put a link under that name.
        if (lstatSync(d, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(d)
        mkdirSync(d, { recursive: true, mode: 0o700 })
        if (!lstatSync(d).isDirectory()) throw new Error(`${d} is not a folder`)
        touch(d)
    }
    return { temp, cache }
}

/** Say that the folder is in use now, which is what `sweepAgentTemp` goes by, in every app that runs. */
function touch(dir: string): void {
    const now = new Date()
    utimesSync(dir, now, now)
}

/** The folders of the agents running now, one list each. */
const running = new Set<string[]>()

function touchRunning(): void {
    for (const dirs of running)
        for (const d of dirs)
            try {
                if (lstatSync(d).isDirectory()) touch(d)
            } catch {
                // gone; its next turn makes it anew
            }
}

/** Keep `dirs` for as long as `exited` is open: an agent may wait for days between two turns. */
export function keepWhileRunning(dirs: string[], exited: Promise<unknown>): void {
    // A list of its own: two agents under one profile are given the same one, and may end apart.
    const held = [...dirs]
    running.add(held)
    const timer = setInterval(touchRunning, SWEEP_EVERY_MS)
    timer.unref()
    const done = () => {
        running.delete(held)
        clearInterval(timer)
    }
    exited.then(done, done)
}

const lastSweep = new Map<string, number>()

/** {@link sweepAgentTemp}, at most once an hour. */
export async function sweepAgentTempHourly(env: AgentEnv = process.env): Promise<void> {
    const root = rootOf(env)
    const now = Date.now()
    if (now - (lastSweep.get(root) ?? -Infinity) < SWEEP_EVERY_MS) return
    lastSweep.set(root, now)
    await sweepAgentTemp(env)
}

/** Remove the folders no turn has asked for in {@link KEEP_MS}, and what an earlier removal that was cut
 *  short left. Never throws: a folder that cannot be removed is tried again the next time. */
export async function sweepAgentTemp(env: AgentEnv = process.env): Promise<void> {
    touchRunning()
    const root = rootOf(env)
    const names = await readdir(root).catch(() => [])
    for (const name of names) {
        const own = OWN.exec(name)
        if (!own) continue
        let path = join(root, name)
        try {
            // Looked at and renamed in one go, so no turn of this app starts in between.
            const st = lstatSync(path)
            // Several people can share one temp folder, and theirs are theirs.
            if (!st.isDirectory() || st.uid !== ownUid) continue
            if (!own[1]) {
                if (Date.now() - st.mtimeMs < KEEP_MS) continue
                // An agent left running could swap a folder in it for a link while it is being emptied. Its
                // profile names the path, so under another name it can change nothing in it.
                const gone = `${path}.old-${randomBytes(4).toString('hex')}`
                renameSync(path, gone)
                path = gone
            }
            await rm(path, { recursive: true, force: true }).catch(async () => {
                await openFolders(path)
                await rm(path, { recursive: true, force: true })
            })
        } catch {
            // another app took it first, or it is not ours to remove
        }
    }
}

/** Make every folder in `dir` one that can be emptied: package managers leave read-only ones. */
async function openFolders(dir: string): Promise<void> {
    await chmod(dir, 0o700)
    for (const e of await readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await openFolders(join(dir, e.name))
}
