// app/src/editor/aiLineMarks.ts: which lines of a note are drawn as ai's, from the characters that are.
import type { ChangeSet, Text } from '@codemirror/state'
import { isTelling, leadOf, saidIn } from '../../../core/src/aiLines/spans'

/** Characters `from`..`to` of the note. Lists of these are in order and do not touch. */
export type AiSpan = { from: number; to: number }

export function joinSpans(spans: readonly AiSpan[]): AiSpan[] {
    const out: AiSpan[] = []
    for (const s of [...spans].sort((a, b) => a.from - b.from)) {
        const last = out[out.length - 1]
        if (last && s.from <= last.to) last.to = Math.max(last.to, s.to)
        else if (s.to > s.from) out.push({ from: s.from, to: s.to })
    }
    return out
}

const without = (spans: readonly AiSpan[], from: number, to: number): AiSpan[] =>
    spans.flatMap(s => (to <= s.from || from >= s.to ? [s] : [{ from: s.from, to: from }, { from: to, to: s.to }].filter(p => p.to > p.from)))

/** The spans after an edit of the person's: what is typed is theirs, inside a line of ai's too. */
export function spansAfter(spans: readonly AiSpan[], changes: ChangeSet): AiSpan[] {
    let out = spans.map(s => ({ from: changes.mapPos(s.from, 1), to: changes.mapPos(s.to, -1) })).filter(s => s.to > s.from)
    changes.iterChanges((_a, _b, from, to) => (out = without(out, from, to)))
    return out
}

export const spansOutside = (doc: Text, spans: readonly AiSpan[], lines: readonly number[]): AiSpan[] =>
    lines.reduce<AiSpan[]>((left, n) => (n > doc.lines ? left : without(left, doc.line(n).from, doc.line(n).to)), [...spans])

/** The ai's parts of lines that an edit changed or took out, by the text of the line, the newest last. */
export type Gone = Map<string, AiSpan[]>
const MAX_GONE = 1000

/** Remembers the lines of ai's in `doc` that `changes` touches, as they were. */
export function keepGone(gone: Gone, doc: Text, spans: readonly AiSpan[], changes: ChangeSet): void {
    changes.iterChanges((from, to) => {
        const [first, last] = [doc.lineAt(from), doc.lineAt(to)]
        let next = spans.findIndex(s => s.to > first.from)
        if (next === -1) return
        for (let n = first.number; n <= last.number; n++) {
            const line = doc.line(n)
            while (next < spans.length && spans[next]!.to <= line.from) next++
            const own: AiSpan[] = []
            for (let i = next; i < spans.length && spans[i]!.from < line.to; i++)
                own.push({ from: Math.max(spans[i]!.from - line.from, 0), to: Math.min(spans[i]!.to, line.to) - line.from })
            if (own.length === 0 || !/[\p{L}\p{N}]/u.test(line.text)) continue
            gone.delete(line.text)
            gone.set(line.text, own)
        }
    })
    for (const text of gone.keys()) {
        if (gone.size <= MAX_GONE) break
        gone.delete(text)
    }
}

/** The ai's parts of the lines that `changes` put back in `doc`. But for an undo, only a line told from others by what it
 *  says counts, and never one that is typed. */
export function broughtBack(gone: Gone, doc: Text, changes: ChangeSet, isUndo: boolean): AiSpan[] {
    const back: AiSpan[] = []
    if (gone.size === 0) return back
    changes.iterChanges((_a, _b, from, to) => {
        if (!isUndo && to - from < 2) return
        for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
            const line = doc.line(n)
            const own = gone.get(line.text)
            if (own && (isUndo || isTelling(line.text))) for (const s of own) back.push({ from: line.from + s.from, to: line.from + s.to })
        }
    })
    return back
}

/** The numbers of the lines after line `skip` (the end of the frontmatter) that are ai's: more than half of what
 *  they say (core's `saidIn`). `isWhole`: no other line says anything. */
export function linesOfAi(doc: Text, spans: readonly AiSpan[], skip: number): { lines: number[]; isWhole: boolean } {
    const lines: number[] = []
    let others = 0
    let next = 0
    for (let n = skip + 1; n <= doc.lines; n++) {
        const line = doc.line(n)
        if (line.text.trim() === '') continue
        while (next < spans.length && spans[next]!.to <= line.from) next++
        const first = spans[next]
        if (first && first.from <= line.from && first.to >= line.to) {
            lines.push(n)
            continue
        }
        let own = 0
        let all = 0
        if (next < spans.length && spans[next]!.from < line.to) {
            const said = saidIn(line.text)
            all = said.reduce((a, b) => a + b, 0)
            for (let i = next; i < spans.length && spans[i]!.from < line.to; i++)
                for (let c = Math.max(spans[i]!.from, line.from); c < Math.min(spans[i]!.to, line.to); c++) own += said[c - line.from]!
        }
        if (own * 2 > all) lines.push(n)
        else others++
    }
    return { lines, isWhole: lines.length > 0 && others === 0 }
}

/** Where the underline of a line starts and ends in it; the same place for a line with no words. */
export function underlined(text: string): { from: number; to: number } {
    const to = text.trimEnd().length
    return { from: Math.min(leadOf(text), to), to }
}
