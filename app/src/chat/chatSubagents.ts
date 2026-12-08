// app/src/chat/chatSubagents.ts — pure helpers for the subagent faces over the composer.
import type { ChatFrame } from '../../../core/src/chat/frames'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'

/** Fold one `subagent` frame into the list: a new id appends, a known id is replaced in place, so
 *  rows keep dispatch order while their status flips. */
export function upsertSubagent(
    list: ChatSubagent[],
    frame: ChatSubagent,
): ChatSubagent[] {
    const at = list.findIndex(a => a.id === frame.id)
    if (at < 0) return [...list, frame]
    return list.map((a, i) => (i === at ? frame : a))
}

/** The faces show live work only: once no row is running, the whole list clears. */
export function settleSubagents(list: ChatSubagent[]): ChatSubagent[] {
    return list.some(a => a.status === 'running') ? list : []
}

/** What survives a new send, a staged dispatch or Stop: the rows still running. Rows that already
 *  ended may drop; a running one belongs to work the backend keeps doing. */
export function keepRunning(list: ChatSubagent[]): ChatSubagent[] {
    return list.filter(a => a.status === 'running')
}

/** The strip a `history` frame implies: its subagent frames folded in order, settled. */
export function subagentsFromHistory(frames: ChatFrame[]): ChatSubagent[] {
    let list: ChatSubagent[] = []
    for (const f of frames) if (f.type === 'subagent') list = upsertSubagent(list, f)
    return settleSubagents(list)
}
