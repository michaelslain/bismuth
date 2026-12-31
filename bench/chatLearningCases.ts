// The numbers behind bench/chatLearning.ts. Pure.
import { messagesOf } from '../daemon/src/daemon/newChats'
import { stripInjectedBlocks, extractText } from '../memory/src/transcript'

const HOUR = 3_600_000

/** The hours of a span that held chat text, each by the time it ended. */
export function chatHours(chats: string[][], from: number, to: number): { end: number; chars: number }[] {
    const by = new Map<number, number>()
    for (const m of chats.flatMap(messagesOf)) {
        if (m.at < from || m.at >= to) continue
        const end = (Math.floor(m.at / HOUR) + 1) * HOUR
        by.set(end, (by.get(end) ?? 0) + m.text.length)
    }
    return [...by].map(([end, chars]) => ({ end, chars })).sort((a, b) => a.end - b.end)
}

/** A log as it stood at `at`, as if the chat was held in `cwd`, and the time of its last line. */
export function cutLog(lines: string[], at: number, cwd: string): { lines: string[]; last: number } {
    const kept: string[] = []
    let last = 0
    for (const line of lines) {
        const o = JSON.parse(line) as { timestamp?: string; cwd?: string }
        const t = Date.parse(o.timestamp ?? '')
        if (t > at) break
        if (!Number.isNaN(t)) last = Math.max(last, t)
        kept.push(o.cwd === undefined ? line : JSON.stringify({ ...o, cwd }))
    }
    return last ? { lines: kept, last } : { lines: [], last: 0 }
}

type Usage = { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number; cache_creation?: { ephemeral_1h_input_tokens?: number } }
type Used = { calls: number; fresh: number; cached: number; out: number; list: number }
/** What a session on Sonnet used, and its list price in dollars: only to set runs side by side. */
export function costOf(lines: string[]): Used {
    const seen = new Set<string>()
    const u: Used = { calls: 0, fresh: 0, cached: 0, out: 0, list: 0 }
    for (const line of lines) {
        if (!line.includes('"output_tokens"')) continue
        const m = (JSON.parse(line) as { message?: { id?: string; usage?: Usage } }).message
        if (!m?.usage || !m.id || seen.has(m.id)) continue
        seen.add(m.id)
        const { input_tokens = 0, cache_creation_input_tokens = 0, cache_read_input_tokens = 0, output_tokens = 0 } = m.usage
        // what is cached for an hour costs more to store than what is cached for five minutes
        const hourly = m.usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
        u.calls++
        u.fresh += input_tokens + cache_creation_input_tokens
        u.cached += cache_read_input_tokens
        u.out += output_tokens
        u.list += (input_tokens * 2 + (cache_creation_input_tokens - hourly) * 2.5 + hourly * 4 + cache_read_input_tokens * 0.2 + output_tokens * 10) / 1e6
    }
    return u
}

export const parseHeld = (text: string): Map<number, string> => new Map([...text.matchAll(/^\s*(\d+)[.:)]?\s+(yes|part|no)\b/gim)].map(m => [Number(m[1]), m[2]!.toLowerCase()]))

const POINTER = /bismuth history show ([0-9a-f-]{8,36})/g

/** How often a prompt came with a past chat to open, and how many of those were opened later in the same chat. */
export function pointerUse(lines: string[]): { prompts: number; given: number; pointers: number; opened: number } {
    const u = { prompts: 0, given: 0, pointers: 0, opened: 0 }
    const open = new Set<string>()
    for (const line of lines) {
        const o = JSON.parse(line) as { type?: string; isMeta?: boolean; attachment?: unknown; message?: Parameters<typeof extractText>[0] & { content?: unknown } }
        if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
            const calls = JSON.stringify((o.message.content as { type?: string }[]).filter(b => b.type === 'tool_use'))
            for (const id of open) {
                if (!calls.includes(id)) continue
                u.opened++
                open.delete(id)
            }
            continue
        }
        if (o.type === 'user' && !o.isMeta && stripInjectedBlocks(extractText(o.message))) u.prompts++
        // what is injected stands in the prompt itself, or beside it as an attachment
        const injected = o.type === 'attachment' ? JSON.stringify(o.attachment) : o.type === 'user' ? extractText(o.message) : ''
        const ids = [...injected.matchAll(POINTER)].map(m => m[1]!)
        if (!ids.length) continue
        u.given++
        u.pointers += ids.length
        for (const id of ids) open.add(id)
    }
    return u
}
