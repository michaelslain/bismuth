// core/src/findAi.ts
// Ask ai about one note: one headless turn on the chat provider's backend over the note's text.
// A search (`bismuth find`) gets back the passages it most likely means; a question (`ask`, the find
// bar's Enter on `no results ↵ ask`, `bismuth find --ask`) gets back an answer drawn from the note AND
// the passages that answer is about, in the same turn, so the find bar marks them as the answer shows.
// Each passage is located in the REAL text (locateQuote: exact, then case, then whitespace-normalized),
// so a passage the model invented is dropped and every range returned is a span of the note. The turn
// runs in an empty temp dir and asks for no tools. On the local model a text larger than its window is read
// in parts, one turn each; a question is then answered from the lines the parts pointed at.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { aiEngine, textBudget, turnOn, type AiDeps, type TextBudget } from './aiTurn'
import { AppError } from './error'
import { runHeadlessTurn, TURN_TIMED_OUT } from './chatProviders/headlessTurn'
import { locateQuote } from './searchPrompt'
import type { TurnHold } from './agentBackends/confinement'

/** Most passages one search returns. */
export const MAX_AI_MATCHES = 5
/** Longest note text sent; a longer note is refused rather than cut, so no passage is missed silently. */
export const MAX_FIND_TEXT = 400_000
const FIND_TIMEOUT_MS = 90_000
/** All the turns of one search on the local model: just under the 255 s the server holds an idle request. */
const LOCAL_FIND_TIMEOUT_MS = 240_000
const NONE = 'NONE'

/** What a refusal calls the file it was asked about: a markdown file is a note, anything else
 *  (a code or text file a preview shows) is a file. */
export type FindAiNoun = 'note' | 'file'
export function findAiNoun(path: string): FindAiNoun {
    return /\.md$/i.test(path) ? 'note' : 'file'
}

export type FindAiMatch = { from: number; to: number; text: string }
/** `answer` only for a question (`ask`): the reply drawn from the note, plain text. */
export type FindAiResult = { matches: FindAiMatch[]; backend: string; answer?: string }

const COPY_RULE =
    'Copy each passage EXACTLY as it appears in the document, character for character, a phrase or a sentence long, never more than one line of the document.'

export function buildFindPrompt(query: string, text: string): string {
    return [
        'A person pressed find in the document below and typed a search that matches no text in it literally.',
        'Find the passages they are most likely looking for: the same meaning, a paraphrase, a misspelling, a synonym, or the part that answers their question.',
        `Reply with at most ${MAX_AI_MATCHES} passages, best first, one per line.`,
        COPY_RULE,
        'No numbering, no quotes around it, no commentary.',
        `If nothing in the document fits, reply with the single word ${NONE}.`,
        '',
        `Search: ${query}`,
        '',
        '<document>',
        text,
        '</document>',
    ].join('\n')
}

/** The prompt for a question: answer from the document alone, and name the passages the answer rests on. */
export function buildAskPrompt(question: string, text: string): string {
    return [
        'A person reading the document below asked a question about it.',
        'Answer from the document alone, in one to three short sentences of plain text (no markdown), using its own words where you can.',
        "If the document does not say, answer that it doesn't say.",
        `Then give at most ${MAX_AI_MATCHES} passages of the document the answer rests on, best first.`,
        COPY_RULE,
        'Reply with ONLY a JSON object, no code fence: {"answer": "<the answer>", "passages": ["<passage>", ...]}',
        '',
        `Question: ${question}`,
        '',
        '<document>',
        text,
        '</document>',
    ].join('\n')
}

/** The answer and passages of a reply to buildAskPrompt. A reply that is not the JSON asked for is
 *  taken whole as the answer, with no passages. */
export function parseAskReply(reply: string): { answer: string; passages: string[] } {
    const start = reply.indexOf('{')
    const end = reply.lastIndexOf('}')
    if (start >= 0 && end > start) {
        try {
            const v = JSON.parse(reply.slice(start, end + 1)) as { answer?: unknown; passages?: unknown }
            if (typeof v.answer === 'string') {
                const passages = Array.isArray(v.passages)
                    ? v.passages.filter((p): p is string => typeof p === 'string' && !!p.trim()).map(p => p.trim())
                    : []
                return { answer: v.answer.trim(), passages }
            }
        } catch {
            // not JSON: fall through
        }
    }
    return { answer: reply.trim(), passages: [] }
}

/** The passages in a reply: one per non-empty line, list markers and wrapping quotes stripped. */
export function parseFindReply(reply: string): string[] {
    const out: string[] = []
    for (const raw of reply.split('\n')) {
        let line = raw.trim()
        if (!line || line === NONE || line.startsWith('```')) continue
        line = line.replace(/^(?:[-*•]|\d+[.)])\s+/, '')
        const q = line.match(/^["'“‘`](.*)["'”’`]$/)
        if (q) line = q[1]
        line = line.trim()
        if (line) out.push(line)
    }
    return out
}

/** Each passage's range in `text`, in reply order, without misses and duplicates. */
export function locatePassages(text: string, passages: string[]): FindAiMatch[] {
    const out: FindAiMatch[] = []
    for (const p of passages) {
        const at = locateQuote(text, p)
        if (!at || at.end <= at.start) continue
        if (out.some(m => m.from < at.end && at.start < m.to)) continue
        out.push({ from: at.start, to: at.end, text: text.slice(at.start, at.end) })
        if (out.length >= MAX_AI_MATCHES) break
    }
    return out
}

/** `text` in parts no larger than the budget, cut between lines where a line fits. Pure. */
export function splitForTurns(text: string, budget: TextBudget): { from: number; text: string }[] {
    const parts: { from: number; text: string }[] = []
    let from = 0
    while (from < text.length) {
        // no part is empty, whatever the budget
        let part = budget.cut(text.slice(from), budget.max) || text.slice(from, from + 1)
        const line = part.lastIndexOf('\n') + 1
        if (from + part.length < text.length && line > 0) part = part.slice(0, line)
        parts.push({ from, text: part })
        from += part.length
    }
    return parts
}

/** The whole lines `matches` (best first) sit on, in text order. When they are more than the budget holds,
 *  each match takes an equal share of it, with the text around it on its line, best first until it is
 *  full. Pure. */
export function excerptOf(text: string, matches: FindAiMatch[], budget: TextBudget): string {
    const sorted = [...matches].sort((a, b) => a.from - b.from)
    const lineOf = (m: FindAiMatch) => {
        const end = text.indexOf('\n', m.to)
        return { from: text.lastIndexOf('\n', m.from - 1) + 1, to: end < 0 ? text.length : end }
    }
    const lines = [...new Set(sorted.map(m => { const l = lineOf(m); return text.slice(l.from, l.to) }))].join('\n')
    if (budget.size(lines) <= budget.max) return lines
    const share = Math.floor(budget.max / matches.length) - 1
    const kept: { from: number; to: number }[] = []
    let used = 0
    for (const m of matches) {
        const line = lineOf(m)
        const around = (n: number) => ({ from: Math.max(line.from, m.from - n), to: Math.min(line.to, m.to + n) })
        let n = Math.max(0, share)
        while (n > 0 && budget.size(text.slice(around(n).from, around(n).to)) > share) n = Math.floor(n * 0.9)
        const piece = around(n)
        const size = budget.size(text.slice(piece.from, piece.to)) + 1
        if (used + size > budget.max) continue
        used += size
        kept.push(piece)
    }
    const pieces: { from: number; to: number }[] = []
    for (const piece of kept.sort((a, b) => a.from - b.from)) {
        const last = pieces.at(-1)
        if (last && piece.from <= last.to) last.to = Math.max(last.to, piece.to)
        else pieces.push(piece)
    }
    return pieces.map(p => text.slice(p.from, p.to)).join('\n') || budget.cut(matches[0]?.text ?? '', budget.max)
}

/** The hits of several lists, the first of each before the second of any. Pure. */
export function byRank<T>(lists: T[][]): T[] {
    const out: T[] = []
    for (let i = 0; lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]!)
    return out
}

export async function findAi(
    req: {
        /** The vault the text comes from. */
        vault: string
        query: string
        text: string
        ask?: boolean
        chatProvider?: unknown
        noun?: FindAiNoun
        /** Set when an agent asks: the turn is kept from what the vault hides from it (headlessTurn.ts). */
        hold?: TurnHold
    },
    deps: AiDeps = {},
): Promise<FindAiResult> {
    const query = req.query.trim()
    const noun = req.noun ?? 'note'
    if (!query) throw new AppError('BAD_REQUEST', 'empty search', 400)
    if (req.text.length > MAX_FIND_TEXT) {
        throw new AppError('TOO_LARGE', `this ${noun} is too long to ask ai about`, 413)
    }
    // Loading a local model counts: the server drops a request that is idle too long.
    const start = Date.now()
    const engine = await aiEngine(req, deps)
    const id = engine.backend
    if (!req.text.trim()) {
        return req.ask ? { matches: [], backend: id, answer: `This ${noun} is empty.` } : { matches: [], backend: id }
    }
    const run = deps.runTurn ?? runHeadlessTurn
    const build = req.ask ? buildAskPrompt : buildFindPrompt
    const budget = textBudget(engine, MAX_FIND_TEXT, build(query, ''))
    const dir = await mkdtemp(join(tmpdir(), 'bismuth-find-'))
    const until = engine.local ? start + LOCAL_FIND_TIMEOUT_MS : Date.now() + FIND_TIMEOUT_MS
    const turn = (text: string) =>
        run({
            ...turnOn(engine, req.vault),
            cwd: dir,
            text,
            timeoutMs: Math.max(1, until - Date.now()),
            ...(req.hold ? { hold: req.hold } : {}),
        })
    /** The passages of every part of a text no one turn holds, each part's best first. */
    const searchParts = async (): Promise<FindAiMatch[]> => {
        const found: FindAiMatch[][] = []
        for (const part of splitForTurns(req.text, textBudget(engine, MAX_FIND_TEXT, buildFindPrompt(query, '')))) {
            const hits = locatePassages(part.text, parseFindReply(await turn(buildFindPrompt(query, part.text))))
            found.push(hits.map(m => ({ from: m.from + part.from, to: m.to + part.from, text: m.text })))
        }
        return byRank(found)
    }
    /** The best of more hits than one search returns: one more turn over the hits alone picks them. */
    const pickBest = async (hits: FindAiMatch[]): Promise<FindAiMatch[]> => {
        if (hits.length <= MAX_AI_MATCHES) return hits
        const list = budget.cut(hits.map(m => m.text).join('\n'), budget.max)
        // Every part is read by now: without a pick the hits stand as they are.
        const reply = await turn(buildFindPrompt(query, list)).catch(() => '')
        const starts: number[] = []
        let at = 0
        for (const m of hits) {
            starts.push(at)
            at += m.text.length + 1
        }
        const picked = new Set<FindAiMatch>()
        for (const p of locatePassages(list, parseFindReply(reply))) {
            const i = hits.findIndex((m, k) => p.from < starts[k]! + m.text.length && starts[k]! < p.to)
            if (i >= 0) picked.add(hits[i]!)
        }
        return picked.size ? [...picked] : hits
    }
    try {
        const whole = budget.size(req.text) <= budget.max
        if (!req.ask) {
            const matches = whole ? locatePassages(req.text, parseFindReply(await turn(build(query, req.text)))) : await pickBest(await searchParts())
            return { matches: matches.slice(0, MAX_AI_MATCHES), backend: id }
        }
        const from = whole ? req.text : excerptOf(req.text, await searchParts(), budget)
        if (!from) return { matches: [], backend: id, answer: `This ${noun} doesn't say.` }
        const { answer, passages } = parseAskReply(await turn(build(query, from)))
        return { matches: locatePassages(req.text, passages), backend: id, answer }
    } catch (e) {
        if (engine.local && (e as { code?: unknown }).code === TURN_TIMED_OUT)
            throw new AppError(
                'AI_FAILED',
                `your local model did not get through this ${noun} in time. Load it with a larger context length, or pick a faster one.`,
                504,
            )
        throw e
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
}
