// core/src/agentWriteReach.ts
// Where the file tools of an agent session may write in a vault that hides something. A session's sandbox
// holds its shell alone: Claude Code runs Write, Edit and NotebookEdit itself, outside the sandbox, so
// without this check they reach what the shell cannot, such as `~/Library/LaunchAgents`, whose programs run
// with no limits and could read the hidden notes.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { claudeProjectDirs } from '../../memory/src/chatVisibility'
import { claudeConfigDir, claudeMemoryDir, type SettingSource } from './claudeSettings'
import { agentAsksWorktree, makesOwnWorktrees } from './claudeWorktrees'
import { calledSkill } from './sessionSkills'
import {
    AGENT_PROTECTED_PATHS, bothSpellings, closedPlaces, gitHistoryPaths, normalizeForCompare, runFolders, sandboxAllowWrite, vaultWriteProtectedPaths,
    type DenyEntry,
} from './visibility'

/** The input key that names the file, by tool. */
const FILE_KEY: Record<string, string> = {
    Write: 'file_path',
    Edit: 'file_path',
    MultiEdit: 'file_path',
    NotebookEdit: 'notebook_path',
}

/** As many links as a path may go through before it is taken for a loop. */
const MAX_LINKS = 40

const isLink = (path: string): boolean => {
    try {
        return lstatSync(path).isSymbolicLink()
    } catch {
        return false
    }
}

/** Where a write to `path` lands, links followed. The file and the folders above it need not exist, and a
 *  link whose target is missing leads to that target, which is where a write would create it. */
function writePlace(path: string, links = 0): string | null {
    if (links > MAX_LINKS) return null
    try {
        return realpathSync(path)
    } catch {
        const above = dirname(path)
        if (above === path) return path
        const real = writePlace(above, links)
        if (real === null || !isLink(path)) return real === null ? null : join(real, basename(path))
        const target = readlinkSync(path)
        const next = target.startsWith(sep) ? target : `${real}${sep}${target}`
        return climbsFromLink(next) ? null : writePlace(resolve(next), links + 1)
    }
}

/** Whether a `..` in `path` follows a link: the disk and a text reading of the path then differ. */
function climbsFromLink(path: string): boolean {
    const segs = path.split(sep)
    return segs.some((s, i) => s === '..' && isLink(resolve(sep, ...segs.slice(0, i))))
}

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)

/** Where a session's file tools may write: in one of `open` and in none of `closed`. `sources` are the Claude
 *  Code settings the session loads. `skills` are the ones it may run on Linux, for a session that finds more
 *  while it runs, and `learnSkills` adds those that Claude Code has from outside the vault. */
export type WriteReach = {
    vaultRoot: string
    open: string[]
    closed: string[]
    sources?: readonly SettingSource[]
    skills?: Set<string>
    learnSkills?: () => Promise<void>
    /** Places no file tool may write, whatever the person allows. See {@link holdHidden}. */
    hidden?: string[]
}

/**
 * The reach of a session in `vaultRoot`, which is that of its shell: the vault, the temp folders and
 * {@link sandboxAllowWrite}, without the vault's git history, the records of its runs and what is `readOnly`,
 * for a daemon session its {@link vaultWriteProtectedPaths}. `more` is open as well. Work it out before the
 * session starts: a folder an agent puts a link in place of would else open what the link leads to.
 */
export function writeReach(
    vaultRoot: string,
    entries: DenyEntry[] = [],
    { readOnly = vaultWriteProtectedPaths(vaultRoot), more = [], sources }: { readOnly?: string[]; more?: string[]; sources?: readonly SettingSource[] } = {},
): WriteReach {
    return {
        vaultRoot,
        sources,
        open: [vaultRoot, tmpdir(), '/tmp', ...sandboxAllowWrite(), ...more].flatMap(bothSpellings),
        closed: [...readOnly, ...gitHistoryPaths(vaultRoot, entries), ...runFolders(vaultRoot)].map(p => normalizeForCompare(p)),
    }
}

/** Project files of Claude Code that start programs outside the sandbox, or may. Its own sandbox keeps a shell
 *  from writing them. */
const CLAUDE_PROJECT_CODE = ['.mcp.json', ...['settings.json', 'settings.local.json', 'hooks', 'skills', 'commands', 'agents', 'workflows'].map(p => `.claude/${p}`)]

/**
 * {@link writeReach} for a chat. Its shell may write the vault's mods and the project config of other AI tools,
 * so its file tools may too, and neither may write {@link CLAUDE_PROJECT_CODE}. Claude Code has a chat write its plans and its own notes on the project with the
 * Write tool, in its config folder: those folders are open, and nothing else there is, since a skill or a
 * setting in it runs programs outside every sandbox. It may run no skill until its caller has put the ones it
 * starts with in `skills`.
 */
export function chatWriteReach(vaultRoot: string, entries: DenyEntry[] = [], sources?: readonly SettingSource[]): WriteReach {
    // the notes are kept by the folder of the repository, when the vault is in one
    const repos = gitHistoryPaths(vaultRoot).filter(p => basename(p) === '.git').map(dirname)
    const projects = claudeProjectDirs([vaultRoot, ...repos].flatMap(bothSpellings))
    const reach = writeReach(vaultRoot, entries, {
        sources,
        readOnly: [...AGENT_PROTECTED_PATHS, ...CLAUDE_PROJECT_CODE].flatMap(p => bothSpellings(join(vaultRoot, p))),
        more: [join(claudeConfigDir(), 'plans'), ...projects.map(p => join(p, 'memory')), ...[claudeMemoryDir() ?? []].flat()],
    })
    return { ...reach, skills: new Set() }
}

/** `reach` with every place that `entries` hide shut to the file tools, for a session whose permission rules do not
 *  name them for writing (`readOnlyShell` in claudeRules.ts). The settings, the processes and the git history, which
 *  are closed without being hidden, stay the person's to allow. */
export function holdHidden(reach: WriteReach, entries: DenyEntry[]): WriteReach {
    const { vaultRoot } = reach
    const unhidden = new Set([...AGENT_PROTECTED_PATHS.flatMap(p => bothSpellings(join(vaultRoot, p))), ...gitHistoryPaths(vaultRoot, entries)].map(p => normalizeForCompare(p)))
    return { ...reach, hidden: closedPlaces(entries, vaultRoot).map(p => normalizeForCompare(p)).filter(p => !unhidden.has(p)) }
}

/** Why a file tool may not write where a hidden note is or would be, in any permission mode, or undefined. */
export function hiddenRefusal(tool: string, input: unknown, cwd: string, { hidden, vaultRoot }: WriteReach): string | undefined {
    const path = ((input ?? {}) as Record<string, unknown>)[FILE_KEY[tool] ?? '']
    if (hidden === undefined || typeof path !== 'string') return undefined
    const places = spellings(path).map(p => landing(p, cwd || vaultRoot))
    if (places.every(at => at !== null && !hidden.some(p => isWithin(normalizeForCompare(at), p)))) return undefined
    return 'This file is off-limits to AI sessions by the visibility settings of this vault. Do not try to reach it another way.'
}

/** {@link CLAUDE_PROJECT_CODE} in any folder, as {@link normalizeForCompare} writes it. Claude Code runs what a skill in a
 *  subfolder names, and the rest once it is started there. */
const NESTED_CODE = new RegExp(`/(${CLAUDE_PROJECT_CODE.map(p => normalizeForCompare(p).replaceAll('.', '\\.')).join('|')})(/|$)`)

/** `path` as a tool is given it, and without the spaces around it, which Claude Code may leave out. */
const spellings = (path: string): string[] => Array.from(new Set([path, path.trim()]))

/** Every place that a call of a file tool may write, by the names in its path and by the links on it where a `..` follows
 *  one, null for one that cannot be told. None for any other call. */
export function placesByName(tool: string, input: unknown, cwd: string): (string | null)[] {
    const path = ((input ?? {}) as Record<string, unknown>)[FILE_KEY[tool] ?? '']
    if (typeof path !== 'string') return []
    return spellings(path).flatMap(p => {
        const whole = fromHome(p).startsWith(sep) ? fromHome(p) : `${cwd}${sep}${fromHome(p)}`
        const places = [writePlace(resolve(whole))]
        // the system goes up from where the link leads
        if (climbsFromLink(whole)) places.push(writePlace(join(realpathSync.native(dirname(whole)), basename(whole))))
        return places
    })
}

const fromHome = (path: string): string => (path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path)

/** Where a tool that is given `path` writes, or null when that cannot be told. */
function landing(path: string, cwd: string): string | null {
    const home = fromHome(path)
    return climbsFromLink(home.startsWith(sep) ? home : `${cwd}${sep}${home}`) ? null : writePlace(resolve(cwd, home))
}

/**
 * Why a file tool may not write `path`, in words for the model, or undefined when it may. `cwd` is the folder
 * a relative path starts from. What counts is where the write lands, so a link in the vault opens nothing
 * outside it.
 */
export function writeRefusal(path: string, cwd: string, reach: WriteReach): string | undefined {
    return spellings(path).map(p => refusalAt(landing(p, cwd), reach)).find(r => r !== undefined)
}

function refusalAt(place: string | null, { open, closed }: WriteReach): string | undefined {
    const folder = place === null ? undefined : open.find(f => isWithin(place, f))
    if (place === null || folder === undefined)
        return (
            'This vault hides notes from AI, so files can be written only in the vault, in temp folders and in ~/Downloads. ' +
            'A link in the vault does not open the place it leads to. Do not try another way: say what you wanted to write and where.'
        )
    const at = normalizeForCompare(place)
    if (closed.some(p => isWithin(at, p)) || NESTED_CODE.test(normalizeForCompare(place.slice(folder.length).replace(/^\/*/, '/'))))
        return (
            'This vault hides notes from AI, so an agent cannot change its settings, its background processes, ' +
            'its git history, the records of its runs or another file that sets what runs in it. ' +
            'Do not try another way: say what you wanted to change.'
        )
    return undefined
}

export const WORKTREE_REFUSAL =
    'This vault hides notes from AI, and a git worktree would hold a copy of them. Start the agent without `isolation`.'

const AGENT_WORKTREE_REFUSAL =
    'This vault hides notes from AI, and this agent asks for a git worktree of its own, which would hold a copy of them. Use another agent.'

const WORKFLOW_REFUSAL =
    'This vault hides notes from AI, and a WorktreeCreate hook in the Claude Code settings makes a copy of the vault ' +
    'for any agent of a workflow that asks for one. Do the work without a workflow, and say that the hook is why.'

/**
 * Why a session may not make this tool call when it starts an agent in a git worktree, a copy of every note.
 * A session refuses to make a worktree (`WorktreeCreate` in agentWriteGuard.ts), but where the person has a
 * hook of their own for it, that one makes it all the same: so the call is refused, by what the agent's own
 * file asks for, and for a workflow, whose agents are not known before it runs, whenever there is such a hook.
 */
export function worktreeRefusal(tool: string, input: unknown, reach: WriteReach): string | undefined {
    const call = (input ?? {}) as Record<string, unknown>
    if (call.isolation === 'worktree') return WORKTREE_REFUSAL
    if (typeof call.subagent_type === 'string' && agentAsksWorktree(call.subagent_type, reach.vaultRoot)) return AGENT_WORKTREE_REFUSAL
    if (tool === 'Workflow' && makesOwnWorktrees(reach.vaultRoot, reach.sources)) return WORKFLOW_REFUSAL
    return undefined
}

const LATER_SKILL_REFUSAL =
    'This vault hides notes from AI, and a skill can run programs that could read them, so a chat runs only the skills it started with. ' +
    'Do not try another way: say which skill you wanted. One kept in a subfolder has to be in the `.claude/skills` folder at the top of the vault, and a new one works in a new chat.'

const knowsSkill = (input: unknown, { skills }: WriteReach): boolean =>
    skills === undefined || skills.has(calledSkill(String(((input ?? {}) as Record<string, unknown>).skill)))

/** As long as {@link learnCalledSkill} waits, well before Claude Code gives up on the check and goes on without it. */
const LEARN_MS = 20_000

/** Before {@link toolWriteRefusal}: asks Claude Code about a skill that `reach` does not know yet. */
export async function learnCalledSkill(tool: string, input: unknown, reach: WriteReach, wait: number = LEARN_MS): Promise<void> {
    if (tool !== 'Skill' || reach.learnSkills === undefined || knowsSkill(input, reach)) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>(done => (timer = setTimeout(done, wait)))
    await Promise.race([reach.learnSkills().catch(() => {}), late])
    clearTimeout(timer)
}

/** Why a session may not make this tool call, or undefined when it may. Only a call that writes a file, one
 *  that {@link worktreeRefusal} names, or one that runs a skill the session did not start with is ever refused.
 *  That last one is for Linux, whose sandbox cannot keep a script from making a skill in a subfolder. */
export function toolWriteRefusal(tool: string, input: unknown, cwd: string, reach: WriteReach, platform: NodeJS.Platform = process.platform): string | undefined {
    const worktree = worktreeRefusal(tool, input, reach)
    if (worktree !== undefined) return worktree
    const hidden = hiddenRefusal(tool, input, cwd, reach)
    if (hidden !== undefined) return hidden
    const call = (input ?? {}) as Record<string, unknown>
    if (tool === 'Skill' && platform === 'linux' && reach.skills)
        return knowsSkill(input, reach) ? undefined : LATER_SKILL_REFUSAL
    const key = FILE_KEY[tool]
    if (key === undefined) return undefined
    const path = call[key]
    // Claude Code refuses a call that names no file.
    return typeof path === 'string' && path !== '' ? writeRefusal(path, cwd || reach.vaultRoot, reach) : undefined
}
