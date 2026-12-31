// memory/src/transcript.ts
// Pure transcript→turns logic over Claude Code's entries (raw JSONL, or the SDK's SessionMessage[]):
// both are {type, message: {role, content}} shapes. Lives HERE so it's unit-testable: memory/ has a
// test suite and imports nothing from core/relay/daemon. `bismuth history` and chat search read it.
//
// A PAIRED turn is one logical exchange: a real user prompt and everything Claude said before the
// next real prompt. All mechanical string work: it never spends a single LLM token.
import { MEMORY_BLOCK_TAG } from './recall'

export interface TranscriptEntry {
    type?: string
    /** ISO time the entry was written (Claude Code JSONL carries it; SDK messages may not). */
    timestamp?: string
    message?: {
        role?: string
        content?: string | Array<{ type?: string; text?: string }>
    }
}

export interface Turn {
    user: string
    /** Claude's prose for this exchange (text blocks only — tool payloads never included). */
    claude: string
    /** The prompt's ISO timestamp, when the entry carried one. */
    at?: string
}

/** Head-truncate any single message: keeps the substance of long reasoning while stopping one
 *  code-dump answer from dominating a turn. */
export const PER_MESSAGE_CHARS = 1500
/** The budget `trimToBudget` holds turns to when none is given. */
export const MAX_BODY_CHARS = 12000

/** Pull the plain text out of a message's content (string or block array). Only `text` blocks
 *  count — tool_use/tool_result/thinking are dropped, so file dumps, bash output, and diffs
 *  are left out. */
export function extractText(message: TranscriptEntry['message']): string {
    if (!message) return ''
    const c = message.content
    if (typeof c === 'string') return c.trim()
    if (!Array.isArray(c)) return ''
    return c
        .filter(b => b && b.type === 'text' && typeof b.text === 'string')
        .map(b => b.text!)
        .join('\n')
        .trim()
}

/** The demarcated 3rd-brain recall envelope (tag in recall.ts). Stripped from a
 *  transcript's text so injected memory never reads as something that was said. */
const MEMORY_BLOCK_RE = new RegExp(
    `<${MEMORY_BLOCK_TAG}>[\\s\\S]*?<\\/${MEMORY_BLOCK_TAG}>`,
    'g',
)

/** Strip the machine-injected context blocks the relay/app prepend to wire prompts (memories,
 *  editor context, system reminders) so only what the human actually typed survives. */
export function stripInjectedBlocks(text: string): string {
    return text
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
        .replace(/<editor-context>[\s\S]*?<\/editor-context>/g, '')
        .replace(MEMORY_BLOCK_RE, '')
        .trim()
}

/**
 * Fold an ordered entry stream into logical TURNS: a `user` entry with real top-level text
 * starts a new turn; every subsequent assistant text block appends to that turn's Claude side
 * until the next real user turn. Tool-result carriers are `user` envelopes with NO top-level
 * text (their content is tool_result blocks extractText drops), so an exchange with N tool
 * round-trips still collapses into ONE turn instead of N fragments — and they never create a
 * false turn boundary. Adjacent byte-identical assistant chunks are deduped (stream replays).
 */
export function extractTurns(entries: TranscriptEntry[]): Turn[] {
    const turns: Turn[] = []
    let cur: Turn | null = null
    let lastClaudeChunk = ''
    for (const entry of entries) {
        const role = entry.message?.role
        if (role !== 'user' && role !== 'assistant') continue
        // Raw relay JSONL mirrors role in entry.type; SDK SessionMessages do too. Anything else
        // (progress/system envelopes) is skipped.
        if (entry.type !== role) continue
        const text = stripInjectedBlocks(extractText(entry.message))
        if (!text) continue
        if (role === 'user') {
            cur = { user: clampMessage(text), claude: '' }
            if (entry.timestamp) cur.at = entry.timestamp
            lastClaudeChunk = ''
            turns.push(cur)
        } else {
            if (!cur) {
                // Assistant text before any user turn (resumed transcript tail) — give it a turn.
                cur = { user: '', claude: '' }
                turns.push(cur)
            }
            if (text === lastClaudeChunk) continue // adjacent duplicate
            lastClaudeChunk = text
            const clamped = clampMessage(text)
            cur.claude = cur.claude ? `${cur.claude}\n\n${clamped}` : clamped
        }
    }
    return turns
}

function clampMessage(text: string): string {
    return text.length > PER_MESSAGE_CHARS
        ? text.slice(0, PER_MESSAGE_CHARS) + ' […]'
        : text
}

/**
 * Enforce the whole-body budget WITHOUT splitting a turn: keep whole turns from the front and
 * back, dropping whole turns from the middle with a single omission marker. (A naive
 * head+tail character slice can bisect a paired turn, corrupting attribution.)
 */
export function trimToBudget(turns: Turn[], budget = MAX_BODY_CHARS): Turn[] {
    const size = (t: Turn) => t.user.length + t.claude.length + 32 // headers/labels overhead
    let total = turns.reduce((n, t) => n + size(t), 0)
    if (total <= budget) return turns
    // Drop from the middle outward: keep the opening context and the closing resolution.
    const keepFront: Turn[] = []
    const keepBack: Turn[] = []
    let front = 0
    let back = turns.length - 1
    let used = 0
    // Alternate front/back, front first (openings set context; endings carry conclusions).
    let takeFront = true
    while (front <= back) {
        // front <= back guarantees both indices are in range.
        const t = (takeFront ? turns[front] : turns[back])!
        if (used + size(t) > budget) break
        used += size(t)
        if (takeFront) {
            keepFront.push(t)
            front++
        } else {
            keepBack.unshift(t)
            back--
        }
        takeFront = !takeFront
    }
    const omitted = turns.length - keepFront.length - keepBack.length
    if (omitted <= 0) return turns
    return [
        ...keepFront,
        {
            user: '',
            claude: `_(${omitted} turn${omitted === 1 ? '' : 's'} omitted)_`,
        },
        ...keepBack,
    ]
}

/** Prefix marking a cron-fired session's prompt — those sessions are noise for memory. */
export const CRON_PREFIX = '[Cron: '
