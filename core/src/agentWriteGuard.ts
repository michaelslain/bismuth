// core/src/agentWriteGuard.ts
// Holds a session's file tools to where its shell may write (agentWriteReach.ts), as a hook before each tool
// call: a session may run with its permission prompts off, and Claude Code's deny rules cannot say "everywhere
// but here". The hook runs for a subagent's calls too.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { readChatVisibilityFrom, readVaultSettingsDocSync, SETTINGS_SHAPES } from '@bismuth/memory'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { bismuthHome } from './bismuthHome'
import { folderRulesOf } from './folderVisibility'
import { bothSpellings, holdsHiddenOfOthers, leadsTo, normalizeForCompare, vaultsThatHide, type DenyEntry } from './visibility'
import { hiddenRefusal, learnCalledSkill, toolWriteRefusal, WORKTREE_REFUSAL, worktreeRefusal, placesByName, type WriteReach } from './agentWriteReach'

export type SessionHooks = NonNullable<Options['hooks']>
type PreToolUse = NonNullable<SessionHooks['PreToolUse']>[number]['hooks'][number]

const answer = (permissionDecision: 'deny' | 'ask', reason: string) => ({
    hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision, permissionDecisionReason: reason },
})

/** Why `reach` does not allow a call. A check that breaks is a reason too. */
export function refusalFor(tool: string, input: unknown, cwd: string, reach: WriteReach): string | undefined {
    try {
        return toolWriteRefusal(tool, input, cwd, reach)
    } catch (e) {
        return `The check of where this file lands failed: ${e instanceof Error ? e.message : String(e)}`
    }
}

/** Whether a refused call stays refused where a person is there to answer. */
function isFinal(tool: string, input: unknown, cwd: string, reach: WriteReach): boolean {
    try {
        return worktreeRefusal(tool, input, reach) !== undefined || hiddenRefusal(tool, input, cwd, reach) !== undefined
    } catch {
        return true
    }
}

/** `hooks` with every call checked first. A refused call does not reach the hooks after the check: it changes
 *  nothing, so a run's recorder has nothing to open.
 *
 *  Where a person is there to answer, `asksPerson` says in which permission modes a write goes to them
 *  instead, whatever they or their settings allowed for good. An agent in a git worktree and a write to a hidden
 *  place are refused in every mode.
 *
 *  The check comes before the write, so a script that swaps a folder for a link in between can still win. */
export function guardWrites(
    reach: WriteReach,
    hooks: SessionHooks = {},
    asksPerson: (permissionMode: string | undefined) => boolean = () => false,
): SessionHooks {
    const guard = (then: PreToolUse[]): PreToolUse => async (input, id, options) => {
        const call = input as unknown as { tool_name: string; tool_input: unknown; cwd?: string; permission_mode?: string }
        await learnCalledSkill(call.tool_name, call.tool_input, reach)
        const refusal = refusalFor(call.tool_name, call.tool_input, call.cwd ?? '', reach)
        if (refusal !== undefined) return answer(asksPerson(call.permission_mode) && !isFinal(call.tool_name, call.tool_input, call.cwd ?? '', reach) ? 'ask' : 'deny', refusal)
        let out = {}
        for (const hook of then) out = { ...out, ...(await hook(input, id, options)) }
        return out
    }
    const before = hooks.PreToolUse ?? []
    // A workflow can ask for a worktree too, which no tool call shows. A hook for this event makes the worktree in
    // place of Claude Code, and one that fails makes none, unless the person has a hook of their own.
    const noWorktree = async () => {
        throw new Error(WORKTREE_REFUSAL)
    }
    return { ...hooks, WorktreeCreate: [{ hooks: [noWorktree] }], PreToolUse: [{ ...before[0], hooks: [guard(before.flatMap(m => m.hooks))] }] }
}

/** The folders a search may look in: the one it names, or else the working folder, and where a pattern for file names
 *  leads from there. One that leads up again behind a wildcard may lead anywhere. */
function searchedFolders(tool: string | undefined, { path, pattern }: { path?: unknown; pattern?: unknown }, cwd: string): string[] {
    const from = (at: string, folder: string) => at === '~' || at.startsWith('~/') ? join(homedir(), at.slice(1)) : isAbsolute(at) ? at : join(folder, at)
    const named = typeof path === 'string' ? Array.from(new Set([path, path.trim()])).map(p => from(p, cwd)) : [from('', cwd)]
    if (tool !== 'Glob' || typeof pattern !== 'string') return named
    const plain = pattern.trim().split(/[*?[{\\]/, 1)[0]!
    const rest = pattern.trim().slice(plain.length)
    if (/\.\.|[{,][/~]/.test(rest)) return ['/']
    return [...named, ...named.map(folder => from(rest ? plain.slice(0, plain.lastIndexOf('/') + 1) : plain, folder))]
}

/** `hooks` with a search of a folder that is, or holds, what another vault hides refused first: a search returns lines of
 *  every file below its folder, and a rule for one file does not stop that. `entries` are of `withOtherVaults`. A vault
 *  that hides something itself has no search tools at all. */
export function guardSearches(entries: DenyEntry[], hooks: SessionHooks = {}): SessionHooks {
    const guard: PreToolUse = async input => {
        const { tool_name, tool_input, cwd = '' } = input as unknown as { tool_name?: string; tool_input?: { path?: unknown; pattern?: unknown }; cwd?: string }
        if (!searchedFolders(tool_name, tool_input ?? {}, cwd).some(folder => holdsHiddenOfOthers(entries, folder))) return {}
        return answer('deny', 'This folder holds files that another vault on this computer hides from AI sessions. Search a folder without them.')
    }
    return { ...hooks, PreToolUse: [{ matcher: 'Grep|Glob', hooks: [guard] }, ...(hooks.PreToolUse ?? [])] }
}

/** What is at `path`, links followed, or undefined where nothing is. */
function statAt(path: string) {
    try {
        return statSync(path, { bigint: true })
    } catch (e) {
        if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined
        throw e
    }
}
/** The number on the disk of the file at `path`, or undefined where none is. With `isTwice` only for one with a second name. */
function fileId(path: string, isTwice = false): string | undefined {
    const at = statAt(path)
    return at?.isFile() && (!isTwice || at.nlink > 1n) ? `${at.dev}:${at.ino}` : undefined
}
/** Whether the file at `path` has the number `id`. One that cannot be looked at has none. */
const isSame = (path: string, id: string): boolean => {
    try {
        return fileId(path) === id
    } catch {
        return false
    }
}
const textAt = (path: string): string | undefined => (statAt(path)?.isFile() ? readFileSync(path, 'utf8') : undefined)

/** The text that a call of a file tool leaves in a file that has `text`, as Claude Code writes it. Undefined when that cannot
 *  be told: it also finds an old text that differs in its quotes. */
function textAfter(tool: string, input: Record<string, unknown>, text: string): string | undefined {
    if (tool === 'Write') return typeof input.content === 'string' ? input.content : undefined
    const lines = (t: string) => t.replaceAll('\r\n', '\n')
    const edits = tool === 'Edit' ? [input] : tool === 'MultiEdit' && Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : undefined
    return edits?.reduce<string | undefined>((at, { old_string, new_string, replace_all }) => {
        if (at === undefined || typeof old_string !== 'string' || typeof new_string !== 'string') return undefined
        if (old_string === '') return at.trim() === '' ? new_string : undefined
        const old = lines(old_string)
        if (!at.includes(old)) return undefined
        // a line that is taken out goes with its end
        const from = new_string === '' && !old.endsWith('\n') && at.includes(`${old}\n`) ? `${old}\n` : old
        return replace_all === true ? at.split(from).join(lines(new_string)) : at.replace(from, () => lines(new_string))
    }, lines(text))
}

/** What the settings `doc` hide. Throws where they do not say. */
function rulesIn(doc: unknown): string {
    const folders = folderRulesOf(doc)
    const chats = readChatVisibilityFrom(doc)
    if (!folders.ok || !chats.ok) throw new Error('the settings do not say what is hidden')
    const sorted = (map: Record<string, unknown>) => Object.entries(map).filter(([, level]) => level !== chats.rules.default).sort(([a], [b]) => (a < b ? -1 : 1))
    return JSON.stringify([Object.entries(folders.map).sort(([a], [b]) => (a < b ? -1 : 1)), chats.rules.default, sorted(chats.rules.sessions)])
}

/** The settings of the vault at `root` once `text` is in its file `shape`: the first that holds any, as they are read. */
function docWith(root: string, shape: string, text: string): unknown {
    for (const rel of SETTINGS_SHAPES) {
        const path = join(root, rel)
        const had = rel === shape ? text : textAt(path)
        const doc: unknown = had === undefined ? null : parseYaml(had)
        if (doc !== null && doc !== undefined) return doc
    }
    return null
}

/**
 * `hooks` with a write refused, in every permission mode, that would change what another vault hides from agents: one of its
 * settings file that leaves other rules there than before. All else in such a file may be changed. The scripts that
 * start a session's shell (closedShell.ts) are not written at all. `entries` are of `withOtherVaults`. A check that breaks
 * refuses.
 */
export function guardOthersSettings(entries: DenyEntry[], hooks: SessionHooks = {}): SessionHooks {
    const files = vaultsThatHide(entries).flatMap(root => SETTINGS_SHAPES.map(shape => ({ root, shape, path: join(root, shape) })))
    if (files.length === 0) return hooks
    const scripts = bothSpellings(bismuthHome('shell')).map(p => normalizeForCompare(p))
    const isRefused = (tool: string, input: Record<string, unknown>, place: string) => {
        const at = normalizeForCompare(place)
        if (scripts.some(s => at === s || at.startsWith(`${s}/`))) return true
        const id = fileId(place, true)
        const theirs = files.filter(f => normalizeForCompare(leadsTo(f.path)) === at || (id !== undefined && isSame(f.path, id)))
        if (theirs.length === 0) return false
        const after = textAfter(tool, input, textAt(place) ?? '')
        return after === undefined || theirs.some(f => rulesIn(readVaultSettingsDocSync(f.root, { strict: true })) !== rulesIn(docWith(f.root, f.shape, after)))
    }
    const guard: PreToolUse = async input => {
        const { tool_name = '', tool_input, cwd = '' } = input as unknown as { tool_name?: string; tool_input?: unknown; cwd?: string }
        let refused = true
        try {
            refused = placesByName(tool_name, tool_input, cwd).some(place => place === null || isRefused(tool_name, (tool_input ?? {}) as Record<string, unknown>, place))
        } catch {
            // where the write lands, or what it leaves there, cannot be told
        }
        return refused ? answer('deny', 'This would change what another vault on this computer hides from AI sessions, so an agent cannot do it. The rest of its settings can be changed: read the file and give the old text exactly as it is there. Do not try another way to change what is hidden: say what you wanted.') : {}
    }
    return { ...hooks, PreToolUse: [...(hooks.PreToolUse ?? []), { matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [guard] }] }
}
