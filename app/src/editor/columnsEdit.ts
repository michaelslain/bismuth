// app/src/editor/columnsEdit.ts
//
// What the right-click menu, the + on a dashed line and the pull of one write to a note to make,
// fill and undo side by side columns. Pure: positions in, changes out.
import { Text, type ChangeSpec } from '@codemirror/state'
import { columnsOpener, findColumns, isColumnsMarker, writeColumns } from '../../../core/src/noteColumns'
import { readFences } from '../../../core/src/codeFences'
import { columnsIn, type ColumnsSpan } from './columnsDoc'

export type Range = { from: number; to: number }
export type Edit = { changes: ChangeSpec; caret: number }

const HEADING = /^(#{1,6})[ \t]/
const LIST = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/
const TABLE = /^[ \t]*\|/

/** 1-based number of the note's first line after its properties. A column (`inColumn`) has none:
 *  a `---` it starts with is a rule. */
export function firstLine(doc: Text, inColumn = false): number {
    if (inColumn || doc.line(1).text !== '---') return 1
    for (let n = 2; n <= doc.lines; n++) if (doc.line(n).text === '---') return n + 1
    return 1
}

/** The code blocks of the note outside its columns, as 1-based line ranges, both ends in. One with no
 *  closing line ends with its quote or list item; `open`: it runs on past the note's end. */
export function codeBlocks(doc: Text): { first: number; last: number; open: boolean }[] {
    const lines = [...doc.iterLines()]
    const found: { first: number; last: number; open: boolean }[] = []
    // between two columns blocks the text is read by itself: a column's fence ends with its column
    const read = (from: number, to: number): void => {
        const part = lines.slice(from, to)
        const { code, closer } = readFences([...part, '', 'more'])
        for (const [a, b] of closer) {
            let last = b
            if (b < 0) for (last = a; code[last + 1] && !closer.has(last + 1); ) last++
            found.push({ first: from + a + 1, last: from + Math.min(last, part.length - 1) + 1, open: last > part.length })
        }
    }
    let at = 0
    for (const s of columnsIn(doc)) {
        read(at, doc.lineAt(s.from).number - 1)
        at = doc.lineAt(s.to).number
    }
    read(at, lines.length)
    return found
}

/** Line ranges (1-based, both ends in) that are never cut: a code block, a columns block. */
function solids(doc: Text): { fences: [number, number][]; blocks: [number, number][] } {
    const blocks = columnsIn(doc).map((s): [number, number] => [doc.lineAt(s.from).number, doc.lineAt(s.to).number])
    return { fences: codeBlocks(doc).map(f => [f.first, f.last]), blocks }
}

const blank = (doc: Text, n: number) => !doc.line(n).text.trim()

/** The range from line `a` to line `b` without the blank lines at its ends; null when all are blank. */
function trimmed(doc: Text, a: number, b: number): Range | null {
    while (a <= b && blank(doc, a)) a++
    while (b >= a && blank(doc, b)) b--
    return a <= b ? { from: doc.line(a).from, to: doc.line(b).to } : null
}

/** `range`, unless a column could not hold it: a code block that shows one of the marker lines by
 *  itself would be cut in two by it. */
function fitting(doc: Text, range: Range | null): Range | null {
    if (!range) return null
    const text = doc.sliceString(range.from, range.to)
    if (!text.split('\n').some(isColumnsMarker)) return range
    const [block] = columnsIn(Text.of(writeColumns([text, '']).split('\n')))
    return block?.columns.length === 2 && block.columns[0]!.text === text ? range : null
}

/** A column's text for a place where more text follows it: a code block that would take that text in
 *  is closed. One in a quote or a list item ends with it, one in a columns block with its column. */
export function closed(text: string): string {
    const lines = text.split('\n')
    const below = lines.slice((findColumns(lines).at(-1)?.close ?? -1) + 1)
    const { code, closer } = readFences([...below, '', 'more'])
    if (!code.at(-1)) return text
    const open = below[Math.max(...closer.keys())]!
    return `${text.trimEnd()}\n${/`{3,}|~{3,}/.exec(open)![0]}`
}

const joined = (texts: string[]): string => {
    const kept = texts.filter(t => t.trim())
    return kept.map((t, i) => (i < kept.length - 1 ? closed(t) : t)).join('\n\n')
}

/** The part of a note a place belongs to: a heading with everything under it, else the paragraph,
 *  list, table or code block there. The page's own `# title` is a part by itself. Null in the
 *  properties, on a blank line that is under no heading, and in a columns block. */
export function partAt(doc: Text, pos: number, inColumn = false): Range | null {
    const here = doc.lineAt(pos).number
    let first = firstLine(doc, inColumn)
    if (here < first) return null
    let last = doc.lines
    const { fences, blocks } = solids(doc)
    for (const [a, b] of blocks) {
        if (here >= a && here <= b) return null
        if (b < here) first = Math.max(first, b + 1)
        else last = Math.min(last, a - 1)
    }
    const fenceAt = (n: number) => fences.find(([a, b]) => n >= a && n <= b)
    const level = (n: number) => (fenceAt(n) ? 0 : (HEADING.exec(doc.line(n).text)?.[1]!.length ?? 0))
    if (level(here) === 1) return fitting(doc, trimmed(doc, here, here))

    // the outermost heading over this line, below the page's title
    let top = 0
    for (let n = here; n >= first; n--) {
        const l = level(n)
        if (l === 1) break
        if (l && (!top || l < level(top))) top = n
    }
    if (top) {
        let end = top + 1
        while (end <= last && !(level(end) && level(end) <= level(top))) end++
        return fitting(doc, trimmed(doc, top, end - 1))
    }

    if (blank(doc, here) && !fenceAt(here)) return null
    let a = fenceAt(here)?.[0] ?? here
    let b = fenceAt(here)?.[1] ?? here
    const joins = (n: number) => !blank(doc, n) && !level(n)
    while (a > first && joins(a - 1)) a = fenceAt(a - 1)?.[0] ?? a - 1
    while (b < last && joins(b + 1)) b = fenceAt(b + 1)?.[1] ?? b + 1
    // items of one list may stand apart by a blank line
    const item = (n: number) => LIST.test(doc.line(n).text) || /^(?: {2,}|\t)\S/.test(doc.line(n).text)
    while (item(a) && a - 2 >= first && blank(doc, a - 1) && item(a - 2)) for (a -= 2; a > first && joins(a - 1); ) a = fenceAt(a - 1)?.[0] ?? a - 1
    while (item(b) && b + 2 <= last && blank(doc, b + 1) && item(b + 2)) for (b += 2; b < last && joins(b + 1); ) b = fenceAt(b + 1)?.[1] ?? b + 1
    return fitting(doc, trimmed(doc, a, b))
}

/** A selection as whole lines, with any table, code block or columns block it cuts taken in whole. */
export function wholeLines(doc: Text, sel: Range, inColumn = false): Range | null {
    let a = Math.max(firstLine(doc, inColumn), doc.lineAt(sel.from).number)
    const end = doc.lineAt(sel.to)
    // a selection that ends at the start of a line has none of it
    let b = end.from === sel.to && sel.to > sel.from ? end.number - 1 : end.number
    if (a > b) return null
    const { fences, blocks } = solids(doc)
    const whole = [...fences, ...blocks]
    const cut = (n: number) => whole.find(([x, y]) => n >= x && n <= y)
    a = cut(a)?.[0] ?? a
    b = cut(b)?.[1] ?? b
    const table = (n: number) => !cut(n) && TABLE.test(doc.line(n).text)
    while (a > 1 && table(a) && table(a - 1)) a--
    while (b < doc.lines && table(b) && table(b + 1)) b++
    return fitting(doc, trimmed(doc, a, b))
}

/** Put a range of whole lines in a column of a new block, with an empty column on its other side
 *  that takes the caret. */
export function putInColumn(doc: Text, range: Range, side: 'left' | 'right'): Edit {
    const text = doc.sliceString(range.from, range.to)
    const block = writeColumns(side === 'left' ? [text, ''] : ['', text])
    const first = doc.lineAt(range.from).number
    const last = doc.lineAt(range.to).number
    const above = first > 1 && !blank(doc, first - 1) ? '\n' : ''
    const below = last < doc.lines && !blank(doc, last + 1) ? '\n' : ''
    const empty = side === 'left' ? block.lastIndexOf('\n\n') : block.indexOf('\n\n') + 2
    return {
        changes: { from: range.from, to: range.to, insert: above + block + below },
        caret: range.from + above.length + empty,
    }
}

const opener = (span: ColumnsSpan, shares: number[]) => ({ ...span.markers[0]!, insert: columnsOpener(shares) })

/** A new empty column before column `at`, or after the last one. It is as wide as the others are on
 *  average. */
export function addColumn(span: ColumnsSpan, at: number): ChangeSpec[] {
    const mean = span.shares.reduce((n, s) => n + s, 0) / span.shares.length
    return [
        opener(span, span.shares.toSpliced(at, 0, mean)),
        { from: span.markers[at]!.from, insert: '<!-- column -->\n\n\n\n' },
    ]
}

/** Move a range of column `column`'s own text to the end of the column beside it. */
export function movePart(span: ColumnsSpan, column: number, range: Range, by: 1 | -1): Edit {
    const texts = span.columns.map(c => c.text)
    const { [column]: text = '' } = texts
    const kept = [text.slice(0, range.from).trimEnd(), text.slice(range.to).replace(/^\s*\n/, '')]
    texts[column] = joined(kept)
    texts[column + by] = joined([texts[column + by]!, text.slice(range.from, range.to)])
    const block = writeColumns(texts, span.shares)
    // the block up to the end of the column the part went to
    const after = writeColumns(texts.slice(0, column + by + 1), span.shares).length - '\n\n<!-- /columns -->'.length
    return {
        changes: { from: span.from, to: span.to, insert: block },
        caret: span.from + after,
    }
}

/** The columns' text one after the other, without the block. */
export const withoutColumns = (span: ColumnsSpan): Edit => ({
    changes: { from: span.from, to: span.to, insert: closed(joined(span.columns.map(c => c.text))) },
    caret: span.from,
})

export const withShares = (span: ColumnsSpan, shares: number[]): ChangeSpec => opener(span, shares)

/** The widths, in whole hundredths of the block, after the line right of column `left` moved by
 *  `moved` of the block's width. Neither side gets narrower than `least`, and two sides that end up
 *  nearly equal are made equal. */
export function pulledShares(shares: number[], left: number, moved: number, least: number): number[] {
    const sum = shares.reduce((n, s) => n + s, 0)
    const out = shares.map(s => (s / sum) * 100)
    const both = out[left]! + out[left + 1]!
    const min = Math.min(least * 100, both / 2)
    let a = Math.max(min, Math.min(both - min, out[left]! + moved * 100))
    if (Math.abs(a - both / 2) < 1.5) a = both / 2
    out[left] = a
    out[left + 1] = both - a
    // equal parts of the block stay exactly equal: they are written with no numbers at all
    return out.every(s => Math.abs(s - out[0]!) < 0.01) ? out.map(() => 1) : out.map(s => Math.round(s))
}
