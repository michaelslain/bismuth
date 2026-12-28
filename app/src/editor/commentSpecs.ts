// app/src/editor/commentSpecs.ts
// What the editor draws for each comment of a note, as ranges of its text, and how a comment is written
// into it. comments.ts makes decorations and transactions of these.
import type { Text } from '@codemirror/state'
import type { NoteComment, TextChange } from '../../../core/src/noteComments'
import { scanFences } from './fences'

type Span = { from: number; to: number }

export type CommentDecoSpec =
    /** Raw syntax hidden with nothing in its place (an anchor's opening `==`). With `lines`, whole lines
     *  that take no room. */
    | { kind: 'hide'; from: number; to: number; lines?: true }
    /** The attached words: the accent wash. */
    | { kind: 'anchor'; from: number; to: number; n: number }
    /** Raw syntax replaced by the comment's `[n]` marker (the whole inline comment, or `==%%…%%`). With
     *  `lines`, whole lines that make one for it. */
    | { kind: 'glyph'; from: number; to: number; n: number; lines?: true }

type Drawn = Span & { lines?: true }

const LEAD = /^[ \t]*$/
const QUOTED = /^[ \t>]*$/

/** What of an opening mark is hidden. One on a line of its own takes the line with it, and the blank one
 *  under it. */
function openDrawn(doc: Text, mark: Span): Drawn {
    const line = doc.lineAt(mark.from)
    const words = doc.lineAt(mark.to)
    if (words.number === line.number) return mark
    // a list marker before it stays where it is
    return QUOTED.test(doc.sliceString(line.from, mark.from))
        ? { from: line.from, to: words.from - 1, lines: true }
        : { from: mark.from, to: line.to }
}

/** Where a closing mark's `[n]` is drawn: on the line it has to itself, the blank one over it gone. */
function closeDrawn(doc: Text, mark: Span): Drawn {
    const words = doc.lineAt(mark.from)
    const line = doc.lineAt(mark.to)
    if (words.number === line.number) return mark
    const lead = /^[ \t>]*/.exec(line.text)![0]
    const alone = LEAD.test(doc.sliceString(mark.to, line.to))
    return alone && LEAD.test(lead) && words.number + 1 < line.number
        ? { from: words.to + 1, to: line.to, lines: true }
        : { from: line.from + lead.length, to: mark.to }
}

/** True when a caret sits inside the comment's hidden syntax. For an attached comment the words
 *  themselves are prose, so a caret in them keeps the comment drawn. A selection that reaches past the
 *  marks keeps it drawn too, or they would come up inside the words being picked and move them; one made
 *  inside the raw text leaves it raw. Lines that are hidden whole hold no place a caret is seen at. */
export function commentRevealed(c: NoteComment, ranges: readonly Span[], doc: Text): boolean {
    const open = c.anchor && openDrawn(doc, c.marks[0])
    if (open?.lines && ranges.some(r => r.from >= open.from && r.to <= open.to)) return true
    return c.marks.some(m => ranges.some(r => r.from > m.from && r.to < m.to))
}

/** What to draw for each comment, given the selection: nothing for a revealed comment. */
export function commentDecorationSpecs(
    comments: readonly NoteComment[],
    ranges: readonly Span[],
    doc: Text,
): CommentDecoSpec[] {
    const out: CommentDecoSpec[] = []
    for (const c of comments) {
        if (commentRevealed(c, ranges, doc)) continue
        const [open, close] = c.marks
        if (!c.anchor) {
            out.push({ kind: 'glyph', ...open, n: c.n })
            continue
        }
        out.push({ kind: 'hide', ...openDrawn(doc, open) })
        out.push({ kind: 'anchor', from: c.anchor.from, to: c.anchor.to, n: c.n })
        out.push({ kind: 'glyph', ...closeDrawn(doc, close), n: c.n })
    }
    return out
}

/** `change` without the words it leaves as they are, so that a table or a formula among them is not drawn
 *  anew and what else points into them stays where it is. */
export function smallEdits(md: string, change: TextChange): TextChange[] {
    const { from, to, insert } = change
    const old = md.slice(from, to)
    const kept = old && insert.indexOf(old)
    const left = insert && old.indexOf(insert)
    const edits =
        typeof kept === 'number' && kept !== -1
            ? [
                  { from, to: from, insert: insert.slice(0, kept) },
                  { from: to, to, insert: insert.slice(kept + old.length) },
              ]
            : typeof left === 'number' && left !== -1
              ? [
                    { from, to: from + left, insert: '' },
                    { from: from + left + insert.length, to, insert: '' },
                ]
              : [change]
    return edits.filter(e => e.insert || e.to > e.from)
}

/** Where an inline comment lands when nothing is selected: the end of the word under the caret
 *  (letters, digits and `_`, any script), so a caret mid-word never splits it. A caret at a word's
 *  end, or in whitespace or punctuation, stays put. */
export function wordEndFrom(doc: string, pos: number): number {
    let i = pos
    while (i < doc.length) {
        const cp = String.fromCodePoint(doc.codePointAt(i)!)
        if (!/[\p{L}\p{N}\p{M}_]/u.test(cp)) break
        i += cp.length
    }
    return i
}

/** What a line starts with that is drawn as a marker, or not at all. */
const LINE_LEAD = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?)*(?:#{1,6}[ \t]+)?/

/** Whether `line` is in a code block that `at` holds all of. */
export function inWashedCode(doc: Text, at: Span, line: number): boolean {
    const fence = scanFences(doc).find(f => line >= f.open && line <= f.close)
    // the words can start past a list marker or a `>` on the fence's own line
    return !!fence && fence.close <= doc.lines && doc.line(fence.open).to >= at.from && doc.line(fence.close).to <= at.to
}

/** The words `at` holds, line by line: not the marker a line starts with, nor the code blocks it holds
 *  whole, which are washed as blocks. */
export function washedWords(doc: Text, at: Span): Span[] {
    const first = doc.lineAt(at.from)
    if (at.to <= first.to) return [at]
    const out: Span[] = []
    for (let n = first.number; n <= doc.lines; n++) {
        const line = doc.line(n)
        if (line.from > at.to) break
        if (inWashedCode(doc, at, n)) continue
        const from = n === first.number ? at.from : line.from + LINE_LEAD.exec(line.text)![0].length
        const to = Math.min(at.to, line.to)
        if (to > from) out.push({ from, to })
    }
    return out
}
