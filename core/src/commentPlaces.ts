// Where a comment can go in a note, and what its marks would break. `noteComments.ts` owns the syntax;
// this module reads the note around it: code, math, tables, the lines that are blocks of their own.
// Pure, like that one.
import { readFences } from './codeFences'
import { drawFenceKind } from './drawing/drawBlocks'
import { createError } from './error'
import { startsHtmlBlock } from './htmlBlockStart'
import { findColumns } from './noteColumns'

export type Range = { from: number; to: number }

type Line = Range & { text: string }

/** The lines of `md`, their line breaks (`\n` or `\r\n`) left out. */
function linesOf(md: string): Line[] {
    let from = 0
    return md.split('\n').map(raw => {
        const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw
        const line = { from, to: from + text.length, text }
        from += raw.length + 1
        return line
    })
}

function frontmatterEnd(lines: Line[]): number {
    if (lines[0].text !== '---') return -1
    return lines.findIndex((l, i) => i > 0 && (l.text === '---' || l.text === '...'))
}

/** The fenced code blocks from line `first` on, by their first and last line. */
function fencesOf(lines: Line[], first: number): { open: number; close: number }[] {
    const { code, closer } = readFences(lines.slice(first).map(l => l.text))
    return [...closer].map(([at, end]) => {
        let close = end
        if (end < 0) {
            close = at
            while (code[close + 1] && !closer.has(close + 1)) close++
        }
        return { open: at + first, close: close + first }
    })
}

/** Frontmatter and fenced code blocks, as sorted offset ranges. */
export function blockRanges(md: string): Range[] {
    if (!/^---|```|~~~/.test(md)) return []
    const lines = linesOf(md)
    const front = frontmatterEnd(lines)
    const out = fencesOf(lines, front + 1).map(f => ({ from: lines[f.open].from, to: lines[f.close].to }))
    if (front > 0) out.unshift({ from: 0, to: lines[front].to })
    return out
}

/** End of an inline code span opening at `i`, or -1 when it never closes. */
export function inlineCodeEnd(md: string, i: number): number {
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

/** End of a math span opening at `i`, or -1 when it is not math. With `wrapped` a `$…$` may run on over
 *  the lines of its paragraph, as the editor draws it. */
export function mathEnd(md: string, i: number, wrapped = false): number {
    if (md[i + 1] === '$') {
        const close = md.indexOf('$$', i + 2)
        return close === -1 ? -1 : close + 2
    }
    if (/\s/.test(md[i + 1] ?? ' ')) return -1
    for (let j = i + 1; j < md.length; j++) {
        if (md[j] === '\n' && (!wrapped || /^\n[ \t\r]*(\n|$)/.test(md.slice(j, j + 200)))) return -1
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

const TABLE_RULE = /^\s*\|?[\s:|-]+\|[\s:|-]*$/
const isTableRule = (line: string, above: string): boolean =>
    TABLE_RULE.test(line) && line.includes('-') && above.includes('|')

export const lineAt = (md: string, pos: number): Range => {
    const next = md.indexOf('\n', pos)
    const end = next === -1 ? md.length : next
    const from = pos === 0 ? 0 : md.lastIndexOf('\n', pos - 1) + 1
    return { from, to: end > from && md[end - 1] === '\r' ? end - 1 : end }
}
export const lineAbove = (md: string, line: Range): Range | null => (line.from > 0 ? lineAt(md, line.from - 1) : null)
export const lineBelow = (md: string, line: Range): Range | null => {
    const next = md.indexOf('\n', line.to)
    return next === -1 ? null : lineAt(md, next + 1)
}
const read = (md: string, r: Range | null): string => (r ? md.slice(r.from, r.to) : '')

type TableRow = { cells: Range[]; rule: boolean }

/** The tables of the text last asked about, from their first row to their last. */
let seen: { md: string; tables: Range[] } | null = null

function tablesOf(md: string): Range[] {
    if (seen?.md === md) return seen.tables
    const tables: Range[] = []
    for (const m of md.matchAll(/^.*\|.*$/gm)) {
        const at = lineAt(md, m.index)
        const last = tables[tables.length - 1]
        // every line of a table holds a pipe, and so does the one over its rule
        if (last && last.to >= at.from) continue
        const above = lineAbove(md, at)
        if (!above || !isTableRule(read(md, at), read(md, above))) continue
        let to = at
        for (let next = lineBelow(md, to); next && read(md, next).includes('|'); next = lineBelow(md, next)) to = next
        tables.push({ from: above.from, to: to.to })
    }
    seen = { md, tables }
    return tables
}

/** The table row `pos` is on, with its cells' ranges between the pipes, or null outside a table. */
function tableRowAt(md: string, pos: number): TableRow | null {
    const tables = tablesOf(md)
    let low = 0
    let high = tables.length
    while (low < high) {
        const mid = (low + high) >> 1
        if (tables[mid].to < pos) low = mid + 1
        else high = mid
    }
    if (!tables[low] || pos < tables[low].from) return null
    const row = lineAt(md, pos)
    const rule = isTableRule(read(md, row), read(md, lineAbove(md, row)))
    const cells: Range[] = []
    let from = row.from
    for (let i = row.from; i <= row.to; i++) {
        if (i < row.to && md[i] === '\\' && md[i + 1] === '|') i++
        else if (i === row.to || md[i] === '|') {
            cells.push({ from, to: i })
            from = i + 1
        }
    }
    const blank = (r: Range | undefined) => !!r && read(md, r).trim() === ''
    if (blank(cells[0])) cells.shift()
    if (blank(cells[cells.length - 1])) cells.pop()
    return { cells, rule }
}

/** The table cell `pos` is in, the space beside its pipes included. */
export const cellAt = (md: string, pos: number): Range | null =>
    tableRowAt(md, pos)?.cells.find(c => pos >= c.from && pos <= c.to) ?? null

/** What a comment's marks would break when put in the middle of it: links, tags, `[due …]` fields,
 *  footnote marks, a line's html tags, web addresses. */
const WHOLE = /!?\[\[[^\]\n]*\]\]|!?\[(?:[^[\]\n]|\[[^[\]\n]*\](?:\([^)\n]*\)|(?!\([^)\n]*\))))*\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^[\]\n]*\])?|<\/?[a-zA-Z][^<>\n]*>|https?:\/\/[^\s<>|]+|(?<=[\s(]|^)#[\p{L}\p{N}_/-]+/gmu
/** What makes a line a quote, a callout, a list item, a task, a heading or a footnote, which only
 *  counts at its start. */
const LINE_MARKS = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:\[![\w-]+\][+-]?[ \t]*)?(?:\[\^[^\]\s]+\]:[ \t]*)?(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?)*(?:#{1,6}[ \t]+)?/
const CELL_BREAK = /<br\s*\/?>/gi
/** The block id a line ends with, which has to stay the last thing on it. */
const BLOCK_ID = /(?:^|[ \t])\^[A-Za-z0-9-]+[ \t]*$/

/** What a comment's marks cannot go inside of on the lines `at` touches: code, math and what `WHOLE` lists. */
function wholeParts(md: string, at: Range): Range[] {
    const out: Range[] = []
    const start = lineAt(md, at.from).from
    const end = lineAt(md, at.to).to
    // a span may open on an earlier line of the paragraph
    const blocks = blockRanges(md)
    let i = md.lastIndexOf('\n\n', Math.max(0, start - 1)) + 1
    while (i < end) {
        const block = blocks.find(b => b.from <= i && b.to > i)
        if (block) {
            i = block.to
            continue
        }
        const stop = md[i] === '`' ? inlineCodeEnd(md, i) : md[i] === '$' ? mathEnd(md, i, true) : -1
        if (stop !== -1) {
            out.push({ from: i, to: stop })
            i = stop
        } else if (md[i] === '`') while (md[i] === '`') i++
        else if (md[i] === '\\') {
            // a backslash belongs to the character after it
            if (/\S/.test(md[i + 1] ?? '')) out.push({ from: i, to: i + 2 })
            i += 2
        } else i++
    }
    const spans = out.slice()
    for (const m of md.slice(start, end).matchAll(WHOLE)) {
        const part = { from: start + m.index, to: start + m.index + m[0].length }
        if (!spans.some(s => s.from <= part.from && s.to >= part.to)) out.push(part)
    }
    return out
}

/** Lines that are one thing to a reader, so no comment goes between their words: it goes on all of it. */
type Block = Range & {
    /** Its marks are kept off it by a blank line, which would be read as part of it. */
    apart: boolean
    /** The lines of it that take all of it with them, when the rest is words like any other. */
    takes?: Range
}

const RULE = /^[ \t>]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/
const PICTURE = /^[ \t>]*(?:!\[\[[^\]\n]*\]\]|\[?!\[[^\]\n]*\]\([^)\n]*\)(?:\]\([^)\n]*\))?)[ \t]*$/
const DEFINITION = /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]/

function blocksOf(md: string): Block[] {
    const lines = linesOf(md)
    const text = lines.map(l => l.text)
    const first = frontmatterEnd(lines) + 1
    const out: Block[] = []
    const taken = new Set<number>()
    const add = (open: number, close: number, apart: boolean, takes?: Range) => {
        for (let i = open; i <= close; i++) taken.add(i)
        out.push({ from: lines[open].from, to: lines[close].to, apart, ...(takes && { takes }) })
    }
    for (const c of findColumns(text)) add(c.open, c.close, true)
    for (const f of fencesOf(lines, first)) if (!taken.has(f.open)) add(f.open, f.close, false)
    for (let i = first; i < lines.length; i++) {
        if (taken.has(i)) continue
        const line = text[i]
        if (!line.trim()) continue
        const lead = /^[ \t>]*/.exec(line)![0].length
        if (line.startsWith('$$', lead)) {
            const end = mathEnd(md, lines[i].from + lead)
            const last = end === -1 ? -1 : lines.findIndex(l => l.to >= end)
            if (last !== -1 && !md.slice(end, lines[last].to).trim()) add(i, last, false)
            if (last > i) i = last
        } else if (isTableRule(text[i + 1] ?? '', line)) {
            let last = i + 1
            while (text[last + 1]?.includes('|') && !taken.has(last + 1)) last++
            add(i, last, true)
            i = last
        } else if (startsHtmlBlock(line)) {
            let last = i
            while (text[last + 1]?.trim() && !taken.has(last + 1)) last++
            add(i, last, true)
            i = last
        } else if (i > first && SETEXT.test(line) && text[i - 1].trim() && !taken.has(i - 1)) {
            out.push({ from: lines[i - 1].from, to: lines[i].to, apart: true, takes: lines[i] })
        } else if (RULE.test(line) || PICTURE.test(line) || DEFINITION.test(line)) add(i, i, true)
    }
    // ink drawn over a block belongs to the last line above it, so nothing goes between the two
    out.sort((a, b) => a.from - b.from)
    for (const f of fencesOf(lines, first)) {
        const info = /^[ \t>]*```([^`]*)$/.exec(text[f.open])?.[1]
        if (info === undefined || drawFenceKind(info) !== 'attached') continue
        let above = f.open - 1
        while (above >= first && !text[above].trim()) above--
        if (above < first) continue
        const ink = out.find(b => b.from === lines[f.open].from)
        const on = out.find(b => b !== ink && b.from <= lines[above].from && b.to >= lines[above].to)
        const from = on?.from ?? lines[above].from
        if (ink) out.splice(out.indexOf(ink), 1)
        const whole: Block = { from, to: lines[f.close].to, apart: on?.apart ?? false }
        if (on && !on.takes) out.splice(out.indexOf(on), 1, whole)
        else out.push({ ...whole, takes: { from: lines[above].to + 1, to: lines[f.close].to } })
    }
    return out
}

/** Where a line's words start, past the spaces, `>` and list markers before them. */
const wordsFrom = (md: string, start: number): number =>
    start + /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?=`{3}|~{3}))*/.exec(md.slice(start, lineAt(md, start).to))![0].length

/** Whether `line` is under blank ones that follow a block which ends only at a blank line. */
export function underApart(md: string, line: Range): boolean {
    let above = lineAbove(md, line)
    while (above && !read(md, above).trim()) above = lineAbove(md, above)
    return !!above && blocksOf(md).some(b => b.apart && b.to === above.to)
}

const fail = (message: string): never => {
    throw createError('EINVAL', message)
}

export type CommentPlace = Range & {
    /** Each end's mark: beside the words, or on a line of its own, a blank line between when `apart`. */
    open: 'beside' | 'line' | 'apart'
    close: 'beside' | 'line' | 'apart'
    /** For a comment on no words: what is written with it, before and after. */
    pad: [string, string]
}

/** Where a comment on `at` goes. It is on the whole of `at`, less the space at its ends and the marks
 *  that make its first line a list item or a heading; a link, a formula or a piece of code it cuts
 *  through is taken whole, and so is a block: a code block, a table past one cell, an embed. Only
 *  frontmatter holds none. */
export function commentPlace(md: string, at: Range): CommentPlace {
    let { from, to } = at
    if (!(from >= 0 && to >= from && to <= md.length)) {
        fail(`comment position ${from}-${to} is outside the note`)
    }
    const between = (pos: number) => md[pos] === '\n' && md[pos - 1] === '\r'
    if (between(from)) from--
    if (between(to)) to--
    const eol = md.includes('\r\n') ? '\r\n' : '\n'
    const lines = linesOf(md)
    const front = frontmatterEnd(lines)
    if (front > 0 && from <= lines[front].to) {
        if (to <= lines[front].to) fail('a comment cannot go on the properties at the top of a note')
        from = lines[front].to
    }
    const place = (more: Partial<CommentPlace> = {}): CommentPlace => ({ from, to, open: 'beside', close: 'beside', pad: ['', ''], ...more })
    const blocks = blocksOf(md)

    const words = md.slice(from, to)
    let ranged = words.trim() !== ''
    const marksEnd = (pos: number) => {
        const line = lineAt(md, pos)
        // a table cell writes its lines with `<br>`, and its first one starts after the pipe
        const cell = cellAt(md, pos)
        const start = cell?.from ?? line.from
        const first = !cell ? start : start + [...md.slice(start, pos).matchAll(CELL_BREAK)].reduce((_, m) => m.index + m[0].length, 0)
        return first + LINE_MARKS.exec(md.slice(first, line.to))![0].length
    }
    const trim = () => {
        while (from < to && /\s/.test(md[from])) from++
        while (to > from && /\s/.test(md[to - 1])) to--
    }
    // words of one cell are words like any other
    const inCell = (cell => cell !== null && to <= cell.to)(cellAt(md, from))
    const hits = (pos: number, side: 1 | -1) =>
        !inCell && blocks.find(b => {
            const r = b.takes ?? b
            return side > 0 ? pos >= r.from && pos < r.to : pos > r.from && pos <= r.to
        })
    if (ranged) {
        trim()
        // a line of nothing but its marks is passed by, and so are the ones of the line under it
        while (from < to && !hits(from, 1) && from < marksEnd(from)) {
            from = Math.min(to, marksEnd(from))
            trim()
        }
        while (to > from && !hits(to, -1) && to <= marksEnd(to) && marksEnd(to) > lineAt(md, to).from) {
            to = Math.max(from, md.lastIndexOf(cellAt(md, to) ? '<br' : '\n', to - 1))
            trim()
        }
        const id = BLOCK_ID.exec(md.slice(lineAt(md, to).from, to))
        if (id && to === lineAt(md, to).to) to = Math.max(from, to - id[0].length)
        trim()
        ranged = to > from
    }

    if (!ranged) {
        // blank lines among the selected ones, then the spot itself
        const blank = to > from ? lines.find(l => l.from >= from && l.to <= to && !l.text.trim() && l.from > from) : undefined
        if (blank) from = blank.from
        to = from
        return spot()
    }

    if (inCell) {
        grow()
        return place()
    }
    let open: CommentPlace['open'] = 'beside'
    let close: CommentPlace['close'] = 'beside'
    for (let again = true; again; ) {
        again = false
        const start = hits(from, 1)
        const end = hits(to, -1)
        if (start && open === 'beside') {
            from = wordsFrom(md, start.from)
            to = Math.max(to, start.to)
            if (start.takes) from = marksEnd(from)
            else open = start.apart ? 'apart' : 'line'
            again = true
        }
        if (end && (to !== end.to || close === 'beside')) {
            to = end.to
            from = Math.min(from, wordsFrom(md, end.from))
            close = end.apart ? 'apart' : 'line'
            again = true
        }
        if (open === 'beside' || close === 'beside') again = grow() || again
    }
    return place({ open, close })

    /** Takes in what the ends cut through; true when they moved. */
    function grow(): boolean {
        const was = { from, to }
        const parts = wholeParts(md, { from, to })
        const cuts = (p: Range, pos: number) => pos > p.from && pos < p.to
        for (let more = true; more; ) {
            more = false
            for (const p of parts)
                if (cuts(p, from) || cuts(p, to)) {
                    from = Math.min(from, p.from)
                    to = Math.max(to, p.to)
                    more = true
                }
        }
        return was.from !== from || was.to !== to
    }

    function spot(): CommentPlace {
        const line = lineAt(md, from)
        const text = read(md, line)
        const row = tableRowAt(md, from)
        const block = blocks.find(b => from >= (b.takes ?? b).from && from <= (b.takes ?? b).to)
        if (row && !row.rule && row.cells.length) {
            // before the first pipe or after the last one is outside every cell
            const cell = row.cells.find(c => from <= c.to) ?? row.cells[row.cells.length - 1]
            from = Math.min(Math.max(from, cell.from), cell.to)
            const end = cell.from + md.slice(cell.from, cell.to).trimEnd().length
            const start = cell.from + (md[cell.from] === ' ' ? 1 : 0)
            from = Math.max(Math.min(from, end), Math.min(start, cell.to))
        } else if (block) {
            return commentPlace(md, block)
        } else if (!text.replace(/^[ \t>]*/, '')) {
            const near = (step: 1 | -1) => {
                let i = lines.findIndex(l => l.from === line.from) + step
                while (lines[i] && !lines[i].text.trim()) i += step
                return lines[i]
            }
            const below = near(1)
            const above = near(-1)
            // ink over the block above has to stay the first thing under it
            if (above && below && /^[ \t>]*```[ \t]*draw[ \t]*$/.test(below.text)) return commentPlace(md, { from: above.to, to: above.to })
            from = to = line.to
            const up = lineAbove(md, line)
            const down = lineBelow(md, line)
            if (!up || text.trim()) return place()
            // The only blank line between two paragraphs still has to be there, and a line right under a
            // table is a row of it.
            const under = underApart(md, line)
            if (!read(md, up).trim() && !(under && (!down || !read(md, down).trim()))) return place()
            return place({ pad: [under ? eol : '', down ? eol : ''] })
        } else {
            const id = BLOCK_ID.exec(text)
            if (id && id.index === 0) {
                // an id alone on its line names the block above it
                const above = md.slice(0, line.from).trimEnd().length
                if (above) return commentPlace(md, { from: above, to: above })
            }
            const last = line.from + (id && id.index > 0 ? text.slice(0, id.index) : text).trimEnd().length
            from = Math.max(Math.min(from, last), marksEnd(from))
        }
        for (let moved = true; moved; ) {
            const cut = wholeParts(md, { from, to: from }).find(p => from > p.from && from < p.to)
            moved = !!cut
            if (cut) from = cut.to
        }
        to = from
        return place()
    }
}
