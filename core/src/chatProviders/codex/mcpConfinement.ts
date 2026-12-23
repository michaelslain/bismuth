// Everything `codex exec` starts outside its own sandbox runs through the vault's Seatbelt profile
// when the vault hides files: its stdio MCP servers (Bismuth's, the user's own, a trusted project's
// `.codex/config.toml`) and its `notify` program. Hooks and plugins are switched off, because their
// commands are not listed anywhere Bismuth can read and wrap. A server that cannot be wrapped is
// disabled for the turn; a list that cannot be read refuses the turn. Overrides are one inline TOML
// table per setting, because `--config a."b.c".d=…` splits a quoted name at its dot.
import { readFileSync } from 'node:fs'
import { homedir, hostname, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { tomlString } from '../../agentBackends/confinement'
import { SANDBOX_EXEC_PATH, wrapArgv } from '../../agentBackends/sandboxWrapper'

type TomlValue = string | boolean | TomlValue[] | { [k: string]: TomlValue }

export function toml(v: TomlValue): string {
    if (typeof v === 'string') return tomlString(v)
    if (typeof v === 'boolean') return String(v)
    if (Array.isArray(v)) return `[${v.map(toml).join(', ')}]`
    return `{${Object.entries(v)
        .map(([k, x]) => `${tomlString(k)} = ${toml(x)}`)
        .join(', ')}}`
}

/** One server of `codex mcp list --json`. */
export interface CodexMcpEntry {
    name: string
    enabled?: boolean
    transport?: { type?: string; command?: string; args?: string[]; url?: string }
}

export interface CodexMcpServer {
    name: string
    command: string
    args: string[]
    env: { name: string; value: string }[]
}

/** Every address of this machine's own interfaces. */
const localAddresses = () =>
    new Set(
        Object.values(networkInterfaces())
            .flatMap(list => list ?? [])
            .map(i => i.address.toLowerCase()),
    )

const isLoopback = (url: string) => {
    try {
        const h = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase()
        return (
            h === 'localhost' ||
            h.endsWith('.localhost') ||
            h === '::1' ||
            h === '::' ||
            /^(::ffff:)?(127\.|0\.0\.0\.0$)/.test(h) ||
            /^::ffff:7f[0-9a-f]{2}:/.test(h) ||
            h === hostname().toLowerCase() ||
            localAddresses().has(h)
        )
    } catch {
        return true // an address that does not parse cannot be shown to be another host
    }
}

/** PURE. The `mcp_servers` override: each listed stdio server behind the profile, each one that cannot
 *  be wrapped (no profile, an HTTP server on this machine, an unknown transport) disabled, an HTTP
 *  server on another host untouched. Bismuth's own servers are added behind the profile, and left out
 *  when there is none. Only `command` and `args` are replaced, so a server's `env` stays in the
 *  config file and never reaches the command line. */
export function planMcpServers(
    entries: CodexMcpEntry[],
    ours: CodexMcpServer[],
    profilePath: string | null,
): Record<string, TomlValue> {
    const table: Record<string, TomlValue> = {}
    for (const e of entries) {
        if (e.enabled === false) continue
        const t = e.transport ?? {}
        if (t.type === 'stdio' && profilePath && typeof t.command === 'string')
            table[e.name] = { command: SANDBOX_EXEC_PATH, args: wrapArgv([t.command, ...(t.args ?? [])], profilePath).slice(1) }
        else if (t.type === 'streamable_http' && typeof t.url === 'string' && !isLoopback(t.url)) continue
        else table[e.name] = { enabled: false }
    }
    if (profilePath)
        for (const m of ours)
            table[m.name] = {
                command: SANDBOX_EXEC_PATH,
                args: wrapArgv([m.command, ...m.args], profilePath).slice(1),
                env: Object.fromEntries(m.env.map(e => [e.name, e.value])),
            }
    return table
}

/** PURE. The `mcp_servers` override that switches every listed server off. One a plugin adds is listed but
 *  is not in the config the override lands on, and an entry with no transport stops codex from starting,
 *  so each carries a stand-in one that is never used. */
export const mcpServersOff = (entries: CodexMcpEntry[]): Record<string, TomlValue> =>
    Object.fromEntries(
        entries
            .filter(e => e.enabled !== false)
            .map(e => [e.name, { ...(e.transport?.type === 'streamable_http' ? { url: 'http://127.0.0.1' } : { command: 'false' }), enabled: false }]),
    )

/** `codex mcp list --json` in the turn's cwd and env, so it sees the same user and project config
 *  the turn will. Null when it cannot be read. Its output holds server env values: never logged. */
export async function listCodexMcp(bin: string, cwd: string, env: Record<string, string>): Promise<CodexMcpEntry[] | null> {
    try {
        const proc = Bun.spawn([bin, 'mcp', 'list', '--json'], { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
        const timer = setTimeout(() => proc.kill(), 20_000)
        const out = await new Response(proc.stdout as ReadableStream).text()
        const code = await proc.exited
        clearTimeout(timer)
        if (code !== 0) return null
        const list: unknown = JSON.parse(out)
        if (!Array.isArray(list) || !list.every(e => e && typeof e.name === 'string')) return null
        return list as CodexMcpEntry[]
    } catch {
        return null
    }
}

/** The user's own `notify` program, or `[]` when none. Null when the config cannot be parsed. */
export function readUserNotify(env: Record<string, string>): string[] | null {
    let text: string
    try {
        text = readFileSync(join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'), 'utf8')
    } catch {
        return []
    }
    try {
        const n = (Bun.TOML.parse(text) as { notify?: unknown }).notify
        return Array.isArray(n) && n.every(x => typeof x === 'string') ? (n as string[]) : []
    } catch {
        return null
    }
}

export type CodexExtrasResult = { ok: true; args: string[] } | { ok: false; message: string }

/** The `--config` args that put everything codex runs outside its sandbox behind the profile. */
export async function codexConfinedExtras(o: {
    bin: string
    cwd: string
    env: Record<string, string>
    profilePath: string | null
    ours: CodexMcpServer[]
}): Promise<CodexExtrasResult> {
    const entries = await listCodexMcp(o.bin, o.cwd, o.env)
    if (!entries) return { ok: false, message: "This vault hides files from AI sessions, and Bismuth couldn't list the MCP servers Codex would start, so nothing was sent." }
    const notify = readUserNotify(o.env)
    const wrapped =
        notify && notify.length > 0 && o.profilePath ? wrapArgv(notify, o.profilePath) : []
    return {
        ok: true,
        args: [
            '--config', `mcp_servers=${toml(planMcpServers(entries, o.ours, o.profilePath))}`,
            '--config', `notify=${toml(wrapped)}`,
            '--config', 'features.hooks=false',
            '--config', 'features.plugins=false',
        ],
    }
}
