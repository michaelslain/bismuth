// core/src/agentWriteReach.ts
// Where the file tools of an agent session may write in a vault that hides something. A session's sandbox
// holds its shell alone: Claude Code runs Write, Edit and NotebookEdit itself, outside the sandbox, so
// without this check they reach what the shell cannot, such as `~/Library/LaunchAgents`, whose programs run
// with no limits and could read the hidden notes.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { claudeProjectDirs } from '../../memory/src/chatVisibility'
import { claudeConfigDir, claudeMemoryDir } from './claudeSettings'
import {
    AGENT_PROTECTED_PATHS, bothSpellings, gitHistoryPaths, normalizeForCompare, runFolders, sandboxAllowWrite, vaultWriteProtectedPaths,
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

/** Where a session's file tools may write: in one of `open` and in none of `closed`. */
export type WriteReach = { vaultRoot: string; open: string[]; closed: string[] }

/**
 * The reach of a session in `vaultRoot`, which is that of its shell: the vault, the temp folders and
 * {@link sandboxAllowWrite}, without the vault's git history, the records of its runs and what is `readOnly`,
 * for a daemon session its {@link vaultWriteProtectedPaths}. `more` is open as well. Work it out before the
 * session starts: a folder an agent puts a link in place of would else open what the link leads to.
 */
export function writeReach(
    vaultRoot: string,
    entries: DenyEntry[] = [],
    { readOnly = vaultWriteProtectedPaths(vaultRoot), more = [] }: { readOnly?: string[]; more?: string[] } = {},
): WriteReach {
    return {
        vaultRoot,
        open: [vaultRoot, tmpdir(), '/tmp', ...sandboxAllowWrite(), ...more].flatMap(bothSpellings),
        closed: [...readOnly, ...gitHistoryPaths(vaultRoot, entries), ...runFolders(vaultRoot)].map(looseKey),
    }
}

/** Project files of Claude Code that start programs outside the sandbox, or may. Its own sandbox keeps a shell
 *  from writing them. */
const CLAUDE_PROJECT_CODE = ['.mcp.json', ...['settings.json', 'settings.local.json', 'hooks', 'skills', 'commands', 'agents', 'workflows'].map(p => `.claude/${p}`)]

/**
 * {@link writeReach} for a chat. Its shell may write the vault's mods and the project config of other AI tools,
 * so its file tools may too, and neither may write {@link CLAUDE_PROJECT_CODE}. Claude Code has a chat write its plans and its own notes on the project with the
 * Write tool, in its config folder: those folders are open, and nothing else there is, since a skill or a
 * setting in it runs programs outside every sandbox.
 */
export function chatWriteReach(vaultRoot: string, entries: DenyEntry[] = []): WriteReach {
    // the notes are kept by the folder of the repository, when the vault is in one
    const repos = gitHistoryPaths(vaultRoot).filter(p => basename(p) === '.git').map(dirname)
    const projects = claudeProjectDirs([vaultRoot, ...repos].flatMap(bothSpellings))
    return writeReach(vaultRoot, entries, {
        readOnly: [...AGENT_PROTECTED_PATHS, ...CLAUDE_PROJECT_CODE].flatMap(p => bothSpellings(join(vaultRoot, p))),
        more: [join(claudeConfigDir(), 'plans'), ...projects.map(p => join(p, 'memory')), ...[claudeMemoryDir() ?? []].flat()],
    })
}

/** One key for every spelling the disk may take for one name: it folds case further than
 *  {@link normalizeForCompare}, so that `ſ` is `s`. */
const looseKey = (path: string): string => normalizeForCompare(normalizeForCompare(path).toUpperCase())

/**
 * Why a file tool may not write `path`, in words for the model, or undefined when it may. `cwd` is the folder
 * a relative path starts from. What counts is where the write lands, so a link in the vault opens nothing
 * outside it.
 */
export function writeRefusal(path: string, cwd: string, { open, closed }: WriteReach): string | undefined {
    const home = path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path
    const place = climbsFromLink(home.startsWith(sep) ? home : `${cwd}${sep}${home}`) ? null : writePlace(resolve(cwd, home))
    if (place === null || !open.some(folder => isWithin(place, folder)))
        return (
            'This vault hides notes from AI, so files can be written only in the vault, in temp folders and in ~/Downloads. ' +
            'A link in the vault does not open the place it leads to. Do not try another way: say what you wanted to write and where.'
        )
    const at = looseKey(place)
    if (closed.some(p => isWithin(at, p)))
        return (
            'This vault hides notes from AI, so an agent cannot change its settings, its background processes, ' +
            'its git history, the records of its runs or another file that sets what runs in it. ' +
            'Do not try another way: say what you wanted to change.'
        )
    return undefined
}

export const WORKTREE_REFUSAL =
    'This vault hides notes from AI, and a git worktree would hold a copy of them. Start the agent without `isolation`.'

/** Why a session may not make this tool call when it starts an agent in a git worktree, a copy of every note. */
export const worktreeRefusal = (input: unknown): string | undefined =>
    (input as Record<string, unknown> | null | undefined)?.isolation === 'worktree'
        ? WORKTREE_REFUSAL
        : undefined

/** Why a session may not make this tool call, or undefined when it may. Only a call that writes a file, or
 *  one that {@link worktreeRefusal} names, is ever refused. */
export function toolWriteRefusal(tool: string, input: unknown, cwd: string, reach: WriteReach): string | undefined {
    const worktree = worktreeRefusal(input)
    if (worktree !== undefined) return worktree
    const key = FILE_KEY[tool]
    if (key === undefined) return undefined
    const path = (input as Record<string, unknown> | null | undefined)?.[key]
    // Claude Code refuses a call that names no file.
    return typeof path === 'string' && path !== '' ? writeRefusal(path, cwd || reach.vaultRoot, reach) : undefined
}
