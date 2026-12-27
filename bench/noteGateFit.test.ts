import { expect, test } from 'bun:test'
import type { NoteEvidence } from '../core/src/noteGate'
import { noteProbability } from '../core/src/noteGate'
import { coverageOf, fitNoteGate, gateArm, meanChars, rankerArm, scoreArm } from './noteGateFit'
import type { Candidate, PromptRow } from './noteGateFit'

const evidence = (promptCosine: number, chars = 1000): NoteEvidence => ({
    promptCosine, contextCosine: 0.4, promptBackground: 0.5, contextBackground: 0.5, promptWords: 0, contextWords: 0, promptTerms: 4, hasContext: true, type: 'fact', chars,
})
const cand = (name: string, cosine: number, over: Partial<Candidate> = {}): Candidate => ({ name, evidence: evidence(cosine), opened: false, ruleChars: 0, ...over })
const row = (over: Partial<PromptRow>): PromptRow => ({
    session: 's', line: 0, at: 0, compacted: false, ranker: { names: [], cut: [], chars: 0 }, candidates: [], ...over,
})
const S = new Set(['s'])
const byCosine = gateArm(c => c.evidence.promptCosine, 0.7)

test('a note sent once stays in context until a compaction, and is not sent twice', () => {
    const c = [cand('a', 0.9)]
    const rows = [row({ line: 1, candidates: c }), row({ line: 2, candidates: c, grades: { a: 2 } }), row({ line: 3, compacted: true, candidates: [cand('a', 0.1)], grades: { a: 2 } })]
    const s = scoreArm(rows, S, byCosine)
    expect(s.map(x => x.there)).toEqual([0, 1, 0])
    expect(s.map(x => x.chars > 0)).toEqual([true, false, false])
    expect(coverageOf(s)).toBe(0.5)
})

test('a note the agent opened itself is neither sent nor counted as needed, for either arm', () => {
    const rows = [row({ candidates: [cand('a', 0.9, { opened: true }), cand('b', 0.8)], ranker: { names: ['b'], cut: [], chars: 900 }, grades: { a: 2, b: 2 } })]
    for (const arm of [byCosine, rankerArm]) expect(scoreArm(rows, S, arm)[0]).toMatchObject({ needed: 1, there: 1 })
})

test('a preference note costs its standing rule line on every later prompt that needs it', () => {
    const rows = [row({ line: 1, candidates: [cand('p', 0.9, { ruleChars: 100 })] }), row({ line: 2, candidates: [cand('p', 0.9, { ruleChars: 100 })] }), row({ line: 3, candidates: [cand('p', 0.2, { ruleChars: 100 })] })]
    const [first, second, third] = scoreArm(rows, S, byCosine).map(x => x.chars)
    expect(first).toBeGreaterThan(1000)
    expect(second! - 100).toBeGreaterThan(0)
    expect(third).toBe(0)
})

test('the gate arm packs as recall does: every pick gets an excerpt, a note too long to be whole is cut and not counted', () => {
    const big: Candidate = { name: 'big', evidence: evidence(0.95, 9000), opened: false, ruleChars: 0 }
    const r = row({ candidates: [big, cand('a', 0.9), cand('b', 0.1)], grades: { big: 2, a: 2 } })
    expect(byCosine(r, new Map(), new Set())).toMatchObject({ names: ['big', 'a'], cut: ['big'] })
    expect(scoreArm([r], S, byCosine)[0]).toMatchObject({ needed: 2, there: 1 })
})

test('the fit learns what marks a needed note, stays within the budget, and is scored on the newest chats only', () => {
    const rows: PromptRow[] = Array.from({ length: 40 }, (_, i) => {
        const hot = i % 2 === 0
        return row({
            session: `s${String(i).padStart(2, '0')}`, at: i,
            candidates: [cand('hit', hot ? 0.8 + (i % 5) / 100 : 0.5), cand('miss', 0.45 + (i % 7) / 100)],
            grades: { hit: hot ? 2 : 0, miss: 0 },
            ranker: { names: ['miss'], cut: [], chars: 900 },
        })
    })
    const { model, report } = fitNoteGate(rows, 900, [], 200)
    expect(noteProbability(evidence(0.82), model)).toBeGreaterThan(model.threshold)
    expect(noteProbability(evidence(0.48), model)).toBeLessThan(noteProbability(evidence(0.82), model))
    expect([...report.split.test]).toEqual(['s32', 's33', 's34', 's35', 's36', 's37', 's38', 's39'])
    expect(report.heldOut).toMatchObject({ ranker: { coverage: 0 }, gate: { coverage: 1 } })
    const tune = new Set([...report.split.train, ...report.split.validation])
    expect(meanChars(scoreArm(rows, tune, gateArm(c => noteProbability(c.evidence, model), model.threshold)))).toBeLessThanOrEqual(900)
})
