// End-to-end check of the shipped `# Standing rules` recall: replay a real session log through the
// real recall service (`createRecallService`, the real note loader and file-reading deps) and show
// what each matching prompt would have carried.
//
//   bun bench/standingRulesReplay.ts --log <jsonl> --vault <dir> --match <substring> [--out <file>]
//
// Each prompt is recalled against a temp copy of the log holding the bytes BEFORE that prompt, grown
// by appending (one inode, so the incremental transcript scan sees real appends). The copy drops the
// memory blocks the log already carries and appends the service's own block after each prompt, as
// the hook logs it, so a restated rule can only come from what this service injected itself. The service clock
// follows each entry's timestamp, so the ledger's 6 h idle sweep happens across overnight gaps as it
// did. The semantic channel and the source hits are left out (no daemon): placement is lexical, as
// the plan measured. Writes only to the OS temp dir and `--out`. Exit 1 when a matched prompt lacks
// the rule.
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRecallService, readRecallSettingsSync } from '../core/src/memoryRecall'
import { CRON_PREFIX, extractText, stripInjectedBlocks } from '../memory/src/transcript'

export type ReplayPrompt = { text: string; at: number; offset: number }

const isNoise = (t: string) =>
    /^<(command-|local-command-|system-reminder|task-notification)/.test(t.trim()) || t.startsWith('[Request interrupted')

/** The real user prompts of a log, in order, as the transcript parser counts them: not tool results,
 *  not meta, sidechain, command or cron entries, and not text that is only injected blocks. `offset`
 *  is the byte where the prompt's line starts; `at` its timestamp in ms (the last one seen before it
 *  when the entry carries none). */
export function replayPrompts(log: Buffer): ReplayPrompt[] {
    const out: ReplayPrompt[] = []
    let at = 0
    let offset = 0
    for (const line of log.toString('utf8').split('\n')) {
        const start = offset
        offset += Buffer.byteLength(line) + 1
        if (!line) continue
        let e: any
        try {
            e = JSON.parse(line)
        } catch {
            continue
        }
        const ts = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
        if (Number.isFinite(ts)) at = ts
        if (e.type !== 'user' || e.isMeta || e.isSidechain) continue
        const c = e.message?.content
        let raw: string | null = null
        if (typeof c === 'string') raw = c
        else if (Array.isArray(c) && !c.some((b: any) => b?.type === 'tool_result')) raw = extractText(e.message) || null
        if (raw === null || isNoise(raw) || raw.startsWith(CRON_PREFIX)) continue
        const text = stripInjectedBlocks(raw).trim()
        if (text) out.push({ text, at, offset: start })
    }
    return out
}

export type ReplayRow = { index: number; prompt: string; matched: boolean; hasSection: boolean; namesRule: boolean; section: string }

export type ReplayResult = { rows: ReplayRow[]; replayed: number; matched: number; matchedWithRule: number; ms: number }

const SECTION = /# Standing rules[\s\S]*?(?=\n<\/bismuth-memory>|$)/

/** `chunk` without the non-user entries that carry a memory block: the log's own recall output
 *  (hook attachments, the session-start block) and the request blobs that copy it. */
export function withoutMemoryBlocks(chunk: Buffer): Buffer {
    const keep = (l: string) => {
        if (!l.includes('<bismuth-memory>')) return true
        try {
            return JSON.parse(l).type === 'user'
        } catch {
            return true
        }
    }
    return Buffer.from(chunk.toString('utf8').split('\n').filter(keep).join('\n'))
}

/** The line the prompt hook logs for a recall block. */
const ownBlock = (context: string, at: number) =>
    `${JSON.stringify({ type: 'attachment', timestamp: new Date(at).toISOString(), attachment: { type: 'hook_additional_context', hookEvent: 'UserPromptSubmit', content: [context] } })}\n`

/** Replay `log` against `vault`'s memory notes; `rule` is the note name a matched prompt must restate. */
export async function replay(a: { log: Buffer; vault: string; match: string; rule: string; sessionId?: string }): Promise<ReplayResult> {
    const t0 = Date.now()
    const dir = await mkdtemp(join(tmpdir(), 'standing-rules-replay-'))
    const path = join(dir, 'session.jsonl')
    try {
        await writeFile(path, '')
        let clock = 0
        const svc = createRecallService({
            memoryDir: () => join(a.vault, '.daemon', 'memory'),
            settings: () => readRecallSettingsSync(a.vault),
            embedder: () => null,
            now: () => clock,
            vault: a.vault,
        })
        const rows: ReplayRow[] = []
        let written = 0
        const prompts = replayPrompts(a.log)
        for (const [index, p] of prompts.entries()) {
            await appendFile(path, withoutMemoryBlocks(a.log.subarray(written, p.offset)))
            written = p.offset
            clock = p.at
            const r = await svc.recall({ mode: 'prompt', sessionId: a.sessionId ?? 'replay', prompt: p.text, transcriptPath: path })
            const ctx = r.context ?? ''
            if (ctx) await appendFile(path, ownBlock(ctx, p.at))
            const matched = p.text.includes(a.match)
            rows.push({
                index,
                prompt: p.text.slice(0, 80),
                matched,
                hasSection: ctx.includes('# Standing rules'),
                namesRule: (SECTION.exec(ctx)?.[0] ?? '').includes(`- [[${a.rule}]] — `),
                section: SECTION.exec(ctx)?.[0] ?? '',
            })
        }
        const hit = rows.filter(r => r.matched)
        return { rows, replayed: rows.length, matched: hit.length, matchedWithRule: hit.filter(r => r.hasSection && r.namesRule).length, ms: Date.now() - t0 }
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
}

export function renderReplay(res: ReplayResult): string {
    const lines: string[] = []
    for (const r of res.rows.filter(x => x.matched)) {
        lines.push(`prompt #${r.index}: ${JSON.stringify(r.prompt)}`)
        lines.push(`  standing section: ${r.hasSection ? 'yes' : 'NO'}   names rule: ${r.namesRule ? 'yes' : 'NO'}`)
        if (r.section) lines.push(r.section.split('\n').map(l => `  | ${l}`).join('\n'))
        lines.push('')
    }
    lines.push(`prompts replayed: ${res.replayed}`)
    lines.push(`matched prompts: ${res.matched}`)
    lines.push(`matched with rule: ${res.matchedWithRule}`)
    lines.push(`wall time: ${(res.ms / 1000).toFixed(1)}s`)
    return lines.join('\n')
}

if (import.meta.main) {
    const args = process.argv.slice(2)
    const arg = (k: string) => {
        const i = args.indexOf(`--${k}`)
        return i >= 0 ? args[i + 1] : undefined
    }
    const log = arg('log')
    const vault = arg('vault')
    const match = arg('match')
    if (!log || !vault || !match) {
        console.error('usage: bun bench/standingRulesReplay.ts --log <jsonl> --vault <dir> --match <substring> [--out <file>] [--rule <note>]')
        process.exit(2)
    }
    const res = await replay({ log: Buffer.from(await Bun.file(log).arrayBuffer()), vault, match, rule: arg('rule') ?? 'practice-problem-hints-minimal' })
    const text = renderReplay(res)
    console.log(text)
    const out = arg('out')
    if (out) await writeFile(out, `${text}\n`)
    process.exit(res.matched > 0 && res.matchedWithRule === res.matched ? 0 : 1)
}
