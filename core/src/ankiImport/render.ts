// Resolve an Anki card template to HTML: fields, sections, special fields, filters and clozes.
// The answer side leaves out the question, since Bismuth shows the question above the answer.
// Pure: no I/O. The HTML then goes through ankiHtmlToMarkdown.
import type { AnkiNote, AnkiNotetype } from './types'

export type RenderedAnkiCard = { front: string; back: string }
export type SkippedAnkiCard = {
    skip: 'image occlusion' | 'empty front' | 'missing template'
}

const FRONT_SIDE = ''
const ANSWER_RULE_RE = /<hr\s+id=["']?answer["']?\s*\/?>/i
const MEDIA_RE = /<(img|audio|video|object|embed)\b|\[sound:/i

const ENTITIES: Record<string, string> = {
    nbsp: ' ',
    lt: '<',
    gt: '>',
    amp: '&',
    quot: '"',
    apos: "'",
}

const decodeBasic = (s: string): string =>
    s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
        if (e[0] === '#') {
            const code =
                e[1] === 'x' || e[1] === 'X'
                    ? parseInt(e.slice(2), 16)
                    : Number(e.slice(1))
            return Number.isFinite(code) && code > 0 && code < 0x110000
                ? String.fromCodePoint(code)
                : m
        }
        return ENTITIES[e.toLowerCase()] ?? m
    })

const escapeHtml = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** True when only whitespace and markup remain and no media is held. */
const isBlank = (html: string): boolean =>
    !MEDIA_RE.test(html) &&
    decodeBasic(html.replace(/<[^>]*>/g, '')).replace(/[\s ]+/g, '') === ''

const normalize = (html: string): string =>
    html
        .replace(/<(?!img\b)[^>]*>/gi, '')
        .replace(/&nbsp;|[\s ]+/gi, ' ')
        .trim()

// ── Cloze ────────────────────────────────────────────────────────────────────

type ClozeNode = string | ClozeSpan
type ClozeSpan = {
    ords: number[]
    math: boolean
    body: ClozeNode[]
    hint: string | null
}
type Frame = { ords: number[]; mathId: number | null; body: ClozeNode[] }

const CLOZE_OPEN_RE = /^\{\{c(\d[\d,]*)::/

const plain = (n: ClozeNode): string =>
    typeof n === 'string' ? n : n.body.map(plain).join('')

function closeFrame(f: Frame): ClozeSpan {
    const math = f.mathId !== null
    const at = f.body.findIndex(b => typeof b === 'string' && b.includes('::'))
    if (at < 0) return { ords: f.ords, math, body: f.body, hint: null }
    const s = f.body[at] as string
    const cut = s.indexOf('::')
    const body = [...f.body.slice(0, at), s.slice(0, cut)]
    const hint = [s.slice(cut + 2), ...f.body.slice(at + 1)].map(plain).join('')
    return { ords: f.ords, math, body, hint }
}

/**
 * Parse cloze markup into a tree. A `}}` inside `\( … \)` or `\[ … \]` does not close a cloze
 * that opened outside that math; a cloze opened inside math closes inside it.
 */
function parseCloze(text: string): ClozeNode[] {
    const root: Frame = { ords: [], mathId: null, body: [] }
    const stack: Frame[] = [root]
    let mathEnd: string | null = null
    let mathId = 0
    let buf = ''
    const flush = () => {
        if (buf !== '') stack[stack.length - 1].body.push(buf)
        buf = ''
    }
    for (let i = 0; i < text.length;) {
        const rest = text.slice(i, i + 40)
        if (
            mathEnd === null &&
            (rest.startsWith('\\(') || rest.startsWith('\\['))
        ) {
            mathEnd = rest[1] === '(' ? '\\)' : '\\]'
            mathId++
            buf += rest.slice(0, 2)
            i += 2
            continue
        }
        if (mathEnd !== null && rest.startsWith(mathEnd)) {
            mathEnd = null
            buf += rest.slice(0, 2)
            i += 2
            continue
        }
        const open = CLOZE_OPEN_RE.exec(rest)
        if (open) {
            flush()
            const ords = open[1].split(',').filter(Boolean).map(Number)
            stack.push({
                ords,
                mathId: mathEnd === null ? null : mathId,
                body: [],
            })
            i += open[0].length
            continue
        }
        if (rest.startsWith('}}') && stack.length > 1) {
            const top = stack[stack.length - 1]
            if (mathEnd === null || top.mathId === mathId) {
                flush()
                stack.pop()
                stack[stack.length - 1].body.push(closeFrame(top))
                i += 2
                continue
            }
        }
        buf += text[i]
        i++
    }
    flush()
    // an unclosed cloze is literal text
    while (stack.length > 1) {
        const f = stack.pop()!
        stack[stack.length - 1].body.push(`{{c${f.ords.join(',')}::`, ...f.body)
    }
    return root.body
}

function reveal(
    nodes: ClozeNode[],
    active: number,
    side: 'front' | 'back',
): string {
    let out = ''
    for (const n of nodes) {
        if (typeof n === 'string') {
            out += n
        } else if (!n.ords.includes(active)) {
            out += reveal(n.body, active, side)
        } else if (side === 'front') {
            const label = `[${n.hint ? n.hint : '...'}]`
            out += n.math ? `\\text{${label}}` : label
        } else {
            const inner = reveal(n.body, active, side)
            out += n.math ? inner : `<b>${inner}</b>`
        }
    }
    return out
}

function clozeOrdinals(text: string): Set<number> {
    const set = new Set<number>()
    for (const m of text.matchAll(/\{\{c(\d[\d,]*)::/g))
        for (const o of m[1].split(',')) if (o) set.add(Number(o))
    return set
}

/** The field with the asked cloze hidden (front) or marked (back); empty when it has none. */
function renderCloze(
    text: string,
    active: number,
    side: 'front' | 'back',
): string {
    if (!clozeOrdinals(text).has(active)) return ''
    return reveal(parseCloze(text), active, side)
}

// ── Ruby ─────────────────────────────────────────────────────────────────────

/** `漢字[かんじ]`: a base runs from the last space to the bracket; `[sound:…]` is left alone. */
function rubyFilter(
    value: string,
    pick: (base: string, reading: string) => string,
): string {
    return value.replace(
        / ?([^ >\[\]<]{1,200}?)\[([^\]\n]{1,200})\]/g,
        (whole, base: string, reading: string) =>
            reading.startsWith('sound:') ? whole : pick(base, reading),
    )
}

// ── Templates ────────────────────────────────────────────────────────────────

type TNode =
    | { t: 'text'; v: string }
    | { t: 'var'; v: string }
    | { t: 'sec'; neg: boolean; name: string; body: TNode[] }

function parseTemplate(src: string): TNode[] {
    const root: TNode[] = []
    const stack: { neg: boolean; name: string; body: TNode[] }[] = []
    const cur = () => (stack.length ? stack[stack.length - 1].body : root)
    let last = 0
    for (const m of src.matchAll(/\{\{([^{}]*)\}\}/g)) {
        if (m.index > last)
            cur().push({ t: 'text', v: src.slice(last, m.index) })
        last = m.index + m[0].length
        const inner = m[1].trim()
        const sigil = /^[#^/]/.test(inner) ? inner[0] : ''
        const name = inner.slice(sigil.length).trim()
        if (sigil === '#' || sigil === '^') {
            stack.push({ neg: sigil === '^', name, body: [] })
        } else if (sigil === '/') {
            const at = stack.map(s => s.name).lastIndexOf(name)
            if (at >= 0) {
                while (stack.length > at + 1) {
                    const inner = stack.pop()!
                    cur().push({ t: 'sec', ...inner })
                }
                const done = stack.pop()!
                cur().push({ t: 'sec', ...done })
            }
        } else {
            cur().push({ t: 'var', v: name })
        }
    }
    if (last < src.length) cur().push({ t: 'text', v: src.slice(last) })
    while (stack.length) {
        const inner = stack.pop()!
        cur().push({ t: 'sec', ...inner })
    }
    return root
}

type TCtx = {
    fields: Map<string, string>
    note: AnkiNote
    notetype: AnkiNotetype
    templateName: string
    ord: number
    deck: string
    side: 'front' | 'back'
}

function valueOf(name: string, c: TCtx): string | null {
    const f = c.fields.get(name)
    if (f !== undefined) return f
    switch (name) {
        case 'Tags':
            return c.note.tags.join(' ')
        case 'Type':
            return c.notetype.name
        case 'Deck':
            return c.deck
        case 'Subdeck':
            return c.deck.split('::').pop() ?? c.deck
        case 'Card':
            return c.templateName
        case 'CardFlag':
            return ''
        case 'FrontSide':
            return c.side === 'back' ? FRONT_SIDE : ''
    }
    return null
}

function applyFilter(filter: string, value: string, c: TCtx): string {
    const name = filter.trim().split(/\s+/)[0]
    if (name.startsWith('tts')) return ''
    switch (name) {
        case 'text':
            return escapeHtml(
                decodeBasic(
                    value
                        .replace(/<\/(div|p)>|<br\s*\/?>/gi, ' ')
                        .replace(/<[^>]*>/g, ''),
                ),
            )
        case 'hint':
            return isBlank(value) ? '' : `<i>${value}</i>`
        case 'cloze':
            return renderCloze(value, c.ord + 1, c.side)
        case 'furigana':
            return rubyFilter(value, (b, r) => `<ruby>${b}<rt>${r}</rt></ruby>`)
        case 'kanji':
            return rubyFilter(value, b => b)
        case 'kana':
            return rubyFilter(value, (_, r) => r)
    }
    return value
}

function evalVar(spec: string, c: TCtx): string {
    const parts = spec.split(':')
    const field = parts.pop()!.trim()
    // `type:` is the input box on the question side; on the answer side it shows the field
    if (parts[0]?.trim() === 'type') {
        if (c.side === 'front') return ''
        parts.shift()
    }
    let value = valueOf(field, c) ?? ''
    for (const filter of parts.reverse()) value = applyFilter(filter, value, c)
    return value
}

function sectionShown(name: string, neg: boolean, c: TCtx): boolean {
    const v = valueOf(name, c)
    let filled: boolean
    const cloze = /^c(\d+)$/.exec(name)
    if (v === null && cloze)
        filled = c.note.fields.some(f => clozeOrdinals(f).has(Number(cloze[1])))
    else filled = !isBlank(v ?? '')
    return neg ? !filled : filled
}

function evalNodes(nodes: TNode[], c: TCtx): string {
    let out = ''
    for (const n of nodes) {
        if (n.t === 'text') out += n.v
        else if (n.t === 'var') out += evalVar(n.v, c)
        else if (sectionShown(n.name, n.neg, c)) out += evalNodes(n.body, c)
    }
    return out
}

const hasImageOcclusion = (note: AnkiNote): boolean =>
    note.fields.some(f => /\{\{c\d[\d,]*::image-occlusion:/.test(f))

/** Render one card of a note to HTML, or say why it cannot be imported as text. */
export function renderAnkiCard(input: {
    notetype: AnkiNotetype
    note: AnkiNote
    ord: number
    deck: string
}): RenderedAnkiCard | SkippedAnkiCard {
    const { notetype, note, ord, deck } = input
    if (/^image occlusion/i.test(notetype.name) || hasImageOcclusion(note))
        return { skip: 'image occlusion' }
    const template = notetype.templates[notetype.kind === 'cloze' ? 0 : ord]
    if (!template) return { skip: 'missing template' }
    const fields = new Map(
        notetype.fields.map((n, i) => [n, note.fields[i] ?? '']),
    )
    const ctx = (side: 'front' | 'back'): TCtx => ({
        fields,
        note,
        notetype,
        templateName: template.name,
        ord,
        deck,
        side,
    })
    const front = evalNodes(parseTemplate(template.front), ctx('front')).trim()
    if (isBlank(front)) return { skip: 'empty front' }

    let back = evalNodes(parseTemplate(template.back), ctx('back'))
    const rule = ANSWER_RULE_RE.exec(back)
    if (rule) {
        const before = back.slice(0, rule.index)
        const quiet = normalize(before.split(FRONT_SIDE).join(''))
        if (quiet === '' || quiet === normalize(front))
            back = back.slice(rule.index + rule[0].length)
    }
    return { front, back: back.split(FRONT_SIDE).join('').trim() }
}
