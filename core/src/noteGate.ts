// The learned note gate: which memory notes a prompt needs. A logistic model over cheap evidence for
// every note (its cosine to the prompt and to the conversation, the words it shares with each, what
// kind of note it is), its weights, bias and the one operating point (`threshold`) all fit by
// `bench/noteGateReplay.ts` on graded prompts; nothing here is a hand-picked cutoff. Pure: no
// framework, file or model imports.
import { tokenize } from '@bismuth/memory'
import type { MemoryNote, RecallIndex } from '@bismuth/memory'
import bundled from './noteGateModel.json'

/** Fewer vectors than this have no background level to read a match against. */
export const MIN_VECTORS = 10

export type NoteEvidence = {
    /** Best chunk's cosine to the prompt, and to the conversation so far. */
    promptCosine: number
    contextCosine: number
    /** The memory's mean cosine to the same two texts: the level a note unrelated to them reaches. */
    promptBackground: number
    contextBackground: number
    /** False on a chat's first message: the two context cosines then say nothing. */
    hasContext: boolean
    /** Summed BM25 of the words shared with each text, a word found in one note only weighing 1. */
    promptWords: number
    contextWords: number
    /** Distinct content words in the prompt. */
    promptTerms: number
    type: string
    chars: number
}

/** The model's inputs, in the order the fit writes them. */
export const NOTE_FEATURES = [
    'promptCosine',
    'promptMargin',
    'contextMargin',
    'hasContext',
    'promptWords',
    'contextWords',
    'preference',
    'daily',
    'hub',
    'logChars',
    'logPromptTerms',
] as const

export type NoteFeature = (typeof NOTE_FEATURES)[number]

export function noteFeatures(e: NoteEvidence): Record<NoteFeature, number> {
    return {
        promptCosine: e.promptCosine,
        promptMargin: e.promptCosine - e.promptBackground,
        contextMargin: e.hasContext ? e.contextCosine - e.contextBackground : 0,
        hasContext: e.hasContext ? 1 : 0,
        promptWords: e.promptWords / Math.sqrt(Math.max(1, e.promptTerms)),
        contextWords: e.contextWords,
        preference: e.type === 'preference' ? 1 : 0,
        // records of what happened, not distilled facts
        daily: e.type === 'daily' || e.type === 'auto' ? 1 : 0,
        hub: e.type === 'hub' ? 1 : 0,
        logChars: Math.log1p(e.chars),
        logPromptTerms: Math.log1p(e.promptTerms),
    }
}

export type NoteGateModel = {
    version: number
    weights: Record<NoteFeature, number>
    bias: number
    /** Minimum probability that injects. */
    threshold: number
    fitOn: Record<string, unknown>
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** A model read from JSON, or null when any number is missing, non-finite or out of range. */
export function parseNoteGateModel(raw: unknown): NoteGateModel | null {
    const r = raw as Partial<NoteGateModel> | null
    if (!r || typeof r !== 'object' || !r.weights || typeof r.weights !== 'object') return null
    if (!finite(r.version) || !finite(r.bias) || !finite(r.threshold) || r.threshold <= 0 || r.threshold > 1) return null
    for (const name of NOTE_FEATURES) if (!finite(r.weights[name])) return null
    return r as NoteGateModel
}

/** The committed `noteGateModel.json`; null = recall ranks notes without the gate. */
export function loadNoteGateModel(raw: unknown = bundled): NoteGateModel | null {
    return parseNoteGateModel(raw)
}

export function noteProbability(e: NoteEvidence, m: NoteGateModel): number {
    const x = noteFeatures(e)
    let z = m.bias
    for (const name of NOTE_FEATURES) z += m.weights[name] * x[name]
    return 1 / (1 + Math.exp(-z))
}

const K1 = 1.2
const B = 0.75

/** Summed BM25 per note (by its place in the index) for the distinct content words of `text`. */
function wordScores(index: RecallIndex, text: string): { scores: Map<number, number>; terms: number } {
    const terms = new Set(tokenize(text))
    const count = index.notes.length
    const rarest = Math.log(1 + (count - 0.5) / 1.5)
    const scores = new Map<number, number>()
    for (const term of terms) {
        const docs = index.postings.get(term)
        if (!docs) continue
        const idf = Math.log(1 + (count - docs.size + 0.5) / (docs.size + 0.5)) / rarest
        for (const [doc, tf] of docs) {
            const norm = K1 * (1 - B + (B * index.lengths[doc]!) / index.avgLength)
            scores.set(doc, (scores.get(doc) ?? 0) + (idf * tf) / (tf + norm))
        }
    }
    return { scores, terms: terms.size }
}

/** The mean cosine, or null when fewer than `MIN_VECTORS` notes have one. */
function backgroundOf(cosines: Map<string, number>): number | null {
    if (cosines.size < MIN_VECTORS) return null
    let sum = 0
    for (const c of cosines.values()) sum += c
    return sum / cosines.size
}

/** Evidence for every note of the index. `cosines` hold every note that has a vector; a note without
 *  one yet (just written) reads as background, so its words alone speak for it; `context` is null
 *  when the chat has only begun. Returns null with too few vectors to tell a match from the background. */
export function noteEvidence(
    index: RecallIndex,
    q: { prompt: string; context: string },
    cosines: { prompt: Map<string, number>; context: Map<string, number> | null },
): { note: MemoryNote; evidence: NoteEvidence }[] | null {
    const promptBackground = backgroundOf(cosines.prompt)
    const contextBackground = cosines.context ? backgroundOf(cosines.context) : 0
    if (promptBackground === null || contextBackground === null) return null
    const prompt = wordScores(index, q.prompt)
    const context = wordScores(index, q.context)
    return index.notes.map((note, i) => ({
        note,
        evidence: {
            promptCosine: cosines.prompt.get(note.name) ?? promptBackground,
            contextCosine: cosines.context?.get(note.name) ?? contextBackground,
            promptBackground,
            contextBackground,
            hasContext: cosines.context !== null,
            promptWords: prompt.scores.get(i) ?? 0,
            contextWords: context.scores.get(i) ?? 0,
            promptTerms: prompt.terms,
            type: note.frontmatter.type,
            chars: note.content.length,
        },
    }))
}
