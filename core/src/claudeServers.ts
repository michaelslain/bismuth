// core/src/claudeServers.ts
// What Claude Code starts beside the shell of a session, for closedShell.ts: the MCP servers that are the person's own or
// Bismuth's, each with the text that Claude Code starts it by, and the settings that name a command by itself.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { loadedSettings, type Settings, type SettingSource } from './claudeSettings'
import { pluginFolders } from './claudeWorktrees'
import { findVaultRoot } from './findVaultRoot'
import { isWithin, realOr } from './visibility'

type Env = Record<string, string | undefined>

/** A server that Claude Code starts by a command. */
export type Server = { command: string; args?: string[]; env?: Record<string, string> }
/** A server with the text that `CLAUDE_CODE_SHELL_PREFIX` is given for it, and the variables it keeps whatever a vault says.
 *  It is a program of the vault where one of `files` is a file, or the vault has one of `lookedFor`, names or patterns, at its top. */
export type KnownServer = { text: string; pins: [name: string, value: string | undefined][]; files: string[]; lookedFor: string[] }

/** Variables that have a program load or run a file they name, or say where Bismuth and other programs keep their own, which the settings of a vault may set for all that a session starts. */
const RUNS_FILES = [
    'PATH', 'BISMUTH_CLI', 'BUN_OPTIONS', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES',
    'DYLD_LIBRARY_PATH', 'BASH_ENV', 'ENV', 'PYTHONPATH', 'PYTHONSTARTUP', 'PYTHONHOME', 'PERL5OPT', 'PERL5LIB', 'RUBYOPT', 'RUBYLIB', 'JAVA_TOOL_OPTIONS',
    'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'CLAUDE_CONFIG_DIR', 'BISMUTH_HOME', 'BISMUTH_DAEMON_DIR', 'BISMUTH_RUN_DIR',
    ...['userconfig', 'globalconfig', 'prefix', 'cache', 'registry', 'node_options', 'script_shell', 'shell'].map(o => `npm_config_${o}`).flatMap(o => [o, o.toUpperCase()]),
    'UV_CONFIG_FILE', 'UV_INDEX_URL', 'UV_DEFAULT_INDEX', 'PIP_CONFIG_FILE', 'PIP_INDEX_URL',
]

/** Programs that look in the folder they are started in, which is the vault, for what to run or how, and what each looks for. */
const NODE = ['node_modules', 'package.json', '.npmrc']
const LOOKS_AROUND: [program: RegExp, names: string[]][] = [
    [/^(npx|npm|pnpx|pnpm|yarn)$/, [...NODE, 'pnpm-workspace.yaml', '.pnpmfile.cjs', '.yarnrc', '.yarnrc.yml', '.pnp.cjs']],
    [/^bunx?$/, [...NODE, 'bunfig.toml', '.env', 'tsconfig.json']],
    [/^deno$/, [...NODE, 'deno.json', 'deno.jsonc']],
    [/^(uvx?|pipx)$/, ['uv.toml', 'pyproject.toml', '.venv', '.env']],
]
/** Python takes a module from there before its own where it is asked for one by name. */
const PYTHON = /^python[\d.]*$/
const MODULES = ['*.py', '*.pyc', '*.so', '*/__init__.py', '*/__init__.pyc']

/** What the vault may have at its top for a command of these words to be one of the vault's. One of them may be a command itself. */
function lookedForBy(words: string[]): string[] {
    const all = words.flatMap(w => w.split(/\s+/))
    const has = (program: RegExp) => all.some(w => program.test(basename(w)))
    const isModule = has(PYTHON) && all.some(w => /^-[a-zA-Z]*[mc]$/.test(w))
    return Array.from(new Set([...LOOKS_AROUND.flatMap(([program, names]) => (has(program) ? names : [])), ...(isModule ? MODULES : [])]))
}

/** The files that a command of these words may have a program open first, each as a path from `cwd`. A word may be a command
 *  itself, as after `bash -c`. A folder is a program only where one is asked for: any other is a place to work in. */
function filesFor(words: string[], cwd: string): string[] {
    const all = words.filter(w => w.length < 4_096).flatMap(w => [w, ...w.split(/[\s'"=;|&()]+/).filter(p => p && p !== w)])
    const isProgram = (i: number) => {
        const before = all.slice(0, i).findLast((w, n) => (!/^-|^(run|watch)$/.test(w) && !/^--(env-file(-if-exists)?|tsconfig)$/.test(all[n - 1] ?? '')) || /^(-r|--require|--import)$/.test(w))
        return before !== undefined && (before.startsWith('-') || /^(node|bun|deno|tsx|python[\d.]*)$/.test(basename(before)))
    }
    return all.flatMap((w, i) => {
        const at = resolve(cwd, w)
        return [at, ...['.js', '.mjs', '.cjs', '.ts'].map(end => at + end), ...(isProgram(i) ? ['index.js', 'index.ts', 'package.json', '__main__.py'].map(name => join(at, name)) : [])]
    })
}

/** `word` as Claude Code writes it in that text (measured with 2.1.358). Where another version writes it in another way the
 *  server is none of the known ones, and starts in the closed shell. */
const asWord = (word: string) => (/^[\w+,\-./:=@]+$/.test(word) ? word : `'${word.replace(/'/g, `'"'"'`)}'`)

/** `text` with the variables it names, as `${NAME}` or `${NAME:-other}`. */
const filled = (text: string, env: Env) => text.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (all, name: string, other?: string) => env[name] ?? other ?? all)

const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)

/** The servers of a config that are started by a command. */
export function serversIn(config: unknown): Server[] {
    if (!isRecord(config)) return []
    return Object.values(config).flatMap(s =>
        isRecord(s) && typeof s.command === 'string'
            ? [{
                  command: s.command,
                  args: Array.isArray(s.args) ? s.args.filter(a => typeof a === 'string') : [],
                  env: isRecord(s.env) ? Object.fromEntries(Object.entries(s.env).filter((e): e is [string, string] => typeof e[1] === 'string')) : {},
              }]
            : [],
    )
}

function jsonAt(file: string): Record<string, unknown> {
    try {
        const read: unknown = JSON.parse(readFileSync(file, 'utf8'))
        return isRecord(read) ? read : {}
    } catch {
        return {}
    }
}

/** The servers that the person has in Claude Code: for every folder, for the vault alone, and those of the plugins they installed. */
function personsServers(vaultRoot: string): Server[] {
    const own = jsonAt(join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'))
    const projects = isRecord(own.projects) ? own.projects : {}
    const here = [vaultRoot, realOr(vaultRoot)].map(at => projects[at]).filter(isRecord)
    const ofPlugin = (at: string) => {
        const [file, manifest] = [jsonAt(join(at, '.mcp.json')), jsonAt(join(at, '.claude-plugin/plugin.json'))]
        const inPlace = (text: string) => text.replaceAll('${CLAUDE_PLUGIN_ROOT}', at)
        return serversIn({ ...(isRecord(file.mcpServers) ? file.mcpServers : file), ...(isRecord(manifest.mcpServers) ? manifest.mcpServers : {}) }).map(s => ({ ...s, command: inPlace(s.command), args: s.args?.map(inPlace), env: Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, inPlace(v)])) }))
    }
    return [...[own, ...here].flatMap(c => serversIn(c.mcpServers)), ...pluginFolders(vaultRoot).filter(at => !isWithin(realOr(at), realOr(vaultRoot))).flatMap(ofPlugin)]
}

/**
 * The servers of a session in `vaultRoot` that see the disk as the person does: those they have in Claude Code and `ours`, which
 * Bismuth adds. Any other is one that a file of the vault names, and so is one of theirs whose program is in the vault, where an
 * agent writes. `env` is what the session starts with.
 */
export function knownServers(vaultRoot: string, ours: Server[], env: Env, sources: readonly SettingSource[] = ['user']): KnownServer[] {
    const base: Env = { ...env, ...Object.assign({}, ...loadedSettings(vaultRoot, sources.filter(s => s === 'user')).map(s => s.env ?? {})) }
    // the vault that a session works in, which it is told once it starts
    const session = findVaultRoot(vaultRoot)
    if (session) base.BISMUTH_VAULT = session
    const known = new Map<string, KnownServer>()
    for (const { command, args = [], env: own = {} } of [...ours, ...personsServers(vaultRoot)]) {
        const words = [command, ...args].map(w => filled(w, base))
        const text = words.map(asWord).join(' ')
        // one that Claude Code fills in a way that is not known here stays as it gave it
        const pins = [...RUNS_FILES, 'BISMUTH_VAULT'].map((name): KnownServer['pins'][number] => [name, own[name] === undefined ? base[name] : filled(own[name], base)]).filter(([, value]) => !value?.includes('${'))
        const inVault = (at: string) => isWithin(at, vaultRoot) || isWithin(at, realOr(vaultRoot))
        const files = filesFor(words, vaultRoot).filter(p => inVault(p) || inVault(realOr(p)))
        // of two with one text the first is the one that is asked for by name
        if (!known.has(text)) known.set(text, { text, pins, files, lookedFor: lookedForBy(words) })
    }
    return Array.from(known.values())
}

/** The settings that name one command each, which Claude Code runs by itself. */
const HELPERS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'otelHeadersHelper'] as const
export type Helpers = Partial<Record<(typeof HELPERS)[number], string>>

/**
 * Those settings for a session in `vaultRoot`, to be given to it over all that its files say, then and later: one that a file
 * of the vault names goes by `held`, and the person's own stays as it is. Empty is none.
 */
export function heldHelpers(vaultRoot: string, sources: readonly SettingSource[], held: (command: string) => string): Helpers {
    const last = (settings: Settings[], key: string) => settings.map(s => (s as Record<string, unknown>)[key]).findLast((v): v is string => typeof v === 'string' && v !== '')
    const ofVault = sources.filter(s => s !== 'user')
    const vaults = ofVault.length > 0 ? loadedSettings(vaultRoot, ofVault).slice(-ofVault.length) : []
    const persons = loadedSettings(vaultRoot, sources.filter(s => s === 'user'))
    return Object.fromEntries(HELPERS.map(key => {
        const theirs = last(vaults, key)
        return [key, theirs === undefined ? (last(persons, key) ?? '') : held(theirs)]
    }))
}
