// Most-used files replay: would the session-start brain's most-used files list (core/src/usedFiles.ts) have named
// the file an agent went and fetched, on prompts today's injection missed?
//   bun bench/brainUsedReplay.ts --cases <recall replay cases.jsonl> --vault <dir> --brain <brain.txt without the list> [--test-share 0.3]
// A case is a labelled prompt of the recall replay (bench/recallReplay.ts): its labels are the vault files the agent
// fetched after it, and `hit` says whether prompt-time recall injected one. Today's injection covers a case when `hit`
// is set or a label's path is in the given brain. The list covers it when it names a label. Every list is built as of
// the start of the case's session, from evidence dated before it:
//   fetched  files agents fetched in earlier sessions (the replay's own labels)
//   edited   files the vault's backup history shows changing
//   both     the two, each weighed by its own total (what the brain ships)
// The window is fit on the earlier sessions (the train split) and scored on the later ones (the test split), with a
// paired bootstrap over test sessions. The cases hold the user's prompts; this reads only their labels, times and hit
// flags, and prints counts.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { formatUsedFiles, rankUsedFiles, USED_BUDGET_CHARS, type UseEvent } from '../core/src/usedFiles'
import { useTarget } from '../core/src/usedFilesEvidence'
import { isVaultFile } from '../core/src/toolPaths'

const arg = (k: string) => {
    const i = process.argv.indexOf(k)
    return i >= 0 ? process.argv[i + 1] : undefined
}
const casesPath = arg('--cases')
const vault = arg('--vault')
const brainPath = arg('--brain')
const testShare = Number(arg('--test-share') ?? 0.3)
if (!casesPath || !vault || !brainPath) {
    console.error('usage: bun bench/brainUsedReplay.ts --cases <cases.jsonl> --vault <dir> --brain <brain.txt> [--test-share 0.3]')
    process.exit(1)
}

type Case = { session: string; at: number; labels: string[]; hit: boolean }
type Raw = { session: string; at: string; labels?: string[]; hit?: boolean }
const pathOf = (key: string) => key.replace(/^(note|pdf|image):/, '')
const all: Case[] = readFileSync(casesPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as Raw)
    .filter(c => Array.isArray(c.labels) && c.labels.some(k => !k.startsWith('docs:')))
    .map(c => ({
        session: c.session,
        at: Date.parse(c.at),
        labels: c.labels!.filter(k => !k.startsWith('docs:')).map(pathOf),
        hit: !!c.hit,
    }))

const sessionStart = new Map<string, number>()
for (const c of all) sessionStart.set(c.session, Math.min(sessionStart.get(c.session) ?? Infinity, c.at))
const sessions = [...sessionStart.entries()].sort((a, b) => a[1] - b[1]).map(([s]) => s)
const trainSessions = new Set(sessions.slice(0, Math.floor(sessions.length * (1 - testShare))))

const fetched: UseEvent[] = all.flatMap(c => c.labels.map(path => ({ path, at: c.at })))
const git = spawnSync('git', ['-C', vault, '-c', 'core.quotePath=false', 'log', '--name-only', '--format=@%ct'], {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
})
const edited: UseEvent[] = []
let t = 0
for (const line of git.stdout.split('\n')) {
    if (line.startsWith('@')) t = Number(line.slice(1)) * 1000
    else if (line && !line.split('/').some(s => s.startsWith('.')) && isVaultFile(line))
        edited.push({ path: useTarget(line), at: t })
}

const brain = readFileSync(brainPath, 'utf8')
const inBrain = (c: Case) => c.labels.some(p => brain.includes(p))
const todayCovers = (c: Case) => c.hit || inBrain(c)

type Arm = 'fetched' | 'edited' | 'both'
type Params = { arm: Arm; days: number; budget: number }

const memo = new Map<string, Set<string>>()
function listed(p: Params, session: string): Set<string> {
    const key = `${p.arm}|${p.days}|${p.budget}|${session}`
    const got = memo.get(key)
    if (got) return got
    // Events strictly before the session start, so the session never sees its own fetches.
    const asOf = sessionStart.get(session)! - 1
    const sources = p.arm === 'fetched' ? [fetched] : p.arm === 'edited' ? [edited] : [fetched, edited]
    const text = formatUsedFiles(rankUsedFiles(sources, { now: asOf, days: p.days }), p.budget)
    const out = new Set(text.split('\n').slice(1).map(l => l.slice(2)))
    memo.set(key, out)
    return out
}

const covered = (p: Params, c: Case) => todayCovers(c) || c.labels.some(l => listed(p, c.session).has(l))
const count = (p: Params, cases: Case[]) => cases.filter(c => covered(p, c)).length

// Paired bootstrap over test sessions of the gain in covered share.
function interval(p: Params, cases: Case[], draws = 2000): [number, number] {
    const bySession = new Map<string, Case[]>()
    for (const c of cases) bySession.set(c.session, [...(bySession.get(c.session) ?? []), c])
    const groups = [...bySession.values()]
    let seed = 1
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const diffs: number[] = []
    for (let d = 0; d < draws; d++) {
        let n = 0
        let gain = 0
        for (let i = 0; i < groups.length; i++)
            for (const c of groups[Math.floor(rnd() * groups.length)]!) {
                n++
                if (!todayCovers(c) && covered(p, c)) gain++
            }
        diffs.push(gain / Math.max(1, n))
    }
    diffs.sort((a, b) => a - b)
    return [diffs[Math.floor(draws * 0.025)]!, diffs[Math.floor(draws * 0.975)]!]
}

const train = all.filter(c => trainSessions.has(c.session))
const test = all.filter(c => !trainSessions.has(c.session))
const pct = (x: number) => (100 * x).toFixed(1)
console.log(`cases ${all.length} (train ${train.length}, test ${test.length}), sessions ${sessions.length}`)
console.log(`today covers: train ${train.filter(todayCovers).length}/${train.length}, test ${test.filter(todayCovers).length}/${test.length}`)
for (const budget of [500, USED_BUDGET_CHARS, 2000]) {
    for (const arm of ['fetched', 'edited', 'both'] as Arm[]) {
        let best: Params | null = null
        for (const days of [7, 14, 30, 60]) {
            const p = { arm, days, budget }
            if (!best || count(p, train) > count(best, train)) best = p
        }
        const s = count(best!, test)
        const [lo, hi] = interval(best!, test)
        const today = test.filter(todayCovers).length
        console.log(
            `budget ${budget} ${arm.padEnd(7)} fit days=${best!.days} | test ${today}/${test.length} → ${s}/${test.length} (+${pct((s - today) / test.length)} pts, 95% ${pct(lo)}..${pct(hi)})`,
        )
    }
}
