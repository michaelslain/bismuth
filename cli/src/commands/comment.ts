// Note-comment command group for the `bismuth` CLI. A comment is plain text inside the note
// (`%%why?%%`, or `==words==%%why?%%` attached to words); the syntax lives in
// core/src/noteComments.ts, and every command here reads the note, asks that module for one text
// change, applies it and writes the note back. Adding a comment never triggers an agent.
//
// `list` with no path walks the vault, so the visibility gate classifies `comment` as filtered
// (core/src/visibilityCliGate.ts) and `list` drops restricted notes through `agentDenyEntries`;
// a path argument is also checked against the same entries so an agent cannot read a hidden note.
import { noteOwnEdit } from '../noteOwn'
import type { CommandMap } from '../types'
import {
    out,
    fail,
    flag,
    positionals as basePositionals,
    requireVault,
    BOOLEAN_FLAGS,
} from '../args'
import { readNote, writeNote, listMarkdown } from '../../../core/src/files'
import { commentedLineEntry, commentedLines, rememberCommentedLine } from '../../../core/src/commentedLines'
import { holdNote } from '../../../core/src/noteWriteLock'
import { AppError, createError } from '../../../core/src/error'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'
import {
    agentDenyEntries,
    filterByPath,
} from '../../../core/src/visibilityFilter'
import {
    parseComments,
    addComment,
    commentSpan,
    replyChange,
    resolveChange,
    applyChange,
    formatCommentsForAgent,
    type CommentAuthor,
    type NoteComment,
    type TextChange,
} from '../../../core/src/noteComments'

const positionals = (args: string[]) =>
    basePositionals(args, [...BOOLEAN_FLAGS, 'json'])

type Range = { from: number; to: number }

/** The address part of a markdown link, `](…)`, title included. Both may hold brackets of their own. */
const ADDRESS = String.raw`\]\((?:<[^<>\n]*>)?(?:\\.|[^()\\\n]|\((?:\\.|[^()\\\n]|\([^()\n]*\))*\))*(?:\s"[^"\n]*"|\s'[^'\n]*')?\)`

const LINK_TARGET = new RegExp(String.raw`\[\[[^\]\n]*\]\]|${ADDRESS}|https?:\/\/[^\s)]+`, 'g')

/** Link targets: marks inside one break the link. The words of a markdown link are ordinary text. */
function linkTargets(md: string): Range[] {
    return [...md.matchAll(LINK_TARGET)].map(m => ({
        from: m.index,
        to: m.index + m[0].length,
    }))
}

const BLOCK_ID = /\^[A-Za-z0-9-]+[ \t\r]*$/
const ENDS_IN_LINK = new RegExp(`(?:\\]\\]|${ADDRESS})$`)

/** Whether `text` ends in a `[words][ref]` or `[ref][]` link: one whose ref the note defines, so the
 *  `m[i][j]` of `m[i][j]^2` is none. */
function endsInRefLink(md: string, text: string): boolean {
    const m = /\[([^[\]]*)\]\[([^[\]]*)\]$/.exec(text)
    if (!m) return false
    const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
    const ref = key(m[2]) || key(m[1])
    return [...md.matchAll(/^ {0,3}\[([^[\]]+)\]:/gm)].some(d => key(d[1]) === ref)
}

/** Where the block id of `line` starts, or -1. An id counts at the end of a line, after a space, a link
 *  or an embed, or alone. The `^2` of `(x+1)^2` is none. */
function blockIdIn(md: string, line: string): number {
    const at = line.search(BLOCK_ID)
    if (at === -1) return -1
    const before = line.slice(0, at)
    return /^$|\s$/.test(before) || ENDS_IN_LINK.test(before) || endsInRefLink(md, before) ? at : -1
}

/** Where the block id of the line holding `pos` starts, or Infinity when it has none. */
function blockIdStart(md: string, pos: number): number {
    const start = md.lastIndexOf('\n', pos - 1) + 1
    const end = md.indexOf('\n', pos)
    const id = blockIdIn(md, md.slice(start, end === -1 ? md.length : end))
    return id === -1 ? Infinity : start + id
}

/** Where a comment was asked for, the change that writes it and the number it then has. */
type Placed = { at: Range; change: TextChange; n: number }

/** Whether `at` starts or ends in the middle of a word. */
function cutsWord(md: string, at: Range): boolean {
    const joined = (i: number) => i > 0 && /[\p{L}\p{N}]{2}/u.test(md.slice(i - 1, i + 1))
    return joined(at.from) || joined(at.to)
}

/** The first occurrence of `words` inside `within` that can be an anchor, one that is whole words
 *  before one inside a longer word. Words that are only in code or math are commented on with all of it. */
function findWords(
    md: string,
    words: string,
    within: Range,
    text: string,
    author: CommentAuthor,
): Placed | null {
    return (
        findAnchor(md, words, within, text, author, true) ??
        findAnchor(md, words, within, text, author, false) ??
        findAnchor(md, words, within, text, author, true, true) ??
        findAnchor(md, words, within, text, author, false, true)
    )
}

/** What starts a line, which a comment on all of the line leaves outside. */
const LINE_MARKS = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)*(?:#{1,6}\s+)?$/

/** The first occurrence noteComments accepts as an anchor: the comment goes on the words and nothing
 *  else, or with `around` on what holds them. Occurrences in an existing comment are skipped, and so is
 *  one inside a link's target. */
function findAnchor(
    md: string,
    words: string,
    within: Range,
    text: string,
    author: CommentAuthor,
    wholeWords: boolean,
    around = false,
): Placed | null {
    const links = linkTargets(md)
    for (
        let i = md.indexOf(words, within.from);
        i !== -1 && i + words.length <= within.to;
        i = md.indexOf(words, i + 1)
    ) {
        const at = { from: i, to: i + words.length }
        if (wholeWords && cutsWord(md, at)) continue
        if (at.to > blockIdStart(md, i)) continue
        if (links.some(l => at.from < l.to && at.to > l.from && !(at.from <= l.from && at.to >= l.to)))
            continue
        try {
            const span = commentSpan(md, at)
            if (span.from === span.to) continue
            const from = !around && span.from > at.from && LINE_MARKS.test(md.slice(at.from, span.from)) ? at.from : span.from
            if (around ? from <= at.from && span.to >= at.to : from === at.from && span.to === at.to)
                return { at, ...addComment(md, at, text, author) }
        } catch (err) {
            if (!(err instanceof AppError)) throw err
        }
    }
    return null
}

/** Start and end offsets of 1-based line `n`, without its line break. */
function lineRange(md: string, n: number): Range {
    let from = 0
    for (let i = 1; i < n; i++) {
        const nl = md.indexOf('\n', from)
        if (nl === -1) {
            throw createError(
                'EINVAL',
                `comment add: the note has no line ${n}`,
            )
        }
        from = nl + 1
    }
    let to = md.indexOf('\n', from)
    if (to === -1) to = md.length
    if (to > from && md[to - 1] === '\r') to--
    return { from, to }
}

/** Where a comment goes at the end of the text `to` ends: before the two spaces of a line break, and
 *  before a block id, which has to stay the last thing on its line. An id alone on its line names the
 *  block above it, so the comment goes at the end of that one. */
function endOfWords(md: string, to: number): number {
    const start = md.lastIndexOf('\n', to - 1) + 1
    const line = md.slice(start, to)
    const id = blockIdIn(md, line)
    const words = (id === -1 ? line : line.slice(0, id)).trimEnd()
    if (words) return start + words.length
    const above = md.slice(0, start).trimEnd().length
    return line.trim() && above ? endOfWords(md, above) : to
}

function authorFlag(args: string[]): CommentAuthor {
    const raw = flag(args, 'as')
    if (raw === undefined) return cliIsAgentHand() ? 'ai' : 'user'
    if (raw !== 'ai' && raw !== 'user')
        throw createError('EINVAL', `--as must be ai or user, not "${raw}"`)
    return raw
}

/** Refuse a note the agent may not read, with the same wording as a missing note. */
async function requireVisible(vault: string, path: string): Promise<void> {
    const entries = await agentDenyEntries(vault)
    if (filterByPath([path], entries, p => p).length === 0)
        throw createError('ENOENT', `no such note: ${path}`)
}

async function readOne(vault: string, path: string): Promise<string> {
    await requireVisible(vault, path)
    try {
        return await readNote(vault, path)
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT')
            throw createError('ENOENT', `no such note: ${path}`)
        throw err
    }
}

function parseN(raw: string | undefined, usage: string): number {
    const n = Number(raw)
    if (!raw || !Number.isInteger(n) || n < 1) fail(`usage: ${usage}`)
    return n
}

const json = (c: NoteComment) => ({
    n: c.n,
    line: c.line,
    anchor: c.anchor?.text ?? null,
    entries: c.entries,
})

async function save(vault: string, path: string, before: string, text: string): Promise<void> {
    await writeNote(vault, path, text)
    noteOwnEdit(vault, path, before, text)
}

export const commands: CommandMap = {
    'comment list': {
        summary:
            'List the comments in a note, or in every visible note that holds any (numbers are 1-based document order); `--json` for data',
        usage: '[<path>] [--json]',
        run: async args => {
            const vault = requireVault(args)
            const [path] = positionals(args)
            const asJson = args.includes('--json')
            if (path) {
                const comments = parseComments(await readOne(vault, path))
                if (asJson) return out({ path, comments: comments.map(json) }, args)
                out(
                    comments.length
                        ? formatCommentsForAgent(path, comments)
                        : `no comments in ${path}`,
                    args,
                )
                return
            }
            const deny = await agentDenyEntries(vault)
            const notes = filterByPath(await listMarkdown(vault), deny, p => p)
            const found: { path: string; comments: NoteComment[] }[] = []
            for (const p of notes) {
                let md: string
                try {
                    md = await readNote(vault, p)
                } catch {
                    continue
                }
                if (!md.includes('%%')) continue
                const comments = parseComments(md)
                if (comments.length) found.push({ path: p, comments })
            }
            if (asJson)
                return out(
                    found.map(f => ({
                        path: f.path,
                        comments: f.comments.map(json),
                    })),
                    args,
                )
            out(
                found.length
                    ? found
                          .map(f => formatCommentsForAgent(f.path, f.comments))
                          .join('\n\n')
                    : 'no comments in this vault',
                args,
            )
        },
    },
    'comment seen': {
        summary:
            'Print the lines of a note a job has commented on before (`comment add --job`) and that have not changed since, settled comments included',
        usage: '<path> --job <name>',
        run: async args => {
            const vault = requireVault(args)
            const [path] = positionals(args)
            const job = flag(args, 'job')
            if (!path || !job) fail('usage: comment seen <path> --job <name>')
            const lines = await commentedLines(vault, job, path, await readOne(vault, path))
            out({ path, lines }, args)
        },
    },
    'comment add': {
        summary:
            'Add a comment: at the end of the note, at the end of `--line <n>`, or attached to the first occurrence of `--on "<words>"`; `--job <name>` remembers the line for `comment seen`, `--about <n>` another line than the one it sits on; `--as ai|user` (default ai for an agent, else user)',
        usage: '<path> "<text>" [--on "<exact words>"] [--line <n>] [--job <name> [--about <n>]] [--as ai|user]',
        run: async args => {
            const vault = requireVault(args)
            const [path, text] = positionals(args)
            if (!path || text === undefined)
                fail(
                    'usage: comment add <path> "<text>" [--on "<exact words>"] [--line <n>] [--job <name> [--about <n>]] [--as ai|user]',
                )
            const author = authorFlag(args)
            const n = await holdNote(vault, path, async () => {
                const md = await readOne(vault, path)
                const on = flag(args, 'on')
                const lineRaw = flag(args, 'line')
                const line =
                    lineRaw === undefined
                        ? undefined
                        : parseN(lineRaw, 'comment add --line <n> (a positive integer)')
                const job = flag(args, 'job')
                const aboutRaw = flag(args, 'about')
                const about =
                    aboutRaw === undefined
                        ? undefined
                        : parseN(aboutRaw, 'comment add --about <n> (a positive integer)')
                let at: Range
                let change: TextChange
                let n: number
                if (on !== undefined) {
                    if (on === '')
                        throw createError('EINVAL', '--on needs the words to attach to')
                    const within =
                        line === undefined
                            ? { from: 0, to: md.length }
                            : lineRange(md, line)
                    const hit = findWords(md, on, within, text, author)
                    if (!hit)
                        throw createError(
                            'EINVAL',
                            `comment add: "${on}" not found${line ? ` on line ${line}` : ''} outside comments and the note's properties`,
                        )
                    ;({ at, change, n } = hit)
                } else {
                    const end =
                        line === undefined
                            ? { from: 0, to: md.replace(/\s+$/, '').length }
                            : lineRange(md, line)
                    const pos = endOfWords(md, end.to)
                    at = { from: pos, to: pos }
                    ;({ change, n } = addComment(md, at, text, author))
                }
                // a block id straight after a link still needs something it can follow
                if (blockIdStart(md, change.to) === change.to) change.insert += ' '
                const seen =
                    job === undefined
                        ? undefined
                        : commentedLineEntry(
                              job,
                              path,
                              md,
                              about ?? md.slice(0, at.from).split('\n').length,
                          )
                await save(vault, path, md, applyChange(md, change))
                if (seen) await rememberCommentedLine(vault, seen)
                return n
            })
            out({ ok: true, path, n, author }, args)
        },
    },
    'comment reply': {
        summary:
            'Reply to comment <n> in a note; `--as ai|user` (default ai for an agent, else user)',
        usage: '<path> <n> "<text>" [--as ai|user]',
        run: async args => {
            const vault = requireVault(args)
            const [path, nRaw, text] = positionals(args)
            const usage = 'comment reply <path> <n> "<text>" [--as ai|user]'
            if (!path || text === undefined) fail(`usage: ${usage}`)
            const n = parseN(nRaw, usage)
            const author = authorFlag(args)
            await holdNote(vault, path, async () => {
                const md = await readOne(vault, path)
                await save(vault, path, md, applyChange(md, replyChange(md, n, text, author)))
            })
            out({ ok: true, path, n, author }, args)
        },
    },
    'comment resolve': {
        summary:
            'Resolve comment <n>: remove it and its highlight marks, keeping the attached words',
        usage: '<path> <n>',
        run: async args => {
            const vault = requireVault(args)
            const [path, nRaw] = positionals(args)
            const n = parseN(nRaw, 'comment resolve <path> <n>')
            if (!path) fail('usage: comment resolve <path> <n>')
            await holdNote(vault, path, async () => {
                const md = await readOne(vault, path)
                await save(vault, path, md, applyChange(md, resolveChange(md, n)))
            })
            out({ ok: true, path, n }, args)
        },
    },
}
