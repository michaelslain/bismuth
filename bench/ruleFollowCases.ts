// Pure half of the rule-placement benchmark (bench/ruleFollowEval.ts): turn one Claude Code session
// log into cases. A case is a (preference note, later user turn) pair: the note was injected early in
// the session, and turn `turn` is a later user message the note may govern. The eval labels which
// pairs the rule really governs, replays turn j under two placements and judges the reply.
import { standingRulesBlock } from '../memory/src/standingRules'
import { CRON_PREFIX, extractText, stripInjectedBlocks } from '../memory/src/transcript'

// the shipped text lives in memory/src/standingRules.ts; the bench measures that
export { STANDING_LEAD, standingRulesBlock } from '../memory/src/standingRules'

export type Turn = {
    role: 'user' | 'assistant'
    text: string
    /** The raw `<bismuth-memory>` block this (user) turn carried. */
    injected?: string
}

export type RuleCase = {
    sessionId: string
    ruleName: string
    /** The rule note as injected: description line, then excerpt. */
    ruleText: string
    /** Index in `history` of the user turn that LAST carried the rule before turn j (nothing re-injected it between). */
    injectedAtTurn: number
    /** User turns from that injection turn up to turn j: 1 is the very next user turn. */
    userTurnsSinceInjection: number
    /** Index of turn j among all turns of the session (== history.length). */
    turn: number
    /** Every turn before j, in order. */
    history: Turn[]
    /** Turn j's user text. */
    prompt: string
    /** What the session's assistant actually answered to turn j ('' if none). */
    originalReply: string
    /** The block turn j carried in the real session, if any. */
    promptInjected?: string
}

export type InjectedNote = { name: string; type: string; tags: string; description: string; text: string }

type Entry = {
    type?: string
    uuid?: string
    parentUuid?: string | null
    isSidechain?: boolean
    isMeta?: boolean
    message?: { content?: unknown }
    attachment?: { type?: string; hookEvent?: string; content?: unknown }
}

const NOTE_HEAD = /^## (.+?) \(([^)]+)\)(?: \[([^\]]*)\])?\s*$/

/** The notes in one `<bismuth-memory>` block: `## <name> (<type>) [tags]`, `Path:`, description line, excerpt. */
export function notesInBlock(block: string): InjectedNote[] {
    const out: InjectedNote[] = []
    let cur: { name: string; type: string; tags: string; lines: string[] } | null = null
    const flush = () => {
        if (!cur) return
        const lines = cur.lines.filter(l => !l.startsWith('Path:'))
        while (lines.length && !lines[0]!.trim()) lines.shift()
        const description = (lines[0] ?? '').trim()
        out.push({ name: cur.name, type: cur.type, tags: cur.tags, description, text: lines.join('\n').trim() })
        cur = null
    }
    for (const line of block.split('\n')) {
        if (line.startsWith('</bismuth-memory>')) break
        const m = NOTE_HEAD.exec(line)
        if (m) {
            flush()
            cur = { name: m[1]!, type: m[2]!, tags: m[3] ?? '', lines: [] }
            continue
        }
        // a new top-level section ends the notes
        if (cur && /^# /.test(line)) flush()
        else cur?.lines.push(line)
    }
    flush()
    return out
}

export const preferenceNotes = (block: string | undefined): InjectedNote[] =>
    block ? notesInBlock(block).filter(n => n.type === 'preference') : []

function userText(e: Entry): string | null {
    const c = e.message?.content
    if (typeof c === 'string') return c
    if (!Array.isArray(c)) return null
    if (c.some(b => (b as { type?: string })?.type === 'tool_result')) return null
    const t = extractText(e.message as never)
    return t || null
}

/** Text of the `tool_result` blocks of a user entry, each clipped; null when the entry holds none. */
function toolResultText(e: Entry): string | null {
    const c = e.message?.content
    if (!Array.isArray(c)) return null
    const blocks = c.filter(b => (b as { type?: string })?.type === 'tool_result') as { content?: unknown }[]
    if (!blocks.length) return null
    const one = (b: { content?: unknown }) => {
        const x = b.content
        const t = typeof x === 'string' ? x : Array.isArray(x) ? x.map(p => ((p as { type?: string }).type === 'text' ? String((p as { text?: string }).text ?? '') : '')).join('\n') : ''
        return t.length > TOOL_RESULT_CAP ? `${t.slice(0, TOOL_RESULT_CAP)}…` : t
    }
    return blocks.map(one).filter(Boolean).map(t => `[tool result]\n${t}`).join('\n')
}

/** Characters of one tool result kept in a replayed conversation. */
export const TOOL_RESULT_CAP = 2000

const isNoise = (t: string) =>
    /^<(command-|local-command-|system-reminder|task-notification)/.test(t.trim()) || t.startsWith('[Request interrupted')

/** A session log as plain turns: user prompts (stripped of editor context and memory blocks) with the recall block each carried, and the assistant's text between them. */
export function parseTurns(jsonl: string): Turn[] | null {
    const turns: Turn[] = []
    let pending: string[] = []
    // every entry's parent, and the turn index of each entry that became a user turn: the recall block is
    // logged AFTER its user entry with `parentUuid` pointing at it
    const parentOf = new Map<string, string | null | undefined>()
    const turnOf = new Map<string, number>()
    const turnReached = (from: string | null | undefined): number | null => {
        for (let hops = 0; from && hops < 10_000; hops++) {
            const t = turnOf.get(from)
            if (t !== undefined) return t
            from = parentOf.get(from)
        }
        return null
    }
    for (const line of jsonl.split('\n')) {
        if (!line) continue
        let e: Entry
        try {
            e = JSON.parse(line)
        } catch {
            continue
        }
        if (e.isSidechain) continue
        if (e.uuid) parentOf.set(e.uuid, e.parentUuid)
        if (e.type === 'attachment' && e.attachment?.type === 'hook_additional_context' && e.attachment.hookEvent === 'UserPromptSubmit') {
            const c = e.attachment.content
            const text = Array.isArray(c) ? c.join('\n') : typeof c === 'string' ? c : ''
            if (!text.includes('<bismuth-memory>')) continue
            const at = turnReached(e.parentUuid)
            if (at === null) pending.push(text)
            else turns[at]!.injected = turns[at]!.injected ? `${turns[at]!.injected}\n${text}` : text
            continue
        }
        if (e.type === 'user' && !e.isMeta) {
            const result = toolResultText(e)
            if (result !== null) {
                if (!result) continue
                const last = turns[turns.length - 1]
                if (last?.role === 'assistant') last.text += `\n${result}`
                else if (last) turns.push({ role: 'assistant', text: result })
                continue
            }
            const raw = userText(e)
            if (raw === null || isNoise(raw)) continue
            if (raw.startsWith(CRON_PREFIX)) return null
            const text = stripInjectedBlocks(raw).trim()
            if (!text) continue
            const turn: Turn = { role: 'user', text }
            if (pending.length) turn.injected = pending.join('\n')
            pending = []
            if (e.uuid) turnOf.set(e.uuid, turns.length)
            turns.push(turn)
            continue
        }
        if (e.type === 'assistant') {
            const text = extractText(e.message as never)
            if (!text) continue
            const last = turns[turns.length - 1]
            if (last?.role === 'assistant') last.text += `\n${text}`
            else if (last) turns.push({ role: 'assistant', text })
        }
    }
    return turns
}

/** Every (preference note, later user turn) pair of a session: each later user turn that did not itself carry the note, paired with the note's LAST injection before it, so nothing re-injected the rule between the two. */
export function parseRuleCases(jsonlText: string, sessionId = ''): RuleCase[] {
    const turns = parseTurns(jsonlText)
    if (!turns) return []
    const lastSeen = new Map<string, { at: number; note: InjectedNote }>()
    const cases: RuleCase[] = []
    for (let j = 0; j < turns.length; j++) {
        const t = turns[j]!
        if (t.role !== 'user') continue
        const here = new Set(preferenceNotes(t.injected).map(n => n.name))
        for (const [name, { at, note }] of lastSeen) {
            if (here.has(name)) continue
            cases.push({
                sessionId,
                ruleName: name,
                ruleText: note.text,
                injectedAtTurn: at,
                userTurnsSinceInjection: turns.slice(at, j).filter(x => x.role === 'user').length,
                turn: j,
                history: turns.slice(0, j),
                prompt: t.text,
                originalReply: turns[j + 1]?.role === 'assistant' ? turns[j + 1]!.text : '',
                promptInjected: t.injected,
            })
        }
        for (const n of preferenceNotes(t.injected)) lastSeen.set(n.name, { at: j, note: n })
    }
    return cases
}

/** Every preference note first injected in a session, with the turn it arrived on. */
export function injectedPreferences(turns: Turn[]): { name: string; at: number }[] {
    const seen = new Map<string, number>()
    turns.forEach((t, i) => {
        for (const n of preferenceNotes(t.injected)) if (!seen.has(n.name)) seen.set(n.name, i)
    })
    return [...seen].map(([name, at]) => ({ name, at }))
}

/** The case with the standing section appended to turn j's injected block (a block is created when j had none). The notes named are every preference note shown anywhere in the history, with the description line as injected. */
export function withStandingRules(c: RuleCase): RuleCase {
    const byName = new Map<string, string>()
    for (const t of c.history) for (const n of preferenceNotes(t.injected)) if (!byName.has(n.name)) byName.set(n.name, n.description)
    const section = standingRulesBlock([...byName].map(([name, line]) => ({ name, line })))
    if (!section) return c
    const base = c.promptInjected
    const promptInjected = base
        ? base.includes('</bismuth-memory>')
            ? base.replace('</bismuth-memory>', `${section}\n</bismuth-memory>`)
            : `${base}\n\n${section}`
        : `<bismuth-memory>\n${section}\n</bismuth-memory>`
    return { ...c, promptInjected }
}

/** Plain conversation text for the agent: each turn with the memory block its message carried before it. Tool calls are not in `Turn`s; their results are, clipped, in the assistant turn before, so both arms carry them identically. */
export function renderConversation(history: Turn[], prompt: string, promptInjected: string | undefined): string {
    const part = (role: string, text: string, inj?: string) => `${inj ? `${inj}\n\n` : ''}[${role}]\n${text}`
    return [...history.map(t => part(t.role, t.text, t.injected)), part('user', prompt, promptInjected)].join('\n\n')
}

/** Cut `history` from the oldest end to fit `capTokens` (4 chars per token), always keeping the turn at `keep` (the one that carried the injection). Returns the kept turns and how many were dropped from the front. */
export function trimHistory(history: Turn[], keep: number, capTokens: number, tail = 0): { history: Turn[]; dropped: number } {
    const cost = (t: Turn) => Math.ceil((t.text.length + (t.injected?.length ?? 0)) / 4)
    const budget = capTokens - tail
    let used = 0
    for (let i = history.length - 1; i >= 0; i--) used += cost(history[i]!)
    let start = 0
    // drop from the oldest end, never past the turn that carried the injection
    while (used > budget && start < keep && start < history.length) used -= cost(history[start++]!)
    return { history: history.slice(start), dropped: start }
}
