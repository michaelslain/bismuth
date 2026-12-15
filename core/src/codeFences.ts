// Which lines of a note sit in a fenced code block. Pure and import-free, so the WebView bundle
// can use it as well as core. It reads fences the way the editor draws them (CommonMark): a fence
// may open after a list marker or a quote's `>`, and then ends with that list item or quote.
// `stripCode` (wikilinks.ts), which the tag, link and comment readers use, also ends a fence at a
// closer followed by other text; CommonMark and this mask do not.

// Quote markers and list markers, then the fence run and the rest of the line.
const OPENER = /^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/
const CLOSER = /^[ \t]*(`{3,}|~{3,})[ \t]*$/

type Open = {
    fence: string
    /** How many `>` markers the opener sat inside: each line of the fence carries them. */
    quotes: number
    /** Column the list item's text starts at, when the fence opened after a list marker: a
     *  written line indented less ends the item and the fence with it. 0 outside a list item. */
    indent: number
}

function opener(line: string): Open | null {
    const m = OPENER.exec(line)
    if (!m) return null
    // A backtick run followed by another backtick on the line is inline code, not a fence.
    if (m[2][0] === '`' && m[3].includes('`')) return null
    const prefix = m[1]
    const quotes = (prefix.match(/>/g) ?? []).length
    const afterQuotes = prefix.replace(/^(?:[ \t]*>)*/, '')
    const inList = /[-*+.)][ \t]+$/.test(afterQuotes)
    return { fence: m[2], quotes, indent: inList ? afterQuotes.length : 0 }
}

/** The line with `n` quote markers taken off, or null when it has fewer: the quote ended. */
function unquote(line: string, n: number): string | null {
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
}

const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/

/** Every fenced code block in a note. An unclosed fence runs to the end of its list item or
 *  quote, or to the end of the note. A fence indented under a list item's text belongs to the
 *  item, as a fence written after its marker does. */
export function readFences(lines: string[]): Fences {
    const code: boolean[] = []
    const closer = new Map<number, number>()
    let open: Open | null = null
    let openAt = -1
    // The text column of the list item the lines are in, 0 outside one.
    let item = 0
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (open) {
            const body = unquote(line, open.quotes)
            const width = body === null ? 0 : /^[ \t]*/.exec(body)![0].length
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
        const width = /^[ \t]*/.exec(line)![0].length
        const marker = LIST_ITEM.exec(line)
        if (marker) item = marker[0].length
        else if (line.trim() !== '' && width < item) item = 0
        open = opener(line)
        if (open && open.indent === 0 && open.quotes === 0 && item > 0 && width >= item) open.indent = item
        if (open) openAt = i
        code.push(open !== null)
    }
    if (open) closer.set(openAt, -1)
    return { code, closer }
}

/** For each line, true when it is part of a fenced code block (see `readFences`). */
export function codeFenceMask(lines: string[]): boolean[] {
    return readFences(lines).code
}
