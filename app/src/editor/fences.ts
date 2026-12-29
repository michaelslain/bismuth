// Which lines of a note are fenced code, by CommonMark's rule: a fence opens with a run of 3+
// backticks or tildes and closes only on a run of the same character at least as long. A shorter
// or different run inside it is content. One in a list item, on its marker's own line (`- ```js`) or
// under its text, belongs to that item: a line left of the item's text ends it too. One four columns or
// more right of the words around it opens nothing.
import type { Text } from '@codemirror/state'
import { columnOf, itemColumns } from '../../../core/src/codeFences'

export { columnOf }

/** A backtick fence's info string holds no backtick: such a line is inline code. */
const OPEN_RE = /^\s*(`{3,}(?=[^`]*$)|~{3,})([\s\S]*)$/
/** The list markers a line starts with. */
const MARKERS = /^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)+/
const LEAD = /^[ \t]*/

export type FenceLine = 'open' | 'body' | 'close' | null

/** Whether `line` would open a fence, met outside one, when it is not too deep for that. */
export const opensFence = (line: string): boolean => OPEN_RE.test(line)

/** Takes off a line up to `column` columns of the space it starts with. */
export function outdented(line: string, column: number): string {
    let at = 0
    while (at < line.length && /[ \t]/.test(line[at]!) && columnOf(line.slice(0, at + 1)) <= column) at++
    return line.slice(at)
}

/** How a line opens a fence: the run, what follows it, and the list markers in front of it. */
function opening(line: string): { marks: string; run: string; info: string } | null {
    const marks = MARKERS.exec(line)?.[0] ?? ''
    const open = OPEN_RE.exec(line.slice(marks.length))
    return open && { marks, run: open[1]!, info: open[2]!.trim() }
}

/** Reads a document's lines in order. `column()` is where the text of the list item the last fence
 *  opened in starts, 0 outside one. */
function reader() {
    let close: RegExp | null = null
    let column = 0
    const items = itemColumns()
    const read = (line: string): FenceLine => {
        if (close && column && line.trim() && columnOf(LEAD.exec(line)![0]) < column) close = null
        if (close) {
            if (!close.test(line)) return 'body'
            close = null
            return 'close'
        }
        const item = items.column(line)
        const open = opening(line)
        if (!open || (!open.marks && columnOf(LEAD.exec(line)![0]) >= items.limit())) return null
        column = open.marks ? columnOf(open.marks) : item
        close = new RegExp(`^\\s*${open.run[0]}{${open.run.length},}\\s*$`)
        return 'open'
    }
    return { read, column: () => column }
}

/** A reader fed a document's lines in order, from the top. It says what each one is to a fence,
 *  null for a line outside every fence. */
export const fenceReader = (): ((line: string) => FenceLine) => reader().read

export type Fence = {
    /** 1-based line of the opening fence. */
    open: number
    /** 1-based line of the closing fence; one past the document's last line when nothing closes it. */
    close: number
    /** 1-based last line of the block: its closing fence, or without one the end of the list item it
     *  opened in, or of the document. */
    last: number
    /** The run of backticks or tildes that opens it. */
    marker: string
    /** What follows the run on that line, trimmed. */
    info: string
    /** The list markers in front of it on its line, or ''. */
    marks: string
    /** The column the text of the list item it is in starts at, 0 outside one. */
    column: number
}

// A `Text` is immutable, so one scan per document serves every caller of a keystroke or a caret
// move. Callers only read the result.
const scanned = new WeakMap<Text, Fence[]>()

/** The document's fenced blocks, in order. */
export function scanFences(doc: Text): Fence[] {
    const cached = scanned.get(doc)
    if (cached) return cached
    const fences: Fence[] = []
    const text = doc.toString()
    // Without either run there is no fence, and most notes skip the line walk.
    if (text.includes('```') || text.includes('~~~')) {
        const { read, column } = reader()
        let n = 0
        for (const line of doc.iterLines()) {
            n++
            const kind = read(line)
            const fence = fences[fences.length - 1]
            if (kind === 'open') {
                const { marks, run, info } = opening(line)!
                fences.push({ open: n, close: doc.lines + 1, last: n, marker: run, info, marks, column: column() })
            } else if (kind === 'close') fence!.close = fence!.last = n
            // The empty lines between an item and what ends it are not its code.
            else if (kind === 'body' && (line.trim() || columnOf(line) >= fence!.column)) fence!.last = n
        }
    }
    scanned.set(doc, fences)
    return fences
}

/** The fence that line `n` (1-based) is in. */
export const fenceAt = (doc: Text, n: number): Fence | undefined =>
    scanFences(doc).find(f => n >= f.open && n <= f.last)
