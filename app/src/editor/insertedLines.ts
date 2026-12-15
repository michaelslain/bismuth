// app/src/editor/insertedLines.ts
//
// Recognizes the commonest outside change to a note: whole lines added in one place (a transcript
// under its embed, a row an agent appended). Plain prefix/suffix trimming (`minimalChange`) says
// only where the characters differ, which is not enough to keep a line whole. Lines added above a
// line that starts with the same characters are reported as starting INSIDE that line, and lines
// added exactly where the person is typing look like two insertions at one point, with nothing to
// say that one of them must not share a line with the other.
import { minimalChange } from './normalizeFrontmatter'

export type InsertedLines = {
    at: number
    text: string
    /** `above`: `at` is a line start and `text` ends with a newline. `below`: `at` is the end of a
     *  document with no trailing newline and `text` starts with one. */
    side: 'above' | 'below'
}

/** The whole lines `next` adds to `current` in one place; null when the change is anything else. */
export function insertedLines(current: string, next: string): InsertedLines | null {
    const { from, to, insert } = minimalChange(current, next)
    if (from !== to || !insert) return null
    // The trimmed insertion is the rightmost of several equal ones; walk left to the one at a line start.
    for (let at = from; ; at--) {
        const end = at + insert.length
        if (at === 0 || current[at - 1] === '\n') {
            if (next[end - 1] === '\n') return { at, text: next.slice(at, end), side: 'above' }
            break
        }
        if (next[end - 1] !== current[at - 1]) break
    }
    return from === current.length && insert[0] === '\n'
        ? { at: from, text: insert, side: 'below' }
        : null
}

/** Where the line just above `at` (a line start in `base`) ends in `other`, when that line is
 *  there exactly once in both and is not blank; null otherwise. */
function endOfSameLine(base: string, at: number, other: string): number | null {
    const line = base.slice(0, Math.max(0, at - 1)).split('\n').pop()!
    if (!line.trim()) return null
    const ends = (s: string) => {
        const found: number[] = []
        let end = -1
        for (const l of s.split('\n')) {
            end += l.length + 1
            if (l === line) found.push(end)
        }
        return found
    }
    const there = ends(other)
    return there.length === 1 && ends(base).length === 1 ? there[0] : null
}

/** `local` (an edit of `base`) with `lines` put in as lines of their own. Nothing of `local` is
 *  changed, dropped or reordered, and no line of it is cut in two. */
export function placeLines(base: string, local: string, lines: InsertedLines): string {
    const mine = minimalChange(base, local)
    const { at, text } = lines
    const put = (pos: number) => {
        const head = local.slice(0, pos)
        const rest = local.slice(pos)
        const lead = head && !head.endsWith('\n') && !text.startsWith('\n') ? '\n' : ''
        // a line that is now followed by text has to end
        const tail = rest && !rest.startsWith('\n') && !text.endsWith('\n') ? '\n' : ''
        return head + lead + text + tail + rest
    }
    if (lines.side === 'below') {
        if (mine.from < at) return put(local.length)
        // typed at the very end: the rest of that line is theirs, the lines after it come below
        const nl = mine.insert.indexOf('\n')
        return put(nl === -1 ? local.length : mine.from + nl)
    }
    // Typed at or after the place: the lines go before what was typed.
    if (mine.from >= at) return put(at)
    const after = local.length - (base.length - at)
    if (mine.to < at) return put(after)
    // One edit reaches across or up to the place: the line above says where it is now.
    const end = endOfSameLine(base, at, local)
    if (end !== null) return put(Math.min(end + 1, local.length))
    // That line was edited too, so the closest place left is below the edit, never inside a line.
    const done = mine.to > at ? mine.from + mine.insert.length : after
    if (done === 0 || local[done - 1] === '\n') return put(done)
    const nl = mine.to > at ? -1 : mine.insert.indexOf('\n')
    const eol = nl === -1 ? local.indexOf('\n', done) : mine.from + nl
    return put(eol === -1 ? local.length : eol + 1)
}
