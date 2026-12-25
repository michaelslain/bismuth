// Makes page text inert in a note: nothing a fetched page says may run, link into the vault,
// tag a note, or make a task. Each rewrite keeps the text the reader sees.
//
// Every rule mirrors a Bismuth reader, and `core/test/webClip/inertMarkdown.test.ts` proves each
// against the real one: live fences (`drawFenceKind`, the editor's fence opener), wikilinks
// (`extractWikilinks`), comments (`parseComments`), tags (`extractTags`), tasks (`parseTaskLine`).
// Code keeps its text; math keeps what LaTeX reads. What a reader still finds afterwards, in code
// or where it pairs marks differently, is `quietNote.ts`'s job.
//
// A fenced block in a clip never has anything but spaces before its fence: Bismuth's code
// stripper only sees such a fence, so a fence inside a quote, first in a list item or first in a
// footnote would let the tags, links and tasks in its code through. `liftFences` moves those out.

/** Fence languages whose body Bismuth runs or draws from vault data. `mermaid` is left alone:
 *  it draws only the text it holds. */
export const LIVE_LANGS = new Set(['query', 'graph', 'live-graph', 'button', 'draw', 'vega-lite'])

/** What stands in for a live language: an ordinary code block. */
const INERT_LANG = 'text'

const FENCE_OPEN = /^((?:\[\^[^\]\s]+\]:[ \t])?(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/
const TASK_PREFIX = /^((?:[ \t]*>)*[^\S\n]*(?:[-*+]|\d+[.)])[ \t]+)\[(.)\](?=[ \t]|$)/
// Same name rule as core/src/tags.ts TAG_NAME_SRC.
const TAG_AT = /#(?=[\p{L}\p{N}_/-]*\p{L})[\p{L}\p{N}_][\p{L}\p{N}_/-]*/uy

/** `code` is an inline span, `fence` a fenced block with its fences. */
export type Segment = { kind: 'prose' | 'code' | 'fence' | 'math'; text: string }

/** The fence that opens on line `i`: how many quotes it stands in, and its last line (the closing
 *  fence, or the end of the text with `closed` false). Null when no fence opens there. */
export function fenceAt(lines: string[], i: number): { depth: number; last: number; closed: boolean } | null {
    const open = FENCE_OPEN.exec(lines[i])
    if (!open || (open[2][0] === '`' && open[3].includes('`'))) return null
    const depth = open[1].split('>').length - 1
    const closer = new RegExp(`^(?:[ \\t]*>){0,${depth}}[ \\t]*${open[2][0]}{${open[2].length},}[ \\t]*$`)
    for (let j = i + 1; j < lines.length; j++) if (closer.test(lines[j])) return { depth, last: j, closed: true }
    return { depth, last: lines.length - 1, closed: false }
}

/** Index just past the inline code span opening at `i`, or -1 (core/src/noteComments.ts). */
function inlineCodeEnd(md: string, i: number): number {
    let k = 0
    while (md[i + k] === '`') k++
    let j = i + k
    while (j < md.length) {
        if (md[j] === '\n' && /^\n[ \t]*(\n|$)/.test(md.slice(j, j + 200))) return -1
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

/** Index just past the math span opening at `i`, or -1 when it is not math (core/src/noteComments.ts). */
function mathEnd(md: string, i: number): number {
    if (md[i + 1] === '$') {
        const close = md.indexOf('$$', i + 2)
        return close === -1 || /\n[ \t]*\n/.test(md.slice(i, close)) ? -1 : close + 2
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

/** Split prose lines into prose, inline code and math. */
function scanInline(chunk: string, out: Segment[]): void {
    let from = 0
    let i = 0
    const flush = (to: number) => {
        if (to > from) out.push({ kind: 'prose', text: chunk.slice(from, to) })
    }
    while (i < chunk.length) {
        const c = chunk[i]
        if (c === '\\') {
            i += /[!-/:-@[-`{-~]/.test(chunk[i + 1] ?? '') ? 2 : 1
        } else if (c === '`') {
            const end = inlineCodeEnd(chunk, i)
            if (end === -1) {
                while (chunk[i] === '`') i++
            } else {
                flush(i)
                out.push({ kind: 'code', text: chunk.slice(i, end) })
                i = from = end
            }
        } else if (c === '$') {
            const end = mathEnd(chunk, i)
            if (end === -1) {
                i += chunk[i + 1] === '$' ? 2 : 1
            } else {
                flush(i)
                out.push({ kind: 'math', text: chunk.slice(i, end) })
                i = from = end
            }
        } else {
            i++
        }
    }
    flush(chunk.length)
}

/** Split markdown into prose, code and math, losslessly: the texts join back to the input. */
export function segments(md: string): Segment[] {
    const lines = md.split('\n')
    const withNl = (i: number) => lines[i] + (i < lines.length - 1 ? '\n' : '')
    const out: Segment[] = []
    let prose = ''
    const flushProse = () => {
        if (prose) scanInline(prose, out)
        prose = ''
    }
    for (let i = 0; i < lines.length; i++) {
        const fence = fenceAt(lines, i)
        if (!fence) {
            prose += withNl(i)
            continue
        }
        flushProse()
        let body = ''
        for (; i <= fence.last; i++) body += withNl(i)
        i = fence.last
        out.push({ kind: 'fence', text: body })
    }
    flushProse()
    return out
}

/** Rewrite only the prose runs of `md`. `fn` gets each run and the character before it. */
export function mapProse(md: string, fn: (run: string, prev: string) => string): string {
    let result = ''
    for (const seg of segments(md)) {
        result += seg.kind === 'prose' ? fn(seg.text, result.slice(-1)) : seg.text
    }
    return result
}

/** Moves every fence that has a quote, list or footnote mark before it to a form with nothing but
 *  spaces before the fence. One in a quote or first in a footnote goes below it, to the left edge;
 *  one that opens a list item goes to the next line, indented to the item's content. The code
 *  moves with its fence and keeps its text. */
function liftFences(md: string): string {
    const lines = md.split('\n')
    const out: string[] = []
    for (let i = 0; i < lines.length; i++) {
        const fence = fenceAt(lines, i)
        if (!fence) {
            out.push(lines[i])
            continue
        }
        const label = /^\[\^[^\]\s]+\]:/.exec(lines[i])?.[0]
        if (label) {
            out.push(label, '')
            lines[i] = lines[i].slice(label.length + 1)
            i--
            continue
        }
        const { depth, last, closed } = fence
        let block = lines.slice(i, last + 1)
        if (depth > 0) {
            const quote = new RegExp(`^(?:[ \\t]*>){0,${depth}}[ \\t]?`)
            block = block.map(l => l.replace(quote, ''))
            if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('')
        }
        const prefix = FENCE_OPEN.exec(block[0])![1]
        const markers = prefix.match(/(?:[-*+]|\d+[.)])(?=[ \t])/g) ?? []
        if (depth > 0 || markers.length > 0) {
            const lead = depth > 0 ? '' : /^[ \t]*/.exec(prefix)![0]
            const indent = lead + ' '.repeat(markers.reduce((n, m) => n + m.length + 1, 0))
            // the code stands at the closing fence's indent
            const old = closed ? /^[ \t]*/.exec(block[block.length - 1])![0] : null
            const code = block.slice(1).map(l => (old !== null && l.startsWith(old) ? indent + l.slice(old.length) : l))
            if (markers.length > 0) out.push(lead + markers.join(' '))
            out.push(indent + block[0].slice(prefix.length), ...code)
            if (depth > 0 && last + 1 < lines.length && lines[last + 1].trim() !== '') out.push('')
        } else {
            out.push(...block)
        }
        i = last
    }
    return out.join('\n')
}

/** A fence opener naming a live language gets the ordinary `text` language instead. Applied to
 *  every opener-shaped line, inside code too: it costs a code example the word, never a vault a
 *  running block. */
function defuseFences(md: string): string {
    return md
        .split('\n')
        .map(line => {
            const open = FENCE_OPEN.exec(line)
            // a backtick after the fence makes it an inline span
            if (!open || (open[2][0] === '`' && open[3].includes('`'))) return line
            const first = /^[ \t]*[{.]*([\w-]+)/.exec(open[3])
            if (!first || !LIVE_LANGS.has(first[1].toLowerCase())) return line
            return open[1] + open[2] + INERT_LANG
        })
        .join('\n')
}

/** Bismuth's code stripper and a markdown renderer pair backticks differently once a span holds
 *  the stripper's own closer or opens like a fence. Such a span is written as `<code>` with its
 *  marks as entities, which both read the same. So is one after a `~` that holds a tag or a link:
 *  the renderer can take the `~` and the backtick for one piece of text. */
function inertCodeSpan(span: string, prev: string): string {
    const k = /^`+/.exec(span)![0].length
    let code = span.slice(k, -k)
    const swallowed = prev === '~' && /<|\]\(/.test(code)
    if (k < 3 && !code.includes('`'.repeat(k)) && !swallowed) return span
    if (/^ [\s\S]*\S[\s\S]* $/.test(code)) code = code.slice(1, -1)
    return `<code>${code.replace(/[^\p{L}\p{N}\s]/gu, c => `&#${c.codePointAt(0)};`)}</code>`
}

/** `prev` is the character before the run. Every backtick becomes an entity: the code stripper
 *  reads an escaped one as the start of a span. */
function inertProse(run: string, prev: string): string {
    const lines = run.split('\n')
    for (let n = 0; n < lines.length; n++) {
        if (n > 0 || prev === '' || prev === '\n') {
            lines[n] = lines[n].replace(TASK_PREFIX, (_m, lead: string, ch: string) => {
                const mark = ch === ' ' ? '☐' : ch === 'x' || ch === 'X' ? '☑' : '☒'
                return lead + mark
            })
        }
    }
    const text = lines.join('\n')
    // Markdown is not read inside a kept html table: a backslash would show there, an entity does not.
    const tables = [...text.matchAll(/(?<!\\)<table\b[\s\S]*?<\/table>/gi)].map(m => [m.index, m.index + m[0].length])
    let table = 0
    let out = ''
    let i = 0
    let escaped = false
    while (i < text.length) {
        const c = text[i]
        const next = text[i + 1] ?? ''
        const before = i === 0 ? prev : text[i - 1]
        const esc = escaped
        escaped = false
        let put = c
        let used = 1
        if (c === '`') {
            put = '&#96;'
        } else if (c === '\\' && !esc) {
            escaped = next !== '`'
            if (next === '`') [put, used] = ['&#96;', 2]
        } else if ((c === '[' || c === '%') && (next === c || before === c)) {
            if (!esc) put = `\\${c}`
        } else if (c === ']' && esc && next === '(') {
            // a renderer drops the backslash before a bracket inside link text, which makes a link
            ;[put, used] = [']\\(', 2]
        } else if (c === '<' && !esc && (next === '!' || next === '?')) {
            put = '\\<'
        } else if (c === '#' && /^[\s`]?$/.test(before)) {
            TAG_AT.lastIndex = i
            if (TAG_AT.test(text)) put = '\\#'
        } else if (c === '~' && /^[\s(`]?$/.test(before) && /[A-Za-z]/.test(next)) {
            put = '\\~'
        }
        while (table < tables.length && tables[table][1] <= i) table++
        if (put === `\\${c}` && table < tables.length && i >= tables[table][0]) put = `&#${c.charCodeAt(0)};`
        out += put
        i += used
    }
    return out
}

/** Bismuth's readers and the markdown renderer look inside math too, so everything that would act
 *  is rewritten in a way LaTeX reads the same: `\#`, `[{}[`, `\%\%`, `]{}(` and `]{}[` (links),
 *  `\lt ` for a tag-opening `<`, and `~{}` (memory references). Math without them is untouched. */
function inertMath(math: string): string {
    return math
        .replace(/(^|[\s$])#(?=[\p{L}\p{N}_/-]*\p{L})/gu, (_m, lead: string) => lead + '\\#')
        .replace(/\[(?=\[)/g, '[{}')
        .replace(/(?<!\\)%(?=%)|(?<=%)%/g, '\\%')
        .replace(/\]\(/g, ']{}(')
        .replace(/\](?=[:[])/g, ']{}')
        .replace(/<(?=[A-Za-z/!?])/g, '<{}')
        .replace(/(^|[\s($])~(?=[A-Za-z])/g, '$1~{}')
}

/** `markdown` with everything a vault would act on turned into plain text. Pure and idempotent.
 *  The characters only some readers take for a line end become spaces. */
export function inertMarkdown(markdown: string): string {
    let out = ''
    for (const seg of segments(defuseFences(liftFences(markdown.replace(/\r(?!\n)|[\u2028\u2029]/g, ' '))))) {
        if (seg.kind === 'prose') out += inertProse(seg.text, out.slice(-1))
        else if (seg.kind === 'math') out += inertMath(seg.text)
        else if (seg.kind === 'code') out += inertCodeSpan(seg.text, out.slice(-1))
        else out += seg.text
    }
    return out
}
