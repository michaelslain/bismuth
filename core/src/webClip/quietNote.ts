// The last check on a clipped note: Bismuth's own readers read it, and whatever one of them still
// finds is broken where it stands, in code or not, by a character nobody sees. `inertMarkdown`
// writes the ordinary cases readably; this catches any text the readers pair up another way.

import { findQueryFences } from '../bases/migrateQueries'
import { scanButtonFences } from '../buttons/buttonBlock'
import { scanDrawBlocks } from '../drawing/drawBlocks'
import { extractEmbeds } from '../embeds'
import { MEMORY_REF_RE } from '../memoryRef'
import { parseComments } from '../noteComments'
import { INLINE_TAG_REGEX, extractTags } from '../tags'
import { extractTasks } from '../taskParse'
import { extractWikilinks, stripCode } from '../wikilinks'
import { LIVE_LANGS } from './inertMarkdown'

/** Goes between two characters that act only side by side. */
const JOINER = '\u2060'
/** Takes the place of the space between a task's bullet and its bracket. */
const NO_BREAK = '\u00a0'

/** A fence opener that names a live language, wherever a line can start. */
const LIVE_FENCE = new RegExp(
    `^[^\\S\\n]*(?:\`{3,}|~{3,})(?=[^\\S\\n]*[{.]*(?:${[...LIVE_LANGS].join('|')})(?![\\w-]))`,
    'gim',
)

const FENCE_MARKS = /\s*(?:`+|~+)/y

/** Pairs times characters above which every pair of a kind is broken unread. The link reader and
 *  the comment reader can walk the note once per pair, so a page of nothing but pairs is slow. */
const MAX_READ_WORK = 4e9

/** What each reader finds in `note`: the offset to break it at, and what goes there. */
function findTriggers(note: string): Map<number, string> {
    const edits = new Map<number, string>()
    const join = (at: number) => edits.set(at, JOINER)
    const starts = [0]
    for (let at = note.indexOf('\n'); at !== -1; at = note.indexOf('\n', at + 1)) starts.push(at + 1)
    const pairs = (text: string, re: RegExp) => [...text.matchAll(re)].map(m => m.index + 1)
    const tooMany = (found: number[]) => found.length * note.length > MAX_READ_WORK
    const bare = stripCode(note)

    if (extractTags({}, note).length > 0)
        for (const m of bare.matchAll(INLINE_TAG_REGEX)) join(m.index + m[0].indexOf('#') + 1)
    const brackets = pairs(bare, /\[(?=\[)/g)
    if (tooMany(brackets) || extractWikilinks(note).length > 0 || extractEmbeds(note).length > 0) brackets.forEach(join)
    for (const m of bare.matchAll(MEMORY_REF_RE)) join(m.index + m[1].length + 1)
    for (const task of extractTasks(note, '')) edits.set(starts[task.line] + task.indent.length + 1, NO_BREAK)

    const marks = pairs(note, /%(?=%)/g)
    if (tooMany(marks)) marks.forEach(join)
    else if (marks.length > 0) {
        const comments = parseComments(note)
        let n = 0
        for (const at of marks) {
            while (n < comments.length && comments[n].to <= at) n++
            if (n < comments.length && at > comments[n].from) join(at)
        }
    }

    const fences = [
        ...scanButtonFences(note).map(f => f.from),
        ...findQueryFences(note).map(f => f.from),
        ...scanDrawBlocks(note).map(b => starts[b.fromLine - 1]),
        ...[...note.matchAll(LIVE_FENCE)].map(m => m.index),
    ]
    for (const at of fences) {
        FENCE_MARKS.lastIndex = at
        if (FENCE_MARKS.test(note)) join(FENCE_MARKS.lastIndex)
    }
    return edits
}

/** Breaks every pair of characters a reader could act on, whether or not one does. */
function breakEveryPair(note: string): string {
    return note
        .replace(/\[(?=\[)|%(?=%)|(?<![^\s`(])(?:#(?=[\p{L}\p{N}_])|~(?=[A-Za-z]))/gu, `$&${JOINER}`)
        .replace(/([-*+]) (?=\[.\] )/g, `$1${NO_BREAK}`)
        .replace(LIVE_FENCE, `$&${JOINER}`)
}

/** `note` with nothing in it a Bismuth reader acts on. One that holds nothing comes back as it is.
 *  Breaking a comment can uncover another, so the note is read again, at most `passes` times;
 *  after that every pair is broken at once. */
export function quietNote(note: string, passes = 4): string {
    for (let pass = 0; pass < passes; pass++) {
        const edits = findTriggers(note)
        if (edits.size === 0) return note
        let out = ''
        let from = 0
        for (const [at, put] of [...edits].sort((a, b) => a[0] - b[0])) {
            out += note.slice(from, at) + put
            from = put === NO_BREAK ? at + 1 : at
        }
        note = out + note.slice(from)
    }
    return breakEveryPair(note)
}
