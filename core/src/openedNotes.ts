// Which memory notes an agent already has in front of it because it opened them itself, read from its
// transcript: recall does not send those again.
import type { MemoryNote, TranscriptEntry } from '@bismuth/memory'

type Block = { type?: string; id?: string; tool_use_id?: string; input?: Record<string, unknown>; content?: unknown }

/** Text without what a tool adds around it: `Read`'s line numbers, and how lines and spaces fall. */
const plain = (text: string): string => text.replace(/^ *\d+[\t→]/gm, '').replace(/\s+/g, ' ').trim()

const textOf = (content: unknown): string =>
    typeof content === 'string' ? content : Array.isArray(content) ? content.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n') : ''

/** Names of the `notes` of `dir` whose whole current text is in what the agent read, printed or wrote since the
 *  last compaction (which drops it from context). The text itself is the test, so a partial or failed
 *  read, a piped command, or a note changed after it was read is not opened. */
export function openedNotes(entries: TranscriptEntry[], dir: string, notes: MemoryNote[]): Set<string> {
    const boundary = entries.findLastIndex(e => (e as { subtype?: string }).subtype === 'compact_boundary')
    const seen: string[] = []
    const calls = new Set<string>()
    for (const e of entries.slice(boundary + 1)) {
        const content = e.message?.content
        // a subagent's reads are in the subagent's context, not in this one
        if (!Array.isArray(content) || (e as { isSidechain?: boolean }).isSidechain) continue
        for (const block of content as Block[]) {
            if (block?.type === 'tool_use' && block.input) {
                const named = Object.values(block.input).some(
                    v => typeof v === 'string' && (v.includes(dir) || v.replace(/\\/g, '/').includes('.daemon/memory')),
                )
                if (!named) continue
                if (block.id) calls.add(block.id)
                if (typeof block.input.content === 'string') seen.push(plain(block.input.content))
            } else if (block?.type === 'tool_result' && block.tool_use_id && calls.has(block.tool_use_id)) seen.push(plain(textOf(block.content)))
        }
    }
    if (!seen.length) return new Set()
    return new Set(
        notes
            .filter(n => {
                const body = plain(n.content)
                return !!body && seen.some(s => s.includes(body))
            })
            .map(n => n.name),
    )
}
