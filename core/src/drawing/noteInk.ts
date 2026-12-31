// The draw fences of a whole note, side by side columns included. A column is a page of its own to
// its ink: a fence in it decorates the block above it in that column, and one written after the
// closing marker decorates the whole columns block.
import { columnOf, readFences } from '../codeFences'
import { columnText, findColumns, type ColumnsBlock } from '../noteColumns'
import { blockFirstLine, closeDrawBlock, isClosed, scanDrawBlocks, type DrawBlock } from './drawBlocks'

const FENCE = '```draw'

export const shiftDrawBlocks = (blocks: DrawBlock[], by: number): DrawBlock[] =>
    blocks.map(b => ({
        ...b,
        fromLine: b.fromLine + by,
        toLine: b.toLine + by,
        attachedToLine: b.attachedToLine === null ? null : b.attachedToLine + by,
    }))

/** Every draw fence of `text`, in order, with lines counted in `text`. */
export function scanNoteInk(text: string): DrawBlock[] {
    if (!text.includes(FENCE)) return []
    const lines = text.split('\n')
    const blocks = findColumns(lines)
    if (!blocks.length) return scanDrawBlocks(text)
    const outside = [...lines]
    for (const b of blocks) outside.fill('x', b.open, b.close + 1)
    const found = scanDrawBlocks(outside.join('\n'))
    for (const b of blocks)
        for (const c of b.columns) found.push(...shiftDrawBlocks(scanNoteInk(columnText(lines, c)), c.from))
    return found.sort((a, b) => a.fromLine - b.fromLine)
}

/** `text` with a closing line for every draw fence that has none, since a fence written under one would be
 *  its code. `lineOf` says where a line (1-based) of `text` is now. */
export function closeDrawings(text: string): { text: string; lineOf: (line: number) => number } {
    const grown: { after: number; by: number }[] = []
    let out = text
    for (const block of scanNoteInk(text).reverse()) {
        const lines = out.split('\n')
        if (isClosed(lines, block)) continue
        out = closeDrawBlock(out, block)
        grown.push({ after: block.toLine, by: out.split('\n').length - lines.length })
    }
    const lineOf = (line: number) => grown.reduce((n, g) => (line >= g.after ? n + g.by : n), line)
    if (!grown.length) return { text, lineOf }
    // A second one in the same list item is seen once the first is closed.
    const again = closeDrawings(out)
    return { text: again.text, lineOf: line => again.lineOf(lineOf(line)) }
}

/** The fences of a note's own text, not those in its columns. */
function ownFences(text: string) {
    const lines = text.split('\n').map(l => l.replace(/\r$/, ''))
    for (const b of findColumns(lines)) lines.fill('x', b.open, b.close + 1)
    // Drawings are read by their own rules, and what is left of one must open no code here.
    const drawings = scanDrawBlocks(lines.join('\n'))
    for (const b of drawings)
        lines.fill(`${/^[ \t]*/.exec(lines[b.fromLine - 1]!)![0]}x`, b.fromLine - 1, b.toLine)
    return { lines, drawings, ...readFences(lines) }
}

/** Where a fence can be written under line `line` (1-based) of `text`: the last line of the code that line is in,
 *  since a fence written inside would be its code, or the last line of its drawing. Any other line is its own. */
export function codeEnds(text: string): (line: number) => number {
    const { lines, drawings, code, closer } = ownFences(text)
    const ends = new Map<number, number>()
    for (const b of drawings) for (let n = b.fromLine; n < b.toLine; n++) ends.set(n, b.toLine)
    for (const [open, close] of closer) {
        let last = close
        if (close === -1) {
            last = open
            for (let n = open + 1; code[n] && !closer.has(n); n++) if (lines[n].trim()) last = n
        }
        for (let n = open; n < last; n++) ends.set(n + 1, last + 1)
    }
    return line => ends.get(line) ?? line
}

type Closed = { closed: string; lineOf: (line: number) => number }

/** `text` with `closing` as the line under line `last` (1-based). */
function closedUnder(text: string, last: number, closing: string): Closed {
    const own = text.split('\n')
    const cr = text.includes('\r\n') ? '\r' : ''
    const under = own.slice(last)
    const above = own.slice(0, last)
    if (!under.length) above[last - 1] += cr
    return {
        closed: [...above, closing + (under.length ? cr : ''), ...under].join('\n'),
        lineOf: line => (line >= last ? line + 1 : line),
    }
}

/** The code at the end of `text` that nothing closes, which every line written under it joins: its opening line
 *  (1-based), and `text` with a closing line for it. `lineOf` says where a line of `text` is then. Null when there
 *  is none. A list item's or a quote's code ends with it, so a fence at the margin is not in it. */
export function openCode(text: string): ({ from: number } & Closed) | null {
    const { lines, closer, held } = ownFences(text)
    const open = [...closer].find(([at, close]) => close === -1 && !held.get(at)!.indent && !held.get(at)!.quotes)?.[0]
    if (open === undefined) return null
    const last = codeEnds(text)(open + 1)
    return { from: open + 1, ...closedUnder(text, last, /^[ \t]*(?:`+|~+)/.exec(lines[open]!)![0]) }
}

/** The code of a list item that nothing closes and that a fence written under line `line` (1-based), as far to the right
 *  as `lead`, would join: `text` with a closing line for it. Null when there is none. */
export function openItemCode(text: string, line: number, lead: string): Closed | null {
    const { lines, code, closer, held } = ownFences(text)
    let open = Math.min(line, lines.length) - 1
    while (open >= 0 && code[open] && !closer.has(open)) open--
    const { indent, quotes } = held.get(open) ?? { indent: 0, quotes: 0 }
    if (closer.get(open) !== -1 || !indent || quotes || columnOf(lead) < indent) return null
    const run = /`+|~+/.exec(lines[open]!)![0]
    return closedUnder(text, codeEnds(text)(open + 1), ' '.repeat(indent) + run)
}

/** `openItemCode`, for a line that may be in a column: that column's own text says what code is open there. */
export function openItemCodeAt(text: string, line: number, lead: string): Closed | null {
    const all = text.split('\n')
    for (const block of findColumns(all)) {
        const marks = [block.open, ...block.breaks, block.close]
        const index = marks.findLastIndex(n => n < line - 1)
        if (index < 0 || line - 1 >= block.close) continue
        const { from } = block.columns[index]!
        // Read once, from the text `editColumn` hands over, which may have its line ends taken off.
        let own: Closed | null = null
        const closed = editColumn(text, block, index, column => {
            own = openItemCodeAt(column, line - from, lead)
            return own?.closed ?? column
        })
        const found = own as Closed | null
        return found && { closed, lineOf: n => (n > from ? from + found.lineOf(n - from) : n) }
    }
    return openItemCode(text, line, lead)
}

/** How `text` reads outside its drawings, its columns' own text included: the lines of words (not blank, not
 *  code and not a bare run of backticks or tildes), and how many fences nothing closes. */
function reading(text: string): { words: string[]; open: number } {
    const all = text.split('\n').map(l => l.replace(/\r$/, ''))
    const { lines, drawings, code, closer } = ownFences(all.join('\n'))
    const columns = findColumns(all)
    const skip = new Set<number>()
    for (const b of drawings) for (let n = b.fromLine - 1; n < b.toLine; n++) skip.add(n)
    for (const b of columns) for (let n = b.open; n <= b.close; n++) skip.add(n)
    const words = lines.filter((line, n) => line.trim() && !/^\s*(`+|~+)\s*$/.test(line) && !code[n] && !skip.has(n))
    let open = [...closer.values()].filter(end => end === -1).length
    for (const c of columns.flatMap(b => b.columns)) {
        const own = reading(columnText(all, c))
        words.push(...own.words)
        open += own.open
    }
    return { words, open }
}

/** How many fences of `text` nothing closes, its columns' own included. */
export const openFences = (text: string): number => reading(text).open

/** For the note's own text, then each column's: whether it ends in code that nothing closes. */
export function codeAtEnds(text: string): boolean[] {
    const lines = text.split('\n').map(l => l.replace(/\r$/, ''))
    const columns = findColumns(lines).flatMap(b => b.columns)
    return [openCode(text) !== null, ...columns.flatMap(c => codeAtEnds(columnText(lines, c)))]
}

/** Whether every line of `theirs` is in `mine`, counting repeats. */
function holds(mine: string[], theirs: string[]): boolean {
    const left = [...mine]
    return theirs.every(line => {
        const at = left.indexOf(line)
        if (at !== -1) left.splice(at, 1)
        return at !== -1
    })
}

/** Whether `text` reads with every line of words that `than` has. */
export const keepsWords = (text: string, than: string): boolean => holds(reading(text).words, reading(than).words)

/** Whether `text` reads with every line of words that `than` has, and no more fences left open. */
export function readsNoWorse(text: string, than: string): boolean {
    const [mine, theirs] = [reading(text), reading(than)]
    return holds(mine.words, theirs.words) && mine.open <= theirs.open
}

/** The marker lines of a note's columns, 1-based, nested blocks included. */
export type ColumnEdges = {
    markers: Set<number>
    /** The opening marker's line, by the closing one's. */
    opener: Map<number, number>
}

export function columnEdges(lines: string[]): ColumnEdges {
    const edges: ColumnEdges = { markers: new Set(), opener: new Map() }
    const add = (part: string[], base: number) => {
        for (const b of findColumns(part)) {
            for (const n of [b.open, ...b.breaks, b.close]) edges.markers.add(base + n + 1)
            edges.opener.set(base + b.close + 1, base + b.open + 1)
            for (const c of b.columns) add(part.slice(c.from, c.to), base + c.from)
        }
    }
    add(lines, 0)
    return edges
}

/** `blockFirstLine` for a note with columns: a columns block is one block from its opening marker to
 *  its closing one, and no other block reaches across a marker. */
export function inkBlockFirstLine(
    lastLine: number,
    lineCount: number,
    lineText: (n: number) => string,
    fenceLines: Set<number>,
    frontmatterClose: number,
    edges: ColumnEdges,
): number {
    const opener = edges.opener.get(lastLine)
    if (opener !== undefined) return opener
    const stops = edges.markers.size ? new Set([...fenceLines, ...edges.markers]) : fenceLines
    return blockFirstLine(lastLine, lineCount, lineText, stops, frontmatterClose)
}

/** The outermost columns block whose closing marker is line `close` (1-based). */
export const columnsClosingAt = (text: string, close: number): ColumnsBlock | undefined =>
    findColumns(text.split('\n')).find(b => b.close === close - 1)

/** `text` with column `index` of `block` rewritten by `edit`, which is given the column's own text. */
export function editColumn(
    text: string,
    block: ColumnsBlock,
    index: number,
    edit: (column: string) => string,
): string {
    const lines = text.split('\n')
    const column = block.columns[index]!
    // Windows line ends that the rest of the note does not have are the column's own: it is edited without them.
    const own = columnText(lines, column)
    const windows = own !== '' && own.split('\n').every(l => l.endsWith('\r'))
    const plain = edit(windows ? own.split('\n').map(l => l.replace(/\r+$/, '')).join('\n') : own)
    const edited = windows ? plain.split('\n').map(l => l + '\r').join('\n') : plain
    if (column.from < column.to) lines.splice(column.from, column.to - column.from, ...edited.split('\n'))
    else {
        // an empty column: whatever is between its markers makes way, with a blank line at each
        const marks = [block.open, ...block.breaks, block.close]
        const from = marks[index]! + 1
        lines.splice(from, marks[index + 1]! - from, '', ...edited.replace(/^\n+|\n+$/g, '').split('\n'), '')
    }
    return lines.join('\n')
}
