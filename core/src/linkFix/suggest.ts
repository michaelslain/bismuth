// core/src/linkFix/suggest.ts
// Ask the vault's ai for a fix to each link problem the free rules could not settle. One turn carries
// up to TURN_PROBLEMS problems; each comes with the note's path, the line holding the link (or the
// note's opening text when it is lonely) and NUMBERED candidate notes. The reply names a number, so it
// cannot point at a note it was not given; any reply that does not fit its problem is dropped and
// counted failed. Only paths in `visible` are ever read, listed or sent: the caller passes the notes
// visible to ai on both channels. Modelled on noteSummaries.ts.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKENDS } from '../agentBackends/catalog'
import { resolveAiBackend } from '../aiTranscribe'
import { AppError } from '../error'
import { installedBackendIds } from '../freeAgent'
import { runHeadlessTurn, type HeadlessTurn } from '../chatProviders/headlessTurn'
import { turnConcurrency } from '../noteSummaries'
import { DEFAULT_K, isSemanticUnavailable, vaultSemanticNeighbours, vaultSemanticSearch } from '../vaultEmbed'
import type { DenyEntry } from '../visibility'
import type { LinkFix, LinkProblem, LinkSuggestion } from './types'

/** Most problems one turn carries, so a reply of one JSON line each stays short. A cost limit. */
export const TURN_PROBLEMS = 20
const TURN_TIMEOUT_MS = 300_000
/** Most characters of one note's line, or of a lonely note's opening, put in a prompt. A cost limit. */
const CONTEXT_CHARS = 600

/** The vault-relative paths a problem's fix may point at, best first; never a hidden note. */
export type CandidateFinder = (p: LinkProblem) => Promise<string[]>

export type SuggestOpts = {
    vault: string
    problems: LinkProblem[]
    /** Vault-relative paths visible to ai on both channels. A problem whose note is not here is skipped. */
    visible: string[]
    readText(path: string): Promise<string>
    chatProvider?: unknown
    model?: string
    modelFor?(backend: string): string | undefined
    signal?: AbortSignal
    candidates?: CandidateFinder
}

type Asked = { problem: LinkProblem; context: string; candidates: string[] }

const FILE_TARGET = /\.(png|jpe?g|gif|svg|webp|avif|bmp|heic|pdf|epub|mp3|m4a|wav|ogg|flac|mp4|mov|webm|mkv)$/i
const isFileTarget = (target: string) => FILE_TARGET.test(target)
const isNote = (path: string) => path.toLowerCase().endsWith('.md')

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^./]+$/, '')

const bigrams = (s: string): Set<string> => {
    const t = ` ${s.toLowerCase()} `
    const out = new Set<string>()
    for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2))
    return out
}

/** Dice overlap of two name bigram sets, 0..1. Only ever used to rank, never to cut. */
const dice = (a: Set<string>, b: Set<string>): number => {
    let shared = 0
    for (const g of a) if (b.has(g)) shared++
    return a.size + b.size === 0 ? 0 : (2 * shared) / (a.size + b.size)
}

/** The built-in finder: the top `DEFAULT_K` semantic neighbours (a lonely note) or search hits (a
 *  broken link's name) merged with the top `DEFAULT_K` closest names. When embeddings are off,
 *  warming or failing, the names alone; it never throws. Only paths in `visible`. */
export function defaultCandidates(vault: string, visible: string[], deny: DenyEntry[]): CandidateFinder {
    const names = visible.map(path => ({ path, grams: bigrams(baseName(path)) }))
    const allowed = new Set(visible)
    let semanticDown = false
    return async p => {
        const file = isFileTarget(p.target)
        const fits = (path: string) => allowed.has(path) && path !== p.path && (p.kind === 'broken link' && file ? !isNote(path) : isNote(path))
        const query = p.target || baseName(p.path)
        const own = bigrams(baseName(query))
        const byName = names
            .filter(n => fits(n.path))
            .map(n => ({ path: n.path, score: dice(own, n.grams) }))
            .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
            .slice(0, DEFAULT_K)
            .map(n => n.path)
        let semantic: string[] = []
        if (!semanticDown) {
            try {
                const r =
                    p.kind === 'lonely note'
                        ? await vaultSemanticNeighbours(vault, p.path, { k: DEFAULT_K, deny })
                        : await vaultSemanticSearch(vault, query, { k: DEFAULT_K, deny })
                if (isSemanticUnavailable(r)) semanticDown = true
                else semantic = r.map(h => h.path).filter(fits)
            } catch {
                semanticDown = true
            }
        }
        return [...new Set([...semantic, ...byName])]
    }
}

const clip = (s: string) => (s.length > CONTEXT_CHARS ? s.slice(0, CONTEXT_CHARS) + '…' : s)

/** What a reader needs to judge the problem: the line holding the link, or a lonely note's opening
 *  (its text after the frontmatter). Pure. */
function problemContext(p: LinkProblem, text: string): string {
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    if (p.kind === 'lonely note') return clip(body.trim())
    const lines = text.split(/\r?\n/)
    const at = p.line && lines[p.line - 1]?.includes('[[') ? p.line - 1 : lines.findIndex(l => l.includes(`[[${p.target}`))
    return clip((at >= 0 ? lines[at]! : '').trim())
}

/** The prompt of one turn. The judgement lives here, in one place. */
export function buildLinkFixPrompt(asked: { problem: LinkProblem; context: string; candidates: string[] }[]): string {
    return [
        'Below are problems in a person\'s notes. Each is either a "broken link" (a [[link]] whose note does not exist) or a "lonely note" (a note nothing links to and that links to nothing).',
        'Decide the fix for each one. Pick from the numbered candidate notes only: they are the notes you may point to.',
        '- broken link: reply with the number of the candidate the writer most likely meant, or "unlink" (keep the words, drop the brackets), or "create" (the name is a real topic that deserves its own note), or "leave" (it is fine as it is). Never pick a number unless that note is the same thing the link names.',
        '- lonely note: reply with the number of the candidate it most belongs beside, or "leave".',
        'When nothing fits, "leave" or "unlink" is better than a poor match. Give a short reason in plain words a person would say.',
        'Reply with ONLY JSON lines, one per problem, in the order given, no code fence, no commentary:',
        '{"id": "<the problem id exactly as given>", "pick": <number> | "unlink" | "create" | "leave", "reason": "..."}',
        '',
        ...asked.map(({ problem: p, context, candidates }) =>
            [
                `<problem id="${p.id}" kind="${p.kind}" note="${p.path}"${p.kind === 'broken link' ? ` link="${p.target}"${p.embed ? ' embed="true"' : ''}` : ''}>`,
                p.kind === 'broken link' ? `the line: ${context}` : `the note opens: ${context}`,
                candidates.length ? 'candidates:' : 'candidates: none',
                ...candidates.map((c, i) => `${i + 1}. ${c}`),
                '</problem>',
            ].join('\n'),
        ),
    ].join('\n')
}

type RawPick = { id: string; pick: unknown; reason: string }

/** The JSON lines of a reply; malformed lines are dropped, never thrown. Pure. */
function parseLinkFixReply(reply: string): RawPick[] {
    const out: RawPick[] = []
    for (const raw of reply.split('\n')) {
        const start = raw.indexOf('{')
        const end = raw.lastIndexOf('}')
        if (start < 0 || end <= start) continue
        try {
            const v = JSON.parse(raw.slice(start, end + 1)) as { id?: unknown; pick?: unknown; reason?: unknown }
            if (typeof v.id !== 'string') continue
            out.push({ id: v.id, pick: v.pick, reason: typeof v.reason === 'string' ? v.reason.trim() : '' })
        } catch {
            // not JSON: skip
        }
    }
    return out
}

const safeRelative = (path: string) => !path.startsWith('/') && !path.split('/').some(s => s === '..' || s === '')

/** A reply checked against the problem it answers: undefined when it does not fit. Pure. */
function fixFromPick(a: Asked, pick: unknown): LinkFix | undefined {
    const p = a.problem
    if (typeof pick === 'string' && /^\d+$/.test(pick.trim())) pick = Number(pick.trim())
    if (typeof pick === 'number') {
        const to = Number.isInteger(pick) ? a.candidates[pick - 1] : undefined
        if (to === undefined) return undefined
        return p.kind === 'broken link' ? { kind: 'retarget', to } : { kind: 'relate', to }
    }
    if (pick === 'leave') return { kind: 'leave' }
    if (p.kind !== 'broken link') return undefined
    if (pick === 'unlink') return { kind: 'unlink' }
    if (pick === 'create') {
        if (isFileTarget(p.target) || !p.target.trim()) return undefined
        const path = isNote(p.target) ? p.target : `${p.target}.md`
        return safeRelative(path) ? { kind: 'create', path } : undefined
    }
    return undefined
}

export async function suggestLinkFixes(
    o: SuggestOpts,
    deps: { installed?: () => readonly string[]; runTurn?: (turn: HeadlessTurn) => Promise<string> } = {},
): Promise<{ suggestions: LinkSuggestion[]; failed: number; replied: string[] }> {
    const installed = deps.installed ?? (() => installedBackendIds())
    const id = resolveAiBackend({ provider: 'auto' }, o.chatProvider, installed)
    if (!installed().includes(id)) {
        throw new AppError('AI_UNAVAILABLE', `${BACKENDS[id].label} is not installed on this machine`, 503)
    }
    const model = o.model ?? o.modelFor?.(id)
    const visible = new Set(o.visible)
    const allowed = (path: string) => visible.has(path)
    const find = o.candidates ?? (async () => [])
    const run = deps.runTurn ?? runHeadlessTurn
    let failed = 0
    const asked: Asked[] = []
    for (const problem of o.problems) {
        if (o.signal?.aborted) break
        if (!allowed(problem.path)) continue
        let text: string
        try {
            text = await o.readText(problem.path)
        } catch {
            failed++
            continue
        }
        const candidates = [...new Set((await find(problem).catch(() => [] as string[])).filter(c => allowed(c) && c !== problem.path))]
        if (problem.kind === 'lonely note' && !candidates.length) continue
        asked.push({ problem, context: problemContext(problem, text), candidates })
    }
    const turns: Asked[][] = []
    for (let i = 0; i < asked.length; i += TURN_PROBLEMS) turns.push(asked.slice(i, i + TURN_PROBLEMS))
    const suggestions: LinkSuggestion[] = []
    /** Ids whose turn came back with a reply (usable or not); a turn that threw is not here. */
    const replied: string[] = []
    let next = 0
    const worker = async () => {
        while (next < turns.length && !o.signal?.aborted) {
            const batch = turns[next++]!
            const dir = await mkdtemp(join(tmpdir(), 'bismuth-linkfix-'))
            try {
                const reply = await run({
                    backend: id,
                    cwd: dir,
                    vault: o.vault,
                    text: buildLinkFixPrompt(batch),
                    timeoutMs: TURN_TIMEOUT_MS,
                    ...(model ? { model } : {}),
                    ...(o.signal ? { signal: o.signal } : {}),
                })
                replied.push(...batch.map(a => a.problem.id))
                const byId = new Map(parseLinkFixReply(reply).map(r => [r.id, r]))
                for (const a of batch) {
                    const r = byId.get(a.problem.id)
                    const fix = r && fixFromPick(a, r.pick)
                    if (!r || !fix) failed++
                    else suggestions.push({ id: a.problem.id, fix, reason: r.reason, by: 'ai' })
                }
            } catch {
                if (!o.signal?.aborted) failed += batch.length
            } finally {
                await rm(dir, { recursive: true, force: true })
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(turns.length, turnConcurrency()) }, worker))
    return { suggestions, failed, replied }
}
