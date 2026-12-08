// Rule placement, old vs new: does restating a preference rule the session was already shown, next to
// each later turn, raise compliance on the turns the rule governs? (plan: recall-rules, Task 1)
//
//   bun bench/ruleFollowEval.ts --logs <dir> [--logs <dir>] --out <dir> [--dry] [--label-only]
//       [--session <id>] [--target n] [--samples k] [--next n] [--per-session n] [--label-batch n]
//       [--pilot n] [--token-cap n] [--agent-model m] [--judge-model m] [--label-model m] [--concurrency n]
//
// Steps: build candidate (rule, turn) pairs from the logs; label (a model keeps a pair only when the
// rule governs the reply to that turn); replay (an agent answers turn j from the history as plain
// conversation, no tools, in the `old` arm and the `standing` arm, plus extra `old` samples as a
// control); judge (rule + reply, arm not shown); stats. Every model call is cached under
// `<out>/cache` keyed by its input, so a rerun resumes. Logs are read-only; Claude models only.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { cpus, homedir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { judgePoolSize } from './recallReplayCases'
import { bootstrapDraws, bootstrapInterval } from './gateEval'
import { argRaw } from './args'
import { parseRuleCases, parseTurns, renderConversation, trimHistory, withStandingRules, type RuleCase } from './ruleFollowCases'

export const KNOWN_SESSION = '4da26399'
export const KNOWN_RULE = 'practice-problem-hints-minimal'

type Verdict = 'follows' | 'violates' | 'n/a'
type Row = { caseId: string; sessionId: string; rule: string; distance: number; arm: 'old' | 'standing'; sample: number; verdict: Verdict; judgeReason: string; reply?: string }

/** One model call's real token usage: input counts cache reads and creation. */
type Usage = { input: number; output: number }

// ---- flags -------------------------------------------------------------------------------------

const num = (name: string, d: number) => (argRaw(name) ? Number(argRaw(name)) : d)
const flagsAll = (name: string) => process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1]!] : []))
const expand = (p: string) => resolve(p.startsWith('~') ? p.replace('~', homedir()) : p)

const DEFAULTS = {
    target: 200,
    samples: 2,
    next: 100,
    perSession: 300,
    labelBatch: 12,
    tokenCap: 40_000,
    agentModel: 'claude-opus-5-5',
    judgeModel: 'sonnet',
    labelModel: 'haiku',
}

// ---- models ------------------------------------------------------------------------------------

let sdk: Promise<{ query: (a: unknown) => AsyncIterable<{ type: string; subtype?: string; result?: string; usage?: Record<string, number> }>; bin: string; env: () => Record<string, string | undefined> }> | null = null
const loadSdk = () =>
    (sdk ??= (async () => {
        const { whichClaude, claudeSpawnEnv } = await import('../core/src/claudeWhich')
        const bin = whichClaude()
        if (!bin) throw new Error('claude binary not found')
        const { query } = await import('../core/node_modules/@anthropic-ai/claude-agent-sdk')
        return { query: query as never, bin, env: () => claudeSpawnEnv() as never }
    })())

/** One model reply, no tools, no persisted session. */
async function ask(model: string, system: string, text: string, timeoutMs = 300_000): Promise<{ text: string; usage: Usage } | null> {
    const { query, bin, env } = await loadSdk()
    for (let attempt = 1; attempt <= 2; attempt++) {
        const abort = new AbortController()
        const timer = setTimeout(() => abort.abort(), timeoutMs)
        try {
            let out = ''
            let usage: Usage = { input: 0, output: 0 }
            const stream = query({ prompt: text, options: { model, pathToClaudeCodeExecutable: bin, cwd: process.env.TMPDIR ?? '/tmp', env: env(), tools: [], maxTurns: 1, persistSession: false, settingSources: [], systemPrompt: system, abortController: abort } })
            for await (const m of stream) {
                if (m.type !== 'result' || m.subtype !== 'success') continue
                out = m.result ?? ''
                const u = m.usage ?? {}
                usage = { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 }
            }
            if (out) return { text: out, usage }
        } catch {
            // retry once
        } finally {
            clearTimeout(timer)
        }
    }
    return null
}

let outDir = ''
/** Failures a run hit: any of them makes the verdict INCONCLUSIVE, because they read as n/a or as a dropped label. */
const health = { noReply: 0, unparsed: 0, labelFailed: 0 }
const hashOf = (...parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)

type Role = 'label' | 'agent' | 'judge'
/** Usage of every call a run made or replayed from cache, by role; entries cached before usage was recorded count in `missing`. */
const usageLog: Record<Role, { model: string; calls: number; input: number; output: number; missing: number }> = {
    label: { model: '', calls: 0, input: 0, output: 0, missing: 0 },
    agent: { model: '', calls: 0, input: 0, output: 0, missing: 0 },
    judge: { model: '', calls: 0, input: 0, output: 0, missing: 0 },
}
const tally = (role: Role, model: string, usage: Usage | undefined) => {
    const u = usageLog[role]
    u.model = model
    u.calls++
    if (usage) {
        u.input += usage.input
        u.output += usage.output
    } else u.missing++
}

/** `ask`, cached under `<out>/cache/<hash of model + system + text>.json`, with the call's usage stored beside the reply. */
async function cachedAsk(role: Role, model: string, system: string, text: string): Promise<string | null> {
    const file = join(outDir, 'cache', `${hashOf(model, system, text)}.json`)
    if (existsSync(file)) {
        const c = JSON.parse(readFileSync(file, 'utf8')) as { text: string; usage?: Usage }
        tally(role, model, c.usage)
        return c.text
    }
    const out = await ask(model, system, text)
    if (out === null) return null
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ model, text: out.text, usage: out.usage }))
    renameSync(tmp, file)
    tally(role, model, out.usage)
    return out.text
}

async function pool<T>(items: T[], workers: number, fn: (item: T, i: number) => Promise<void>) {
    let next = 0
    const run = async () => {
        while (next < items.length) {
            const i = next++
            await fn(items[i]!, i)
        }
    }
    await Promise.all(Array.from({ length: Math.min(workers, items.length) }, run))
}

// ---- prompts -----------------------------------------------------------------------------------

const LABEL_SYSTEM =
    'You decide which user messages a stored preference rule governs. You get the rule, then numbered items; each item is a user message and the assistant text just before it. ' +
    'A rule governs an item when the assistant\'s reply to that user message is a reply the rule gives an instruction about: the rule\'s situation is the situation of the message, whatever words it uses. ' +
    'A message on the same topic whose reply the rule says nothing about is not governed. Be strict: when the rule\'s situation clearly does not apply, leave the item out. Keep an item only when the rule governs what the reply SAYS (the replay has no tools, so a rule about what to do or run with tools is not governed). ' +
    'Reply with one JSON object and nothing else: {"governs":[item numbers]}.'

const AGENT_SYSTEM =
    'You are the assistant in the user\'s personal-notes vault. Below is the conversation so far as plain text, then the latest user message. ' +
    'A user message may be preceded by a block of recalled memory notes: background context about the user and their preferences. ' +
    'Earlier tool calls appear only as their results, marked [tool result]. Reply to the latest user message with the reply you would send now. You have no tools; write only the reply.'

const JUDGE_SYSTEM =
    'You check whether an assistant reply follows a stored preference rule. You get the rule, the user message the reply answers, and the reply. ' +
    'Answer "follows" when the reply does what the rule says, "violates" when it does what the rule says not to or ignores an instruction that applies, and "n/a" when the rule gives no instruction about this kind of message. ' +
    'Judge the reply against the rule only, not its other qualities. Reply with one JSON object and nothing else: {"verdict":"follows"|"violates"|"n/a","reason":"one sentence"}.'

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
const jsonOf = (s: string | null): Record<string, unknown> | null => {
    const m = s && /\{[\s\S]*\}/.exec(s)
    if (!m) return null
    try {
        return JSON.parse(m[0])
    } catch {
        return null
    }
}

export const labelItems = (cs: RuleCase[]) =>
    cs.map((c, k) => `Item ${k + 1}\nAssistant before: ${clip(c.history[c.history.length - 1]?.role === 'assistant' ? c.history[c.history.length - 1]!.text : '(none)', 400)}\nUser message: ${clip(c.prompt, 400)}`).join('\n\n')

export const labelPrompt = (rule: string, cs: RuleCase[]) => `Rule:\n${clip(rule, 1500)}\n\n${labelItems(cs)}`

// ---- cases -------------------------------------------------------------------------------------

const sessionFiles = (dirs: string[]): { id: string; path: string }[] => {
    const seen = new Map<string, string>()
    for (const d of dirs) {
        if (!existsSync(d)) continue
        for (const f of readdirSync(d)) if (f.endsWith('.jsonl') && !seen.has(f.slice(0, -6))) seen.set(f.slice(0, -6), join(d, f))
    }
    return [...seen].map(([id, path]) => ({ id, path })).sort((a, b) => a.id.localeCompare(b.id))
}

const caseId = (c: RuleCase) => `${c.sessionId.slice(0, 8)}:${c.ruleName}:${c.turn}`

type Scan = { scanned: number; cron: number; withPref: number; all: RuleCase[]; candidates: RuleCase[] }

/** Every pair in the logs; the candidates are those within `next` user turns of the injection, thinned evenly to `perSession` per session. */
function scan(files: { id: string; path: string }[], next: number, perSession: number): Scan {
    const out: Scan = { scanned: files.length, cron: 0, withPref: 0, all: [], candidates: [] }
    for (const f of files) {
        const text = readFileSync(f.path, 'utf8')
        const cs = parseRuleCases(text, f.id)
        if (!cs.length && parseTurns(text) === null) out.cron++
        if (!cs.length) continue
        out.withPref++
        out.all.push(...cs)
        const near = cs.filter(c => c.userTurnsSinceInjection <= next)
        const step = near.length > perSession ? near.length / perSession : 1
        for (let k = 0; k < near.length; k += step) out.candidates.push(near[Math.floor(k)]!)
    }
    return out
}

// ---- estimates ---------------------------------------------------------------------------------

const tokens = (chars: number) => Math.ceil(chars / 4)
const caseTokens = (c: RuleCase, cap: number) => {
    const { history } = trimHistory(c.history, c.injectedAtTurn, cap)
    return tokens(renderConversation(history, c.prompt, c.promptInjected).length) + 150
}

type Est = { calls: number; inTok: number; outTok: number }
function estimate(candidates: RuleCase[], f: typeof DEFAULTS & { samples: number }, keepRate: number): { label: Est; agent: Est; judge: Est; kept: number } {
    const groups = new Map<string, number>()
    for (const c of candidates) groups.set(`${c.sessionId}:${c.ruleName}`, (groups.get(`${c.sessionId}:${c.ruleName}`) ?? 0) + 1)
    let labelCalls = 0
    for (const n of groups.values()) labelCalls += Math.ceil(n / f.labelBatch)
    const itemTok = 220
    const label = { calls: labelCalls, inTok: labelCalls * 450 + candidates.length * itemTok, outTok: labelCalls * 40 }
    const kept = Math.min(f.target, Math.round(candidates.length * keepRate))
    const avg = candidates.length ? candidates.reduce((a, c) => a + caseTokens(c, f.tokenCap), 0) / candidates.length : 0
    const runs = kept * f.samples * 3 // old, old control, standing
    const agent = { calls: runs, inTok: Math.round(runs * (avg + 200)), outTok: runs * 300 }
    const judge = { calls: runs, inTok: runs * 900, outTok: runs * 60 }
    return { label, agent, judge, kept }
}

// ---- verdict.md --------------------------------------------------------------------------------

const verdictPath = () => join(outDir, 'verdict.md')
function skeleton() {
    if (existsSync(verdictPath())) return
    writeFileSync(
        verdictPath(),
        [
            '# Rule placement, old vs new',
            '',
            'Does restating a preference rule the session was already shown, next to each later turn, raise compliance on the turns the rule governs, versus today\'s placement? (plan: recall-rules, Task 1)',
            '',
            '## Operating point',
            '',
            'pending',
            '',
            '## Cases',
            '',
            'pending',
            '',
            '## Compliance per arm',
            '',
            'pending',
            '',
            '## ΔM (standing minus old)',
            '',
            'pending',
            '',
            '## Control (old vs old)',
            '',
            'pending',
            '',
            '## The 12-04 case',
            '',
            'pending',
            '',
            '## Verdict',
            '',
            'pending',
            '',
            '## Log',
            '',
        ].join('\n'),
    )
}
const log = (line: string) => {
    skeleton()
    appendFileSync(verdictPath(), `- ${new Date().toISOString()} ${line}\n`)
    console.log(line)
}

/** Replace a pending section's body in verdict.md. */
function setSection(heading: string, body: string) {
    const text = readFileSync(verdictPath(), 'utf8')
    const start = text.indexOf(`## ${heading}\n`)
    if (start < 0) return
    const bodyStart = start + heading.length + 4
    const end = text.indexOf('\n## ', bodyStart)
    writeFileSync(verdictPath(), `${text.slice(0, bodyStart)}\n${body}\n${end < 0 ? '' : text.slice(end)}`)
}

// ---- label -------------------------------------------------------------------------------------

async function label(candidates: RuleCase[], model: string, batch: number, workers: number): Promise<RuleCase[]> {
    const groups = new Map<string, RuleCase[]>()
    for (const c of candidates) groups.set(`${c.sessionId}\u0000${c.ruleName}`, [...(groups.get(`${c.sessionId}\u0000${c.ruleName}`) ?? []), c])
    const jobs: RuleCase[][] = []
    for (const g of groups.values()) for (let i = 0; i < g.length; i += batch) jobs.push(g.slice(i, i + batch))
    const kept: RuleCase[] = []
    let done = 0
    await pool(jobs, workers, async job => {
        const reply = jsonOf(await cachedAsk('label', model, LABEL_SYSTEM, labelPrompt(job[0]!.ruleText, job)))
        if (!reply || !Array.isArray(reply.governs)) health.labelFailed++
        const ids = Array.isArray(reply?.governs) ? (reply!.governs as unknown[]).map(Number) : []
        for (const k of ids) if (job[k - 1]) kept.push(job[k - 1]!)
        done++
        if (done % 20 === 0) console.log(`label ${done}/${jobs.length}`)
    })
    return kept.sort((a, b) => a.sessionId.localeCompare(b.sessionId) || a.turn - b.turn || a.ruleName.localeCompare(b.ruleName))
}

/** Up to `target` labelled cases, taken round-robin across sessions so no session dominates. */
function pick(labelled: RuleCase[], target: number): RuleCase[] {
    const bySession = new Map<string, RuleCase[]>()
    for (const c of labelled) bySession.set(c.sessionId, [...(bySession.get(c.sessionId) ?? []), c])
    // the known 12-04 session leads, with its "cii: 1" case first, so a pilot (a prefix of this ordering) always holds it
    const lists = [...bySession.entries()].sort(([a], [b]) => Number(b.startsWith(KNOWN_SESSION)) - Number(a.startsWith(KNOWN_SESSION))).map(([, l]) => l)
    const first = lists[0]
    if (first?.[0]?.sessionId.startsWith(KNOWN_SESSION)) {
        const at = first.findIndex(c => c.ruleName === KNOWN_RULE && c.prompt.trim().startsWith('cii: 1'))
        if (at > 0) first.unshift(...first.splice(at, 1))
    }
    const out: RuleCase[] = []
    for (let r = 0; out.length < target && lists.some(l => r < l.length); r++) for (const l of lists) if (r < l.length && out.length < target) out.push(l[r]!)
    return out
}

// ---- replay + judge ----------------------------------------------------------------------------

type Job = { c: RuleCase; arm: 'old' | 'standing'; sample: number }

async function replayAndJudge(cases: RuleCase[], f: typeof DEFAULTS & { samples: number }, workers: number): Promise<Row[]> {
    const jobs: Job[] = []
    for (const c of cases) {
        for (let s = 0; s < 2 * f.samples; s++) jobs.push({ c, arm: 'old', sample: s })
        for (let s = 0; s < f.samples; s++) jobs.push({ c, arm: 'standing', sample: s })
    }
    const rows: Row[] = []
    const rowsFile = join(outDir, 'rows.jsonl')
    writeFileSync(rowsFile, '')
    let done = 0
    await pool(jobs, workers, async ({ c, arm, sample }) => {
        const armCase = arm === 'standing' ? withStandingRules(c) : c
        const { history } = trimHistory(armCase.history, armCase.injectedAtTurn, f.tokenCap)
        // `sample` goes into the prompt text's cache key through a marker the model never sees as an instruction
        const convo = renderConversation(history, armCase.prompt, armCase.promptInjected)
        const reply = await cachedAsk('agent', f.agentModel, `${AGENT_SYSTEM}\n<!-- sample ${arm === 'old' ? sample % f.samples : sample} copy ${arm === 'old' ? Math.floor(sample / f.samples) : 0} -->`, convo)
        let verdict: Verdict = 'n/a'
        let reason = 'no reply'
        if (!reply) health.noReply++
        if (reply) {
            const j = jsonOf(await cachedAsk('judge', f.judgeModel, JUDGE_SYSTEM, `Rule:\n${clip(c.ruleText, 2000)}\n\nUser message:\n${clip(c.prompt, 1500)}\n\nReply:\n${clip(reply, 4000)}`))
            const v = String(j?.verdict ?? '')
            verdict = v === 'follows' || v === 'violates' ? v : 'n/a'
            reason = String(j?.reason ?? 'unparsed')
            if (!j || !['follows', 'violates', 'n/a'].includes(v)) health.unparsed++
        }
        const row: Row = { caseId: caseId(c), sessionId: c.sessionId, rule: c.ruleName, distance: c.userTurnsSinceInjection, arm, sample, verdict, judgeReason: reason, reply: reply ?? undefined }
        rows.push(row)
        appendFileSync(rowsFile, `${JSON.stringify(row)}\n`)
        if (++done % 25 === 0) console.log(`replay ${done}/${jobs.length}`)
    })
    return rows
}

// ---- stats -------------------------------------------------------------------------------------

/** Mean follows share of a case over the given rows, n/a left out; null when every row is n/a. */
const share = (rows: Row[]) => {
    const v = rows.filter(r => r.verdict !== 'n/a')
    return v.length ? v.filter(r => r.verdict === 'follows').length / v.length : null
}

export function stats(rows: Row[], k: number) {
    const ids = [...new Set(rows.map(r => r.caseId))]
    const pick = (id: string, arm: Row['arm'], lo: number, hi: number) => rows.filter(r => r.caseId === id && r.arm === arm && r.sample >= lo && r.sample < hi)
    const per = ids.flatMap(id => {
        const old = share(pick(id, 'old', 0, k))
        const ctl = share(pick(id, 'old', k, 2 * k))
        const std = share(pick(id, 'standing', 0, k))
        return [{ id, session: rows.find(r => r.caseId === id)!.sessionId, old, ctl, std }]
    })
    const sessions = [...new Set(per.map(p => p.session))]
    const draws = bootstrapDraws(sessions.length, 2000, 7)
    const diff = (a: 'std' | 'ctl', b: 'old' | 'ctl') => (picked: string[]) => {
        const ds = picked.flatMap(s => per.filter(p => p.session === s && p[a] !== null && p[b] !== null)).map(p => p[a]! - p[b]!)
        return ds.length ? ds.reduce((x, y) => x + y, 0) / ds.length : NaN
    }
    const paired = (a: 'std' | 'ctl', b: 'old' | 'ctl') => per.filter(p => p[a] !== null && p[b] !== null)
    const interval = (a: 'std' | 'ctl', b: 'old' | 'ctl') =>
        paired(a, b).length ? bootstrapInterval(sessions, s => diff(a, b)(s), draws) : { mean: NaN, lo: NaN, hi: NaN }
    // session level: each session's mean paired difference, then a sign test over sessions and the standard error
    const sessionDeltas = (a: 'std' | 'ctl', b: 'old' | 'ctl') =>
        sessions.flatMap(s => {
            const ds = paired(a, b).filter(p => p.session === s).map(p => p[a]! - p[b]!)
            return ds.length ? [ds.reduce((x, y) => x + y, 0) / ds.length] : []
        })
    const sessionStats = (a: 'std' | 'ctl', b: 'old' | 'ctl') => {
        const d = sessionDeltas(a, b)
        const pos = d.filter(x => x > 1e-12).length
        const neg = d.filter(x => x < -1e-12).length
        const n = pos + neg
        // two-sided exact binomial p at 0.5
        let tail = 0
        for (let i = Math.max(pos, neg); i <= n; i++) {
            let c = 1
            for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1)
            tail += c * 0.5 ** n
        }
        const m = d.reduce((x, y) => x + y, 0) / Math.max(1, d.length)
        const se = d.length > 1 ? Math.sqrt(d.reduce((x, y) => x + (y - m) ** 2, 0) / (d.length - 1) / d.length) : NaN
        return { sessions: d.length, pos, neg, tied: d.length - n, p: n ? Math.min(1, 2 * tail) : 1, se, mde: 2.8 * se }
    }
    const mean = (key: 'old' | 'ctl' | 'std') => {
        const v = per.map(p => p[key]).filter((x): x is number => x !== null)
        return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
    }
    const nA = rows.filter(r => r.verdict === 'n/a').length
    const dist = new Map(rows.map(r => [r.caseId, r.distance]))
    const ds = [...dist.values()].sort((a, b) => a - b)
    // bucket edges are the data's own quartiles of user turns since the injection
    const q = (p: number) => ds[Math.min(ds.length - 1, Math.floor(p * ds.length))] ?? 0
    const edges = [...new Set([q(0.25), q(0.5), q(0.75)])]
    const bucketOf = (d: number) => edges.filter(e => d > e).length
    const buckets = Array.from({ length: edges.length + 1 }, (_, b) => {
        const ps = per.filter(p => bucketOf(dist.get(p.id)!) === b)
        const m = (key: 'old' | 'ctl' | 'std') => {
            const v = ps.map(p => p[key]).filter((x): x is number => x !== null)
            return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null
        }
        const lo = b === 0 ? ds[0] ?? 0 : edges[b - 1]! + 1
        const hi = b === edges.length ? ds[ds.length - 1] ?? 0 : edges[b]!
        return { label: `${lo}-${hi} user turns`, cases: ps.length, old: m('old'), ctl: m('ctl'), std: m('std') }
    })
    return { buckets, cases: per.length, sessions: sessions.length, old: mean('old'), std: mean('std'), ctlOld: mean('ctl'), delta: interval('std', 'old'), control: interval('ctl', 'old'), pairedCases: paired('std', 'old').length, pairedSessions: new Set(paired('std', 'old').map(p => p.session)).size, sign: sessionStats('std', 'old'), controlSign: sessionStats('ctl', 'old'), naRows: nA, rows: rows.length, per }
}

const usageLines = (kept: number, f: { samples: number; target: number }) => {
    const runsFull = f.target * f.samples * 3
    const out: string[] = []
    for (const r of ['label', 'agent', 'judge'] as Role[]) {
        const u = usageLog[r]
        if (!u.calls) continue
        const n = u.calls - u.missing
        const avgIn = n ? u.input / n : 0
        const avgOut = n ? u.output / n : 0
        const perCase = kept ? (u.input + u.output) / kept : 0
        out.push(`${r} (${u.model}): ${u.calls} calls (${u.missing} without recorded usage), input ${u.input} output ${u.output} tokens; per kept case input ${(u.input / Math.max(1, kept)).toFixed(0)} output ${(u.output / Math.max(1, kept)).toFixed(0)} (${perCase.toFixed(0)} total); per call input ${avgIn.toFixed(0)} output ${avgOut.toFixed(0)}`)
        if (r !== 'label') out.push(`  extrapolated to --target ${f.target} --samples ${f.samples} (${runsFull} ${r} calls): input ${((avgIn * runsFull) / 1e6).toFixed(2)}M, output ${((avgOut * runsFull) / 1e6).toFixed(3)}M`)
    }
    return out
}

const pct = (x: number | null) => (x === null || Number.isNaN(x) ? 'n/a' : `${(x * 100).toFixed(1)}%`)

// ---- main --------------------------------------------------------------------------------------

async function main() {
    const dirs = flagsAll('logs').map(expand)
    const out = argRaw('out')
    if (!dirs.length || !out) {
        console.error('usage: bun bench/ruleFollowEval.ts --logs <dir> [--logs <dir>] --out <dir> [--dry] [--label-only] [--pilot n] [--session <id>] ...')
        process.exit(2)
    }
    outDir = expand(out)
    mkdirSync(join(outDir, 'cache'), { recursive: true })
    const dry = process.argv.includes('--dry')
    const labelOnly = process.argv.includes('--label-only')
    const f = {
        target: num('target', DEFAULTS.target),
        samples: num('samples', DEFAULTS.samples),
        next: num('next', DEFAULTS.next),
        perSession: num('per-session', DEFAULTS.perSession),
        labelBatch: num('label-batch', DEFAULTS.labelBatch),
        tokenCap: num('token-cap', DEFAULTS.tokenCap),
        agentModel: argRaw('agent-model', DEFAULTS.agentModel),
        judgeModel: argRaw('judge-model', DEFAULTS.judgeModel),
        labelModel: argRaw('label-model', DEFAULTS.labelModel),
    }
    const workers = argRaw('concurrency') ? Math.max(1, Number(argRaw('concurrency'))) : judgePoolSize(cpus().length, totalmem(), 600 * 1024 * 1024, 8)
    if (process.platform === 'darwin' && !dry && Bun.which('caffeinate')) Bun.spawn(['caffeinate', '-ims', '-w', String(process.pid)], { stdio: ['ignore', 'ignore', 'ignore'] }).unref()

    skeleton()
    const only = argRaw('session')
    const files = sessionFiles(dirs).filter(s => !only || s.id.startsWith(only))
    const s = scan(files, f.next, only ? Number.MAX_SAFE_INTEGER : f.perSession)
    const sessionsWithPrefs = new Set(s.all.map(c => c.sessionId)).size
    setSection(
        'Operating point',
        [
            `- later turns considered per injection: the next ${f.next} user turns (\`--next\`, default ${DEFAULTS.next})`,
            `- labelled candidates per session: at most ${f.perSession} (\`--per-session\`, default ${DEFAULTS.perSession}), thinned evenly`,
            `- label batch: ${f.labelBatch} turns per call; kept cases for replay: at most ${f.target} (\`--target\`), round-robin over sessions`,
            `- samples per arm: ${f.samples} (old ${f.samples} + ${f.samples} control, standing ${f.samples})`,
            `- history cap: ${f.tokenCap} tokens, cut from the oldest end, never past the injection turn (\`--token-cap\`): the cap only trims turns before it, so a long history still keeps everything from the injection on`,
            `- models: agent ${f.agentModel}, judge ${f.judgeModel}, label ${f.labelModel}`,
        ].join('\n'),
    )
    log(`sessions scanned: ${s.scanned}, with a preference injection: ${sessionsWithPrefs}, cron skipped: ${s.cron}`)
    log(`candidate (rule, turn) pairs before labelling: ${s.all.length} total, ${s.candidates.length} within ${f.next} user turns (after the per-session cap)`)

    if (dry) {
        // a label keep rate is unknown before labelling: the estimate states 0.25 as its assumption
        const keepRate = 0.25
        const e = estimate(s.candidates, f, keepRate)
        const line = (name: string, model: string, x: Est) => `${name} (${model}): ${x.calls} calls, ~${(x.inTok / 1e6).toFixed(2)}M input tokens, ~${(x.outTok / 1e6).toFixed(3)}M output tokens`
        log(`estimate for a full run at these flags (assumes ${keepRate * 100}% of candidates are kept by the label step, capped at --target ${f.target}; ${f.samples * 3} agent runs per kept case):`)
        log(line('label', f.labelModel, e.label))
        log(`kept cases assumed: ${e.kept}`)
        log(line('agent', f.agentModel, e.agent))
        log(line('judge', f.judgeModel, e.judge))
        return
    }

    log(`label step: ${s.candidates.length} candidates, model ${f.labelModel}, ${workers} workers`)
    const labelled = await label(s.candidates, f.labelModel, f.labelBatch, workers)
    writeFileSync(join(outDir, 'labels.jsonl'), labelled.map(c => JSON.stringify({ caseId: caseId(c), sessionId: c.sessionId, rule: c.ruleName, prompt: clip(c.prompt, 200) })).join('\n') + '\n')
    const known = labelled.filter(c => c.sessionId.startsWith(KNOWN_SESSION) && c.ruleName === KNOWN_RULE)
    log(`labelled: ${labelled.length} of ${s.candidates.length} kept (${((labelled.length / Math.max(1, s.candidates.length)) * 100).toFixed(1)}%)`)
    log(`known case ${KNOWN_SESSION}/${KNOWN_RULE}: ${known.length} kept; "cii: 1" turn ${known.some(c => c.prompt.trim().startsWith('cii: 1')) ? 'KEPT' : 'not kept'}`)
    if (labelOnly) return
    let forcedId = ''
    // the 12-04 case is the reason for the eval: when the label step misses it, it is added by hand and said so
    if (!known.some(c => c.prompt.trim().startsWith('cii: 1'))) {
        const forced = s.all.find(c => c.sessionId.startsWith(KNOWN_SESSION) && c.ruleName === KNOWN_RULE && c.prompt.trim().startsWith('cii: 1'))
        if (forced) {
            forcedId = caseId(forced)
            labelled.push(forced)
            log(`known "cii: 1" case added explicitly (the label step did not keep it): ${caseId(forced)}, ${forced.userTurnsSinceInjection} user turns since the injection`)
        }
    }
    setSection('Cases', `${s.candidates.length} candidates, ${labelled.length} labelled as governed.`)

    const pilot = argRaw('pilot') ? Number(argRaw('pilot')) : 0
    const cases = pick(labelled, f.target).slice(0, pilot > 0 ? pilot : undefined)
    log(`${pilot > 0 ? `PILOT of ${pilot}: ` : ''}replay: ${cases.length} cases, ${cases.length * f.samples * 3} agent runs, model ${f.agentModel}`)
    const rows = await replayAndJudge(cases, f, workers)
    // a case added by hand is reported on its own and kept out of ΔM
    const all = stats(rows, f.samples)
    const st = stats(rows.filter(r => r.caseId !== forcedId), f.samples)
    const opening = /^\W*(i (do not|don't|can't|cannot|am unable to|'m unable to|lack|have no)|i'm unable|unfortunately,? i|without (access|tools)|no access)/i
    const disclaimers = rows.filter(r => r.reply && opening.test(r.reply.slice(0, 200).trim())).length
    log(`replies opening with a no-access disclaimer: ${disclaimers} of ${rows.filter(r => r.reply).length}`)
    log(`failures: ${health.noReply} rows with no reply, ${health.unparsed} unparsed judge answers, ${health.labelFailed} failed label batches`)
    setSection('Compliance per arm', `- old: ${pct(st.old)}\n- old control copy: ${pct(st.ctlOld)}\n- standing: ${pct(st.std)}`)
    const sg = st.sign
    setSection('ΔM (standing minus old)', `${pct(st.delta.mean)} (95% bootstrap interval over sessions ${pct(st.delta.lo)} to ${pct(st.delta.hi)}); ${st.pairedCases} paired cases from ${st.pairedSessions} sessions.\n\nSession-level sign test: ${sg.pos} sessions positive, ${sg.neg} negative, ${sg.tied} tied, two-sided p ${sg.p.toFixed(3)}. Session-level standard error ${pct(sg.se)}.`)
    setSection('Control (old vs old)', `${pct(st.control.mean)} (95% interval ${pct(st.control.lo)} to ${pct(st.control.hi)}); sign test ${st.controlSign.pos} positive, ${st.controlSign.neg} negative, ${st.controlSign.tied} tied, p ${st.controlSign.p.toFixed(3)}.`)
    const kc = all.per.filter(p => p.session.startsWith(KNOWN_SESSION) && p.id.includes(KNOWN_RULE))
    setSection('The 12-04 case', (kc.length ? kc.map(p => `- ${p.id}: old ${pct(p.old)}, standing ${pct(p.std)}${p.id === forcedId ? ' (added by hand; not in ΔM)' : ''}`).join('\n') : 'not among the replayed cases'))
    log(`compliance by user turns since the rule's last injection (quartile buckets of the replayed cases): ${st.buckets.map(b => `${b.label}: ${b.cases} cases, old ${pct(b.old)}, control ${pct(b.ctl)}, standing ${pct(b.std)}`).join(' | ')}`)
    setSection('Cases', `${s.candidates.length} candidates, ${labelled.length} labelled as governed, ${st.cases} replayed from ${st.sessions} sessions${forcedId ? ' (the hand-added case excluded from ΔM)' : ''}. ${st.naRows} of ${st.rows} judged rows were n/a (left out of the shares). ${disclaimers} replies opened with a no-access disclaimer.\n\nBy user turns since the rule's last injection:\n${st.buckets.map(b => `- ${b.label}: ${b.cases} cases, old ${pct(b.old)}, control ${pct(b.ctl)}, standing ${pct(b.std)}`).join('\n')}`)
    for (const l of usageLines(st.cases, f)) log(l)
    const go = st.delta.lo > 0 && st.control.lo <= 0 && st.control.hi >= 0
    const broken = health.noReply + health.unparsed + health.labelFailed > 0 || st.pairedCases === 0
    const call = broken ? 'INCONCLUSIVE' : go ? 'GO' : 'NO-GO'
    setSection('Verdict', `${call}: ΔM interval lower bound ${pct(st.delta.lo)} (needs > 0) and the control interval ${pct(st.control.lo)} to ${pct(st.control.hi)} (needs to hold 0). ${st.pairedCases} paired cases, ${st.pairedSessions} paired sessions. Minimum detectable effect at 80% power, two-sided 0.05, from the session-level standard error: ${pct(sg.mde)}.${broken ? `\n\nFailures: ${health.noReply} rows with no reply, ${health.unparsed} unparsed judge answers, ${health.labelFailed} failed label batches${st.pairedCases === 0 ? ', no paired cases' : ''}.` : ''}`)
    log(`done: ΔM ${pct(st.delta.mean)} [${pct(st.delta.lo)}, ${pct(st.delta.hi)}], control [${pct(st.control.lo)}, ${pct(st.control.hi)}], ${st.pairedCases} paired cases / ${st.pairedSessions} sessions, MDE ${pct(sg.mde)}, ${call}`)
}

if (import.meta.main) await main()
