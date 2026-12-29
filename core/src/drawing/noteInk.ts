// The draw fences of a whole note, side by side columns included. A column is a page of its own to
// its ink: a fence in it decorates the block above it in that column, and one written after the
// closing marker decorates the whole columns block.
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
    const edited = edit(columnText(lines, column))
    if (column.from < column.to) lines.splice(column.from, column.to - column.from, ...edited.split('\n'))
    else {
        // an empty column: whatever is between its markers makes way, with a blank line at each
        const marks = [block.open, ...block.breaks, block.close]
        const from = marks[index]! + 1
        lines.splice(from, marks[index + 1]! - from, '', ...edited.replace(/^\n+|\n+$/g, '').split('\n'), '')
    }
    return lines.join('\n')
}
