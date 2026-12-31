// core/src/claudeWorktrees.ts
// What in a person's own Claude Code files makes a git worktree for an agent, which no tool call shows: the
// `isolation` of an agent's file, and a `WorktreeCreate` hook. A hook of the person's own copies every note, so
// where there is one, a session that hides something starts no agent in a worktree (agentWriteReach.ts).
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { claudeConfigDir, loadedSettings, type SettingSource } from './claudeSettings'
import { parseFrontmatterData } from './frontmatter'

function textAt(file: string): string {
    try {
        return readFileSync(file, 'utf8')
    } catch {
        return ''
    }
}

function jsonAt(file: string): Record<string, unknown> {
    try {
        const read: unknown = JSON.parse(textAt(file))
        return read !== null && typeof read === 'object' ? (read as Record<string, unknown>) : {}
    } catch {
        return {}
    }
}

/** The files in `folder` at any depth. A folder that is a link is looked into too, each real folder once. */
function filesIn(folder: string, ending: string, seen = new Set<string>()): string[] {
    try {
        const real = realpathSync(folder)
        if (seen.has(real)) return []
        seen.add(real)
        return readdirSync(folder, { withFileTypes: true }).flatMap(e => {
            const path = join(folder, e.name)
            const inside = e.isDirectory() || e.isSymbolicLink() ? filesIn(path, ending, seen) : []
            return e.name.endsWith(ending) && !e.isDirectory() ? [path, ...inside] : inside
        })
    } catch {
        return []
    }
}

/** Where each plugin the person has turned on is installed. */
export function pluginFolders(vaultRoot: string, sources?: readonly SettingSource[]): string[] {
    const on = loadedSettings(vaultRoot, sources).map(s => s.enabledPlugins ?? {})
    const installed = jsonAt(join(claudeConfigDir(), 'plugins/installed_plugins.json')).plugins
    return Object.entries(installed !== null && typeof installed === 'object' ? installed : {})
        .filter(([id]) => on.some(list => list[id] === true))
        .flatMap(([, places]) => (Array.isArray(places) ? places : [places]))
        .flatMap(place => (typeof place?.installPath === 'string' ? [place.installPath as string] : []))
}

/**
 * What an agent's file says under `key`, in each way it can be read. Claude Code also takes a file whose head is
 * no valid YAML, such as one with a colon in its description, so the line itself counts beside what parses.
 */
function headValues(text: string, key: string): string[] {
    const head = /^\uFEFF?---\s*\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
    const line = new RegExp(`^${key}\\s*:\\s*(.*)$`, 'm').exec(head)?.[1]?.replace(/\s#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2')
    const parsed = parseFrontmatterData(head)?.[key]
    return [line, parsed].flatMap(v => (v === undefined || v === null ? [] : [String(v).trim()]))
}

/** Whether the agent called `type` asks, in a file of its own, for a git worktree to work in. */
export function agentAsksWorktree(type: string, vaultRoot: string): boolean {
    // a plugin's manifest may keep its agents in any folder of it
    const folders = [join(claudeConfigDir(), 'agents'), ...pluginFolders(vaultRoot)]
    for (let d = vaultRoot; ; d = dirname(d)) {
        folders.push(join(d, '.claude/agents'))
        if (d === dirname(d)) break
    }
    // a plugin's agent is called `<plugin>:<name>`
    const name = type.split(':').at(-1)!.trim().toLowerCase()
    return folders.filter(f => existsSync(f)).flatMap(f => filesIn(f, '.md')).some(file => {
        const text = textAt(file)
        return headValues(text, 'isolation').includes('worktree') && [...headValues(text, 'name'), basename(file, '.md')].some(n => n.toLowerCase() === name)
    })
}

/** Whether a hook of the person's own makes the worktree an agent asks for: in the settings the session loads,
 *  or in a plugin that is on. */
export function makesOwnWorktrees(vaultRoot: string, sources?: readonly SettingSource[]): boolean {
    const inSettings = loadedSettings(vaultRoot, sources).some(s => {
        const list = s.hooks?.WorktreeCreate
        return Array.isArray(list) && list.length > 0
    })
    return inSettings || pluginFolders(vaultRoot, sources).some(p => filesIn(p, '.json').some(f => textAt(f).includes('"WorktreeCreate"')))
}
