// app/src/chat/agentPeekText.ts — pure text for the agent crystals' hover bubbles (ChatAgentPeek).
// No framework imports, so every line is unit-testable.
import type { ChatSubagentStatus } from '../../../core/src/chatSubagentTypes'

/** The widest a bubble's text runs, in characters. */
export const BUBBLE_COLS = 34
/** The most lines a description wraps to before it is cut with `...`. */
export const BUBBLE_ROWS = 2

/** Word-wrap `text` to `cols`, at most `rows` lines; a cut ends its last line with `...`. A word
 *  longer than a line is broken mid-word. */
export function wrapText(text: string, cols = BUBBLE_COLS, rows = BUBBLE_ROWS): string[] {
    const words = text.trim().split(/\s+/).filter(Boolean)
    const lines: string[] = []
    let line = ''
    let cut = false
    for (let i = 0; i < words.length; i++) {
        let word = words[i]!
        while (word.length > cols) {
            if (line) {
                lines.push(line)
                line = ''
            }
            lines.push(word.slice(0, cols))
            word = word.slice(cols)
        }
        const next = line ? `${line} ${word}` : word
        if (next.length <= cols) line = next
        else {
            lines.push(line)
            line = word
        }
        if (lines.length >= rows) {
            cut = true
            break
        }
    }
    if (line && lines.length < rows) lines.push(line)
    else if (line) cut = true
    const out = lines.slice(0, rows)
    if (cut || lines.length > rows) {
        const last = out[out.length - 1] ?? ''
        // Room for the `...`: drop whole words from the end first, so a cut never splits a word.
        let kept = last
        while (kept.length + 3 > cols && kept.includes(' '))
            kept = kept.slice(0, kept.lastIndexOf(' '))
        out[out.length - 1] =
            kept.length + 3 <= cols ? `${kept}...` : `${kept.slice(0, cols - 3)}...`
    }
    return out
}

/** The status word a bubble prints. */
export const STATUS_WORD: Record<ChatSubagentStatus, string> = {
    running: 'running',
    done: 'done',
    failed: 'failed',
}

/** The bubble's prompt lines: a `> type :: status` header, then the task, each line behind `> `. */
export function promptLines(
    agentType: string,
    description: string,
    status: ChatSubagentStatus,
): { head: string; body: string[] } {
    return {
        head: `> ${agentType} :: ${STATUS_WORD[status]}`,
        body: wrapText(description || '...').map(l => `> ${l}`),
    }
}
