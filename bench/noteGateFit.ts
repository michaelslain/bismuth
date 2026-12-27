// Fitting and scoring the note gate (core/src/noteGate.ts) on graded prompts. Pure; bench/noteGateReplay.ts
// collects the rows, grades them and calls this.
import { NOTE_FEATURES, noteFeatures, noteProbability } from '../core/src/noteGate'
import type { NoteEvidence, NoteGateModel } from '../core/src/noteGate'
import { PACK_LIMITS } from '../memory/src/pack'
import { bootstrapDraws, bootstrapInterval, splitSessions } from './gateEval'
import type { Split } from './gateEval'
import { RIDGE_GRID, fitLogistic } from './fitSourceGate'

/** 2 = the reply needed the note, 1 = related, 0 = not relevant. */
export type Grade = 0 | 1 | 2
export type Candidate = {
    name: string
    evidence: NoteEvidence
    /** The agent had opened the file itself. */
    opened: boolean
    /** Length of the note's line under `# Standing rules`, which a later prompt that needs it repeats once a
     *  preference note was shown; 0 for any other note. */
    ruleChars: number
}
/** One real prompt, in the order its chat ran. */
export type PromptRow = {
    session: string
    /** Line of the prompt in the log: with `session`, the row's id. */
    line: number
    at: number
    /** The chat was compacted since the prompt before, so nothing sent earlier is still in context. */
    compacted: boolean
    /** What the ranker (no gate) sent, and the size of its block. */
    ranker: Sent
    candidates: Candidate[]
    grades?: Record<string, Grade>
}
export const rowId = (r: Pick<PromptRow, 'session' | 'line'>): string => `${r.session}:${r.line}`

/** Envelope, banner and heading of a block, and the heading and path of one note: what a pick costs beside its body. */
const BLOCK_CHARS = 560
const NOTE_CHARS = 130

/** `cut`: the names sent as an excerpt, not whole. */
export type Sent = { names: string[]; cut: string[]; chars: number }
/** `held`: notes still in context, true when whole. `rules`: the preference notes shown so far, which a compaction does not clear. */
export type Arm = (row: PromptRow, held: ReadonlyMap<string, boolean>, rules: Set<string>) => Sent

export const rankerArm: Arm = r => r.ranker

export const gateArm =
    (probability: (c: Candidate) => number, threshold: number): Arm =>
    (r, held, rules) => {
        const names: string[] = []
        const cut: string[] = []
        let chars = BLOCK_CHARS
        const picks = r.candidates
            .map(c => ({ c, p: probability(c) }))
            .filter(({ c, p }) => p >= threshold && !c.opened && !held.has(c.name))
            .sort((a, b) => b.p - a.p)
        // as packRecall does: an excerpt for every pick, then whole notes, best first, in the room left
        const sent = picks.slice(0, PACK_LIMITS.prompt.maxNotes).map(({ c }) => {
            const whole = c.evidence.chars + NOTE_CHARS
            return { name: c.name, whole, excerpt: Math.min(whole, PACK_LIMITS.prompt.perNoteChars) }
        })
        for (const s of sent) chars += s.excerpt
        for (const s of sent) {
            names.push(s.name)
            if (chars + s.whole - s.excerpt <= PACK_LIMITS.prompt.budgetChars) chars += s.whole - s.excerpt
            else cut.push(s.name)
        }
        let ruleChars = 0
        for (const c of r.candidates) if (rules.has(c.name) && !names.includes(c.name) && probability(c) >= threshold) ruleChars += c.ruleChars
        for (const { c } of picks) if (c.ruleChars && names.includes(c.name)) rules.add(c.name)
        const block = names.length ? chars : ruleChars ? BLOCK_CHARS : 0
        return { names, cut, chars: block + ruleChars }
    }

export type Scored = { session: string; graded: boolean; needed: number; there: number; chars: number }

/** Replay whole chats: a note sent once stays in context until a compaction, and is there when it was sent whole. A needed note the agent had
 *  opened itself is in context whatever the arm does, so it counts for none. */
export function scoreArm(rows: PromptRow[], sessions: ReadonlySet<string>, arm: Arm): Scored[] {
    const out: Scored[] = []
    const heldOf = new Map<string, Map<string, boolean>>()
    const rulesOf = new Map<string, Set<string>>()
    for (const r of rows) {
        if (!sessions.has(r.session)) continue
        let held = heldOf.get(r.session)
        if (!held || r.compacted) heldOf.set(r.session, (held = new Map()))
        let rules = rulesOf.get(r.session)
        if (!rules) rulesOf.set(r.session, (rules = new Set()))
        const sent = arm(r, held, rules)
        for (const n of sent.names) held.set(n, !sent.cut.includes(n))
        const opened = new Set(r.candidates.filter(c => c.opened).map(c => c.name))
        const needed = Object.entries(r.grades ?? {}).filter(([n, g]) => g === 2 && !opened.has(n))
        out.push({
            session: r.session,
            graded: !!r.grades,
            needed: needed.length,
            there: needed.filter(([n]) => held.get(n)).length,
            chars: sent.chars,
        })
    }
    return out
}

export const coverageOf = (s: Scored[]): number => s.reduce((a, x) => a + x.there, 0) / Math.max(1, s.reduce((a, x) => a + x.needed, 0))
export const meanChars = (s: Scored[]): number => s.reduce((a, x) => a + x.chars, 0) / Math.max(1, s.length)

/** The lowest threshold whose mean block size over `sessions` stays within `budget` characters. */
export function thresholdFor(rows: PromptRow[], sessions: ReadonlySet<string>, probability: (c: Candidate) => number, budget: number): number {
    const p = new Map(rows.filter(r => sessions.has(r.session)).flatMap(r => r.candidates.map(c => [c, probability(c)] as const)))
    let lo = 0
    let hi = 1
    for (let i = 0; i < 24; i++) {
        const t = (lo + hi) / 2
        if (meanChars(scoreArm(rows, sessions, gateArm(c => p.get(c) ?? 0, t))) > budget) lo = t
        else hi = t
    }
    return hi
}

/** One graded note: what the gate saw, and whether the reply needed it. */
export type Example = { e: NoteEvidence; y: number }
const examples = (rows: PromptRow[], sessions: ReadonlySet<string>): Example[] =>
    rows
        .filter(r => r.grades && sessions.has(r.session))
        .flatMap(r => r.candidates.filter(c => !c.opened && r.grades![c.name] !== undefined).map(c => ({ e: c.evidence, y: r.grades![c.name] === 2 ? 1 : 0 })))

const vector = (e: NoteEvidence): number[] => {
    const x = noteFeatures(e)
    return NOTE_FEATURES.map(f => x[f])
}

const modelOf = (rows: Example[], ridge: number): NoteGateModel => {
    const m = fitLogistic(rows.map(r => vector(r.e)), rows.map(r => r.y), ridge)
    return { version: 1, weights: Object.fromEntries(NOTE_FEATURES.map((f, i) => [f, m.weights[i]!])) as NoteGateModel['weights'], bias: m.bias, threshold: 1, fitOn: {} }
}

const logLoss = (rows: Example[], m: NoteGateModel): number =>
    rows.reduce((a, r) => {
        const p = Math.min(1 - 1e-6, Math.max(1e-6, noteProbability(r.e, m)))
        return a - Math.log(r.y ? p : 1 - p)
    }, 0) / Math.max(1, rows.length)

export type FitReport = {
    split: Split
    budget: number
    ridge: number
    heldOut: { ranker: { coverage: number; chars: number }; gate: { coverage: number; chars: number }; gain: { mean: number; lo: number; hi: number }; needed: number }
}

/** Fit on the oldest chats, pick the ridge on the next ones and the threshold on both (mean block size no
 *  larger than `budget`, or the ranker's own there), then score both arms on the newest chats. `extra`
 *  are examples from another memory, added to every fit so the weights do not read one vault's size
 *  as a law; they never choose the ridge or the threshold. */
export function fitNoteGate(rows: PromptRow[], budget?: number, extra: Example[] = [], draws = 3000): { model: NoteGateModel; report: FitReport } {
    const starts = new Map<string, number>()
    for (const r of rows) starts.set(r.session, Math.min(starts.get(r.session) ?? Infinity, r.at))
    const split = splitSessions(starts)
    const tune = new Set([...split.train, ...split.validation])
    const train = examples(rows, split.train)
    const validation = examples(rows, split.validation)
    let ridge = RIDGE_GRID[0]!
    let best = Infinity
    for (const l of RIDGE_GRID) {
        const loss = logLoss(validation, modelOf([...train, ...extra], l))
        if (loss < best) [best, ridge] = [loss, l]
    }
    const model = modelOf([...train, ...validation, ...extra], ridge)
    const p = (c: Candidate) => noteProbability(c.evidence, model)
    const room = budget ?? meanChars(scoreArm(rows, tune, rankerArm))
    model.threshold = thresholdFor(rows, tune, p, room)
    const ranker = scoreArm(rows, split.test, rankerArm)
    const gate = scoreArm(rows, split.test, gateArm(p, model.threshold))
    const byChat = new Map<string, { d: number; n: number }[]>()
    ranker.forEach((r, i) => {
        if (r.graded) byChat.set(r.session, [...(byChat.get(r.session) ?? []), { d: gate[i]!.there - r.there, n: r.needed }])
    })
    const chats = [...byChat.values()]
    const gain = bootstrapInterval(
        chats,
        sample => {
            const all = sample.flat()
            return all.reduce((a, x) => a + x.d, 0) / Math.max(1, all.reduce((a, x) => a + x.n, 0))
        },
        bootstrapDraws(chats.length, draws, 7),
    )
    const heldOut = {
        ranker: { coverage: coverageOf(ranker), chars: meanChars(ranker) },
        gate: { coverage: coverageOf(gate), chars: meanChars(gate) },
        gain: { mean: gain.mean, lo: gain.lo, hi: gain.hi },
        needed: ranker.reduce((a, x) => a + x.needed, 0),
    }
    return { model, report: { split, budget: room, ridge, heldOut } }
}
