// app/src/chat/chatSubagents.ts — pure helpers for the subagent crystals over the composer.
import type { ChatFrame } from '../../../core/src/chat/frames'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'

/** Fold one `subagent` frame into the crystals' list, which holds exactly the subagents running now:
 *  a running frame appends a new id (dispatch order) or replaces a known one in place, and a done
 *  or failed frame removes its id, so each crystal leaves the moment its own agent ends. A late end
 *  frame for an id the list does not hold changes nothing. */
export function applySubagentFrame(
    list: ChatSubagent[],
    frame: ChatSubagent,
): ChatSubagent[] {
    const at = list.findIndex(a => a.id === frame.id)
    if (frame.status !== 'running')
        return at < 0 ? list : list.filter(a => a.id !== frame.id)
    if (at < 0) return [...list, frame]
    return list.map((a, i) => (i === at ? frame : a))
}

/** The crystals a `history` frame implies on reconnect: its subagent frames folded in order, so only
 *  the agents still running come back. */
export function subagentsFromHistory(frames: ChatFrame[]): ChatSubagent[] {
    let list: ChatSubagent[] = []
    for (const f of frames) if (f.type === 'subagent') list = applySubagentFrame(list, f)
    return list
}
