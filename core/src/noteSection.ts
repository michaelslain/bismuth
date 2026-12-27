// Cut one section or one block out of a note's markdown, the way an Obsidian embed does:
// `![[Note#Heading]]` shows that heading and everything under it, `![[Note#^id]]` the one
// paragraph, list item or block marked `^id`. Pure: no I/O, no framework imports.

import { findColumns, type ColumnsBlock } from './noteColumns'

const FENCE_RE = /^\s*(```|~~~)/
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const LIST_ITEM_RE = /^(\s*)(?:[-*+]|\d+[.)])\s/
/** A block id at the end of a line: after a space (` ^id`), straight after an embed or link
 *  (`![[image.png]]^id`), or alone on its own line (`^id`). */
const BLOCK_ID_TAIL = /(?:^|(?<=[\s\])]))\^([A-Za-z0-9-]+)\s*$/

/** A heading's text as anchors compare it: whatever the case and spacing. */
export function headingName(s: string): string {
    return s.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Per line: true when it is inside a fenced code block (fence lines included). */
function fenceMask(lines: string[]): boolean[] {
    const mask: boolean[] = []
    let open = false
    for (const line of lines) {
        if (FENCE_RE.test(line)) {
            mask.push(true)
            open = !open
            continue
        }
        mask.push(open)
    }
    return mask
}

function indentOf(line: string): number {
    return /^\s*/.exec(line)![0].replace(/\t/g, '    ').length
}

type LineRange = { from: number; to: number }

/** `heading` may be a path, `Parent#Child`: each step is looked for inside the section before. */
function headingRange(lines: string[], code: boolean[], heading: string): LineRange | null {
    const [first, ...rest] = heading.split('#').filter(h => h.trim())
    if (!first) return null
    let part = headingRangeOne(lines, code, first)
    for (const step of rest) {
        if (!part) return null
        // `part` starts at its heading line, so search below it.
        const at: number = part.from + 1
        const sub = headingRangeOne(lines.slice(at, part.to), code.slice(at, part.to), step)
        part = sub && { from: at + sub.from, to: at + sub.to }
    }
    return part
}

/** Where the innermost column that holds line `at` ends (the end of the note outside any), and the
 *  columns blocks beside that line. */
function columnAround(lines: string[], at: number): { last: number; blocks: ColumnsBlock[] } {
    let first = 0
    let last = lines.length
    for (;;) {
        const blocks = findColumns(lines.slice(first, last)).map(b => ({ ...b, open: b.open + first, close: b.close + first }))
        const column = blocks
            .find(b => at > b.open && at < b.close)
            ?.columns.find(c => at >= c.from + first && at < c.to + first)
        if (!column) return { last, blocks }
        last = column.to + first
        first += column.from
    }
}

function headingRangeOne(lines: string[], code: boolean[], heading: string): LineRange | null {
    const want = headingName(heading)
    for (let i = 0; i < lines.length; i++) {
        if (code[i]) continue
        const h = HEADING_RE.exec(lines[i])
        if (!h || headingName(h[2]) !== want) continue
        return { from: i, to: sectionEnd(lines, code, i, h[1].length) }
    }
    return null
}

/** Where the section whose heading is line `at` ends. `top`: the note's outermost columns blocks, when
 *  they are known. */
function sectionEnd(lines: string[], code: boolean[], at: number, level: number, top?: ColumnsBlock[]): number {
    let end = at + 1
    // A section that starts in a side by side column ends with it, and one that holds a whole
    // columns block goes on past the headings inside.
    const inBlock = !top || top.some(b => at > b.open && at < b.close)
    const { last, blocks } = inBlock ? columnAround(lines, at) : { last: lines.length, blocks: top }
    for (; end < last; end++) {
        if (code[end] || blocks.some(b => end >= b.open && end <= b.close)) continue
        const next = HEADING_RE.exec(lines[end])
        if (next && next[1].length <= level) break
    }
    return end
}

/** The 0-based line range `[from, to)` of the block marked `^id`, or null. */
function blockRange(lines: string[], code: boolean[], id: string): LineRange | null {
    for (let i = 0; i < lines.length; i++) {
        if (code[i]) continue
        const m = BLOCK_ID_TAIL.exec(lines[i])
        if (!m || m[1] !== id) continue
        // `^id` alone on its line names the block just above it (a table, a quote, a list).
        if (lines[i].trim() === `^${id}`) {
            let start = i
            while (start > 0 && lines[start - 1].trim() !== '') start--
            return start === i ? null : { from: start, to: i }
        }
        const item = LIST_ITEM_RE.exec(lines[i])
        if (item) {
            // A list item: the item and the lines nested under it.
            const indent = indentOf(lines[i])
            let end = i + 1
            while (end < lines.length && lines[end].trim() !== '' && indentOf(lines[end]) > indent) end++
            return { from: i, to: end }
        }
        // A paragraph: back up to the blank line, heading or list item before it.
        let start = i
        while (
            start > 0 &&
            lines[start - 1].trim() !== '' &&
            !HEADING_RE.test(lines[start - 1]) &&
            !LIST_ITEM_RE.test(lines[start - 1])
        )
            start--
        return { from: start, to: i + 1 }
    }
    return null
}

/** Where the block marked `^id` sits in `lines` (a whole note, frontmatter included is fine):
 *  its 0-based line range `[from, to)`, or null. A `[[Note#^id]]` link opens the note there. */
export function findBlockLines(lines: string[], id: string): { from: number; to: number } | null {
    return blockRange(lines, fenceMask(lines), id.replace(/^\^/, ''))
}

/** Drop block ids from markdown: a trailing ` ^id` on a line, and a line that is only `^id`.
 *  Code blocks are left alone. An id marks a block for links; it is never shown. */
export function stripBlockIds(md: string): string {
    if (md.indexOf('^') === -1) return md
    const lines = md.split('\n')
    const code = fenceMask(lines)
    const out: string[] = []
    lines.forEach((line, i) => {
        if (code[i] || !BLOCK_ID_TAIL.test(line)) return out.push(line)
        if (/^\s*\^[A-Za-z0-9-]+\s*$/.test(line)) return
        out.push(line.replace(BLOCK_ID_TAIL, '').trimEnd())
    })
    return out.join('\n')
}

/** The line range of the section or block `anchor` names, in lines that hold no frontmatter. */
function anchorRange(lines: string[], anchor: string): LineRange | null {
    const code = fenceMask(lines)
    const a = anchor.trim()
    return a.startsWith('^') ? blockRange(lines, code, a.slice(1)) : headingRange(lines, code, a)
}

/** How many lines the frontmatter takes at the top of a whole note; 0 when it has none. */
function frontmatterLines(lines: string[]): number {
    if (lines[0]?.replace(/\r$/, '') !== '---') return 0
    const close = lines.findIndex((l, i) => i > 0 && /^---[ \t]*\r?$/.test(l))
    return close + 1
}

/** Where the part `anchor` names (`Heading`, `Parent#Child`, `^id`) sits in `lines`, a whole note:
 *  its 0-based line range `[from, to)` without the blank lines at its end, or null. Frontmatter
 *  lines count in the numbering and are never matched. */
export function findSectionLines(lines: string[], anchor: string): { from: number; to: number } | null {
    const skip = frontmatterLines(lines)
    const body = lines.slice(skip)
    const r = anchorRange(body, anchor)
    if (!r) return null
    let { to } = r
    while (to > r.from && !body[to - 1]!.trim()) to--
    return { from: r.from + skip, to: to + skip }
}

/** Every section of a whole note, as `findSectionLines` gives one, with its heading's level and name
 *  (compared as anchors are, whatever the case and spacing). */
export function allSections(lines: string[]): { from: number; to: number; level: number; name: string }[] {
    const skip = frontmatterLines(lines)
    const body = lines.slice(skip)
    const code = fenceMask(body)
    const top = findColumns(body)
    return body.flatMap((line, i) => {
        const h = code[i] ? null : HEADING_RE.exec(line)
        if (!h) return []
        const level = h[1]!.length
        let to = sectionEnd(body, code, i, level, top)
        while (to > i + 1 && !body[to - 1]!.trim()) to--
        return [{ from: i + skip, to: to + skip, level, name: headingName(h[2]!) }]
    })
}

/** The part of a note body (frontmatter already removed) that `anchor` names: a heading's
 *  section (the heading line through the line before the next heading of the same or a higher
 *  level), or for `^id` the block marked with it. Block ids are stripped from the result. Null
 *  when nothing in the body matches. */
export function noteSection(body: string, anchor: string): string | null {
    const lines = body.split('\n')
    const r = anchorRange(lines, anchor)
    return r ? stripBlockIds(lines.slice(r.from, r.to).join('\n')).trim() : null
}
