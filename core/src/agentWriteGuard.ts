// core/src/agentWriteGuard.ts
// Holds a session's file tools to where its shell may write (agentWriteReach.ts), as a hook before each tool
// call: a session may run with its permission prompts off, and Claude Code's deny rules cannot say "everywhere
// but here". The hook runs for a subagent's calls too.
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { holdsHiddenOfOthers, type DenyEntry } from './visibility'
import { hiddenRefusal, learnCalledSkill, toolWriteRefusal, WORKTREE_REFUSAL, worktreeRefusal, type WriteReach } from './agentWriteReach'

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
