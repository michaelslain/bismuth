// Which lines of a note are fenced code, by CommonMark's rule: a fence opens with a run of 3+
// backticks or tildes and closes only on a run of the same character at least as long. A shorter
// or different run inside it is content.
import type { Text } from '@codemirror/state'

/** A backtick fence's info string holds no backtick: such a line is inline code. */
const OPEN_RE = /^\s*(`{3,}(?=[^`]*$)|~{3,})([\s\S]*)$/

export type FenceLine = 'open' | 'body' | 'close' | null

/** Whether `line` would open a fence, met outside one. */
export const opensFence = (line: string): boolean => OPEN_RE.test(line)

/** A reader fed a document's lines in order, from the top. It says what each one is to a fence,
 *  null for a line outside every fence. */
export function fenceReader(): (line: string) => FenceLine {
    let close: RegExp | null = null
    return line => {
        if (close) {
            if (!close.test(line)) return 'body'
            close = null
            return 'close'
        }
        const run = OPEN_RE.exec(line)?.[1]
        if (!run) return null
        close = new RegExp(`^\\s*${run[0]}{${run.length},}\\s*$`)
        return 'open'
    }
}

export type Fence = {
    /** 1-based line of the opening fence. */
    open: number
    /** 1-based line of the closing fence; one past the last line when nothing closes it. */
    close: number
    /** The run of backticks or tildes that opens it. */
    marker: string
    /** What follows the run on that line, trimmed. */
    info: string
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
        const read = fenceReader()
        let n = 0
        for (const line of doc.iterLines()) {
            n++
            const kind = read(line)
            if (kind === 'close') fences[fences.length - 1]!.close = n
            if (kind !== 'open') continue
            const [, marker, info] = OPEN_RE.exec(line)!
            fences.push({ open: n, close: doc.lines + 1, marker: marker!, info: info!.trim() })
        }
    }
    scanned.set(doc, fences)
    return fences
}
