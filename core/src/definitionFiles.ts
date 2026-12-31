// core/src/definitionFiles.ts
// The files of a vault's crons and background processes: which one a name means, what a new one is called and reads, and
// the change of a process that an agent asks the person for (processChange.ts). Apart from daemon.ts, which knows the
// whole settings, so the daemon can read a page's question without them.
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { AppError } from './error'
import { parseFrontmatter } from './frontmatter'
import { checkProcessChange, worksForAgent, type LetThrough, type ProcessAction, type ProcessChange } from './outsideWrite'
import { processChange } from './processChange'
import { frontmatterVisibility, leadsTo, normalizeForCompare } from './visibility'

/**
 * Resolve which `<dir>/<*.md>` file backs a cron/process referred to by `name`
 * (a graph node's label). Returns the file BASENAME (no extension) — the canonical
 * id the daemon keys on — or null when no file matches. Only ever returns a real
 * entry from `dir`, so callers can safely `join(dir, base + ".md")` (no traversal).
 */
export function resolveDaemonFile(dir: string, name: string): string | null {
    let entries: string[]
    try {
        entries = readdirSync(dir).filter(
            f => f.endsWith('.md') && !f.startsWith('.'),
        )
    } catch {
        return null
    }
    // Common case: the label IS the filename.
    if (entries.includes(`${name}.md`)) return name
    // Otherwise match a file whose frontmatter `name` overrides its basename.
    for (const f of entries) {
        try {
            const data = parseFrontmatter(
                readPlainSync(join(dir, f)),
            ).data
            if (typeof data.name === 'string' && data.name === name)
                return f.slice(0, -3)
        } catch {
            // unreadable file — skip
        }
    }
    return null
}

/** What the settings of each kind hold, one of them at the least. */
const SAYS = { crons: /^(schedule|watch)\s*:/m, processes: /^command\s*:/m }

/** Throws where `text`, of the file `base` in the folder whose real place is `real`, is a note that hides itself and no
 *  definition: a `.daemon` that is a link can lead to the person's notes, where a folder of the same name holds theirs. */
export function assertNoHiddenNote(vault: string, subdir: 'crons' | 'processes', real: string, base: string, text: string): void {
    if (normalizeForCompare(real) === normalizeForCompare(join(leadsTo(vault), '.daemon', subdir))) return
    if ((frontmatterVisibility(text) ?? 'all') === 'all') return
    // by its lines, as the daemon reads it, which takes what is no valid YAML too. A setting inside another is none of them
    if (SAYS[subdir].test(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '')) return
    const what = subdir === 'crons' ? 'Cron' : 'Process'
    // an agent is not told of the note
    if (worksForAgent()) throw new AppError('ENOENT', `${what} "${base}" not found`, 404)
    throw new AppError('EINVAL', `"${base}" is a note that hides itself, and no ${what.toLowerCase()}. It is in the folder that .daemon leads to, and stays as it is`, 409)
}

/** Lowercase, `[a-z0-9-]`-only slug: any other character becomes a dash, runs of dashes
 *  collapse to one, and leading/trailing dashes are trimmed. `''` for a name with no
 *  letters or digits at all (e.g. "!!!"). Capped at 100 chars — a filesystem-friendly ceiling
 *  well under any real path-length limit — with trailing dashes trimmed AGAIN after the cut,
 *  since slicing mid-run can leave one behind. */
function slugify(name: string): string {
    const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '')
    return slug.slice(0, 100).replace(/-+$/, '')
}

/** The file name a cron or process called `name` gets. */
export function slugOf(subdir: 'crons' | 'processes', name: string): string {
    const slug = slugify(name)
    if (slug) return slug
    throw new AppError('EINVAL', `${subdir === 'crons' ? 'Cron' : 'Process'} name "${name}" has no letters or digits to slug from`, 400)
}

export const existsAlready = (subdir: 'crons' | 'processes', slug: string) => new AppError('EEXIST', `${subdir === 'crons' ? 'Cron' : 'Process'} "${slug}" already exists`, 409)

/** A cron/process definition's placeholder body: tells the user what to write, without
 *  presuming any real content. Shared by createCron/createProcess. */
function placeholderBody(kind: 'cron' | 'process', name: string): string {
    return kind === 'cron'
        ? `<!-- Write what you want "${name}" to do here — this note's body is the prompt sent to\n` +
              `     the daemon's Claude session when the cron fires. Adjust \`schedule\` above (a\n` +
              `     5-field cron expression) and flip \`enabled: true\` when ready. -->\n`
        : `<!-- Describe what "${name}" does here. Set \`command\` above to the shell command this\n` +
              `     background service should run, then flip \`enabled: true\` to start it. -->\n`
}

/** What a new definition reads. */
export const definitionText = (subdir: 'crons' | 'processes', name: string, frontmatter: string[]) =>
    `---\n${frontmatter.join('\n')}\n---\n\n${placeholderBody(subdir === 'crons' ? 'cron' : 'process', name.trim())}`

export const processTemplate = (name: string) => [`name: ${JSON.stringify(name.trim())}`, `command: echo`, `args: ["replace me"]`, `enabled: false`]

/** Has an agent ask before it changes the process `name`, whose file `base` reads `text`. Returns what let it through. */
export const askFirst = (home: string, action: ProcessAction, name: string, base: string, text: string): LetThrough | undefined =>
    worksForAgent() ? checkProcessChange(processChange(dirname(home), { action, name, base, text })) : undefined

/** The change of a process as {@link askFirst} asks for it, worked out from what is there now. Throws where the command
 *  would fail too. */
export function processChangeAt(vault: string, action: ProcessAction, name: string): ProcessChange {
    if (action === 'create') return processChange(vault, { action, name, base: slugOf('processes', name), text: definitionText('processes', name, processTemplate(name)) })
    const dir = join(vault, '.daemon/processes')
    const base = resolveDaemonFile(dir, name)
    if (!base) throw new AppError('ENOENT', `Process "${name}" not found`, 404)
    return processChange(vault, { action, name, base, text: readPlainSync(join(dir, `${base}.md`)) })
}
