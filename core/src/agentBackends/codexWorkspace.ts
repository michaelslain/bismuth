// core/src/agentBackends/codexWorkspace.ts
// What the person's own Codex settings give its `workspace-write` sandbox (`[sandbox_workspace_write]`). A permission
// profile takes the place of that sandbox and does not read them, so they are carried over into the profile.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readPlainSync } from '../../../memory/src/plainFile'
import { realOr, type AgentEnv } from '../visibility'

/** What a profile gets besides the paths it closes. */
export type CodexWorkspace = {
    network: boolean
    /** More folders that may be written. */
    writable: string[]
    /** The temp folders that may not be written, by the names a profile has for them. */
    readOnlyTemp: string[]
}

type Table = Record<string, unknown>
const asTable = (v: unknown): Table => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Table) : {})

function read(file: string): Table {
    try {
        return asTable(Bun.TOML.parse(readPlainSync(file)))
    } catch {
        // not there, or codex itself will say what is wrong with it
        return {}
    }
}

/** The folders from the top of the repository that `cwd` is in down to `cwd`, or `cwd` alone. */
function projectFolders(cwd: string): string[] {
    const up: string[] = []
    for (let d = cwd; ; d = dirname(d)) {
        up.unshift(d)
        if (existsSync(join(d, '.git'))) return up
        if (d === dirname(d)) return [cwd]
    }
}

/** What codex, started in `cwd` with `env`, would let its `workspace-write` sandbox do besides writing in `cwd`. The settings
 *  of the computer come first, then the person's, then those of a project they trust; the last one to name a key wins. */
export function codexWorkspace(cwd: string, env: AgentEnv, system = '/etc/codex'): CodexWorkspace {
    const home = env.CODEX_HOME || join(env.HOME || homedir(), '.codex')
    const person = read(join(home, 'config.toml'))
    const folders = projectFolders(realOr(cwd))
    const trust = asTable(person.projects)
    const isTrusted = [cwd, ...folders].some(f => asTable(trust[f]).trust_level === 'trusted')
    const layers: [dir: string, config: Table][] = [[system, read(join(system, 'config.toml'))], [home, person], ...(isTrusted ? folders.map(f => [join(f, '.codex'), read(join(f, '.codex', 'config.toml'))] as [string, Table]) : [])]
    let writable: string[] = []
    const set: Table = {}
    for (const [dir, config] of layers) {
        const own = asTable(config.sandbox_workspace_write)
        Object.assign(set, own)
        if (Array.isArray(own.writable_roots)) writable = own.writable_roots.filter(r => typeof r === 'string').map(r => resolve(dir, r.replace(/^~(?=\/|$)/, env.HOME || homedir())))
    }
    return {
        network: set.network_access === true,
        writable,
        readOnlyTemp: [...(set.exclude_slash_tmp === true ? [':slash_tmp'] : []), ...(set.exclude_tmpdir_env_var === true ? [':tmpdir'] : [])],
    }
}
