// core/src/agentBackends/agentReach.ts
// What an agent process may write and connect to while its vault hides files. Everything a program outside
// the agent's sandbox later runs or reads as configuration is out of its reach, so the list here is
// of what it may reach: the vault, a temp and a cache folder of its own, the state it must keep (sessions,
// logs, sign-in), the web, and the model and MCP addresses it is configured with. sandboxWrapper.ts turns
// the result into a Seatbelt profile; docs/vault/visibility.md lists it for people.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { agentAskAccess } from '../agentAppAccess'
import { readRunRecords } from '../runRegistry'
import { bothSpellings, clineDirs, envPath, hermesHomes, openclawDirs, realOr, type AgentEnv } from '../visibility'
import type { BackendId } from './catalog'

export interface AgentReach {
    /** Folders it may write in, symlinks included: the vault first, then its temp and its cache. */
    folders: string[]
    /** State folders of its own. No symlink can be made there: a program outside the sandbox that uses the
     *  same state would follow it. */
    state: string[]
    /** State files of its own, each with the siblings that start with its name (a database's `-wal`, the
     *  temp file it is renamed from, its lock). */
    stateFiles: string[]
    /** Files and folders it writes the first time it runs, by the start of their path: empty once they
     *  are there. */
    once: string[]
    /** Folders it makes, or sets the mode of, at every start, and whose contents it may not change. */
    modeOnly: string[]
    /** Starts of paths inside the vault that are not notes: the home's dot entries when the vault holds the
     *  home, and any agent's own folder kept there. Closed but for what `state` opens. */
    closed: string[]
    /** Unix sockets, one or a folder of them. */
    sockets: string[]
    ports: number[]
}

const inside = (p: string, root: string) => p === root || p.startsWith(root === '/' ? root : `${root}/`)

const shortHash = (...parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 8)

/** The state `id` writes while it runs, for the env it runs with, and the files that name the servers it
 *  talks to. Config files, plugins, hooks, schedules, downloaded binaries and git folders are not state:
 *  the person's own copy of the agent runs them. */
interface AgentState {
    state: string[]
    stateFiles: string[]
    once: string[]
    modeOnly: string[]
    /** Folders it stops without and may not write in, so they are made for it before it starts. */
    needs: string[]
    /** Files read for model and MCP addresses. */
    config: string[]
}

function agentState(id: BackendId | undefined, home: string, env: AgentEnv, vaultRoot: string): AgentState {
    const config = envPath(env, 'XDG_CONFIG_HOME') ?? `${home}/.config`
    const data = envPath(env, 'XDG_DATA_HOME') ?? `${home}/.local/share`
    const state = envPath(env, 'XDG_STATE_HOME') ?? `${home}/.local/state`
    const under = (dir: string, names: string[]) => names.map(n => `${dir}/${n}`)
    const none: AgentState = { state: [], stateFiles: [], once: [], modeOnly: [], needs: [], config: [] }
    switch (id) {
        case 'opencode': {
            const d = `${data}/opencode`
            const files = ['opencode.json', 'opencode.jsonc', 'config.json']
            return {
                ...none,
                state: [...under(d, ['log', 'storage', 'shell', 'tool-output']), `${state}/opencode`],
                stateFiles: under(d, ['opencode', 'auth.json', 'account.json', 'mcp-auth.json']),
                // `opencode --version` makes these too, but Bismuth asks for it only once per run.
                needs: [`${config}/opencode`, `${d}/repos`],
                config: [
                    ...[`${config}/opencode`, vaultRoot, `${vaultRoot}/.opencode`].flatMap(f => under(f, files)),
                    ...[envPath(env, 'OPENCODE_CONFIG')].filter(p => p !== undefined),
                ],
            }
        }
        case 'goose': {
            const root = envPath(env, 'GOOSE_PATH_ROOT')
            const c = root ? `${root}/config` : `${config}/goose`
            // Goose stops when it cannot write its bundled app, which it does once. Its desktop app runs
            // the file, so it is writable only until it is there.
            const app = `${root ? `${root}/data` : `${data}/goose`}/apps/clock.html`
            return {
                ...none,
                state: [
                    ...under(root ? `${root}/data` : `${data}/goose`, ['sessions', 'model_catalog', 'logs']),
                    root ? `${root}/state` : `${state}/goose`,
                    ...under(c, ['memory', 'githubcopilot', 'databricks', 'gemini_oauth', 'chatgpt_codex', 'xai_oauth', 'kimi']),
                ],
                stateFiles: under(c, ['secrets.yaml']),
                once: existsSync(app) ? [] : [app],
                modeOnly: [dirname(app)],
                config: [`${c}/config.yaml`, ...filesIn(`${c}/custom_providers`)],
            }
        }
        case 'gemini': {
            const g = `${envPath(env, 'GEMINI_CLI_HOME') ?? home}/.gemini`
            // Git folders for its checkpoints, with a config git runs programs from. Gemini writes a marker
            // there the first time it opens a folder, so it is writable until this vault has one.
            const history = `${g}/history`
            return {
                ...none,
                state: under(g, ['tmp']),
                once: projectMarked(history, vaultRoot) ? [] : [`${history}/`],
                stateFiles: under(g, [
                    'oauth_creds.json',
                    'google_accounts.json',
                    'gemini-credentials.json',
                    'mcp-oauth-tokens',
                    'a2a-oauth-tokens',
                    'installation_id',
                    'projects.json',
                    'state.json',
                ]),
                modeOnly: [history],
                config: [g, `${vaultRoot}/.gemini`].flatMap(f => under(f, ['settings.json', '.env'])),
            }
        }
        case 'cline': {
            const { data: d, db } = clineDirs(home, env)
            return {
                ...none,
                state: under(d, ['sessions', 'logs', 'cache', 'tasks', 'workspaces', 'locks']),
                stateFiles: [
                    ...under(d, ['globalState.json', 'secrets.json', 'settings/providers.json']),
                    ...under(db, ['sessions.db', 'teams.db']),
                ],
                config: under(`${d}/settings`, ['providers.json', 'cline_mcp_settings.json']),
            }
        }
        case 'hermes': {
            const h = envPath(env, 'HERMES_HOME') ?? `${home}/.hermes`
            // Its default instructions, which it writes once.
            const soul = `${h}/SOUL.md`
            return {
                ...none,
                state: under(h, ['sessions', 'logs', 'memories', 'cache', 'image_cache', 'audio_cache', 'pastes']),
                // `.auth`: hermes writes `.auth_<random>.tmp` and renames it over auth.json.
                stateFiles: under(h, ['state.db', 'auth.', '.auth_', '.anthropic_oauth', '.update_check']),
                once: existsSync(soul) ? [] : [soul],
                modeOnly: [h, ...under(h, ['bin', 'cron', 'hooks', 'pairing', 'plugins', 'scripts', 'skills'])],
                config: under(h, ['config.yaml', '.env']),
            }
        }
        case 'codex': {
            // Codex keeps its own state outside this profile, which holds only the MCP servers it starts.
            const c = envPath(env, 'CODEX_HOME') ?? `${home}/.codex`
            return { ...none, config: [`${c}/config.toml`, `${vaultRoot}/.codex/config.toml`] }
        }
        default:
            return none
    }
}

/** Whether gemini's `history` already has a folder marked as `vaultRoot`'s. */
function projectMarked(history: string, vaultRoot: string): boolean {
    const names = new Set([vaultRoot, realOr(vaultRoot)].map(p => p.toLowerCase()))
    return filesIn(history).some(d => {
        try {
            return names.has(readFileSync(join(d, '.project_root'), 'utf8').trim().toLowerCase())
        } catch {
            return false
        }
    })
}

function filesIn(dir: string): string[] {
    try {
        return readdirSync(dir).sort().map(n => join(dir, n))
    } catch {
        return []
    }
}

/** The agent's own temp and cache. The temp belongs to one profile, so a server an agent left in it under
 *  an older hidden set is out of reach of the next one. Nothing outside a profile uses either. The names
 *  are short because a unix socket's path may hold only 104 characters. */
function ownFolders(vaultRoot: string, id: string, hidden: string, env: AgentEnv): { temp: string; cache: string } {
    const root = realOr(envPath(env, 'TMPDIR') ?? tmpdir())
    const temp = join(root, `bh-${shortHash(vaultRoot, id, hidden)}`)
    const cache = join(root, `bh-${shortHash(vaultRoot, id)}-c`)
    for (const d of [temp, cache]) {
        mkdirSync(d, { recursive: true, mode: 0o700 })
        if (!lstatSync(d).isDirectory()) throw new Error(`${d} is not a folder`)
    }
    return { temp, cache }
}

/** Where a tool the agent runs keeps temp files and downloads. The usual package caches hold programs the
 *  person later runs themselves, so a confined agent fills its own. */
function ownFolderEnv({ temp, cache }: { temp: string; cache: string }): Record<string, string> {
    return {
        TMPDIR: temp,
        TMP: temp,
        TEMP: temp,
        TMUX_TMPDIR: temp,
        // zsh writes here-documents to $TMPPREFIX*, which is /tmp/zsh unless set.
        TMPPREFIX: join(temp, 'zsh'),
        XDG_CACHE_HOME: cache,
        npm_config_cache: join(cache, 'npm'),
        BUN_INSTALL_CACHE_DIR: join(cache, 'bun'),
        PIP_CACHE_DIR: join(cache, 'pip'),
        UV_CACHE_DIR: join(cache, 'uv'),
    }
}

/** Give the agent its way to `bismuth ask` through the running app: the app's address and a key for asking
 *  alone, in a file of its own temp (an env or argv would show in `ps`). The agent can write there, so the
 *  file is made under a new name and moved in place, which never writes through a link it left. */
function shareAsk(vault: string, temp: string): { port?: number; env: Record<string, string> } {
    const ask = agentAskAccess(vault)
    if (!ask) return { env: {} }
    // by port: two apps serving one vault share this folder
    const file = join(temp, `ask-${ask.port}.json`)
    const tmp = `${file}.${randomBytes(8).toString('hex')}`
    try {
        writeFileSync(tmp, JSON.stringify({ api: ask.api, key: ask.key }), { mode: 0o600, flag: 'wx' })
        renameSync(tmp, file)
    } catch {
        // something of the agent's sits there: it goes without
        rmSync(tmp, { force: true })
        return { env: {} }
    }
    return { port: ask.port, env: { BISMUTH_ASK_FILE: file } }
}

const OPENCLAW_PORT = 18789
const HERMES_API_PORT = 8642

const portOf = (url: string | undefined) => Number(url?.match(/:(\d{1,5})(?:\/|$)/)?.[1])

/** The port `pattern` captures in `file`, if any. */
function portIn(file: string, pattern: RegExp): number {
    try {
        return Number(readFileSync(file, 'utf8').match(pattern)?.[1])
    } catch {
        return NaN
    }
}

/** Ports that are never opened, even when an address the agent is configured with names one: Bismuth's
 *  own, container engines', and the other agents' gateways. The app's own port is opened apart from
 *  these, for asking ({@link shareAsk}). */
export function closedPorts(home: string, env: AgentEnv = process.env): number[] {
    const ports = [
        ...readRunRecords().map(r => r.port),
        portOf(env.BISMUTH_API),
        portOf(env.CLAUDE_RELAY_URL),
        portOf(env.DOCKER_HOST),
        OPENCLAW_PORT,
        Number(env.OPENCLAW_GATEWAY_PORT),
        ...[...openclawDirs(home, env).map(d => join(d, 'openclaw.json')), env.OPENCLAW_CONFIG_PATH ?? ''].map(f =>
            portIn(f, /["']?gateway["']?\s*:\s*\{[^}]*?["']?\bport["']?\s*:\s*(\d+)/),
        ),
        HERMES_API_PORT,
        Number(env.API_SERVER_PORT),
        ...hermesHomes(home, env).map(h => portIn(join(h, '.env'), /^\s*(?:export\s+)?API_SERVER_PORT\s*=\s*["']?(\d+)/m)),
    ]
    return ports.filter(isPort)
}

const isPort = (p: number) => Number.isInteger(p) && p > 0 && p < 65536

const HTTP_PORT = /\b(?:https?|wss?):\/\/(?:[^\s"'/@\\]+@)?(?:\[[^\]\s]+\]|[^\s"'/:\\]+):(\d{1,5})/gi
/** Env names that hold a model, MCP or proxy address, and the ones that name Bismuth or another server. */
const ADDRESS_KEY = /URL|URI|HOST|ENDPOINT|BASE|PROXY|MCP|CONFIG_CONTENT/i
const OTHER_KEY = /^(?:BISMUTH|CLAUDE_RELAY|OPENCODE_SERVER|DOCKER|OPENCLAW)|WS_ENDPOINT|DEBUG/i

/** Ports of the http(s) and ws(s) addresses in `text`. A commented-out line names nothing. */
export function portsInText(text: string): number[] {
    const live = text.split('\n').filter(l => !/^\s*(?:#|\/\/)/.test(l)).join('\n')
    const ports = Array.from(live.matchAll(HTTP_PORT), m => Number(m[1]))
    // These two are configured by name alone, at the port they ship with.
    if (/\bollama\b/i.test(live)) ports.push(11434)
    if (/\blm[-_ ]?studio\b/i.test(live)) ports.push(1234)
    return ports.filter(isPort)
}

/** Ports of the model, MCP and proxy addresses in an agent's env. */
export function portsInEnv(env: AgentEnv): number[] {
    const ports = portsInText(env.GOOSE_PROVIDER ?? '')
    for (const [k, v] of Object.entries(env)) {
        if (!v || !ADDRESS_KEY.test(k) || OTHER_KEY.test(k)) continue
        ports.push(...portsInText(v))
        // `OLLAMA_HOST=127.0.0.1:11434`, `ALL_PROXY=socks5://127.0.0.1:1080`
        if (/HOST$|PROXY$/i.test(k)) ports.push(portOf(v))
    }
    return ports.filter(isPort)
}

async function output(argv: string[]): Promise<string | null> {
    try {
        const p = Bun.spawn(argv, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
        const timer = setTimeout(() => p.kill(9), 5000)
        const out = await new Response(p.stdout).text()
        await p.exited
        clearTimeout(timer)
        return p.signalCode ? null : out
    } catch {
        return null
    }
}

/** The command line of whatever listens on each of `ports`, or null when it cannot be told. */
async function listeners(ports: number[]): Promise<Map<number, string[]> | null> {
    const found = new Map<number, string[]>()
    if (ports.length === 0) return found
    const out = await output(['/usr/sbin/lsof', '-nP', '-a', '-sTCP:LISTEN', `-iTCP:${ports.join(',')}`, '-Fpn'])
    if (out === null) return null
    const pids = new Map<string, number[]>()
    let pid = ''
    for (const line of out.split('\n'))
        if (line[0] === 'p') pid = line.slice(1)
        else if (line[0] === 'n') pids.set(pid, [...(pids.get(pid) ?? []), portOf(line.slice(1))])
    if (pids.size === 0) return found
    const commands = await output(['/bin/ps', '-ww', '-o', 'pid=,command=', '-p', [...pids.keys()].join(',')])
    if (commands === null) return null
    for (const line of commands.split('\n')) {
        const m = line.match(/^\s*(\d+)\s+(.*)$/)
        for (const port of (m && pids.get(m[1]!)) || []) found.set(port, [...(found.get(port) ?? []), m![2]!])
    }
    return found
}

/** The command line of a program whose port stays closed whatever names it. */
const AGENT_SERVER = /(?:^|[/\s])(?:opencode|openclaw|hermes|cline|goose|bismuth)(?:-[\w-]+)?(?:\.\w+)?(?:\s|$)/i

/** The ports `id` may connect to. A port named only in a file the agent itself can write counts while a
 *  server is seen there, so writing one down opens nothing that is not a server the person runs. */
async function openPorts(config: string[], writable: (p: string) => boolean, home: string, env: AgentEnv): Promise<number[]> {
    const trusted = new Set(portsInEnv(env))
    const unsure = new Set<number>()
    for (const f of config)
        try {
            const into = writable(realpathSync(f)) ? unsure : trusted
            for (const p of portsInText(readFileSync(f, 'utf8'))) into.add(p)
        } catch {}
    const closed = new Set(closedPorts(home, env))
    const web = [443, 80, 53]
    const asked = Array.from(new Set([...trusted, ...unsure])).filter(p => !closed.has(p) && !web.includes(p) && p !== 22)
    const seen = await listeners(asked)
    const open = asked.filter(p => {
        const at = seen?.get(p) ?? []
        return !at.some(c => AGENT_SERVER.test(c)) && (trusted.has(p) || at.length > 0)
    })
    // With Remote Login on, `ssh localhost` is a shell outside the sandbox.
    if (!(await answersLocally(22))) open.push(22)
    return [...web, ...open].sort((a, b) => a - b)
}

function answersLocally(port: number): Promise<boolean> {
    return new Promise(resolve => {
        const s = connect({ host: '127.0.0.1', port })
        const done = (yes: boolean) => {
            s.destroy()
            resolve(yes)
        }
        s.setTimeout(1000, () => done(true))
        s.once('connect', () => done(true))
        s.once('error', () => done(false))
    })
}

/** The ssh agents git may ask for a key: the env's, and the ones `~/.ssh/config` names. */
function sshAgentSockets(home: string, env: AgentEnv): string[] {
    let config = ''
    try {
        config = readFileSync(join(home, '.ssh/config'), 'utf8')
    } catch {}
    const named = Array.from(config.matchAll(/^\s*IdentityAgent[\s=]+"?([^"\n]+?)"?\s*$/gim), m => m[1]!.replace(/^(?:~|%d)(?=\/)/, home))
    return [env.SSH_AUTH_SOCK ?? '', ...named].filter(p => p.startsWith('/')).map(realOr)
}

/** Files in the vault that a dot entry of the home links to, so a shell or an agent reads them as its
 *  configuration: `~/.zshrc`, or one a level down such as `~/.config/git`. */
export function homeLinksInto(home: string, vaultRoot: string): string[] {
    const root = realOr(vaultRoot)
    const out: string[] = []
    const look = (dir: string, keep: (n: string) => boolean, deeper: boolean) => {
        let entries
        try {
            entries = readdirSync(dir, { withFileTypes: true })
        } catch {
            return
        }
        for (const e of entries) {
            if (!keep(e.name)) continue
            const p = join(dir, e.name)
            if (e.isSymbolicLink()) {
                const real = realOr(p)
                // A link to the vault itself is a way in, not a configuration file.
                if (real !== root && inside(real, root)) out.push(real)
            } else if (deeper && e.isDirectory()) look(p, () => true, false)
        }
    }
    look(home, n => n.startsWith('.'), true)
    look(join(home, 'Library/LaunchAgents'), () => true, false)
    return out
}

/** {@link AgentReach.closed} for this vault. */
function closedIn(vault: string, home: string, env: AgentEnv): string[] {
    const config = envPath(env, 'XDG_CONFIG_HOME') ?? `${home}/.config`
    const moved = ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'BISMUTH_HOME', 'GOOSE_PATH_ROOT', 'XDG_DATA_HOME', 'XDG_STATE_HOME']
    const { root, data, db } = clineDirs(home, env)
    const agents = [
        ...moved.map(k => envPath(env, k)).filter(p => p !== undefined),
        ...['opencode', 'goose', 'git'].map(d => `${config}/${d}`),
        ...['.claude', '.codex', '.bismuth', '.opencode', '.agents'].map(d => `${home}/${d}`),
        `${envPath(env, 'GEMINI_CLI_HOME') ?? home}/.gemini`,
        ...hermesHomes(home, env),
        ...[root, data, db],
    ].map(p => bothSpellings(p).at(-1)!)
    const real = realOr(home)
    return Array.from(
        new Set([
            ...(inside(real, vault) ? [`${real}/.`, `${real}/Library/`] : []),
            ...agents.filter(p => p !== vault && inside(p, vault)).map(p => `${p}/`),
        ]),
    ).sort()
}

/** Everything {@link AgentReach} holds for one spawn, plus the env that points the agent at its own
 *  folders. Creates those folders and the ones its state files sit in, which it may not create itself. */
export async function resolveReach(
    id: BackendId | undefined,
    vaultRoot: string,
    /** Names the hidden set the spawn is held to. */
    hidden: string,
    writeProtected: string[],
    home: string,
    env: AgentEnv,
): Promise<{ reach: AgentReach; env: Record<string, string> }> {
    const vault = realOr(vaultRoot)
    const own = ownFolders(vault, id ?? '', hidden, env)
    const s = agentState(id, home, env, vaultRoot)
    for (const p of [...s.state, ...s.stateFiles, ...s.once]) mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
    for (const p of [...s.modeOnly, ...s.needs]) mkdirSync(p, { recursive: true, mode: 0o700 })
    const real = (paths: string[]) => paths.map(p => bothSpellings(p).at(-1)!)
    const reach = {
        folders: [vault, own.temp, own.cache],
        state: real(s.state),
        stateFiles: real(s.stateFiles),
        once: real(s.once.map(p => p.replace(/\/$/, ''))).map((p, i) => (s.once[i]!.endsWith('/') ? `${p}/` : p)),
        modeOnly: real(s.modeOnly),
        closed: closedIn(vault, home, env),
        sockets: ['/private/var/run/mDNSResponder', own.temp, ...sshAgentSockets(home, env)],
    }
    const writable = (p: string) =>
        (reach.folders.some(d => inside(p, d)) || reach.state.some(d => inside(p, d)) || reach.stateFiles.some(f => p.startsWith(f))) &&
        !writeProtected.some(d => inside(p, d))
    const ask = shareAsk(vault, own.temp)
    const ports = await openPorts(s.config, writable, home, env)
    return {
        reach: { ...reach, ports: ask.port === undefined ? ports : [...ports, ask.port].sort((a, b) => a - b) },
        env: { ...ownFolderEnv(own), ...ask.env },
    }
}
