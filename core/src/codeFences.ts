// Which lines of a note sit in a fenced code block. Pure and import-free, so the WebView bundle
// can use it as well as core. It reads fences the way the editor draws them (CommonMark): a fence
// may open after a list marker or a quote's `>`, and then ends with that list item or quote.
// `stripCode` (wikilinks.ts), which the tag, link and comment readers use, reads fences the same way
// (`noteFences.ts`).

// Quote markers and list markers, then the fence run and the rest of the line.
const OPENER = /^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/
const CLOSER = /^[ \t]*(`{3,}|~{3,})[ \t]*$/

/** The column `text` ends at, counting tabs to the next stop of `tab`. */
export function columnOf(text: string, tab = 4, start = 0): number {
    let col = start
    for (const ch of text) col += ch === '\t' ? tab - (col % tab) : 1
    return col
}

const LEAD = /^[ \t]*/
const LIST_MARK = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?=[ \t])/
/** `* * *` and `- - -` are rules, not items. */
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/

/** A task's checkbox, which its words come after. */
const BOX = /^\[.\][ \t]+/

export type ItemColumns = {
    /** The column the text of the innermost list item `line` is in starts at, 0 outside every item. */
    column: (line: string) => number
    /** The column from which on a fence on that line opens nothing: four right of where the words
     *  around it start, a task's after its checkbox. Such a line is text, or code by its indent. */
    limit: () => number
}

/** A reader fed the lines of a note outside code, in order. A line right of its item's text stays in
 *  the item, also under a blank line, and one left of it ends the item. */
export function itemColumns(): ItemColumns {
    // The open items, outermost first, and where the words of each start.
    const open: number[] = []
    const words: number[] = []
    const column = (line: string): number => {
        let first = 0
        while (line[first] === ' ' || line[first] === '\t') first++
        const blank = first === line.length || !line.trim()
        if (!blank && open.length) {
            const width = columnOf(line.slice(0, first))
            while (open.length && width < open.at(-1)!) {
                open.pop()
                words.pop()
            }
        }
        // Most lines hold no marker, and every reader of a note runs this on each of them.
        if (blank || !/[-*+\d]/.test(line[first]!) || RULE.test(line)) return open.at(-1) ?? 0
        // `- 1. text` opens two.
        for (let at = 0; ; ) {
            const mark = LIST_MARK.exec(line.slice(at))
            if (!mark) return open.at(-1) ?? 0
            at += mark[0].length
            const marked = columnOf(line.slice(0, at))
            const text = at + LEAD.exec(line.slice(at))![0].length
            const column = columnOf(line.slice(0, text))
            // An empty item, or one whose text is indented code, starts right after its marker.
            const own = text === line.length || column - marked > 4 ? marked + 1 : column
            open.push(own)
            words.push(own + (BOX.exec(line.slice(text))?.[0].length ?? 0))
        }
    }
    return { column, limit: () => (words.at(-1) ?? 0) + 4 }
}

/** How many `>` marks a line starts with. */
export function quotesOf(line: string): number {
    let quotes = 0
    for (const ch of line) {
        if (ch === '>') quotes++
        else if (ch !== ' ' && ch !== '\t') break
    }
    return quotes
}

/** `itemColumns` for a whole note: a line in a quote is read among that quote's own lines, without its
 *  `>` marks. */
export function noteItemColumns(): ItemColumns {
    const items = itemColumns()
    let quoted = itemColumns()
    let depth = 0
    const column = (line: string): number => {
        const own = items.column(line)
        const quotes = quotesOf(line)
        if (quotes !== depth) {
            quoted = itemColumns()
            depth = quotes
        }
        return quotes ? quoted.column(unquote(line, quotes)!) : own
    }
    return { column, limit: () => (depth ? quoted : items).limit() }
}

type Open = {
    fence: string
    /** How many `>` markers the opener sat inside: each line of the fence carries them. */
    quotes: number
    /** Column the text of the list item it is in starts at: a written line indented less ends the
     *  item and the fence with it. */
    indent: number
}

/** The fence `line` opens. `item` and `limit` are what `noteItemColumns` says of the line. */
function opener(line: string, item: number, limit: number): Open | null {
    const m = OPENER.exec(line)
    if (!m) return null
    // A backtick run followed by another backtick on the line is inline code, not a fence.
    if (m[2][0] === '`' && m[3].includes('`')) return null
    const prefix = m[1]
    const quotes = quotesOf(prefix)
    const afterQuotes = unquote(prefix, quotes)!
    const inList = /[-*+.)][ \t]+$/.test(afterQuotes)
    const at = columnOf(afterQuotes)
    if (!inList && at >= limit) return null
    return { fence: m[2], quotes, indent: inList ? at : item }
}

/** The line with `n` quote markers taken off, or null when it has fewer: the quote ended. */
export function unquote(line: string, n: number): string | null {
    let rest = line
    for (let k = 0; k < n; k++) {
        const m = /^[ \t]*>[ \t]?/.exec(rest)
        if (!m) return null
        rest = rest.slice(m[0].length)
    }
    return rest
}

export type Fences = {
    /** For each line, true when it is part of a fenced code block: the opening and closing
     *  delimiters and everything between. */
    code: boolean[]
    /** For each opening line, the line that closes its fence, or -1 when nothing does: the note,
     *  its list item or its quote ends first. */
    closer: Map<number, number>
    /** For each opening line, what every line of its code stands behind. */
    held: Map<number, FenceHold>
}

export type FenceHold = {
    /** How many `>` marks. */
    quotes: number
    /** The column, after those marks, that the text of the list item it is in starts at, 0 outside one. */
    indent: number
}

/** Every fenced code block in a note. An unclosed fence runs to the end of its list item or
 *  quote, or to the end of the note. A fence indented under a list item's text belongs to the
 *  item, as a fence written after its marker does. One four columns or more right of the words around
 *  it opens nothing. */
export function readFences(lines: string[]): Fences {
    const code: boolean[] = []
    const closer = new Map<number, number>()
    const held = new Map<number, FenceHold>()
    let open: Open | null = null
    let openAt = -1
    const items = noteItemColumns()
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (open) {
            const body = unquote(line, open.quotes)
            const width = body === null ? 0 : columnOf(/^[ \t]*/.exec(body)![0])
            const ended = body === null || (open.indent > 0 && body.trim() !== '' && width < open.indent)
            if (!ended) {
                code.push(true)
                const m = CLOSER.exec(body!)
                if (m && m[1][0] === open.fence[0] && m[1].length >= open.fence.length) {
                    closer.set(openAt, i)
                    open = null
                }
                continue
            }
            // The list item or quote ended: this line is read afresh.
            closer.set(openAt, -1)
            open = null
        }
        const item = items.column(line)
        open = opener(line, item, items.limit())
        if (open) {
            openAt = i
            held.set(i, { quotes: open.quotes, indent: open.indent })
        }
        code.push(open !== null)
    }
    if (open) closer.set(openAt, -1)
    return { code, closer, held }
}

/** For each line, true when it is part of a fenced code block (see `readFences`). */
export function codeFenceMask(lines: string[]): boolean[] {
    return readFences(lines).code
}
