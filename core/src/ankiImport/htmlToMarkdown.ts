// Anki card HTML to Bismuth markdown. Pure: no I/O, no DOM. The output is read by
// app/src/bases/markdown.ts (renderMarkdown), which passes raw HTML through, typesets `$…$` and
// `$$…$$`, and draws `![[…]]` embeds, so plain text that would mean something else there is
// escaped and the only raw tags left are sub, sup, u, ruby/rt and b, i, s (used where `**` would
// not parse as emphasis).
import { parseDocument } from 'htmlparser2'

type N = {
    type: string
    name?: string
    data?: string
    attribs?: Record<string, string>
    children?: N[]
}

/** A span carved out of the source before parsing, restored at the text node that holds its token. */
type Slot = { md: string; orig: string }

type Ctx = {
    slots: Slot[]
    media: (name: string) => string | null
    bold: boolean
    italic: boolean
    strike: boolean
    table: boolean
}

const OPEN = ''
const CLOSE = ''
const TOKEN_RE = /(\d+)/g
const MATH_RE =
    /\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]|\[\$\$\]([\s\S]*?)\[\/\$\$\]|\[\$\]([\s\S]*?)\[\/\$\]|\[latex\]([\s\S]*?)\[\/latex\]/g
const SOUND_RE = /\[sound:([^\]\n]{1,512})\]/g

const textOf = (nodes: N[]): string =>
    nodes
        .map(n =>
            n.type === 'text'
                ? (n.data ?? '')
                : n.name === 'br'
                  ? '\n'
                  : textOf(n.children ?? []),
        )
        .join('')

/** `s` as leading space, the rest, trailing space: linear, unlike a lazy `^(\s*)(.*?)(\s*)$`. */
function splitSpace(s: string): [string, string, string] {
    const core = s.trim()
    if (core === '') return [s, '', '']
    const lead = s.length - s.trimStart().length
    return [s.slice(0, lead), core, s.slice(lead + core.length)]
}

/** Each newline and the space around it becomes one space, in linear time. */
function oneLine(s: string): string {
    const lines = s.split('\n')
    if (lines.length === 1) return s
    const last = lines.length - 1
    return lines
        .map((l, i) =>
            i === 0 ? l.trimEnd() : i === last ? l.trimStart() : l.trim(),
        )
        .filter((l, i) => l !== '' || i === 0 || i === last)
        .join(' ')
}

/** `s` without trailing spaces and tabs on each line, in linear time. */
function trimLineEnds(s: string): string {
    return s
        .split('\n')
        .map(l => {
            let e = l.length
            while (e > 0 && (l[e - 1] === ' ' || l[e - 1] === '\t')) e--
            return l.slice(0, e)
        })
        .join('\n')
}

const MAX_DEPTH = 200

/** Text and line breaks under `nodes`, flat, in order: what a too-deep subtree is reduced to. */
function flatText(nodes: N[]): N[] {
    const out: N[] = []
    const stack = [...nodes].reverse()
    while (stack.length > 0) {
        const n = stack.pop()!
        if (n.type === 'text' || n.name === 'br') out.push(n)
        else if (n.type === 'script' || n.type === 'style') continue
        else if (DROPPED.has((n.name ?? '').toLowerCase())) continue
        else if (n.children)
            for (let i = n.children.length - 1; i >= 0; i--)
                stack.push(n.children[i])
    }
    return out
}

/** Cap nesting at MAX_DEPTH so the recursive walks below cannot overflow the stack. */
function capDepth(nodes: N[]): N[] {
    const stack: [N, number][] = nodes.map(n => [n, 1])
    while (stack.length > 0) {
        const [n, depth] = stack.pop()!
        if (!n.children || n.children.length === 0) continue
        if (depth >= MAX_DEPTH) n.children = flatText(n.children)
        else for (const c of n.children) stack.push([c, depth + 1])
    }
    return nodes
}

const parse = (html: string): N[] =>
    capDepth((parseDocument(html) as unknown as N).children ?? [])

const decode = (html: string): string => textOf(parse(html))

const embedOrName = (name: string, ctx: Pick<Ctx, 'media'>): string => {
    const path = ctx.media(name)
    return path === null ? escapeText(name, false, false) : `![[${path}]]`
}

const BARE_URL_RE = /((?:https?:\/\/|www\.)[^\s[\]]+)/i

/** A bare address marked autolinks as written: a backslash would stay in its href, so the characters
 *  that would read as markup or open a tag are percent-encoded instead. */
const bareUrl = (u: string): string =>
    u.replace(
        /[\\*`$~<>|]|%(?=%)/g,
        c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'),
    )

/** Escape plain text so markdown reads it as it read in Anki. */
function escapeText(s: string, lineStart: boolean, table: boolean): string {
    return s
        .split(BARE_URL_RE)
        .map((part, i) =>
            i % 2 === 1
                ? bareUrl(part)
                : escapePlain(part, lineStart && i === 0, table),
        )
        .join('')
}

function escapePlain(s: string, lineStart: boolean, table: boolean): string {
    let t = s
        .replace(/\\/g, '\\\\')
        .replace(/[*_`$~<]/g, '\\$&')
        .replace(/\[\[/g, '\\[\\[')
        .replace(/\]\(/g, '\\](')
        .replace(/&(?=#?\w+;)/g, '\\&')
        // `%%…%%` is a note comment and `==…==` a highlight; the comment scanner skips `\%`
        .replace(/%/g, '\\%')
        .replace(/={2,}/g, m => m.replace(/=/g, '\\='))
    if (table) t = t.replace(/\|/g, '\\|')
    if (lineStart) {
        t = t
            .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
            .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
            .replace(/^([-+])(?=\s|$|-)/, '\\$1')
            .replace(/^>/, '\\>')
            .replace(/^=(?=\s*$)/, '\\=')
            .replace(/^\[(?=[^\]\n]+\]:)/, '\\[')
    }
    return t
}

const isLineStart = (acc: string, atStart: boolean): boolean =>
    acc === '' ? atStart : acc.endsWith('\n')

const INLINE_BODY_RE = /^\$([^$]+)\$$/
const DISPLAY_BODY_RE = /^\$\$([^$]+)\$\$$/
const BEGIN_INLINE_RE = /^\\begin\{math\}([\s\S]+)\\end\{math\}$/
const BEGIN_DISPLAY_RE = /^\\begin\{displaymath\}([\s\S]+)\\end\{displaymath\}$/
const BRACKET_DISPLAY_RE = /^\\\[([\s\S]+)\\\]$/

/** TeX that cannot end its math early or open a tag: a lone `$` is escaped, `<` gets a space. */
const safeTex = (t: string): string =>
    t
        .trim()
        .replace(/(?<!\\)\$/g, '\\$')
        .replace(/<(?=[a-z!/?])/gi, '< ')

/** A URL that cannot close its markdown link or open a tag. */
const safeUrl = (u: string): string =>
    u.replace(
        /[\s<>()]/g,
        c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'),
    )

const inlineMath = (tex: string): string => `$${safeTex(tex)}$`
const displayMath = (tex: string): string => `\n\n$$${safeTex(tex)}$$\n\n`

/** A `[latex]` body: LaTeX that brings its own delimiters keeps them once, not twice. */
function latexMd(tex: string): string {
    const inline = INLINE_BODY_RE.exec(tex) ?? BEGIN_INLINE_RE.exec(tex)
    if (inline) return inlineMath(inline[1])
    const display =
        DISPLAY_BODY_RE.exec(tex) ??
        BEGIN_DISPLAY_RE.exec(tex) ??
        BRACKET_DISPLAY_RE.exec(tex)
    if (display) return displayMath(display[1])
    const pieces = [...tex.matchAll(/\$\$([^$]+)\$\$|\$([^$]+)\$/g)]
    const rest = tex.replace(/\$\$[^$]+\$\$|\$[^$]+\$/g, '').trim()
    if (pieces.length > 0 && (rest !== '' || pieces.length > 1)) {
        let out = ''
        let last = 0
        for (const m of pieces) {
            out += escapeText(tex.slice(last, m.index), false, false)
            out += m[1] !== undefined ? displayMath(m[1]) : inlineMath(m[2])
            last = m.index + m[0].length
        }
        return out + escapeText(tex.slice(last), false, false)
    }
    return displayMath(tex)
}

function protect(
    html: string,
    media: (name: string) => string | null,
    slots: Slot[],
): string {
    const put = (md: string, orig: string): string => {
        slots.push({ md, orig })
        return `${OPEN}${slots.length - 1}${CLOSE}`
    }
    return html
        .split(OPEN)
        .join('')
        .split(CLOSE)
        .join('')
        .replace(MATH_RE, (whole, a, b, c, d, e) => {
            const tex = decode(
                String(a ?? b ?? c ?? d ?? e).replace(/<br\s*\/?>/gi, '\n'),
            )
                .replace(/ /g, ' ')
                .trim()
            if (!tex) return ''
            const display = a === undefined && d === undefined
            const md =
                e !== undefined
                    ? latexMd(tex)
                    : display
                      ? displayMath(tex)
                      : inlineMath(tex)
            return put(md, decode(whole))
        })
        .replace(SOUND_RE, (whole, name) =>
            put(embedOrName(decode(String(name)).trim(), { media }), whole),
        )
}

function restoreRaw(s: string, ctx: Ctx): string {
    return s.replace(TOKEN_RE, (_, i) => ctx.slots[Number(i)].orig)
}

const rawText = (nodes: N[], ctx: Ctx): string => restoreRaw(textOf(nodes), ctx)

/** In a table cell a `|` inside math would split the cell: spell it as TeX. */
const slotMd = (md: string, ctx: Ctx): string =>
    ctx.table && md.trimStart().startsWith('$')
        ? md.replace(/\\\|/g, '\\Vert ').replace(/\|/g, '\\vert ')
        : md

function renderText(
    data: string,
    ctx: Ctx,
    acc: string,
    atStart: boolean,
): string {
    const spaced = data.replace(/[ \t\r\n\f ]+/g, ' ')
    let out = ''
    let first = true
    let last = 0
    const emit = (seg: string) => {
        if (seg === '') return
        let s = seg
        const before = acc + out
        const start = first ? isLineStart(before, atStart) : false
        if ((start || before.endsWith(' ')) && first) s = s.replace(/^ /, '')
        if (s === '') return
        out += escapeText(s, start, ctx.table)
        first = false
    }
    for (const m of spaced.matchAll(TOKEN_RE)) {
        emit(spaced.slice(last, m.index))
        out += slotMd(ctx.slots[Number(m[1])].md, ctx)
        first = false
        last = m.index + m[0].length
    }
    emit(spaced.slice(last))
    return out
}

const block = (s: string): string => {
    const t = s.trim()
    return t === '' ? '' : `\n\n${t}\n\n`
}

// a fence line or a table row: markers around it would be shown, not read
const BLOCK_LINE_RE = /^ *(?:`{3,}[^`\n]*$|\| )/m

function inlineWrap(open: string, close: string, inner: string): string {
    const [lead, core, tail] = splitSpace(inner)
    if (core === '' || BLOCK_LINE_RE.test(core)) return inner
    return `${lead}${open}${core}${close}${tail}`
}

type Emph = 'b' | 'i' | 's'
const MARKS: Record<Emph, string> = { b: '**', i: '*', s: '~~' }
const EMPH_KIND: Record<string, Emph> = {
    b: 'b',
    strong: 'b',
    i: 'i',
    em: 'i',
    s: 's',
    del: 's',
    strike: 's',
}
const PUNCT_RE = /[\p{P}\p{S}]/u
const WORDISH_RE = /[^\s\p{P}\p{S}]/u
const BLOCKISH = new Set([
    'p',
    'div',
    'blockquote',
    'ul',
    'ol',
    'li',
    'table',
    'tr',
    'td',
    'th',
    'hr',
    'pre',
    'br',
])

const kindOf = (n: N): Emph | undefined =>
    n.type === 'tag' ? EMPH_KIND[(n.name ?? '').toLowerCase()] : undefined

const lastChar = (s: string): string => {
    const c = s.charCodeAt(s.length - 1)
    return c >= 0xdc00 && c <= 0xdfff ? s.slice(-2) : s.slice(-1)
}

/** The first character the nodes will print, as far as emphasis flanking cares: '' if none. */
function firstChar(nodes: N[], from = 0): string {
    for (let i = from; i < nodes.length; i++) {
        const n = nodes[i]
        if (n.type === 'text') {
            const d = n.data ?? ''
            if (d === '') continue
            if (/^[ \t\r\n\f\u00a0]/.test(d)) return ' '
            return d[0] === OPEN ? '$' : String.fromCodePoint(d.codePointAt(0)!)
        }
        const name = (n.name ?? '').toLowerCase()
        if (n.type !== 'tag' || DROPPED.has(name)) continue
        if (BLOCKISH.has(name) || HEADING.test(name)) return '\n'
        if (name === 'img') return '!'
        if (name === 'code') return '`'
        const c = firstChar(n.children ?? [])
        if (c !== '') return c
    }
    return ''
}

/** Neighbouring elements of one emphasis kind become one element, so no `****` seam. */
function mergeEmphasis(nodes: N[]): N[] {
    const out: N[] = []
    for (const n of nodes) {
        const prev = out[out.length - 1]
        const kind = kindOf(n)
        if (kind !== undefined && prev && kindOf(prev) === kind) {
            out[out.length - 1] = {
                ...prev,
                children: [...(prev.children ?? []), ...(n.children ?? [])],
            }
        } else out.push(n)
    }
    return out
}

const LEAD_RE = /\s+|!\[\[[^\]\n]*\]\]/y
const EMBED_RE = /^!\[\[[^\]\n]*\]\]$/

/** Split a run into its leading and trailing space and `![[…]]` embeds, and what lies between: the
 *  markers go around the words, never around a sound the card view takes out. Linear. */
function peel(text: string): [string, string, string] {
    LEAD_RE.lastIndex = 0
    let start = 0
    while (start < text.length && LEAD_RE.exec(text)) start = LEAD_RE.lastIndex
    let end = text.length
    for (;;) {
        while (end > start && text[end - 1].trim() === '') end--
        if (text.slice(end - 2, end) !== ']]') break
        const at = text.lastIndexOf('![[', end)
        if (at < start || !EMBED_RE.test(text.slice(at, end))) break
        end = at
    }
    return [text.slice(0, start), text.slice(start, end), text.slice(end)]
}

/**
 * Wrap one run in emphasis. `**` is skipped for `<b>` where markdown would not read it as emphasis:
 * an edge that is punctuation touching a letter or digit outside the marker.
 */
function wrapEdge(
    kind: Emph,
    text: string,
    prev: string,
    next: string,
): string {
    const [lead, core, tail] = peel(text)
    if (core === '') return text
    const before = /\s/.test(lead) ? ' ' : prev
    const after = /\s/.test(tail) ? ' ' : next
    const first = String.fromCodePoint(core.codePointAt(0)!)
    const last = lastChar(core)
    const bad =
        (PUNCT_RE.test(first) && WORDISH_RE.test(before)) ||
        (PUNCT_RE.test(last) && WORDISH_RE.test(after))
    const open = bad ? `<${kind}>` : MARKS[kind]
    const close = bad ? `</${kind}>` : MARKS[kind]
    return `${lead}${open}${core}${close}${tail}`
}

const LINE_MARKER_RE = /^ *(?:(?:[-+] |\d+[.)] |>+ ?|#{1,6} ) *)*/
const NEEDS_LINES_RE = /\n\s*\n|^ *(?:[-+] |\d+[.)] |>|#|`{3,}[^`\n]*$|\| )/m

function emphasis(
    kind: Emph,
    inner: string,
    prev: string,
    next: string,
): string {
    const [lead, core, tail] = splitSpace(inner)
    if (core === '') return inner
    if (!NEEDS_LINES_RE.test(core)) return wrapEdge(kind, inner, prev, next)
    // markers cannot span a blank line or open a line that is a list, quote or heading: wrap per line
    const lines = core.split('\n')
    let fence = 0 // length of the open fence, 0 outside one
    const wrapped = lines.map((line, i) => {
        const marker = LINE_MARKER_RE.exec(line)![0]
        const ticks = /^ *(`{3,})([^`]*)$/.exec(line.slice(marker.length))
        if (fence > 0) {
            // only a fence at least as long as the opening one closes it
            if (ticks && ticks[1].length >= fence && ticks[2].trim() === '') fence = 0
            return line
        }
        if (ticks) {
            fence = ticks[1].length
            return line
        }
        if (/^ *(\| |-{3,}\s*$)/.test(line)) return line
        const prefix = LINE_MARKER_RE.exec(line)![0]
        const rest = line.slice(prefix.length)
        if (rest.trim() === '') return line
        const before = prefix !== '' || i > 0 ? ' ' : prev
        const after = i < lines.length - 1 ? ' ' : next
        return prefix + wrapEdge(kind, rest, before, after)
    })
    return `${lead}${wrapped.join('\n')}${tail}`
}

function codeSpan(text: string): string {
    const t = oneLine(text)
    if (t.trim() === '') return ''
    const longest = Math.max(0, ...(t.match(/`+/g) ?? []).map(r => r.length))
    const fence = '`'.repeat(longest + 1)
    const pad = t.startsWith('`') || t.endsWith('`') ? ' ' : ''
    return `${fence}${pad}${t}${pad}${fence}`
}

function renderList(n: N, ctx: Ctx): string {
    const ordered = n.name === 'ol'
    const items = (n.children ?? []).filter(
        c => c.type === 'tag' && c.name === 'li',
    )
    const lines: string[] = []
    items.forEach((li, i) => {
        const marker = ordered ? `${i + 1}. ` : '- '
        const body = renderChildren(li.children ?? [], ctx, true)
            .trim()
            .replace(/\n{2,}/g, '\n')
        if (body === '') return
        const pad = ' '.repeat(marker.length)
        lines.push(
            body
                .split('\n')
                .map((l, j) => (j === 0 ? marker + l : l === '' ? l : pad + l))
                .join('\n'),
        )
    })
    return block(lines.join('\n'))
}

function renderTable(n: N, ctx: Ctx): string {
    const rows: N[] = []
    const collect = (nodes: N[]) => {
        for (const c of nodes) {
            if (c.type !== 'tag') continue
            if (c.name === 'tr') rows.push(c)
            else if (
                c.name === 'thead' ||
                c.name === 'tbody' ||
                c.name === 'tfoot'
            )
                collect(c.children ?? [])
        }
    }
    collect(n.children ?? [])
    const cellCtx = { ...ctx, table: true }
    const grid = rows.map(r =>
        (r.children ?? [])
            .filter(
                c => c.type === 'tag' && (c.name === 'td' || c.name === 'th'),
            )
            .map(c =>
                oneLine(renderChildren(c.children ?? [], cellCtx, true).trim()),
            ),
    )
    const width = Math.max(0, ...grid.map(r => r.length))
    if (width === 0) return ''
    const line = (r: string[]) =>
        `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`
    const out = [
        line(grid[0]),
        line(Array(width).fill('---')),
        ...grid.slice(1).map(line),
    ]
    return block(out.join('\n'))
}

function renderLink(n: N, ctx: Ctx, acc: string, atStart: boolean): string {
    const inner = renderChildren(
        n.children ?? [],
        ctx,
        isLineStart(acc, atStart),
    )
    const href = (n.attribs?.href ?? '').trim()
    if (!/^(https?:|mailto:)/i.test(href) || inner.trim() === '') return inner
    return `[${inner.trim()}](${safeUrl(href)})`
}

function renderImage(n: N, ctx: Ctx): string {
    const src = (n.attribs?.src ?? '').trim()
    if (src === '' || /^data:/i.test(src)) return ''
    if (/^https?:\/\//i.test(src)) return `![](${safeUrl(src)})`
    let name = src
    try {
        name = decodeURIComponent(src)
    } catch {
        // keep the raw name
    }
    return embedOrName(name, ctx)
}

const DROPPED = new Set(['style', 'script', 'head', 'title', 'rp'])
const HEADING = /^h([1-6])$/

function renderNode(
    n: N,
    ctx: Ctx,
    acc: string,
    atStart: boolean,
    next: () => string,
): string {
    if (n.type === 'text') return renderText(n.data ?? '', ctx, acc, atStart)
    if (n.type !== 'tag' && n.type !== 'script' && n.type !== 'style') return ''
    const name = (n.name ?? '').toLowerCase()
    if (DROPPED.has(name) || n.type === 'script' || n.type === 'style')
        return ''
    const kids = n.children ?? []
    const ls = isLineStart(acc, atStart)
    const inline = (c: Ctx = ctx) => renderChildren(kids, c, ls)
    switch (name) {
        case 'br':
            return ctx.table ? ' ' : '\n'
        case 'hr':
            return '\n\n---\n\n'
        case 'b':
        case 'strong':
            return ctx.bold
                ? inline()
                : emphasis(
                      'b',
                      inline({ ...ctx, bold: true }),
                      lastChar(acc),
                      next(),
                  )
        case 'i':
        case 'em':
            return ctx.italic
                ? inline()
                : emphasis(
                      'i',
                      inline({ ...ctx, italic: true }),
                      lastChar(acc),
                      next(),
                  )
        case 's':
        case 'del':
        case 'strike':
            return ctx.strike
                ? inline()
                : emphasis(
                      's',
                      inline({ ...ctx, strike: true }),
                      lastChar(acc),
                      next(),
                  )
        case 'u':
        case 'sub':
        case 'sup':
        case 'rt':
            return inlineWrap(`<${name}>`, `</${name}>`, inline())
        case 'ruby':
            return inlineWrap('<ruby>', '</ruby>', inline())
        case 'code': {
            const span = codeSpan(rawText(kids, ctx))
            return ctx.table ? span.replace(/\|/g, '\\|') : span
        }
        case 'pre': {
            // in a table cell a fence would split the row: a code span keeps it in the cell
            if (ctx.table) {
                const span = codeSpan(rawText(kids, ctx))
                return span.replace(/\|/g, '\\|')
            }
            const text = rawText(kids, ctx).replace(/^\n+/, '').trimEnd()
            if (text === '') return ''
            const longest = Math.max(
                2,
                ...(text.match(/`+/g) ?? []).map(r => r.length),
            )
            const fence = '`'.repeat(longest + 1)
            return `\n\n${fence}\n${text}\n${fence}\n\n`
        }
        case 'a':
            return renderLink(n, ctx, acc, atStart)
        case 'img':
            return renderImage(n, ctx)
        case 'p':
            return block(inline())
        case 'div': {
            const body = inline().trim()
            if (body === '') return ''
            return `${acc === '' || acc.endsWith('\n') ? '' : '\n'}${body}\n`
        }
        case 'blockquote': {
            const body = renderChildren(kids, ctx, true).trim()
            if (body === '') return ''
            return block(
                body
                    .split('\n')
                    .map(l => (l === '' ? '>' : `> ${l}`))
                    .join('\n'),
            )
        }
        case 'ul':
        case 'ol':
            return renderList(n, ctx)
        case 'table':
            return renderTable(n, ctx)
        default: {
            const h = HEADING.exec(name)
            if (h) {
                const body = oneLine(inline().trim())
                return body === ''
                    ? ''
                    : block(`${'#'.repeat(Number(h[1]))} ${body}`)
            }
            return inline()
        }
    }
}

function renderChildren(nodes: N[], ctx: Ctx, atStart: boolean): string {
    let acc = ''
    const merged = mergeEmphasis(nodes)
    merged.forEach((n, i) => {
        acc += renderNode(n, ctx, acc, atStart, () => firstChar(merged, i + 1))
    })
    return acc
}

/**
 * Turn Anki card HTML into Bismuth markdown. `media` maps a file name to the vault path to
 * embed, or null when the package lacks the file (the name then shows as plain text).
 */
export function ankiHtmlToMarkdown(
    html: string,
    media: (name: string) => string | null,
): string {
    const slots: Slot[] = []
    const ctx: Ctx = {
        slots,
        media,
        bold: false,
        italic: false,
        strike: false,
        table: false,
    }
    const out = renderChildren(parse(protect(html, media, slots)), ctx, true)
    return trimLineEnds(out)
        .replace(/\n{3,}/g, '\n\n')
        .replace(/^\n+/, '')
        .trimEnd()
}
