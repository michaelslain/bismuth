// core/src/chatSoftStop.ts
// What Stop does for a Claude chat. PURE: no Bun or node imports.
// `interrupt()` stops every running subagent, so a Stop with subagents running instead backgrounds
// each in-flight subagent call (`backgroundTasks(id)`) and pushes STOP_NOTICE at `now` priority: the
// main turn ends within about a second and the subagents run on, then report back by themselves.

export type StopPlan = { kind: 'interrupt' } | { kind: 'soft'; background: string[] }

/** The plan for a Stop: soft, naming the running subagent rows' ids (the spawning tool_use ids),
 *  when any row is running; else a plain interrupt. */
export function planStop(running: { id: string }[]): StopPlan {
    if (!running.length) return { kind: 'interrupt' }
    return { kind: 'soft', background: running.map(r => r.id) }
}

/** The user message a soft Stop pushes. Never shown as a user bubble (translate.ts filters it). */
export const STOP_NOTICE =
    'STOP NOTICE: the user pressed Stop. End this reply now: make no more tool calls and do not relaunch or stop the running subagents; they keep running and will report back on their own. Reply with at most one short sentence.'
