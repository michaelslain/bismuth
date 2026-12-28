import { blockRanges, cellAt, commentPlace, underApart, inlineCodeEnd, lineAbove, lineAt, lineBelow, mathEnd, type CommentPlace, type Range } from './commentPlaces'
import { createError } from './error'

/**
 * Note comments: Obsidian-style `%%…%%` comments inside a markdown note.
 *
 *   %%inline%%                       a comment at a spot
 *   ==anchor words==%%comment%%      a comment attached to words
 *   %%q? [ai] answer [user] ok%%     a thread: a tag starts each later entry
 *
 * Words that `==` cannot hold (several lines, a highlight, a block) stand between two marks, each whole
 * on its own line: `%%[%%the words%%]comment%%`. A reader that goes line by line, or knows nothing of the
 * pair, sees two comments, and with either mark gone every word is still there: a `%%]comment%%` left
 * alone is a comment at a spot, and a `%%[%%` left alone is only not shown. Around a block (a code block, a
 * table, an embed) each mark has a line of its own.
 *
 * In a table a comment stays inside its cell, and a `|` it says is written `\|`, as in any cell.
 *
 * A line break in a comment is written `<br>`, so a comment never breaks the line it is on. One written
 * by hand over several lines reads with them.
 *
 * Pure module: no fs, no framework imports. Nothing is parsed inside
 * frontmatter, fenced code, inline code or math.
 */

export type CommentAuthor = 'user' | 'ai'
export type CommentEntry = { author: CommentAuthor; text: string }
export type NoteComment = {
    n: number
    from: number
    to: number
    anchor: { from: number; to: number; text: string } | null
    body: { from: number; to: number }
    entries: CommentEntry[]
    line: number
    /** Its syntax in the note, which is all of it but the words it is on. */
    marks: Range[]
}
export type TextChange = { from: number; to: number; insert: string }
/** One `%%…%%` of the note: a comment, or either mark of a pair. */
export type CommentToken = Range & { open: boolean; anchored: boolean }

/** `text` as it can be written in a note, the way to try first ahead: a line break as `<br>`, since one
 *  would end the list item, the task or the table row the comment is in, and a pipe escaped, since it would
 *  end a table's cell. Outside a table that would read as `\|`. */
const forms = (text: string): string[] => {
    const line = text.replace(/\n/g, '<br>')
    return line.includes('|') ? [line.replace(/\|/g, '\\|'), line] : [line]
}

/** One line break stays, and so does one empty line. */
const tidyLines = (text: string): string =>
    text.replace(/\r\n?/g, '\n').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n')

function splitEntries(body: string): CommentEntry[] {
    const clean = tidyLines(body.replace(/<br\s*\/?>/gi, '\n'))
    const tag = /(^|\s)\[(ai|user)\](?= )/g
    const entries: CommentEntry[] = []
    let author: CommentAuthor = 'user'
    let last = 0
    let first = true
    for (let m = tag.exec(clean); m; m = tag.exec(clean)) {
        const text = clean.slice(last, m.index).trim()
        if (text || !first) entries.push({ author, text })
        author = m[2] as CommentAuthor
        last = m.index + m[0].length
        first = false
    }
    entries.push({ author, text: clean.slice(last).trim() })
    return entries.filter(e => e.text !== '')
}

/** A piece of comment syntax. One at a `spot` stands for a comment on no words, or for a lost half. */
type Mark = Range & { spot?: boolean }
type Scan = { comments: NoteComment[]; tokens: CommentToken[]; marks: Mark[] }

/** The `==` that starts the words of the comment whose `%%` is at `i`, or -1 when it is on none. */
function anchorStart(md: string, i: number, floor: number, inline: Range[]): number {
    if (md.slice(i - 2, i) !== '==') return -1
    // a mark inside code or math is text, and so is one that holds only a part of it
    const splits = (at: number) => inline.some(r => r.from < at + 2 && r.to > at)
    let open = i - 3 >= floor ? md.lastIndexOf('==', i - 3) : -1
    while (open >= floor && splits(open)) open = md.lastIndexOf('==', open - 1)
    return open < floor || splits(i - 2) || md.slice(open + 2, i - 2).trim() === '' ? -1 : open
}

/** Whether a pair's mark at `pos` has a space of its own before it: a `%` there would fuse with it. */
const padsAfter = (md: string, pos: number, tokens: Range[]): boolean => {
    const sign = pos - / *$/.exec(md.slice(lineAt(md, pos).from, pos))![0].length
    return md[sign - 1] === '%' && !tokens.some(t => t.to === sign)
}

/** The syntax of a pair's opening mark at `mark`. On a line of its own that is up to the words below it, and
 *  a `%` it was kept off is not in it. */
function openMark(md: string, mark: Range, tokens: Range[]): Range {
    const line = lineAt(md, mark.from)
    const before = md.slice(line.from, mark.from)
    if (mark.to < md.length && mark.to === line.to && /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*$/.test(before)) {
        let next = lineBelow(md, line)
        if (next && !/[^ \t>]/.test(md.slice(next.from, next.to))) next = lineBelow(md, next) ?? next
        if (next) {
            const lead = /^[ \t>]*/.exec(md.slice(next.from, Math.min(next.to, next.from + before.length)))![0].length
            return { from: mark.from, to: next.from + lead }
        }
    }
    const pad = md[mark.from - 1] === ' ' && padsAfter(md, mark.from, tokens) ? 1 : 0
    return { from: mark.from - pad, to: mark.to }
}

/** The syntax of a pair's closing mark at `mark`, from the end of the words. */
function closeMark(md: string, mark: Range, floor: number, tokens: Range[]): Range {
    const line = lineAt(md, mark.from)
    let from = mark.from
    // other comments can follow it there
    const after = md.slice(mark.to, line.to).replace(/%%.*?%%/g, '')
    if (line.from > floor && !after.trim() && !/[^ \t>]/.test(md.slice(line.from, mark.from))) {
        let above = lineAbove(md, line)!
        if (above.from > floor && !/[^ \t>]/.test(md.slice(above.from, above.to))) above = lineAbove(md, above)!
        from = above.to
    } else if (md[from - 1] === ' ' && padsAfter(md, from, tokens)) from--
    return { from: Math.max(from, floor), to: mark.to }
}

/** Whether the `%%` at `i` is what is left of a pair's mark that lost a character, so that what runs from it
 *  to `close` is words of the note. A mark is always whole on one line. */
function isTorn(md: string, i: number, close: number, waiting: boolean): boolean {
    const line = lineAt(md, i)
    const signs = (from: number) => md.slice(from, line.to).split('%%').length - 1
    const raw = md.slice(i + 2, close)
    // `%[%%words` and `%%[%words`: an opening mark, with its closing one further on
    if ((md.slice(i - 2, i) === '%[' || raw.startsWith('[%')) && md.includes('%%]', i + 2)) return true
    // `%%]why%`: a closing mark, where `50%` is what it says
    if (waiting && raw[0] === ']' && (close > line.to || (signs(i) % 2 === 1 && /[^%\d]%[^%]/.test(raw)))) return true
    if (!waiting) return false
    const before = md.slice(line.from, i)
    const opens = before.split('[').length
    const closes = before.split(']').length
    // `%%words%%]why%%`: the next `%%` starts a closing mark, not one that ends in a bracket by chance
    if (md[close + 2] === ']') {
        const rest = md.slice(close, lineAt(md, close).to)
        return rest.split('%%').length % 2 === 1 && opens <= closes
    }
    // `%]why%%`: the end of a closing mark
    if (/%\](?:(?!%%).)*$/.test(before) && signs(i) % 2 === 1) return true
    return close > line.to && (/\n[ \t\r]*\n/.test(raw) || closes > opens)
}

function scan(md: string): Scan {
    const comments: NoteComment[] = []
    const tokens: CommentToken[] = []
    if (!md.includes('%%')) return { comments, tokens, marks: [] }
    const blocks = blockRanges(md)
    const inline: Range[] = []
    /** The opening marks no closing one was met for yet. */
    const waiting: { mark: Range; cell: number }[] = []
    let b = 0
    let lastEnd = 0
    // From one character that says something to the next. Going by every character, Chrome's compiler could
    // get stuck on this function once it ran often, and the page froze for good.
    const signs = /[`$\\]|%%/g
    let i = 0
    for (;;) {
        signs.lastIndex = i
        const next = signs.exec(md)
        if (!next) break
        i = next.index
        while (b < blocks.length && blocks[b].to <= i) b++
        if (b < blocks.length && blocks[b].from <= i) {
            i = blocks[b].to
            continue
        }
        const c = md[i]
        const span = c === '`' ? inlineCodeEnd(md, i) : c === '$' ? mathEnd(md, i) : -1
        if (span !== -1) {
            inline.push({ from: i, to: span })
            i = span
        } else if (c === '\\') {
            i += 2
        } else if (c === '`') {
            while (md[i] === '`') i++
        } else if (c === '$') {
            i += md[i + 1] === '$' ? 2 : 1
        } else {
            const close = md.indexOf('%%', i + 2)
            if (close === -1) break
            const cell = cellAt(md, i)
            if (isTorn(md, i, close, waiting.length > 0)) {
                i += 2
                continue
            }
            const mark = { from: i, to: close + 2 }
            const raw = md.slice(i + 2, close)
            i = mark.to
            if (raw === '[') {
                waiting.push({ mark, cell: cell?.from ?? -1 })
                tokens.push({ ...mark, open: true, anchored: false })
                lastEnd = mark.to
                continue
            }
            const ends = raw[0] === ']'
            const body = { from: mark.from + (ends ? 3 : 2), to: close }
            const text = md.slice(body.from, body.to)
            const entries = splitEntries(cell ? text.replace(/\\\|/g, '|') : text)
            if (entries.length === 0 && !ends) continue
            const comment = { n: 0, body, entries: entries.length ? entries : [{ author: 'user' as const, text: '' }], line: 0 }
            const opener = ends ? waiting.findLastIndex(w => w.cell === (cell?.from ?? -1)) : -1
            if (opener !== -1) {
                const open = openMark(md, waiting[opener].mark, tokens)
                const end = closeMark(md, mark, open.to, tokens)
                waiting.splice(opener, 1)
                const anchor = { from: open.to, to: end.from, text: md.slice(open.to, end.from) }
                comments.push({ ...comment, from: open.from, to: mark.to, anchor, marks: [open, end] })
            } else {
                const words = (floor: number) => anchorStart(md, mark.from, Math.max(floor, lastEnd), inline)
                const start = lineAt(md, mark.from).from
                let at = ends ? -1 : words(cell?.from ?? start)
                if (at === -1 && !ends && cell) at = words(start)
                const anchor = at === -1 ? null : { from: at + 2, to: mark.from - 2, text: md.slice(at + 2, mark.from - 2) }
                const marks = anchor ? [{ from: at, to: anchor.from }, { from: anchor.to, to: mark.to }] : [mark]
                comments.push({ ...comment, from: marks[0].from, to: mark.to, anchor, marks })
            }
            tokens.push({ ...mark, open: false, anchored: !ends && !!comments[comments.length - 1].anchor })
            lastEnd = mark.to
        }
    }
    comments.sort((x, y) => x.from - y.from)
    let line = 1
    let at = 0
    comments.forEach((c, k) => {
        for (let next = md.indexOf('\n', at); next !== -1 && next < c.from; next = md.indexOf('\n', at)) {
            line++
            at = next + 1
        }
        c.n = k + 1
        c.line = line
    })
    const marks: Mark[] = [
        ...comments.flatMap(c => (c.anchor ? c.marks : c.marks.map(m => ({ ...m, spot: true })))),
        ...waiting.map(w => ({ ...w.mark, spot: true })),
    ]
    return { comments, tokens, marks: marks.sort((x, y) => x.from - y.from) }
}

export const parseComments = (md: string): NoteComment[] => scan(md).comments

/** Every `%%…%%` of the note, in order. */
export const commentTokens = (md: string): CommentToken[] => scan(md).tokens

/** All of the note's comment syntax, in order: what is left without it is the note as it is read. */
export const commentMarks = (md: string): Range[] => scan(md).marks

function fail(code: string, message: string): never {
    throw createError(code, message)
}

function cleanText(text: string): string {
    const t = tidyLines(text)
        .trim()
        .replace(/(^|\s)\[(ai|user)\](?=\s|$)/g, '$1[$2 ]')
        .replace(/%(?=%)/g, '% ')
        .replace(/<(?=br\s*\/?>)/gi, '< ')
    if (!t) fail('EINVAL', 'comment text is empty')
    return t
}

/** `body` as it stands before the closing `%%`: a trailing `%` would fuse with it, and after a number what a
 *  pair's mark leaves when it loses a `%` would read as a percentage. */
const ended = (body: string, paired: boolean): string => (body.endsWith('%') || (paired && /\d$/.test(body)) ? `${body} ` : body)

/** `paired`: after a `%%]`, where the text starts past the bracket. */
function serialize(entries: CommentEntry[], paired: boolean): string {
    let body = entries
        .map((e, i) => {
            if (i === 0) return e.author === 'ai' ? `[ai] ${e.text}` : e.text
            return `[${e.author}] ${e.text}`
        })
        .join(' ')
    // a comment that starts with a bracket of its own is no half of a pair
    if (!paired && (body[0] === ']' || body === '[')) body = ` ${body}`
    return ended(body, paired)
}

function pick(md: string, n: number): NoteComment {
    const c = parseComments(md)[n - 1]
    if (!Number.isInteger(n) || !c) {
        fail('EINVAL', `no comment number ${n} in this note`)
    }
    return c
}

/** Whether a comment at `i` needs a space before it: a `%` would fuse with the opening %%, and `==`
 *  would make the person's own highlight this comment's anchor, whose marks go when the comment is
 *  resolved. The %% that ends another comment needs none. */
function needsPad(md: string, i: number, tokens: Range[]): boolean {
    if (md[i - 1] === '%') return !tokens.some(c => c.to === i)
    return md.slice(Math.max(0, i - 2), i) === '=='
}

const PAIR_OPEN = '%%[%%'

/** What puts the marks of a pair around `at`: the open one and what comes before the comment's text. */
function pairMarks(md: string, at: CommentPlace, tokens: CommentToken[]): [string, string] {
    const eol = md.includes('\r\n') ? '\r\n' : '\n'
    const first = lineAt(md, at.from)
    const last = lineAt(md, at.to)
    const under = md.slice(first.from, at.from).replace(/[^>\s]/g, ' ')
    const beside = last.from === first.from ? under : /^[ \t>]*/.exec(md.slice(last.from, last.to))![0]
    const gap = (mode: CommentPlace['open'], lead: string) => eol + (mode === 'apart' ? lead.trimEnd() + eol : '') + lead
    const pad = (pos: number) => (padsAfter(md, pos, tokens) ? ' ' : '')
    return [
        at.open === 'beside' ? pad(at.from) + PAIR_OPEN : PAIR_OPEN + gap(at.open, under),
        (at.close === 'beside' ? pad(at.to) : gap(at.close, beside)) + '%%]',
    ]
}

/** The words a comment on `at` goes on, or the spot when there are none. Refuses, and says why, where no
 *  comment can go. */
export function commentSpan(md: string, at: Range): Range {
    const { from, to } = placeAround(md, at, scan(md).comments)
    return { from, to }
}

/** Where a comment on `at` goes among the ones the note has. */
function placeAround(md: string, at: Range, existing: NoteComment[]): CommentPlace {
    let { from, to } = at
    // what is selected on the screen ends at the words, and a mark beside them is hidden
    for (const c of existing) {
        if (!c.anchor) continue
        if (from === to) {
            if (from === c.anchor.to) from = to = c.to
        } else {
            if (from > c.from && from <= c.anchor.from && to > c.anchor.to) from = c.from
            if (to >= c.anchor.to && to < c.to && from < c.anchor.from) to = c.to
        }
    }
    // comments with nothing beside them hold no words
    if (md.slice(from, to).includes('%%') && !stripComments(md.slice(from, to)).trim()) from = to
    if (from === to) {
        // the marks that start a highlight stay against its words
        const start = md.slice(from - 1, from + 1) === '==' ? from - 1 : md.slice(Math.max(0, from - 2), from) === '==' ? from - 2 : -1
        if (start !== -1 && /^(?:$|\s)/.test(md[start - 1] ?? '') && /[^\s=]/.test(md[start + 2] ?? '')) from = to = start
    }
    const place = commentPlace(md, { from, to })
    for (const c of existing) {
        const { from: a, to: b } = place
        if (a === b) {
            if (c.marks.some(m => a > m.from && a < m.to)) fail('EINVAL', `comment ${c.n} is at this spot already: reply to it`)
            continue
        }
        const apart = b <= c.from || a >= c.to
        const around = a <= c.from && b >= c.to
        const within = !!c.anchor && a >= c.anchor.from && b <= c.anchor.to
        const same = within && a === c.anchor!.from && b === c.anchor!.to
        if (same || !(apart || around || within))
            fail('EINVAL', `comment ${c.n} is on ${same ? 'these words' : 'some of these words'} already: reply to it, or select ${same ? 'fewer or more words' : 'all of its words, or none'}`)
    }
    return place
}

/** One change that makes all of `edits`, which are in order and apart. */
function together(md: string, edits: TextChange[]): TextChange {
    const from = edits[0].from
    const to = edits[edits.length - 1].to
    let insert = ''
    let at = from
    for (const e of edits) {
        insert += md.slice(at, e.from) + e.insert
        at = e.to
    }
    return { from, to, insert: insert + md.slice(at, to) }
}

/** The words a comment is on, without the comments among them. A `---` they start with opens no frontmatter. */
const words = (c: NoteComment): string | null => c.anchor && stripComments(`\n${c.anchor.text}`)

/** What each comment is on and says. */
const said = (all: NoteComment[]): string => JSON.stringify(all.map(c => [words(c), c.entries]))

/** The first of `changes` to what comment `c` says that leaves it on its words, saying `entries`, and the
 *  others as they were. */
function checked(md: string, changes: TextChange[], c: NoteComment, entries: CommentEntry[]): TextChange {
    const others = (all: NoteComment[]) => all.filter((_, i) => i !== c.n - 1)
    const before = said(others(parseComments(md)))
    const says = JSON.stringify(entries.filter(e => e.text))
    const change = changes.find(change => {
        const after = scan(applyChange(md, change)).comments
        const now = after[c.n - 1]
        return now && JSON.stringify(now.entries) === says && words(now) === words(c) && said(others(after)) === before
    })
    return change ?? fail('EINVAL', `comment ${c.n} cannot hold this text where it is`)
}

/** `text` by its words and paragraphs alone. */
const airless = (text: string) => text.replace(/[ \t\r]+/g, '').replace(/\n{3,}/g, '\n\n').trim()

export const addCommentChange = (md: string, at: Range, text: string, author: CommentAuthor): TextChange =>
    addComment(md, at, text, author).change

/** The change that writes a comment, and the number it then has. */
export function addComment(
    md: string,
    at: Range,
    text: string,
    author: CommentAuthor,
): { change: TextChange; n: number } {
    const entry = { author, text: cleanText(text) }
    const { comments: existing, tokens } = scan(md)
    const place = placeAround(md, at, existing)
    const { from, to } = place
    const ranged = to > from
    const bodies = (paired: boolean) => forms(serialize([entry], paired)).map(b => `${b}%%`)
    /** What is written after the comment itself. */
    let past = 0
    /** `own` is the edit that ends with the comment's text. */
    const ways: { edits: TextChange[]; own: TextChange }[] = []
    const way = (first: TextChange | null, own: TextChange) => ways.push({ edits: first ? [first, own] : [own], own })
    if (ranged) {
        const words = md.slice(from, to)
        // a cell's `<br>` is a line break in the editor of the cell
        const lines = cellAt(md, from) ? /[\r\n]|<br\s*\/?>/i : /[\r\n]/
        if (place.open === 'beside' && place.close === 'beside' && !lines.test(words))
            for (const body of bodies(false)) way({ from, to: from, insert: '==' }, { from: to, to, insert: `==%%${body}` })
        const [open, close] = pairMarks(md, place, tokens)
        for (const body of bodies(true)) way({ from, to: from, insert: open }, { from: to, to, insert: close + body })
    } else {
        // Past a space that follows such marks the comment goes before that space with a pad of its
        // own, so the space resolving takes is always the one added here.
        const spot = md[from - 1] === ' ' && needsPad(md, from - 1, tokens) ? from - 1 : from
        const pad = needsPad(md, spot, tokens) ? ' ' : ''
        const [before, after] = place.pad
        past = after.length
        for (const body of bodies(false)) way(null, { from: spot, to: spot, insert: `${before}${pad}%%${body}${after}` })
    }
    // Words marked with == cannot hold the marks of another comment: that one becomes a pair.
    const around = existing.find(c => c.anchor && isMarked(md, c) && from >= c.anchor.from && to <= c.anchor.to)
    if (around) {
        const words = around.anchor!
        const [open, close] = pairMarks(md, { ...words, open: 'beside', close: 'beside', pad: ['', ''] }, tokens)
        const { to: end } = around.body
        const said = md.slice(around.body.from, end)
        const room = { from: end, to: end, insert: ended(said, true).slice(said.length) }
        for (const { edits, own } of ways.slice())
            ways.push({
                own,
                edits: [{ from: around.from, to: words.from, insert: open }, ...edits, { from: words.to, to: around.body.from, insert: close }, room],
            })
    }
    // Every other comment has to be there as it was, this one on its words, and the note has to read the
    // same: a stray %% earlier in the note would pair with a new mark, and resolving that comment would
    // delete the text between them.
    const read = stripComments(md)
    for (const { edits, own } of ways) {
        const change = together(md, edits)
        const now = applyChange(md, change)
        const after = scan(now).comments
        const moved = edits.slice(0, edits.indexOf(own) + 1).reduce((sum, e) => sum + e.insert.length - (e.to - e.from), 0)
        const mine = after.findIndex(c => c.to === own.to + moved - past)
        const c = after[mine]
        if (!c || c.entries.length !== 1 || c.entries[0].text !== entry.text || c.entries[0].author !== author) continue
        if (ranged ? c.anchor?.text !== md.slice(from, to) : c.anchor) continue
        if (said(after.filter(o => o !== c)) !== said(existing)) continue
        const reads = stripComments(now)
        if (ranged ? reads === read : airless(reads) === airless(read)) return { change, n: mine + 1 }
    }
    return fail('EINVAL', 'a comment cannot be placed here: a stray %% before it would pair with its marks')
}

/** Whether the comment's words are marked with `==`. */
const isMarked = (md: string, c: NoteComment): boolean => !!c.anchor && md[c.body.from - 1] !== ']'

export function replyChange(
    md: string,
    n: number,
    text: string,
    author: CommentAuthor,
): TextChange {
    const t = cleanText(text)
    const c = pick(md, n)
    const raw = md.slice(c.body.from, c.body.to)
    const from = c.body.from + raw.trimEnd().length
    const changes = forms(t).map(body => ({
        from,
        to: c.body.to,
        insert: ended(` [${author}] ${body}`, md[c.body.from - 1] === ']'),
    }))
    return checked(md, changes, c, [...c.entries, { author, text: t }])
}

export function editEntryChange(
    md: string,
    n: number,
    entry: number,
    text: string,
): TextChange {
    const t = cleanText(text)
    const c = pick(md, n)
    if (!Number.isInteger(entry) || entry < 0 || entry >= c.entries.length) {
        fail('EINVAL', `comment ${n} has no entry ${entry}`)
    }
    const entries = c.entries.map((e, i) => (i === entry ? { ...e, text: t } : e))
    const changes = forms(serialize(entries, md[c.body.from - 1] === ']')).map(insert => ({ from: c.body.from, to: c.body.to, insert }))
    return checked(md, changes, c, entries)
}

/** What leaving a comment at a spot out of the text a reader sees does to `md`: the space or the line it
 *  had to itself goes with it. */
function hiding(md: string, mark: Mark): Range {
    let { from, to } = mark
    const atEnd = to >= md.length || md[to] === '\n' || md[to] === '\r'
    while (atEnd && from > 0 && (md[from - 1] === ' ' || md[from - 1] === '\t')) from--
    const aloneOnLine = (from === 0 || md[from - 1] === '\n') && atEnd
    if (aloneOnLine) {
        if (md[to] === '\r') to++
        if (md[to] === '\n') to++
    } else if (!atEnd && md[to] === ' ' && (from === 0 || md[from - 1] === ' ')) {
        to++
    }
    return { from, to }
}

/** The line break `addCommentChange` put after or before a comment that stands alone on its line. */
function ownLine(md: string, c: NoteComment): Range | null {
    const line = lineAt(md, c.from)
    if (c.to !== line.to || md.slice(line.from, c.from).trim()) return null
    const above = lineAbove(md, line)
    const below = lineBelow(md, line)
    const blank = (r: Range | null) => !!r && !md.slice(r.from, r.to).trim()
    if (above && below && !blank(above) && blank(below)) return { from: c.from, to: below.from }
    return above && blank(above) && (!below || blank(below)) && underApart(md, line)
        ? { from: above.to, to: below ? below.from : c.to }
        : null
}

/** Removes comment `n` from the note, keeping its anchor words. Everything else is the person's: of the
 *  space around it only what `addCommentChange` put there goes. */
export function resolveChange(md: string, n: number): TextChange {
    const c = pick(md, n)
    const { tokens } = scan(md)
    // a comment that starts right here needs the space, or its marks would fuse with those before it
    const fuses = tokens.some(t => t.from === c.to)
    if (c.anchor) {
        const pad = fuses && c.anchor.text.endsWith('%') && !tokens.some(t => t.to === c.anchor!.to) ? ' ' : ''
        return { from: c.from, to: c.to, insert: c.anchor.text + pad }
    }
    const own = ownLine(md, c)
    if (own) return { ...own, insert: '' }
    const padded = md[c.from - 1] === ' ' && needsPad(md, c.from - 1, tokens)
    return { from: padded && !fuses ? c.from - 1 : c.from, to: c.to, insert: '' }
}

export function applyChange(md: string, c: TextChange): string {
    return md.slice(0, c.from) + c.insert + md.slice(c.to)
}

export function stripComments(md: string): string {
    return without(md, scan(md).marks)
}

/** `md` without `marks`; `cut` hears of each piece taken out, in turn. */
function without(md: string, marks: Mark[], cut?: (at: Range) => void): string {
    // the marks around words first, so that a comment on none is seen between what a reader sees beside it
    const spots = marks.filter(m => m.spot).map(m => ({ ...m }))
    const around = marks.filter(m => !m.spot)
    let kept = ''
    let at = 0
    let past = 0
    for (const spot of spots) {
        while (around[past] && around[past].to <= spot.from) {
            kept += md.slice(at, around[past].from)
            at = around[past++].to
        }
        const gone = at - kept.length
        spot.from -= gone
        spot.to -= gone
    }
    for (const mark of around.slice(past)) {
        kept += md.slice(at, mark.from)
        at = mark.to
    }
    let out = kept + md.slice(at)
    if (cut) for (const mark of around.toReversed()) cut(mark)
    const take = (at: Range) => {
        cut?.(at)
        out = applyChange(out, { ...at, insert: '' })
    }
    for (const spot of spots.reverse()) take(hiding(out, spot))
    return out
}

/** The comments that sit inside one block of text. A pair of `%%` with a blank line between them is as
 *  likely two stray marks, and what reads a note block by block leaves it as text. */
function inBlocks(md: string): Scan {
    const all = scan(md)
    const runsOn = (r: Range) => /\n[ \t\r]*\n/.test(md.slice(r.from, r.to))
    const out = all.comments.filter(c => runsOn(c.body)).flatMap(c => c.marks.map(m => m.from))
    return {
        comments: all.comments.filter(c => !runsOn(c.body)),
        tokens: all.tokens.filter(t => !runsOn(t)),
        marks: all.marks.filter(m => !out.includes(m.from)),
    }
}

/** The note's `%%…%%` that sit inside one block, for `editAroundComments`. */
export const tokensInBlocks = (md: string): CommentToken[] => inBlocks(md).tokens

/** `stripComments` for the comments inside one block, with the lines of `md` that each line of the result was read from (0-based, both
 *  ends included): a comment over several lines joins the lines it starts and ends on. */
export function stripCommentsByLine(md: string): { text: string; lines: { first: number; last: number }[] } {
    // for each character of `text`, the line of `md` it sits on
    let line = 0
    const at = Array.from(md.split(''), ch => (ch === '\n' ? line++ : line))
    const text = without(md, inBlocks(md).marks, c => at.splice(c.from, c.to - c.from))
    let pos = 0
    const lines = text.split('\n').map(l => {
        const end = pos + l.length
        const read = { first: at[pos] ?? line, last: at[end] ?? line }
        pos = end + 1
        return read
    })
    return { text, lines }
}

/** Whether text an `editAroundComments` edit was given holds a comment. */
export const holdsComment = (masked: string): boolean => /[\uE000\uE002]/.test(masked)

/** What stands for a comment there: \uE002 starts the opening mark of a pair, \uE000 any other. */
export const COMMENT_TOKEN = /[\uE000\uE002]\d+\uE001/g
const MASKED = /(==\s*==)?[\uE000\uE002](\d+)\uE001/g

/** Runs `edit` on `md`, or on the `range` of it, with each `%%…%%` replaced by a token, and puts the
 *  comments back in what it returns, so an edit never reads or changes what a comment says. An anchor
 *  left with no words loses its marks. */
export function editAroundComments(
    md: string,
    edit: (masked: string) => string,
    { range = { from: 0, to: md.length }, tokens = commentTokens(md) }: { range?: Range; tokens?: CommentToken[] } = {},
): string {
    const cs = tokens
        .map(t => ({ ...t, from: Math.max(t.from, range.from), to: Math.min(t.to, range.to) }))
        .filter(t => t.from < t.to)
    let masked = md.slice(range.from, range.to)
    for (let i = cs.length - 1; i >= 0; i--)
        masked = applyChange(masked, { from: cs[i].from - range.from, to: cs[i].to - range.from, insert: `${cs[i].open ? '\uE002' : '\uE000'}${i}\uE001` })
    return edit(masked).replace(MASKED, (_, empty: string | undefined, i: string, at: number, all: string) => {
        const { anchored, from, to } = cs[Number(i)]
        const marks = anchored ? '' : (empty ?? '')
        // marks the edit moved up against the comment are kept apart from it; ones already there stay
        const meets = (before: string) => before.endsWith('%') || (!anchored && before.endsWith('=='))
        const pad = meets(all.slice(0, at) + marks) && !meets(md.slice(0, from)) ? ' ' : ''
        return `${marks}${pad}${md.slice(from, to)}`
    })
}

/** `next`, the new wording of a text, with the comment tokens of the old one (`masked`, see
 *  `editAroundComments`) carried over. A comment on or beside words that did not change stays there; one
 *  on words that did goes at the end. The two marks of a pair go to the two ends. What changed is what lies between the start and the end both
 *  wordings share, spaces aside. */
export function carryComments(masked: string, next: string): string {
    /** `before` and `after`: the characters right beside it, '' for a space or an end of the text. */
    type Mark = { token: string; from: number; to: number; before: string; after: string }
    const marks: Mark[] = []
    let old = ''
    let last = 0
    const read = (text: string) => (old += text.replace(/\s/g, ''))
    for (const m of masked.matchAll(/(?:==((?:(?!==|[\uE000\uE002]).)+)==)?([\uE000\uE002]\d+\uE001)/g)) {
        read(masked.slice(last, m.index))
        const from = old.length
        read(m[1] ?? '')
        last = m.index + m[0].length
        const beside = (i: number) => (masked[i] ?? '').trim()
        marks.push({ token: m[2], from, to: old.length, before: beside(m.index - 1), after: beside(last) })
    }
    read(masked.slice(last))

    // where each character that is no space sits in `next`
    const at = [...next.matchAll(/\S/g)].map(m => m.index)
    const same = (i: number, j: number) => old[i] === next[at[j]]
    const most = Math.min(old.length, at.length)
    let head = 0
    while (head < most && same(head, head)) head++
    let tail = 0
    while (tail < most - head && same(old.length - 1 - tail, at.length - 1 - tail)) tail++
    const beside = (i: number) => (next[i] ?? '').trim()
    const joins = (i: number) => /^[\p{L}\p{N}\p{M}_]{2}/u.test(next.slice(i - 1, i + 1))
    /** The space a comment on no words needs before it at `i`: the one it had, or one that keeps it off a
     *  % or ==, as in `needsPad`. */
    const leadOf = (before: string, i: number) => (!before || /(?:%|==)$/.test(next.slice(0, i)) ? ' ' : '')
    /** The place in `next` of the old characters `from`..`to`, or null when they changed. */
    const placeOf = ({ token, from, to, before, after }: Mark): Range | null => {
        if (token[0] === '\uE002') {
            // an opening mark sits before the character after it
            const shift = from < head ? 0 : from >= old.length - tail && from < old.length ? at.length - old.length : null
            if (shift === null) return null
            const start = at[from + shift]
            return joins(start) && !before ? null : { from: start, to: start }
        }
        // a comment on no words sits after the character before it
        const first = from === to ? from - 1 : from
        const shift = to <= head ? 0 : first >= old.length - tail ? at.length - old.length : null
        if (shift === null || first < 0) return null
        const end = at[to - 1 + shift] + 1
        const start = from === to ? end : at[first + shift]
        const kept = beside(end) === after
        // on no words: what follows it is still a space, or still runs on from it
        if (from === to) return beside(end) === '' || (kept && !leadOf(before, end)) ? { from: end, to: end } : null
        // on words: they are no part of a longer word that was not there before
        const grew = joins(end) && !kept
        const led = start > 0 && joins(start) && beside(start - 1) !== before
        return grew || led ? null : { from: start, to: end }
    }

    let out = next
    const first: string[] = []
    const loose: string[] = []
    for (const mark of marks.reverse()) {
        const place = placeOf(mark)
        if (!place) (mark.token[0] === '\uE002' ? first : loose).unshift(mark.token)
        else if (mark.token[0] === '\uE002') out = applyChange(out, { ...place, insert: mark.token })
        else if (place.from === place.to) {
            out = applyChange(out, { ...place, insert: leadOf(mark.before, place.from) + mark.token })
        } else out = applyChange(out, { ...place, insert: `==${next.slice(place.from, place.to)}==${mark.token}` })
    }
    return first.join('') + [out, ...loose].join(' ')
}

/** A comment on more of the note than this many characters names only how its words start and end. */
const MAX_WORDS = 400

export function formatCommentsForAgent(
    path: string,
    comments: NoteComment[],
): string {
    if (comments.length === 0) return ''
    const lines = [
        `Comments in ${path} (reply: bismuth comment reply "${path}" <n> "<text>"; resolve: bismuth comment resolve "${path}" <n>):`,
    ]
    const inset = (text: string) => text.replace(/\n/g, '\n   ')
    for (const c of comments) {
        const words = c.anchor && stripComments(c.anchor.text).replace(/\s*\n\s*/g, ' ').trim()
        const on = words ? `on "${words.length > MAX_WORDS ? `${words.slice(0, MAX_WORDS / 2)} … ${words.slice(-MAX_WORDS / 2)}` : words}" ` : ''
        const [first, ...rest] = c.entries
        const head = first.author === 'ai' ? `ai: ${first.text}` : first.text
        lines.push(`${c.n}. ${on}(line ${c.line}): ${inset(head)}`)
        for (const e of rest) lines.push(`   ${e.author}: ${inset(e.text)}`)
    }
    return lines.join('\n')
}
