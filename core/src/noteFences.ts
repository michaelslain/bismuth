// core/src/noteFences.ts
// The code of a note as a page draws it: fences, also behind a list's or a quote's mark, and code spans. Every
// reader of links, embeds and tags goes by it (`stripCode` in wikilinks.ts). Pure.

/** A fenced block: its info string, where the text inside starts and ends, and where the whole block does. */
export type Fence = { info: string; start: number; end: number; from: number; to: number }

const MARK = /[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))/y
const OPEN = /[ \t]*(`{3,}(?!.*`)|~{3,})(.*)/y

const widthOf = (space: string) => space.replace(/\t/g, '    ').length

/** Where the text of `line` starts behind `quotes` quote marks; -1 when it has fewer. */
function behindQuotes(line: string, quotes: number): number {
    let at = 0
    for (let i = 0; i < quotes; i++) {
        const mark = /[ \t]*>/y
        mark.lastIndex = at
        if (!mark.test(line)) return -1
        at = mark.lastIndex
    }
    return at
}

type Opened = { marks: string; info: string; quotes: number; item: number }

/** The fence that `line` opens, alone or right behind a list's or a quote's marks. `item` is how far in the list item
 *  around it stands, -1 without one. */
function opening(line: string): Opened | null {
    let at = 0
    let quotes = 0
    let quoteEnd = 0
    let item = -1
    for (;;) {
        MARK.lastIndex = at
        const mark = MARK.exec(line)
        if (!mark) break
        const start = at
        at = MARK.lastIndex
        if (mark[0].endsWith('>')) [quotes, quoteEnd, item] = [quotes + 1, at, -1]
        else if (item === -1) item = widthOf(line.slice(quoteEnd, start) + mark[0].match(/^[ \t]*/)![0])
    }
    OPEN.lastIndex = at
    const open = OPEN.exec(line)
    return open && { marks: open[1]!, info: open[2]!, quotes, item }
}

/** The fenced blocks of `md`. One ends at its closing line, where its quote or list item ends, or with the text. */
export function fencesOf(md: string): Fence[] {
    const out: Fence[] = []
    if (!md.includes('```') && !md.includes('~~~')) return out
    let open: (Opened & { from: number; start: number }) | null = null
    const close = (end: number, to: number) => {
        if (open) out.push({ info: open.info, start: Math.min(open.start, md.length), end: Math.max(open.start, end), from: open.from, to })
        open = null
    }
    for (let at = 0; at <= md.length; ) {
        const nl = md.indexOf('\n', at)
        const to = nl === -1 ? md.length : nl
        const line = md.slice(at, to).replace(/\r$/, '')
        if (open) {
            const text = behindQuotes(line, open.quotes)
            const rest = text === -1 ? '' : line.slice(text)
            const space = rest.match(/^[ \t]*/)![0]
            const isOut = text === -1 || (open.item !== -1 && rest.trim() !== '' && widthOf(space) <= open.item)
            if (isOut) close(at - 1, at - 1)
            else {
                const marks = rest.trim()
                if (marks.length >= open.marks.length && marks === open.marks[0]!.repeat(marks.length)) {
                    close(at - 1, to)
                    at = to + 1
                    continue
                }
            }
        }
        if (!open) {
            const found = opening(line)
            if (found) open = { ...found, from: at, start: to + 1 }
        }
        at = to + 1
    }
    close(md.length, md.length)
    return out
}

/** Same length as `s`, newlines kept, every other char a space. Walks newlines with
 *  indexOf and repeats spaces per line instead of a per-character regex callback. */
export function blankKeepingNewlines(s: string): string {
    if (s.indexOf('\n') === -1) return ' '.repeat(s.length)
    const parts: string[] = []
    let from = 0
    for (;;) {
        const nl = s.indexOf('\n', from)
        if (nl === -1) {
            if (from < s.length) parts.push(' '.repeat(s.length - from))
            break
        }
        if (nl > from) parts.push(' '.repeat(nl - from))
        parts.push('\n')
        from = nl + 1
    }
    return parts.join('')
}

/** Inline code spans blanked: one or more backticks, then the shortest run up to a matching
 *  backtick run on the same line. */
export function blankInlineCode(md: string): string {
    return md.replace(/(`+)(?:(?!\1)[^\n])*?\1/g, m => blankKeepingNewlines(m))
}

/** `md` with its code as spaces, and every offset kept. */
export function blankCode(md: string): string {
    if (!md.includes('`') && !md.includes('~~~')) return md
    let out = ''
    let at = 0
    for (const f of fencesOf(md)) {
        out += md.slice(at, f.from) + blankKeepingNewlines(md.slice(f.from, f.to))
        at = f.to
    }
    return blankInlineCode(out + md.slice(at))
}
