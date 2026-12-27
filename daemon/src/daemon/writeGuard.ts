// Holds a session's file tools to where its shell may write (core/src/agentWriteReach.ts), as a hook before
// each tool call: a session runs with its permission prompts off, and Claude Code's deny rules cannot say
// "everywhere but here". The hook runs for a subagent's calls too.

import { toolWriteRefusal, type WriteReach } from '../../../core/src/agentWriteReach.ts'
import type { HooksForQuery } from './runHooks.ts'

type PreToolUse = NonNullable<HooksForQuery['PreToolUse']>[number]['hooks'][number]

const denied = (reason: string) => ({
    hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason },
})

/** `hooks` with every call checked first. A refused call does not reach the hooks after the check: it changes
 *  nothing, so a run's recorder has nothing to open. A check that breaks refuses.
 *
 *  The check comes before the write, so a script that swaps a folder for a link in between can still win. */
export function guardWrites(reach: WriteReach, hooks: HooksForQuery = {}): HooksForQuery {
    const guard = (then: PreToolUse[]): PreToolUse => async (input, id, options) => {
        const call = input as unknown as { tool_name: string; tool_input: unknown; cwd?: string }
        let refusal: string | undefined
        try {
            refusal = toolWriteRefusal(call.tool_name, call.tool_input, call.cwd ?? '', reach)
        } catch (e) {
            refusal = `The check of where this file lands failed: ${e instanceof Error ? e.message : String(e)}`
        }
        if (refusal !== undefined) return denied(refusal)
        let out = {}
        for (const hook of then) out = { ...out, ...(await hook(input, id, options)) }
        return out
    }
    const before = hooks.PreToolUse ?? []
    return { ...hooks, PreToolUse: [{ ...before[0], hooks: [guard(before.flatMap(m => m.hooks))] }] }
}
