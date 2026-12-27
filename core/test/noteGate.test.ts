import { expect, test } from 'bun:test'
import { buildRecallIndex } from '@bismuth/memory'
import type { MemoryNote } from '@bismuth/memory'
import { NOTE_FEATURES, loadNoteGateModel, noteEvidence, noteFeatures, noteProbability, parseNoteGateModel } from '../src/noteGate'
import type { NoteGateModel } from '../src/noteGate'
import { createRecallService } from '../src/memoryRecall'
import type { NoteGateRow, RecallDeps } from '../src/memoryRecall'

const note = (name: string, content: string, type = 'fact'): MemoryNote =>
    ({ name, content, backlinks: [], frontmatter: { type, tags: [], created: '2026-01-01', updated: '2026-01-01' } }) as unknown as MemoryNote
const filler = Array.from({ length: 12 }, (_, i) => note(`f${i}`, `filler${i} words`))
const notes = [note('lease', 'the lease ends in may and rent is due monthly'), note('tax', 'estimated tax payments'), ...filler]
/** Every note at the background level but the named ones. */
const cosines = (over: Record<string, number> = {}) => new Map(notes.map(n => [n.name, over[n.name] ?? 0.4]))

test('the committed model parses, and a broken one is null, never a gate that lets everything in', () => {
    const m = loadNoteGateModel()!
    expect(m).not.toBeNull()
    expect(m.fitOn).toHaveProperty('graded')
    const bad = (over: object) => parseNoteGateModel({ ...m, ...over })
    expect(bad({ threshold: 0 })).toBeNull()
    expect(bad({ bias: Number.NaN })).toBeNull()
    for (const f of NOTE_FEATURES) expect(bad({ weights: { ...m.weights, [f]: undefined } })).toBeNull()
    expect(parseNoteGateModel(null)).toBeNull()
})

test('evidence: words weigh by rarity, cosine is read against the mean, a note without a vector reads as background', () => {
    const c = cosines({ lease: 0.8 })
    c.delete('tax')
    const rows = noteEvidence(buildRecallIndex(notes), { prompt: 'when does the lease end', context: '' }, { prompt: c, context: null })!
    const of = (n: string) => rows.find(r => r.note.name === n)!.evidence
    expect(of('lease').promptWords).toBeGreaterThan(0)
    expect(of('lease').contextWords).toBe(0)
    expect(noteFeatures(of('lease')).promptMargin).toBeCloseTo(0.8 - (0.8 + 12 * 0.4) / 13)
    expect(noteFeatures(of('tax')).promptMargin).toBe(0)
    expect(noteFeatures(of('lease'))).toMatchObject({ contextMargin: 0, hasContext: 0 })
    const m = loadNoteGateModel()!
    expect(noteProbability(of('lease'), m)).toBeGreaterThan(noteProbability(of('tax'), m))
})

test('evidence: fewer than ten vectors have no background level, so there is no verdict', () => {
    const few = new Map([...cosines()].slice(0, 9))
    expect(noteEvidence(buildRecallIndex(notes), { prompt: 'lease', context: '' }, { prompt: few, context: null })).toBeNull()
})

/** Passes a note exactly when its cosine to the prompt reaches 0.7. */
const cosineOnly: NoteGateModel = {
    version: 1,
    weights: { ...(Object.fromEntries(NOTE_FEATURES.map(f => [f, 0])) as NoteGateModel['weights']), promptCosine: 100 },
    bias: -70,
    threshold: 0.5,
    fitOn: {},
}
const service = (scores: () => Map<string, number>, over: Partial<RecallDeps> = {}) => {
    const asked: string[][] = []
    const calls = { semantic: 0, rerank: 0 }
    const svc = createRecallService({
        memoryDir: () => '/vault/.daemon/memory',
        settings: () => ({ enabled: true, midTurn: true, semantic: true }),
        embedder: () => ({ embed: async () => [], dispose() {} }),
        loadNotes: async () => notes,
        noteGate: cosineOnly,
        noteCosines: async (_e, queries) => (asked.push(queries), queries.map(() => scores())),
        semanticScores: async () => (calls.semantic++, undefined),
        reranker: () => ({ rerank: async (_q, p) => (calls.rerank++, p.map(() => 5)), dispose() {} }),
        vault: '/vault',
        ...over,
    })
    return { svc, asked, calls }
}
const prompt = (text: string, over = {}) => ({ mode: 'prompt' as const, sessionId: 's', prompt: text, ...over })

test('a prompt gets the notes the gate accepts, whole and once a session, without the ranker or the cross-encoder', async () => {
    const { svc, asked, calls } = service(() => cosines({ tax: 0.9 }))
    // the words name the lease; the gate decides, not the word match
    const r = await svc.recall(prompt('lease rent'))
    expect(r.injected).toEqual(['tax'])
    expect(r.semantic).toBe(true)
    expect(r.context).toContain('estimated tax payments')
    expect(asked).toEqual([['lease rent']])
    expect(calls).toEqual({ semantic: 0, rerank: 0 })
    expect((await svc.recall(prompt('lease rent'))).injected).toEqual([])
})

test('a note the agent opened itself is not sent; the trace says so; a compaction brings it back', async () => {
    const rows: NoteGateRow[] = []
    const read = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: '/vault/.daemon/memory/tax.md' } }] } }
    const result = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content: '     1\testimated tax payments' }] } }
    let entries: unknown[] = [read, result]
    const { svc } = service(() => cosines({ tax: 0.9, lease: 0.8 }), {
        readTranscript: async () => entries as never,
        noteGateTrace: r => (rows.length = 0, rows.push(...r)),
    })
    expect((await svc.recall(prompt('money', { transcriptPath: '/t.jsonl' }))).injected).toEqual(['lease'])
    expect(rows.find(r => r.name === 'tax')).toMatchObject({ opened: true, sent: false })
    entries = [read, result, { type: 'system', subtype: 'compact_boundary' }]
    expect((await svc.recall(prompt('money', { sessionId: 's2', transcriptPath: '/t.jsonl' }))).injected).toEqual(['tax', 'lease'])
})

test('no cosines in time: the words rank the notes, with no second wait for the embedder', async () => {
    const { svc, calls } = service(() => cosines(), { noteCosines: async () => undefined })
    expect((await svc.recall(prompt('lease rent'))).injected).toEqual(['lease'])
    expect(calls.semantic).toBe(0)
})

test('a memory too small for a background level, a missing model or another mode keeps the ranker', async () => {
    const small = service(() => new Map([['lease', 0.9]]))
    expect((await small.svc.recall(prompt('lease rent'))).injected).toEqual(['lease'])
    expect(small.calls.semantic).toBe(1)
    const closed = service(() => cosines({ tax: 0.9 }), { noteGate: null })
    expect((await closed.svc.recall(prompt('lease rent'))).injected).toEqual(['lease'])
    const sub = service(() => cosines({ tax: 0.9 }))
    expect((await sub.svc.recall({ mode: 'subagent', sessionId: 's', agentId: 'a', prompt: 'lease rent' })).injected).toEqual(['lease'])
    expect(sub.asked).toEqual([])
})

test('with a conversation behind it, a prompt is read against that too', async () => {
    const said = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'the lease ends in may' }] } }
    const rows: NoteGateRow[] = []
    const { svc, asked } = service(() => cosines(), { readTranscript: async () => [said] as never, noteGateTrace: r => rows.push(...r) })
    await svc.recall(prompt('ok do it', { transcriptPath: '/t.jsonl' }))
    expect(asked[0]).toHaveLength(2)
    expect(asked[0]![1]).toContain('lease')
    expect(rows.find(r => r.name === 'lease')!.evidence).toMatchObject({ hasContext: true, promptWords: 0 })
    expect(rows.find(r => r.name === 'lease')!.evidence.contextWords).toBeGreaterThan(0)
})

test('a preference already sent is restated as a standing rule only on a prompt that needs it', async () => {
    let scores = cosines({ tidy: 0.9 })
    const rule = { ...note('tidy', 'keep replies short', 'preference'), frontmatter: { type: 'preference', tags: [], description: 'short replies' } } as unknown as MemoryNote
    const { svc } = service(() => scores.set('tidy', scores.get('tidy') ?? 0.9), { loadNotes: async () => [...notes, rule] })
    expect((await svc.recall(prompt('explain the lease'))).injected).toEqual(['tidy'])
    const again = await svc.recall(prompt('explain the tax'))
    expect(again.injected).toEqual([])
    expect(again.context).toContain('- [[tidy]] — short replies')
    scores = cosines().set('tidy', 0.4)
    expect((await svc.recall(prompt('hello there'))).context).toBeNull()
})

test('a note with no vector yet is judged by its words', async () => {
    const code = note('gate-code', 'the gate code for the parking garage is on the fridge')
    const { svc } = service(() => cosines(), { loadNotes: async () => [...notes, code] })
    expect((await svc.recall(prompt('what was the gate code again for the parking garage'))).injected).toEqual(['gate-code'])
    expect((await svc.recall(prompt('and the weather', { sessionId: 'other' }))).injected).toEqual([])
})

test('a follow-up gets the section of a long note the conversation is about', async () => {
    const parts = Array.from({ length: 9 }, (_, i) => `## Part ${i}\n${`topic${i} release steps `.repeat(60)}`)
    const long = note('manual', parts.join('\n\n'))
    const said = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'next is topic7' }] } }
    const { svc } = service(() => cosines().set('manual', 0.9), { loadNotes: async () => [...notes, long], readTranscript: async () => [said] as never })
    const r = await svc.recall(prompt('yes go ahead', { transcriptPath: '/t.jsonl' }))
    expect(r.context).toContain('(excerpt)')
    expect(r.context).toContain('## Part 7')
    // a word every section holds does not hide what the conversation is about
    const again = await svc.recall(prompt('ok go ahead with the release', { sessionId: 's2', transcriptPath: '/t.jsonl' }))
    expect(again.context).toContain('## Part 7')
})

test('a note changed after the agent read it is sent again', async () => {
    const read = (text: string) => [
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', input: { file_path: '/vault/.daemon/memory/tax.md' } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content: text }] } },
    ]
    const ask = async (text: string) =>
        (await service(() => cosines({ tax: 0.9 }), { readTranscript: async () => read(text) as never }).svc.recall(prompt('my tax', { transcriptPath: '/t.jsonl' }))).injected
    expect(await ask('estimated tax payments')).toEqual([])
    expect(await ask('no tax this year')).toEqual(['tax'])
})

test('notes with no vector never push out what the gate picked, nor bring in the now and profile notes', async () => {
    const fresh = Array.from({ length: 5 }, (_, i) => note(`parking-${i}`, `parking spot ${i} for a guest`))
    const extra = [...fresh, note('now', 'parking today', 'now'), note('user-profile', 'parking permit', 'profile')]
    const { svc } = service(() => cosines({ lease: 0.9 }), { loadNotes: async () => [...notes, ...extra] })
    const sent = (await svc.recall(prompt('parking for a guest'))).injected
    expect(sent[0]).toBe('lease')
    expect(sent).toHaveLength(5)
    expect(sent.filter(n => n === 'now' || n === 'user-profile')).toEqual([])
})
