// core/src/chatProviders/acp/clineHub.ts
// Keeps cline's tools inside the `cline --acp` process Bismuth spawned.
//
// Left to itself cline runs a session's tools in its hub, a detached `--cline-hub-daemon` that any cline
// on the same data dir shares: a hub the user's own cline started is outside every sandbox, and one a
// chat started keeps the profile of the moment it started, long after the vault hides more. The first
// `cline --acp` that finds no hub runs its own tools and starts one for the next process to use.
// `CLINE_SESSION_BACKEND_MODE=local` makes the process run its tools itself and neither look for a hub
// nor start one, so the profile around the process is the profile around its tools.
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Confinement } from '../../agentBackends/confinement'

/** The oldest cline whose `--acp` mode is tested to obey the switch. One that does not know it ignores
 *  it silently, so a vault that hides files refuses anything older. */
const OLDEST = [3, 0, 76]

/** Whether `cline --version`'s output names a version that keeps its tools in its own process. Pure. */
export function clineKeepsToolsLocal(versionOut: string): boolean {
    const m = versionOut.match(/(?:^|\s)v?(\d+)\.(\d+)\.(\d+)/)
    if (!m) return false
    const v = [Number(m[1]), Number(m[2]), Number(m[3])]
    const i = v.findIndex((n, k) => n !== OLDEST[k])
    return i < 0 || v[i] > OLDEST[i]
}

const proven = new Set<string>()

/** {@link clineKeepsToolsLocal} for the installed binary, asked again when the binary changes. Only a
 *  yes is remembered, so a `--version` that timed out is retried on the next turn. */
async function installedKeepsToolsLocal(bin: string): Promise<boolean> {
    try {
        const id = `${bin}:${statSync(bin).mtimeMs}`
        if (proven.has(id)) return true
        const p = Bun.spawn([bin, '--version'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
        const timer = setTimeout(() => p.kill(9), 15_000)
        const out = await new Response(p.stdout).text()
        clearTimeout(timer)
        if (!clineKeepsToolsLocal(out)) return false
        proven.add(id)
        return true
    } catch {
        return false
    }
}

/** `c`, or a refusal when the installed cline may run its tools outside the process `c` confines. */
export async function holdClineTools(c: Confinement, bin: string): Promise<Confinement> {
    if (c.kind !== 'wrapped' || (await installedKeepsToolsLocal(bin))) return c
    // nothing of this vault is hidden, so an old cline works in it as it does where there is no sandbox
    if (c.elsewhere) return { kind: 'open' }
    return {
        kind: 'refused',
        message:
            `This vault hides files from AI sessions, and only Cline ${OLDEST.join('.')} or newer can be kept ` +
            "away from them. Update Cline, then try again.",
    }
}

/** The env a cline chat runs with, over the user's own values. An open agent keeps the user's own hub
 *  setting, so nothing changes where nothing is hidden. Under a profile the process runs its tools itself,
 *  and the hub's record is also looked for at a path that cannot exist (the profile folder is
 *  write-denied), so a `cline` command the agent runs in its shell neither finds the user's hub nor can
 *  start one. A chat whose vault gains a hidden file mid-chat gets this env on its swapped process. */
export function clineHubEnv(c: Confinement): Record<string, string> {
    if (c.kind !== 'wrapped') return {}
    return {
        CLINE_SESSION_BACKEND_MODE: 'local',
        CLINE_HUB_DISCOVERY_PATH: join(dirname(c.profilePath), 'no-cline-hub.json'),
    }
}
