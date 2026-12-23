// app/src/editor/columnsDoc.ts
//
// Where a note's columns blocks (core/src/noteColumns.ts) sit in a CodeMirror document, and how an
// edit made inside one column is written back to the note. Pure: no view, DOM or Solid imports.
import { Text, type ChangeSet, type ChangeSpec } from '@codemirror/state'
import { columnsOpener, findColumns } from '../../../core/src/noteColumns'

export type ColumnSpan = {
    /** The column's text in the note. A column without a line of its own (`empty`) spans the gap
     *  between its two markers instead. */
    from: number
    to: number
    empty: boolean
    /** Whether a blank line already parts the text from the marker before and after it. */
    padBefore: boolean
    padAfter: boolean
    text: string
}

export type ColumnsSpan = {
    from: number
    to: number
    /** The marker lines, from the opening one to the closing one: one more than there are columns. */
    markers: { from: number; to: number }[]
    shares: number[]
    columns: ColumnSpan[]
}

// A `Text` is immutable, so one scan per document serves every caller. Callers only read the result.
const scanned = new WeakMap<Text, ColumnsSpan[]>()
const masked = new WeakMap<Text, Text>()
const filled = new WeakMap<Text, Text>()

const linesOf = (doc: Text): string[] => [...doc.iterLines()]

/** The outermost columns blocks of the document, in order. */
export function columnsIn(doc: Text): ColumnsSpan[] {
    const cached = scanned.get(doc)
    if (cached) return cached
    const spans = findColumns(linesOf(doc)).map(b => {
        const markers = [b.open, ...b.breaks, b.close]
        return {
            from: doc.line(b.open + 1).from,
            to: doc.line(b.close + 1).to,
            markers: markers.map(n => ({ from: doc.line(n + 1).from, to: doc.line(n + 1).to })),
            shares: b.shares,
            columns: b.columns.map((c, i): ColumnSpan => {
                const before = markers[i]!
                const after = markers[i + 1]!
                if (c.from === c.to)
                    return {
                        from: doc.line(before + 1).to,
                        to: doc.line(after + 1).from,
                        empty: true,
                        padBefore: false,
                        padAfter: false,
                        text: '',
                    }
                const from = doc.line(c.from + 1).from
                const to = doc.line(c.to).to
                return {
                    from,
                    to,
                    empty: false,
                    padBefore: c.from > before + 1,
                    padAfter: c.to < after,
                    text: doc.sliceString(from, to),
                }
            }),
        }
    })
    scanned.set(doc, spans)
    return spans
}

/** The document with every columns block blanked out, at the same length and with the same lines.
 *  The live preview of the note around a block reads this one: what is inside a column belongs to
 *  that column's own editor. */
export const outsideColumns = (doc: Text): Text => withColumnsAs(doc, ' ', masked)

/** The same with every columns block read as plain words, for what asks where a section ends. */
export const columnsAsWords = (doc: Text): Text => withColumnsAs(doc, 'x', filled)

function withColumnsAs(doc: Text, fill: string, cache: WeakMap<Text, Text>): Text {
    const cached = cache.get(doc)
    if (cached) return cached
    const spans = columnsIn(doc)
    let out = doc
    if (spans.length) {
        const lines = linesOf(doc)
        for (const s of spans)
            for (let n = doc.lineAt(s.from).number; n <= doc.lineAt(s.to).number; n++)
                lines[n - 1] = fill.repeat(lines[n - 1]!.length)
        out = Text.of(lines)
    }
    cache.set(doc, out)
    return out
}

/** An edit of column `span`'s own text as changes to the note, and where the column's text starts
 *  in the note once they are made. A blank line is written between the text and a marker that has
 *  none, so an empty first or last line of the column is kept as typed. */
export function columnEdit(
    span: ColumnSpan,
    changes: ChangeSet,
    after: Text,
): { changes: ChangeSpec[]; base: number } {
    if (span.empty)
        return {
            changes: [{ from: span.from, to: span.to, insert: Text.of(['', '', ...linesOf(after), '', '']) }],
            base: span.from + 2,
        }
    const specs: ChangeSpec[] = []
    if (!span.padBefore) specs.push({ from: span.from, insert: '\n' })
    changes.iterChanges((from, to, _fromB, _toB, insert) => {
        specs.push({ from: span.from + from, to: span.from + to, insert })
    })
    if (!span.padAfter) specs.push({ from: span.to, insert: '\n' })
    return { changes: specs, base: span.from + (span.padBefore ? 0 : 1) }
}

/** The one replacement that turns `before` into `after`, or null when they are the same. */
export function textChange(
    before: string,
    after: string,
): { from: number; to: number; insert: string } | null {
    if (before === after) return null
    const most = Math.min(before.length, after.length)
    let start = 0
    while (start < most && before[start] === after[start]) start++
    let end = 0
    while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
    return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) }
}

export type CaretSpot = {
    block: number
    column: number
    anchor: number
    head: number
}

/** The column a selection of the note belongs to, with the selection in that column's own
 *  positions; null when it touches no block, or reaches beyond one column. A caret on a marker goes
 *  to the column beside it: `forward` says it came from above, so the opening edge counts as the
 *  first column and any other marker as the column after it. */
export function columnAt(
    spans: ColumnsSpan[],
    sel: { anchor: number; head: number },
    forward: boolean,
): CaretSpot | null {
    const lo = Math.min(sel.anchor, sel.head)
    const hi = Math.max(sel.anchor, sel.head)
    const block = spans.findIndex(s => lo >= s.from && hi <= s.to)
    if (block < 0) return null
    const { columns } = spans[block]!
    for (const [column, c] of columns.entries()) {
        if (lo < c.from || hi > c.to) continue
        return c.empty
            ? { block, column, anchor: 0, head: 0 }
            : { block, column, anchor: sel.anchor - c.from, head: sel.head - c.from }
    }
    if (lo !== hi) return null
    const next = columns.findIndex(c => c.from >= hi)
    // the start of the column after the marker, or the end of the one before it
    const column = next < 0 ? columns.length - 1 : forward || next === 0 ? next : next - 1
    const at = next >= 0 && column === next ? 0 : columns[column]!.text.length
    return { block, column, anchor: at, head: at }
}

/** The changes that take column `i` out of a block of three or more, its width included. */
export function dropColumn(span: ColumnsSpan, i: number): ChangeSpec[] {
    const [open] = span.markers
    const shares = span.shares.filter((_, n) => n !== i)
    const opener = { from: open!.from, to: open!.to, insert: columnsOpener(shares) }
    // The first column goes with the marker after it, any other with the one before.
    return i === 0
        ? [opener, { from: open!.to, to: span.markers[1]!.to }]
        : [opener, { from: span.markers[i]!.from, to: span.markers[i + 1]!.from }]
}

/** Line breaks that keep every marker on a line of its own after `changes`: typing beside a drawn
 *  block, or deleting the break before or after it, would otherwise join text to a marker and turn
 *  the block back into source. Positions are in the changed document. */
export function markerBreaks(before: Text, changes: ChangeSet): { from: number; insert: string }[] {
    const after = changes.apply(before)
    const breaks: { from: number; insert: string }[] = []
    for (const s of columnsIn(before))
        for (const m of s.markers) {
            const from = changes.mapPos(m.from, 1)
            const to = changes.mapPos(m.to, -1)
            // the marker itself was edited or deleted: that is what was asked for
            if (to - from !== m.to - m.from || after.sliceString(from, to) !== before.sliceString(m.from, m.to))
                continue
            if (after.lineAt(from).from !== from) breaks.push({ from, insert: '\n' })
            if (after.lineAt(to).to !== to) breaks.push({ from: to, insert: '\n' })
        }
    return breaks
}
