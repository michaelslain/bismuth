// bookProse.ts — one section's markdown as blocks of runs that keep their source offsets, plus the
// highlight toggle and find over that source. Pure: no framework, no DOM. The paged reader draws
// the blocks (PageFlow) and maps a DOM selection back to source offsets through the runs.
import { markdownLanguage } from '@codemirror/lang-markdown'

type SyntaxNode = ReturnType<typeof markdownLanguage.parser.parse>['topNode']

export type ProseRun = {
    text: string
    from: number
    to: number
    em?: true
    strong?: true
    code?: true
    mark?: true
    link?: true
    math?: true
    /** An escape, entity or math run: from/to span the whole source token. */
    atomic?: true
}
// invariant: a run without `atomic` has text === source.slice(from, to)

export type ProseBlock =
    | { kind: 'para'; runs: ProseRun[]; from: number; to: number; indent: boolean; quote?: true; item?: string }
    | { kind: 'heading'; level: number; runs: ProseRun[]; from: number; to: number }
    | { kind: 'figure'; target: string; alt: string; from: number; to: number }
    | { kind: 'math'; tex: string; from: number; to: number }
    | { kind: 'rule'; from: number; to: number }

/** `==…==`, the transcript mark (`transcriptMarks.ts`'s MARK rule). */
const MARK = /==([^=\n](?:[^\n]*?[^=\n])?)==/g
const DISPLAY_MATH = /^[ \t]*\$\$[\s\S]*?\$\$[ \t]*$/gm
const INLINE_MATH = /\$(?!\s)([^$\n]*?[^\s$])\$(?!\d)/g

const MARKERS = new Set([
    'EmphasisMark',
    'CodeMark',
    'LinkMark',
    'HeaderMark',
    'QuoteMark',
    'ListMark',
    'TaskMarker',
    'StrikethroughMark',
    'CodeInfo',
    'ProcessingInstruction',
])

const ENTITIES: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    copy: '©',
}

function decodeEntity(src: string): string {
    const body = src.slice(1, -1)
    if (body[0] === '#') {
        const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
        if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code)
        return src
    }
    return ENTITIES[body] ?? src
}

type Flags = { em?: true; strong?: true; code?: true; link?: true }

function pushText(out: ProseRun[], src: string, from: number, to: number, flags: Flags): void {
    if (to <= from) return
    const slice = src.slice(from, to)
    if (flags.code) {
        out.push({ text: slice, from, to, ...flags })
        return
    }
    let at = 0
    INLINE_MATH.lastIndex = 0
    for (let m = INLINE_MATH.exec(slice); m; m = INLINE_MATH.exec(slice)) {
        if (m.index > at) out.push({ text: slice.slice(at, m.index), from: from + at, to: from + m.index, ...flags })
        out.push({ text: m[1], from: from + m.index, to: from + m.index + m[0].length, ...flags, math: true, atomic: true })
        at = m.index + m[0].length
    }
    if (at < slice.length) out.push({ text: slice.slice(at), from: from + at, to, ...flags })
}

/** The inline content of `parent` between `from` and `to`, with the markers dropped. */
function inlineRuns(src: string, parent: SyntaxNode, from: number, to: number, flags: Flags, out: ProseRun[]): void {
    let pos = from
    for (let c = parent.firstChild; c; c = c.nextSibling) {
        if (c.to <= from || c.from >= to) continue
        pushText(out, src, pos, Math.max(pos, c.from), flags)
        pos = Math.max(pos, c.to)
        const name = c.name
        if (MARKERS.has(name)) continue
        if (name === 'Emphasis') inlineRuns(src, c, c.from, c.to, { ...flags, em: true }, out)
        else if (name === 'StrongEmphasis') inlineRuns(src, c, c.from, c.to, { ...flags, strong: true }, out)
        else if (name === 'InlineCode') inlineRuns(src, c, c.from, c.to, { ...flags, code: true }, out)
        else if (name === 'Link') {
            const marks: SyntaxNode[] = []
            for (let k = c.firstChild; k; k = k.nextSibling) if (k.name === 'LinkMark') marks.push(k)
            const open = marks[0]
            const close = marks.find((k, i) => i > 0 && src[k.from] === ']')
            if (open && close) inlineRuns(src, c, open.to, close.from, { ...flags, link: true }, out)
        } else if (name === 'Image') {
            const m = /^!\[([^\]]*)\]/.exec(src.slice(c.from, c.to))
            if (m && m[1]) out.push({ text: m[1], from: c.from, to: c.to, atomic: true })
        } else if (name === 'Escape') {
            out.push({ text: src.slice(c.from + 1, c.to), from: c.from, to: c.to, ...flags, atomic: true })
        } else if (name === 'Entity') {
            out.push({ text: decodeEntity(src.slice(c.from, c.to)), from: c.from, to: c.to, ...flags, atomic: true })
        } else if (name === 'HardBreak') {
            out.push({ text: ' ', from: c.from, to: c.to, atomic: true })
        } else if (c.firstChild) inlineRuns(src, c, c.from, c.to, flags, out)
        else pushText(out, src, c.from, c.to, flags)
    }
    pushText(out, src, pos, to, flags)
}

type Span = { from: number; to: number }

function marksIn(src: string, from: number, to: number): Span[] {
    const out: Span[] = []
    const slice = src.slice(from, to)
    MARK.lastIndex = 0
    for (let m = MARK.exec(slice); m; m = MARK.exec(slice)) out.push({ from: from + m.index, to: from + m.index + m[0].length })
    return out
}

/** Splits runs at `==` spans: the delimiters vanish, the words between them get `mark`. */
function applyMarks(runs: ProseRun[], spans: Span[]): ProseRun[] {
    if (!spans.length) return runs
    const out: ProseRun[] = []
    for (const run of runs) {
        const hit = spans.filter(s => s.from < run.to && s.to > run.from)
        if (!hit.length) {
            out.push(run)
            continue
        }
        if (run.atomic) {
            if (hit.some(s => s.from + 2 <= run.from && run.to <= s.to - 2)) out.push({ ...run, mark: true })
            else out.push(run)
            continue
        }
        const cuts = new Set<number>([run.from, run.to])
        for (const s of hit)
            for (const p of [s.from, s.from + 2, s.to - 2, s.to]) if (p > run.from && p < run.to) cuts.add(p)
        const pts = [...cuts].sort((a, b) => a - b)
        for (let i = 0; i + 1 < pts.length; i++) {
            const a = pts[i]
            const b = pts[i + 1]
            if (hit.some(s => (a >= s.from && b <= s.from + 2) || (a >= s.to - 2 && b <= s.to))) continue
            const inner = hit.some(s => a >= s.from + 2 && b <= s.to - 2)
            const piece: ProseRun = { ...run, text: run.text.slice(a - run.from, b - run.from), from: a, to: b }
            if (inner) piece.mark = true
            out.push(piece)
        }
    }
    return out
}

/** Drops the whitespace a block's first and last runs carry from the source around the content. */
function trimRuns(runs: ProseRun[]): ProseRun[] {
    const out = runs.slice()
    while (out.length) {
        const r = out[0]
        if (r.atomic) break
        const n = r.text.length - r.text.trimStart().length
        if (!n) break
        if (n === r.text.length) out.shift()
        else out[0] = { ...r, text: r.text.slice(n), from: r.from + n }
    }
    while (out.length) {
        const r = out[out.length - 1]
        if (r.atomic) break
        const n = r.text.length - r.text.trimEnd().length
        if (!n) break
        if (n === r.text.length) out.pop()
        else out[out.length - 1] = { ...r, text: r.text.slice(0, r.text.length - n), to: r.to - n }
    }
    return out
}

function runsOf(src: string, node: SyntaxNode): ProseRun[] {
    const runs: ProseRun[] = []
    inlineRuns(src, node, node.from, node.to, {}, runs)
    return trimRuns(applyMarks(runs, marksIn(src, node.from, node.to)))
}

const IMAGE = /^!\[(.*?)\]\(\s*(?:<([^>]*)>|([^\s)]+))/s

/** A markdown section as blocks. Anything the model has no block for (a table, a code fence, raw
 *  HTML) is a `para` of its source text. */
export function proseBlocks(text: string): ProseBlock[] {
    const displays = new Map<number, { from: number; to: number; tex: string }>()
    let masked = text
    for (const m of text.matchAll(DISPLAY_MATH)) {
        const lead = m[0].length - m[0].trimStart().length
        const from = m.index + lead
        const to = m.index + m[0].trimEnd().length
        displays.set(from, { from, to, tex: text.slice(from + 2, to - 2).trim() })
        masked = masked.slice(0, m.index) + m[0].replace(/[^\n]/g, 'x').replace(/\n/g, ' ') + masked.slice(m.index + m[0].length)
    }
    const tree = markdownLanguage.parser.parse(masked)
    const out: ProseBlock[] = []

    const raw = (n: SyntaxNode, quote: boolean) => {
        const para: ProseBlock = { kind: 'para', runs: [{ text: text.slice(n.from, n.to), from: n.from, to: n.to }], from: n.from, to: n.to, indent: false }
        if (quote) para.quote = true
        out.push(para)
    }

    const paragraph = (n: SyntaxNode, quote: boolean, item?: string) => {
        const display = displays.get(n.from)
        if (display) {
            out.push({ kind: 'math', tex: display.tex, from: display.from, to: display.to })
            return
        }
        const kids: SyntaxNode[] = []
        for (let k = n.firstChild; k; k = k.nextSibling) kids.push(k)
        if (kids.length === 1 && kids[0].name === 'Image' && !quote && item === undefined) {
            const m = IMAGE.exec(text.slice(kids[0].from, kids[0].to))
            if (m) {
                out.push({ kind: 'figure', target: m[2] ?? m[3] ?? '', alt: m[1], from: n.from, to: n.to })
                return
            }
        }
        const runs = runsOf(text, n)
        if (!runs.length) return
        const para: ProseBlock = { kind: 'para', runs, from: n.from, to: n.to, indent: false }
        if (quote) para.quote = true
        if (item !== undefined) para.item = item
        out.push(para)
    }

    const block = (n: SyntaxNode, quote: boolean, item?: string): void => {
        const name = n.name
        if (name === 'Paragraph' || name === 'Task') paragraph(n, quote, item)
        else if (/^(ATXHeading|SetextHeading)[1-6]$/.test(name)) {
            const runs = runsOf(text, n)
            if (runs.length) out.push({ kind: 'heading', level: Number(name[name.length - 1]), runs, from: n.from, to: n.to })
        } else if (name === 'Blockquote') {
            for (let c = n.firstChild; c; c = c.nextSibling) if (c.name !== 'QuoteMark') block(c, true)
        } else if (name === 'BulletList' || name === 'OrderedList') {
            for (let li = n.firstChild; li; li = li.nextSibling) {
                if (li.name !== 'ListItem') continue
                let marker: string | undefined
                for (let c = li.firstChild; c; c = c.nextSibling) {
                    if (c.name === 'ListMark') {
                        marker = text.slice(c.from, c.to)
                        continue
                    }
                    block(c, quote, marker)
                    marker = undefined
                }
            }
        } else if (name === 'HorizontalRule') out.push({ kind: 'rule', from: n.from, to: n.to })
        else raw(n, quote)
    }

    for (let c = tree.topNode.firstChild; c; c = c.nextSibling) block(c, false)

    let prev: ProseBlock | undefined
    for (const b of out) {
        if (b.kind === 'para') b.indent = prev?.kind === 'para' && !b.quote && b.item === undefined
        prev = b
    }
    return out
}

type PlainMap = { text: string; at: number[]; end: number[] }

function plainMap(blocks: readonly ProseBlock[]): PlainMap {
    let text = ''
    const at: number[] = []
    const end: number[] = []
    const push = (ch: string, a: number, e: number) => {
        text += ch
        at.push(a)
        end.push(e)
    }
    blocks.forEach((b, i) => {
        if (i > 0 && text) push('\n', b.from, b.from)
        if (b.kind !== 'para' && b.kind !== 'heading') return
        for (const run of b.runs) {
            for (let k = 0; k < run.text.length; k++) {
                const ch = run.text[k]
                if (/\s/.test(ch)) {
                    if (!text || /\s/.test(text[text.length - 1])) continue
                    push(' ', run.atomic ? run.from : run.from + k, run.atomic ? run.to : run.from + k + 1)
                } else push(ch, run.atomic ? run.from : run.from + k, run.atomic ? run.to : run.from + k + 1)
            }
        }
    })
    return { text, at, end }
}

/** The words of `blocks` as one string (whitespace collapsed, blocks apart by a newline);
 *  `at[i]` is the source offset of plain character i. */
export function plainText(blocks: readonly ProseBlock[]): { text: string; at: number[] } {
    const { text, at } = plainMap(blocks)
    return { text, at }
}

/** `toggleMark`'s semantics (`transcriptMarks.ts`) on a string: a range inside one `==…==` mark
 *  unwraps it; otherwise each line's part of the range is wrapped. An empty range changes nothing. */
export function toggleMarkIn(text: string, from: number, to: number): string {
    const a = Math.max(0, Math.min(from, to))
    const b = Math.min(text.length, Math.max(from, to))
    if (a >= b) return text
    const lineStart = text.lastIndexOf('\n', a - 1) + 1
    const nl = text.indexOf('\n', a)
    const lineEnd = nl === -1 ? text.length : nl
    if (b <= lineEnd) {
        for (const s of marksIn(text, lineStart, lineEnd)) {
            if (a >= s.from && b <= s.to) return text.slice(0, s.from) + text.slice(s.from + 2, s.to - 2) + text.slice(s.to)
        }
    }
    let out = ''
    let pos = a
    while (pos < b) {
        const e = text.indexOf('\n', pos)
        const stop = e === -1 || e > b ? b : e
        const part = text.slice(pos, stop)
        const lead = part.length - part.trimStart().length
        const trail = part.length - part.trimEnd().length
        out += lead === part.length ? part : `${part.slice(0, lead)}==${part.slice(lead, part.length - trail)}==${part.slice(part.length - trail)}`
        if (stop < b) out += '\n'
        pos = stop + 1
    }
    return text.slice(0, a) + out + text.slice(b)
}

export type FindHit = { leaf: number; from: number; to: number }

const lower = (s: string): string =>
    s.replace(/[\s\S]/g, c => {
        const l = c.toLowerCase()
        return l.length === 1 ? l : c
    })

/** Every case-insensitive match of `query` over the words each text renders, as source ranges. */
export function findInBook(texts: readonly string[], query: string): FindHit[] {
    const q = lower(query.trim().replace(/\s+/g, ' '))
    if (!q) return []
    const hits: FindHit[] = []
    texts.forEach((src, leaf) => {
        const { text, at, end } = plainMap(proseBlocks(src))
        const hay = lower(text)
        for (let i = hay.indexOf(q); i !== -1; i = hay.indexOf(q, i + q.length)) {
            hits.push({ leaf, from: at[i], to: end[i + q.length - 1] })
        }
    })
    return hits
}
