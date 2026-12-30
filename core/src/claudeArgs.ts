// core/src/claudeArgs.ts
// The rules of a Claude session where they are too long for its command line. The SDK gives each of its settings options
// to `claude` as one argument, and Linux takes 128 KB in one, which the rules for about a thousand notes hidden one by one
// fill. Such a session gets the same rules in one settings file.
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome } from './bismuthHome'
import { hasManagedRulesOnly } from './claudeSettings'

/** Where those files are. They name hidden notes, so no agent reads or writes there (`machineDenyPaths`). */
export const agentSettingsDir = (): string => bismuthHome('agent-settings')

/** {@link agentSettingsDir}, made if it is not there: a sandbox shuts only what is. */
export function readyAgentSettingsDir(): string {
    try {
        mkdirSync(agentSettingsDir(), { recursive: true, mode: 0o700 })
    } catch {
        // then no file is in it either
    }
    return agentSettingsDir()
}

/** Whether there is a file with the rules of a session. A folder that cannot be read may hold one. */
export function hasAgentSettings(): boolean {
    try {
        return readdirSync(agentSettingsDir()).length > 0
    } catch (e) {
        return (e as NodeJS.ErrnoException).code !== 'ENOENT'
    }
}

/** The most bytes that an option goes on the command line with. */
const MOST_BYTES = 120_000

/** Claude Code reads the file again while the session runs, so one goes only long after a session last started with it. */
const KEPT_MS = 30 * 24 * 3600 * 1000

/** The files of the sessions of this process. */
const given = new Set<string>()

type SettingsObject = { permissions?: { deny?: string[] }; [key: string]: unknown }
type Options = { settings?: unknown; managedSettings?: unknown; sandbox?: unknown }

/** `options` of the SDK's `query`, with the rules in a file where one argument would not hold them. A rule in such a file
 *  closes what it closes among the managed settings: `deny` wins wherever it is written. The one exception is a computer
 *  whose managed settings take no rules but their own, where the options stay as they are, too long to start with. */
export function withinArgLimit<T extends Options>(options: T, platform: NodeJS.Platform = process.platform, isManagedOnly: () => boolean = hasManagedRulesOnly): T {
    if (platform !== 'linux') return options
    const { settings, managedSettings, sandbox, ...rest } = options
    const ownSettings = (settings ?? {}) as SettingsObject
    const managed = (managedSettings ?? {}) as SettingsObject
    const size = (o: unknown) => Buffer.byteLength(JSON.stringify(o))
    if (typeof settings === 'string' || Math.max(size(managed), size({ ...ownSettings, sandbox })) <= MOST_BYTES || isManagedOnly()) return options
    const { permissions, ...others } = managed
    const deny = [...(ownSettings.permissions?.deny ?? []), ...(permissions?.deny ?? [])]
    const all = { ...ownSettings, ...others, permissions: { ...ownSettings.permissions, ...permissions, deny }, ...(sandbox !== undefined && { sandbox }) }
    return { ...rest, settings: settingsFile(JSON.stringify(all)) } as T
}

/** The path of a file with `text`, named by what it holds, so that a session that runs keeps its own. */
function settingsFile(text: string): string {
    const dir = agentSettingsDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, `${createHash('sha256').update(text).digest('hex').slice(0, 32)}.json`)
    if (textOf(file) !== text) writeFileAtomicSync(file, text, { mode: 0o600 })
    if ((statSync(file).mode & 0o777) !== 0o600) chmodSync(file, 0o600)
    const now = new Date()
    utimesSync(file, now, now)
    given.add(file)
    for (const old of readdirSync(dir).map(name => join(dir, name))) {
        const at = lstatSync(old, { throwIfNoEntry: false })
        if (at?.isFile() && !given.has(old) && Date.now() - at.mtimeMs > KEPT_MS) rmSync(old, { force: true })
    }
    return file
}

/** The text of `file`, or undefined where there is none to use. A link is none. */
function textOf(file: string): string | undefined {
    return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, 'utf8') : undefined
}
