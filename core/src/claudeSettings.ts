// core/src/claudeSettings.ts
// What Bismuth has to know of the person's own Claude Code, to hold a session in a vault that hides something
// without undoing their limits or refusing what Claude Code itself writes.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { bothSpellings, sandboxAllowWrite } from './visibility'

export const claudeConfigDir = (): string => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')

export type SettingSource = 'user' | 'project' | 'local'
const ALL_SOURCES: readonly SettingSource[] = ['user', 'project', 'local']

export type Settings = {
    permissions?: { deny?: unknown }
    allowManagedPermissionRulesOnly?: unknown
    sandbox?: { enabled?: unknown; filesystem?: { denyRead?: unknown } }
    env?: Record<string, string>
    autoMemoryDirectory?: unknown
    hooks?: Record<string, unknown>
    enabledPlugins?: Record<string, unknown>
}

function settingsAt(file: string): Settings {
    try {
        const read: unknown = JSON.parse(readFileSync(file, 'utf8'))
        return read !== null && typeof read === 'object' ? read : {}
    } catch {
        return {}
    }
}

/** Where the organisation that runs this computer sets Claude Code for everyone on it. */
const MANAGED_FOLDER = managedFolder(process.platform)

export function managedFolder(platform: NodeJS.Platform): string {
    return platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : platform === 'win32' ? 'C:\\Program Files\\ClaudeCode' : '/etc/claude-code'
}

function managedSettings(folder: string): Settings[] {
    const more = join(folder, 'managed-settings.d')
    let names: string[] = []
    try {
        names = readdirSync(more).filter(n => n.endsWith('.json'))
    } catch {
        // none
    }
    return [join(folder, 'managed-settings.json'), ...names.map(n => join(more, n))].map(settingsAt)
}

/** The Claude Code settings a session in `vaultRoot` loads: one for each of `sources`, and the managed ones,
 *  which every session does. */
export function loadedSettings(vaultRoot: string, sources: readonly SettingSource[] = ALL_SOURCES, managed: string = MANAGED_FOLDER): Settings[] {
    const files: Record<SettingSource, string> = {
        user: join(claudeConfigDir(), 'settings.json'),
        project: join(vaultRoot, '.claude/settings.json'),
        local: join(vaultRoot, '.claude/settings.local.json'),
    }
    return [...managedSettings(managed), ...sources.map(s => settingsAt(files[s]))]
}

/** Whether the organisation that runs this computer, or the one whose account it is signed in with, has Claude Code take no
 *  permission rules but its own. What comes with an account is kept in the config folder. */
export function hasManagedRulesOnly(managed: string = MANAGED_FOLDER): boolean {
    if (managedSettings(managed).some(s => s.allowManagedPermissionRulesOnly === true)) return true
    try {
        return /"allowManagedPermissionRulesOnly"\s*:\s*true/.test(readFileSync(join(claudeConfigDir(), 'remote-settings.json'), 'utf8'))
    } catch {
        return false
    }
}

/** Whether an organisation has any settings on this computer or for the account it is signed in with. Claude Code then takes
 *  none of the managed settings that a session is started with (measured with 2.1.358). */
export function hasManagedSettings(managed: string = MANAGED_FOLDER, preferences: string = '/Library/Managed Preferences'): boolean {
    const inFolder = (folder: string) => {
        try {
            return readdirSync(folder).some(n => n.endsWith('.json'))
        } catch (e) {
            return (e as NodeJS.ErrnoException).code !== 'ENOENT'
        }
    }
    const profile = 'com.anthropic.claudecode.plist'
    return (
        [join(managed, 'managed-settings.json'), join(claudeConfigDir(), 'remote-settings.json'), join(preferences, profile), join(preferences, userInfo().username, profile)].some(p => existsSync(p)) ||
        inFolder(join(managed, 'managed-settings.d'))
    )
}

const texts = (list: unknown): string[] => (Array.isArray(list) ? list.filter(x => typeof x === 'string') : [])
const literal = (path: string): string => path.replace(/[[\]{}()*?!\\]/g, '\\$&')
/** A path that may hold globs, as a pattern for each spelling of the folders before the first of them. */
function patternsOf(path: string): string[] {
    const at = path.search(/[[\]{}*?]/)
    const head = at < 0 ? path : path.slice(0, path.lastIndexOf('/', at))
    return [path, ...bothSpellings(path).map(literal), ...bothSpellings(head || '/').map(h => literal(h) + path.slice(head.length))]
}
const fromHome = (path: string): string => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path)

/** The folder the person's settings name for the notes Claude Code keeps, when they name one. */
export function claudeMemoryDir(): string | undefined {
    const dir = settingsAt(join(claudeConfigDir(), 'settings.json')).autoMemoryDirectory
    return typeof dir === 'string' && /^(\/|~\/)/.test(dir) ? fromHome(dir) : undefined
}

/**
 * Whether a folder is closed, or in one that is closed, by the Claude Code settings a chat in `vaultRoot`
 * loads. Only what is closed below the vault or another place the session may write counts: those are open to
 * it already, whatever a rule on a folder around them says. A path in them is read in each way it can be
 * meant, so a folder may count that is open. `sources` are the settings the session loads.
 */
export function closedByClaudeSettings(vaultRoot: string, sources: readonly SettingSource[] = ALL_SOURCES): (folder: string) => boolean {
    const config = claudeConfigDir()
    const patterns = loadedSettings(vaultRoot, sources).flatMap(s => [
        ...texts(s.permissions?.deny).flatMap(r => /^Read\((.+)\)$/.exec(r)?.[1] ?? []),
        ...texts(s.sandbox?.filesystem?.denyRead),
    ])
    const globs = patterns.flatMap(raw => {
        const p = fromHome(raw).replace(/(\/\*{1,2})+$/, '').replace(/\/$/, '')
        // the whole disk or the whole vault: around what is asked about here
        if (p.split('/').every(part => ['', '.', '*', '**'].includes(part))) return []
        if (p.startsWith('//')) return patternsOf(p.slice(1))
        const bare = p.replace(/^\.?\//, '')
        const inVault = bothSpellings(vaultRoot).map(literal).flatMap(v => [join(v, bare), ...(p.startsWith('/') ? [] : [join(v, '**', bare)])])
        return [...(p.startsWith('/') ? patternsOf(p) : []), ...inVault, join(literal(config), bare)]
    }).map(p => new Bun.Glob(p.replace(/(?<!\\)[()]/g, '\\$&'))) // a rule reads them as they stand
    const tops = new Set([vaultRoot, ...sandboxAllowWrite()].flatMap(bothSpellings))
    return folder => {
        for (let d = folder; !tops.has(d); d = dirname(d)) {
            if (globs.some(g => g.match(d))) return true
            if (d === dirname(d)) break
        }
        return false
    }
}

/** The first version seen to keep a script on Linux from renaming the folders above a closed path. */
const HOLDS_FOLDERS = [2, 1, 358]
/** The first version whose sandbox takes lists of paths beside the permission rules. */
const TAKES_PATHS = [2, 1, 45]
/** The first version whose sandbox on macOS names all paths of one kind in one rule. */
const ONE_RULE = [2, 1, 229]
const versions = new Map<string, string>()

/** What the `claude` at `bin` says its version is, or '' when it cannot be told. */
function claudeVersion(bin: string | undefined): string {
    if (!bin) return ''
    try {
        const { mtimeMs, size } = statSync(bin)
        const key = `${bin} ${mtimeMs} ${size}`
        let version = versions.get(key)
        if (version === undefined) {
            version = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
            versions.set(key, version)
        }
        return version
    } catch {
        return ''
    }
}

/** Whether the `claude` at `bin` holds those folders by itself. False when its version cannot be told. */
export const claudeHoldsFolders = (bin: string | undefined): boolean => isFrom(claudeVersion(bin))

/** Whether the `claude` at `bin` is one whose sandbox on macOS writes rules of its own for each path it is given.
 *  False when its version cannot be told, and for one that takes no paths. */
export const claudeRepeatsRules = (bin: string | undefined): boolean => repeatsRules(claudeVersion(bin))

export const repeatsRules = (version: string): boolean => isFrom(version, TAKES_PATHS) && !isFrom(version, ONE_RULE)

export function isFrom(version: string, first: number[] = HOLDS_FOLDERS): boolean {
    const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim())?.slice(1).map(Number)
    if (!v) return false
    const at = first.findIndex((n, i) => n !== v[i])
    return at < 0 || v[at]! > first[at]!
}
