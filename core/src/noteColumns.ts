// Side by side columns in an ordinary markdown note. The markers are HTML comments on lines of
// their own, so the text between them stays plain markdown: every reader that knows nothing of
// columns (Obsidian, GitHub, a text editor, the tasks and links scans) shows the parts one under
// the other, in order.
//
//   <!-- columns -->        or <!-- columns 2:1 --> for a left column twice as wide
//   left
//   <!-- column -->
//   right
//   <!-- /columns -->
//
// Columns nest: a whole block may sit inside a column of another. A marker inside a code fence is
// text, and an opener that nothing closes is an ordinary comment. A fence that nothing closes ends
// with its column, so a fence being typed on the left never takes the right one with it.
import { readFences } from './codeFences'

export type NoteColumn = {
    /** 0-based first line of the column's text; `to` is one past its last, so an empty column has
     *  `from === to`. One blank line at either end belongs to the marker beside it, not to the text. */
    from: number
    to: number
}

export type ColumnsBlock = {
    /** 0-based lines of the opening and closing markers. */
    open: number
    close: number
    /** Each column's share of the width, as many as there are columns; all 1 when none is written. */
    shares: number[]
    columns: NoteColumn[]
    /** 0-based lines of the markers between the columns. */
    breaks: number[]
}

const OPEN = /^[ \t]*<!--[ \t]*columns(?:[ \t]+([\d.]+(?::[\d.]+)*))?[ \t]*-->[ \t]*$/i
const BREAK = /^[ \t]*<!--[ \t]*column[ \t]*-->[ \t]*$/i
const CLOSE = /^[ \t]*<!--[ \t]*\/columns[ \t]*-->[ \t]*$/i

/** Whether a line is one of the three markers. */
export const isColumnsMarker = (line: string): boolean =>
    OPEN.test(line) || BREAK.test(line) || CLOSE.test(line)

function readShares(written: string | undefined, count: number): number[] {
    const shares = (written ?? '').split(':').map(Number).filter(n => n > 0 && Number.isFinite(n))
    // a column with no share of its own takes an equal one
    return Array.from({ length: count }, (_, i) => shares[i] ?? 1)
}

/** Whether the fence from line `from` to its closer `to` stays inside one column: every marker in
 *  it belongs to a block written out whole in the fence. */
function fenceStaysInColumn(lines: string[], from: number, to: number): boolean {
    let depth = 0
    for (let i = from + 1; i < to; i++) {
        if (OPEN.test(lines[i]!)) depth++
        else if (depth === 0 && (BREAK.test(lines[i]!) || CLOSE.test(lines[i]!))) return false
        else if (CLOSE.test(lines[i]!)) depth--
    }
    return true
}

/** The outermost columns blocks of a note, in order. */
export function findColumns(own: string[]): ColumnsBlock[] {
    // A note with Windows line ends has the same columns.
    const lines = own.map(l => (l.endsWith('\r') ? l.slice(0, -1) : l))
    if (!lines.some(l => OPEN.test(l))) return []
    const blocks: ColumnsBlock[] = []
    // Every opener still waiting for its closer, outermost first.
    const open: { line: number; written?: string; breaks: number[] }[] = []
    // The fences of the lines from `base` on. A fence the end of its column cut short leaves the
    // rest of the note to be read afresh from the marker.
    let base = 0
    let fences = readFences(lines)
    let inFence = false
    let fenceEnd = -1
    lines.forEach((line, i) => {
        if (inFence && i <= fenceEnd) return
        inFence = false
        const at = i - base
        const closer = fences.closer.get(at)
        if (closer !== undefined) {
            const end = closer < 0 ? lines.length : base + closer
            if (!open.length || fenceStaysInColumn(lines, i, end)) {
                inFence = true
                fenceEnd = closer < 0 ? lastOfFence(fences.code, at) + base : end
                return
            }
            let next = i + 1
            while (!BREAK.test(lines[next]!) && !CLOSE.test(lines[next]!)) next++
            inFence = true
            fenceEnd = next - 1
            base = next
            fences = readFences(lines.slice(next))
            return
        }
        const opener = OPEN.exec(line)
        if (opener) {
            open.push({ line: i, written: opener[1], breaks: [] })
        } else if (BREAK.test(line)) {
            open[open.length - 1]?.breaks.push(i)
        } else if (CLOSE.test(line)) {
            const block = open.pop()
            if (!block) return
            // An outer block that closes swallows the blocks found inside it.
            while (blocks.length && blocks[blocks.length - 1]!.open > block.line) blocks.pop()
            const edges = [block.line, ...block.breaks, i]
            const columns = edges.slice(1).map((end, n) => textLines(lines, edges[n]! + 1, end))
            blocks.push({
                open: block.line,
                close: i,
                shares: readShares(block.written, columns.length),
                columns,
                breaks: block.breaks,
            })
        }
    })
    return blocks
}

/** The last line of the unclosed fence that opens at `from`. */
function lastOfFence(code: boolean[], from: number): number {
    let i = from
    while (i + 1 < code.length && code[i + 1]) i++
    return i
}

function textLines(lines: string[], from: number, to: number): NoteColumn {
    if (from < to && !lines[from]!.trim()) from++
    if (to > from && !lines[to - 1]!.trim()) to--
    return { from, to }
}

/** A column's own markdown. */
export const columnText = (lines: string[], column: NoteColumn): string =>
    lines.slice(column.from, column.to).join('\n')

/** The opening marker for these shares: equal ones are left out. */
export const columnsOpener = (shares: number[]): string =>
    shares.every(s => s === shares[0])
        ? '<!-- columns -->'
        : `<!-- columns ${shares.map(s => String(Math.round(s * 100) / 100)).join(':')} -->`

/** A columns block as markdown. A blank line on each side of every marker keeps it a comment of its
 *  own to other markdown readers, instead of the start of the paragraph after it. */
export const writeColumns = (texts: string[], shares: number[] = texts.map(() => 1)): string =>
    `${columnsOpener(shares)}\n\n${texts.join('\n\n<!-- column -->\n\n')}\n\n<!-- /columns -->`
