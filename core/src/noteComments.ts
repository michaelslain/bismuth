import { createError } from './error'

/**
 * Note comments: Obsidian-style `%%…%%` comments inside a markdown note.
 *
 *   %%inline%%                       a comment at a spot
 *   ==anchor words==%%comment%%      a comment attached to words
 *   %%q? [ai] answer [user] ok%%     a thread: a tag starts each later entry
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
}
export type TextChange = { from: number; to: number; insert: string }

type Range = { from: number; to: number }

/** Frontmatter and fenced code blocks, as sorted offset ranges. */
function blockRanges(md: string): Range[] {
    const out: Range[] = []
    const lines: { start: number; end: number; text: string }[] = []
    let pos = 0
    for (const text of md.split('\n')) {
        lines.push({ start: pos, end: pos + text.length, text })
        pos += text.length + 1
    }
    let i = 0
    if (lines[0]?.text.replace(/\r$/, '') === '---') {
        for (let j = 1; j < lines.length; j++) {
            const t = lines[j].text.replace(/\r$/, '')
            if (t === '---' || t === '...') {
                out.push({ from: 0, to: lines[j].end })
                i = j + 1
                break
            }
        }
    }
    for (; i < lines.length; i++) {
        const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i].text)
        if (!open) continue
        const ch = open[1][0]
        const len = open[1].length
        const close = new RegExp(`^ {0,3}\\${ch}{${len},}\\s*$`)
        let end = md.length
        let j = i + 1
        for (; j < lines.length; j++) {
            if (close.test(lines[j].text)) {
                end = lines[j].end
                break
            }
        }
        out.push({ from: lines[i].start, to: end })
        i = j
    }
    return out
}

/** End of an inline code span opening at `i`, or -1 when it never closes. */
function inlineCodeEnd(md: string, i: number): number {
    let k = 0
    while (md[i + k] === '`') k++
    let j = i + k
    while (j < md.length) {
        if (md[j] === '\n' && /^\n[ \t]*(\n|$)/.test(md.slice(j, j + 200)))
            return -1
        if (md[j] !== '`') {
            j++
            continue
        }
        let m = 0
        while (md[j + m] === '`') m++
        if (m === k) return j + m
        j += m
    }
    return -1
}

/** End of a math span opening at `i`, or -1 when it is not math. */
function mathEnd(md: string, i: number): number {
    if (md[i + 1] === '$') {
        const close = md.indexOf('$$', i + 2)
        return close === -1 ? -1 : close + 2
    }
    if (/\s/.test(md[i + 1] ?? ' ')) return -1
    for (let j = i + 1; j < md.length && md[j] !== '\n'; j++) {
        if (md[j] === '\\') {
            j++
            continue
        }
        if (md[j] === '$') {
            if (/\s/.test(md[j - 1]) || /\d/.test(md[j + 1] ?? '')) return -1
            return j + 1
        }
    }
    return -1
}

function splitEntries(body: string): CommentEntry[] {
    const clean = body.replace(/\s*[\r\n]+\s*/g, ' ')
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

export function parseComments(md: string): NoteComment[] {
    const blocks = blockRanges(md)
    const inline: Range[] = []
    const out: NoteComment[] = []
    let b = 0
    let lastEnd = 0
    let i = 0
    while (i < md.length) {
        while (b < blocks.length && blocks[b].to <= i) b++
        if (b < blocks.length && blocks[b].from <= i) {
            i = blocks[b].to
            continue
        }
        const c = md[i]
        if (c === '\\') {
            i += 2
        } else if (c === '`') {
            const end = inlineCodeEnd(md, i)
            if (end === -1) {
                while (md[i] === '`') i++
            } else {
                inline.push({ from: i, to: end })
                i = end
            }
        } else if (c === '$') {
            const end = mathEnd(md, i)
            if (end === -1) i += md[i + 1] === '$' ? 2 : 1
            else {
                inline.push({ from: i, to: end })
                i = end
            }
        } else if (c === '%' && md[i + 1] === '%') {
            const close = md.indexOf('%%', i + 2)
            if (close === -1) break
            const body = md.slice(i + 2, close)
            const entries = splitEntries(body)
            if (entries.length === 0) {
                i = close + 2
                continue
            }
            let from = i
            let anchor: NoteComment['anchor'] = null
            if (md.slice(i - 2, i) === '==') {
                const lineStart = md.lastIndexOf('\n', i - 1) + 1
                const floor = Math.max(lineStart, lastEnd)
                const open = i - 3 >= floor ? md.lastIndexOf('==', i - 3) : -1
                const text = open === -1 ? '' : md.slice(open + 2, i - 2)
                if (
                    open >= floor &&
                    text.trim() !== '' &&
                    !inline.some(r => r.from < i && r.to > open)
                ) {
                    from = open
                    anchor = { from: open + 2, to: i - 2, text }
                }
            }
            const to = close + 2
            out.push({
                n: out.length + 1,
                from,
                to,
                anchor,
                body: { from: i + 2, to: close },
                entries,
                line: md.slice(0, from).split('\n').length,
            })
            lastEnd = to
            i = to
        } else {
            i++
        }
    }
    return out
}

function fail(code: string, message: string): never {
    throw createError(code, message)
}

function cleanText(text: string): string {
    const t = text
        .replace(/\s*[\r\n]+\s*/g, ' ')
        .trim()
        .replace(/(^|\s)\[(ai|user)\](?=\s|$)/g, '$1[$2 ]')
        .replace(/%(?=%)/g, '% ')
    if (!t) fail('EINVAL', 'comment text is empty')
    return t
}

function serialize(entries: CommentEntry[]): string {
    const body = entries
        .map((e, i) => {
            if (i === 0) return e.author === 'ai' ? `[ai] ${e.text}` : e.text
            return `[${e.author}] ${e.text}`
        })
        .join(' ')
    // a trailing % would fuse with the closing %%
    return body.endsWith('%') ? `${body} ` : body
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
function needsPad(md: string, i: number, comments: NoteComment[]): boolean {
    if (md[i - 1] === '%') return !comments.some(c => c.to === i)
    return md.slice(Math.max(0, i - 2), i) === '=='
}

export function addCommentChange(
    md: string,
    at: Range,
    text: string,
    author: CommentAuthor,
): TextChange {
    const t = cleanText(text)
    let { from, to } = at
    if (!(from >= 0 && to >= from && to <= md.length)) {
        fail('EINVAL', `comment position ${from}-${to} is outside the note`)
    }
    const ranged = to > from
    if (ranged) {
        while (from < to && /\s/.test(md[from])) from++
        while (to > from && /\s/.test(md[to - 1])) to--
        if (from === to) fail('EINVAL', 'an anchor cannot be only whitespace')
    }
    const body = serialize([{ author, text: t }])
    const existing = parseComments(md)
    for (const c of existing) {
        const inside = from === to ? from > c.from && from < c.to : from < c.to && to > c.from
        if (inside) fail('EINVAL', `comment position overlaps comment ${c.n}`)
    }
    for (const r of blockRanges(md)) {
        if (from <= r.to && to >= r.from)
            fail('EINVAL', 'a comment cannot be placed in or on the edge of frontmatter or a code block')
    }
    let change: TextChange
    if (!ranged) {
        // Past a space that follows such marks the comment goes before that space with a pad of its
        // own, so the space resolving takes is always the one added here.
        if (md[from - 1] === ' ' && needsPad(md, from - 1, existing)) from = to = from - 1
        const pad = needsPad(md, from, existing) ? ' ' : ''
        change = { from, to, insert: `${pad}%%${body}%%` }
    } else {
        const words = md.slice(from, to)
        if (/[\r\n]/.test(words)) {
            fail('EINVAL', 'an anchor cannot cross a line break')
        }
        if (words.includes('==') || words.includes('%%')) {
            fail('EINVAL', 'anchor words cannot contain == or %%')
        }
        change = { from, to, insert: `==${words}==%%${body}%%` }
    }
    // The one more comment has to be this one: a stray %% earlier in the note would pair with the
    // opening mark, and resolving that comment would delete the text between them. An
    // anchor has to read back whole, or its == marks would stay behind.
    const after = parseComments(applyChange(md, change))
    const end = change.from + change.insert.length
    const added = after.find(c => c.to === end && c.body.to - c.body.from === body.length)
    const kept = !ranged || added?.anchor?.text === md.slice(from, to)
    if (!added || !kept || after.length !== existing.length + 1) {
        fail('EINVAL', `a comment cannot be placed at ${from}-${to} (code, math, frontmatter or after a stray %%)`)
    }
    return change
}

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
    let insert = ` [${author}] ${t}`
    if (insert.endsWith('%')) insert += ' '
    return { from, to: c.body.to, insert }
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
    return { from: c.body.from, to: c.body.to, insert: serialize(entries) }
}

/** What leaving comment `c` out of the text a reader sees does to `md`: its anchor words stay, and the
 *  space or the line it had to itself goes with it. */
function hiding(md: string, c: NoteComment): TextChange {
    if (c.anchor) return { from: c.from, to: c.to, insert: c.anchor.text }
    let from = c.from
    let to = c.to
    const atEnd = to >= md.length || md[to] === '\n' || md[to] === '\r'
    while (atEnd && from > 0 && (md[from - 1] === ' ' || md[from - 1] === '\t')) from--
    const aloneOnLine = (from === 0 || md[from - 1] === '\n') && atEnd
    if (aloneOnLine) {
        if (md[to] === '\r') to++
        if (md[to] === '\n') to++
    } else if (!atEnd && md[to] === ' ' && (from === 0 || md[from - 1] === ' ')) {
        to++
    }
    return { from, to, insert: '' }
}

/** Removes comment `n` from the note, keeping its anchor words. Everything else is the person's: of the
 *  spaces around it only the pad `addCommentChange` put before it goes, and never a line break. */
export function resolveChange(md: string, n: number): TextChange {
    const c = pick(md, n)
    const all = parseComments(md)
    // a comment that starts right here needs the space, or its marks would fuse with those before it
    const fuses = all.some(o => o.from === c.to && !o.anchor)
    if (c.anchor) {
        const pad = fuses && c.anchor.text.endsWith('%') ? ' ' : ''
        return { from: c.from, to: c.to, insert: c.anchor.text + pad }
    }
    const padded = md[c.from - 1] === ' ' && needsPad(md, c.from - 1, all)
    return { from: padded && !fuses ? c.from - 1 : c.from, to: c.to, insert: '' }
}

export function applyChange(md: string, c: TextChange): string {
    return md.slice(0, c.from) + c.insert + md.slice(c.to)
}

export function stripComments(md: string): string {
    const cs = parseComments(md)
    let out = md
    for (let i = cs.length - 1; i >= 0; i--) {
        out = applyChange(out, hiding(out, cs[i]))
    }
    return out
}

/** The comments that sit inside one block of text. A pair of `%%` with a blank line between them is as
 *  likely two stray marks, and what reads a note block by block leaves it as text. */
export function commentsInBlocks(md: string): NoteComment[] {
    return parseComments(md).filter(c => !/\n[ \t\r]*\n/.test(md.slice(c.body.from, c.body.to)))
}

/** `stripComments` for the comments inside one block, with the lines of `md` that each line of the result was read from (0-based, both
 *  ends included): a comment over several lines joins the lines it starts and ends on. */
export function stripCommentsByLine(md: string): { text: string; lines: { first: number; last: number }[] } {
    const cs = commentsInBlocks(md)
    // for each character of `text`, the line of `md` it sits on
    let line = 0
    const at = Array.from(md.split(''), ch => (ch === '\n' ? line++ : line))
    let text = md
    for (let i = cs.length - 1; i >= 0; i--) {
        const c = cs[i]
        const change = hiding(text, c)
        const kept = change.insert.split('').map(() => at[c.from])
        at.splice(change.from, change.to - change.from, ...kept)
        text = applyChange(text, change)
    }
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
export const holdsComment = (masked: string): boolean => masked.includes('\uE000')

const MASKED = /(==\s*==)?\uE000(\d+)\uE001/g

/** Runs `edit` on `md`, or on the `range` of it, with each `%%…%%` replaced by a token, and puts the
 *  comments back in what it returns, so an edit never reads or changes what a comment says. An anchor
 *  left with no words loses its marks. */
export function editAroundComments(
    md: string,
    edit: (masked: string) => string,
    { range = { from: 0, to: md.length }, comments = parseComments(md) }: { range?: Range; comments?: NoteComment[] } = {},
): string {
    const cs = comments
        .map(c => ({
            anchored: !!c.anchor,
            from: Math.max(c.body.from - 2, range.from),
            to: Math.min(c.to, range.to),
        }))
        .filter(c => c.from < c.to)
    let masked = md.slice(range.from, range.to)
    for (let i = cs.length - 1; i >= 0; i--)
        masked = applyChange(masked, { from: cs[i].from - range.from, to: cs[i].to - range.from, insert: `\uE000${i}\uE001` })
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
 *  on words that did goes at the end. What changed is what lies between the start and the end both
 *  wordings share, spaces aside. */
export function carryComments(masked: string, next: string): string {
    /** `before` and `after`: the characters right beside it, '' for a space or an end of the text. */
    type Mark = { token: string; from: number; to: number; before: string; after: string }
    const marks: Mark[] = []
    let old = ''
    let last = 0
    const read = (text: string) => (old += text.replace(/\s/g, ''))
    for (const m of masked.matchAll(/(?:==((?:(?!==|\uE000).)+)==)?(\uE000\d+\uE001)/g)) {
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
    const placeOf = ({ from, to, before, after }: Mark): Range | null => {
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
    const loose: string[] = []
    for (const mark of marks.reverse()) {
        const place = placeOf(mark)
        if (!place) loose.unshift(mark.token)
        else if (place.from === place.to) {
            out = applyChange(out, { ...place, insert: leadOf(mark.before, place.from) + mark.token })
        } else out = applyChange(out, { ...place, insert: `==${next.slice(place.from, place.to)}==${mark.token}` })
    }
    return [out, ...loose].join(' ')
}

export function formatCommentsForAgent(
    path: string,
    comments: NoteComment[],
): string {
    if (comments.length === 0) return ''
    const lines = [
        `Comments in ${path} (reply: bismuth comment reply "${path}" <n> "<text>"; resolve: bismuth comment resolve "${path}" <n>):`,
    ]
    for (const c of comments) {
        const on = c.anchor ? `on "${c.anchor.text}" ` : ''
        const [first, ...rest] = c.entries
        const head = first.author === 'ai' ? `ai: ${first.text}` : first.text
        lines.push(`${c.n}. ${on}(line ${c.line}): ${head}`)
        for (const e of rest) lines.push(`   ${e.author}: ${e.text}`)
    }
    return lines.join('\n')
}
