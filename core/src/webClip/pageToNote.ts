// Turns one web page's HTML into clean note markdown.

import { Defuddle } from 'defuddle/node'
import { parseHTML } from 'linkedom'
import { AppError } from '../error'
import { fenceAt, inertMarkdown, mapProse, segments } from './inertMarkdown'
import { quietNote } from './quietNote'

export type PageNote = {
    title: string
    author?: string
    /** YYYY-MM-DD, only when the page states a date that parses. */
    published?: string
    site?: string
    markdown: string
    words: number
}

/** Elements that run, load, or take input. Removed with their content. */
const ACTIVE =
    'script, style, iframe, object, embed, form, input, select, textarea, button, base, template, applet, frame, frameset, meta[http-equiv]'
const ADDRESS_ATTRS = ['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data', 'xlink:href', 'background']
const MATH_ATTRS = new Set(['alttext', 'data-latex'])
const OK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/** LaTeX with no mark that markdown reads as code: `` ` `` as `\lq`, `~~` as `~{}~`. */
const latexMarks = (tex: string) => tex.replace(/`/g, '\\lq ').replace(/~(?=~)/g, '~{}')

/** The editor ends a link address at the first `)`, so a parenthesis in one is written percent-encoded. */
const encodeParens = (address: string) => address.replace(/\(/g, '%28').replace(/\)/g, '%29')

const isTag = (node: Node | null, names: string) =>
    node?.nodeType === 1 && new RegExp(`^(?:${names})$`, 'i').test((node as Element).tagName)

/** A link holding only pictures becomes the pictures; one holding pictures and text keeps the link
 *  on the text, the pictures before it. The editor draws no picture inside a link's text. */
function freePictures(document: Document): void {
    for (const a of Array.from(document.querySelectorAll('a')).reverse()) {
        const pictures = Array.from(a.querySelectorAll('img'))
        if (pictures.length === 0) continue
        const parent = a.parentNode
        if (!parent) continue
        for (const img of pictures) parent.insertBefore(img, a)
        if ((a.textContent ?? '').trim() === '' && !a.querySelector('svg, video, audio, canvas')) a.remove()
    }
}

/** The editor draws `**` and `*` only when they do not nest, so bold wins: an emphasis inside bold,
 *  or around it, or inside itself, loses its tags and keeps its text. */
function flattenEmphasis(document: Document): void {
    const STRONG = 'b|strong'
    const EM = 'i|em'
    const unwrap = (el: Element) => {
        while (el.firstChild) el.parentNode!.insertBefore(el.firstChild, el)
        el.remove()
    }
    const inside = (el: Element, names: string) => {
        for (let p = el.parentNode; p; p = p.parentNode) if (isTag(p, names)) return true
        return false
    }
    for (const el of Array.from(document.querySelectorAll('i, em, b, strong'))) {
        const strong = isTag(el, STRONG)
        const own = strong ? STRONG : EM
        if (inside(el, own) || (!strong && (inside(el, STRONG) || el.querySelector('b, strong')))) unwrap(el)
    }
}

/** Strip everything from the DOM that could act, and make addresses absolute. */
function sanitizeDocument(document: Document, url: string): void {
    for (const box of Array.from(document.querySelectorAll('input[type="checkbox" i]')))
        box.replaceWith(document.createTextNode(box.hasAttribute('checked') ? '☑ ' : '☐ '))
    for (const el of Array.from(document.querySelectorAll(ACTIVE)))
        if (!/^math\/tex\b/i.test(el.getAttribute('type') ?? '') || el.localName !== 'script') el.remove()
    freePictures(document)
    flattenEmphasis(document)
    // Markdown is written from these without escapes, so a backtick or `~~` in one would pair with real code.
    for (const el of Array.from(document.querySelectorAll('script, annotation, math mi, math mo, math mtext, math mn, math ms')))
        if (/`|~~/.test(el.textContent ?? '')) el.textContent = latexMarks(el.textContent!)
    for (const el of Array.from(document.querySelectorAll('*'))) {
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase()
            if (name.startsWith('on') || name === 'style') {
                el.removeAttribute(attr.name)
                continue
            }
            if (MATH_ATTRS.has(name)) el.setAttribute(attr.name, latexMarks(attr.value))
            // The editor reads no title on a link or an image: it would spill into the text.
            if (name === 'title' && /^(?:a|img)$/i.test(el.tagName)) {
                el.removeAttribute(attr.name)
                continue
            }
            if (name === 'title' || name === 'alt') el.setAttribute(attr.name, attr.value.replace(/`/g, "'"))
            if (!ADDRESS_ATTRS.includes(name)) continue
            const value = attr.value.trim()
            if (name === 'srcset') {
                el.removeAttribute(attr.name)
                continue
            }
            if (value.startsWith('#')) {
                el.setAttribute(attr.name, encodeParens(value))
                continue
            }
            try {
                const abs = new URL(value, url)
                if (!OK_PROTOCOLS.has(abs.protocol)) throw new Error('blocked')
                el.setAttribute(attr.name, encodeParens(abs.href.replace(/`/g, '%60')))
            } catch {
                el.removeAttribute(attr.name)
            }
        }
    }
}

/** Raw MathML a converter left behind becomes LaTeX when the page carries it, else its text.
 *  `<math>` typed on the page is escaped and stays. */
function mathmlToText(markdown: string): string {
    return mapProse(markdown, run =>
        run
            .split(/(?=(?<!\\)<math\b)/i)
            .map(part =>
                part.replace(/^<math\b[^>]*>[\s\S]*?<\/math>/i, frag => {
                    const { document } = parseHTML(`<div>${frag}</div>`)
                    const math = document.querySelector('math')
                    const display = math?.getAttribute('display') === 'block'
                    const tex = (
                        document.querySelector('annotation')?.textContent?.trim() ||
                        math?.getAttribute('alttext')?.trim() ||
                        ''
                    ).replace(/<(?=[A-Za-z/!?])/g, '<{}')
                    if (tex) return display ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`
                    const text = (math?.textContent ?? '').replace(/\s+/g, ' ').trim()
                    return text.replace(/[<>`&[\]$]/g, c => `&#${c.charCodeAt(0)};`)
                }),
            )
            .join(''),
    )
}

const DANGEROUS_SCHEME = /^(?:javascript|vbscript|data):/i
/** Elements removed with everything between their tags. */
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'template', 'noscript'])
/** Elements whose tags are removed and whose content stays. */
const DROP_TAG = new Set([
    ...DROP_WITH_CONTENT,
    ...['input', 'select', 'textarea', 'button', 'base', 'link', 'meta', 'frame', 'frameset', 'applet'],
])
const ADDRESS_ATTRS_RAW = new Set(['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'xlink:href', 'style', 'data', 'background'])
/** Longest tag read; a longer one is left as text, which no renderer takes for a tag either. */
const MAX_TAG = 2048

const NAME_AT = /[A-Za-z][^\s/>]*/y
const ATTR_NAME_AT = /[^\s"'<>/=]+/y
const UNQUOTED_AT = /[^\s>]*/y

/** True when the character at `i` is escaped by an odd run of backslashes before it. */
function escapedAt(s: string, i: number): boolean {
    let n = 0
    while (i - 1 - n >= 0 && s[i - 1 - n] === '\\') n++
    return n % 2 === 1
}

/** A scheme the way a browser reads it: entities decoded, control characters and spaces gone. */
function unsafeAddress(value: string): boolean {
    const decoded = value
        .replace(/&#x([0-9a-f]+);?/gi, (_m, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
        .replace(/&#(\d+);?/g, (_m, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
        .replace(/&(?:colon|tab|newline);?/gi, m => (/colon/i.test(m) ? ':' : ''))
    return DANGEROUS_SCHEME.test(decoded.replace(/[\u0000-  ]+/g, ''))
}

type ReadTag = { end: number; name: string; closing: boolean; selfClose: boolean; attrs: { name: string; value: string; raw: string }[] }

/** Reads the tag at the start of `text` the way a markdown renderer does, or null when there is none. */
function readTag(text: string): ReadTag | null {
    const closing = text[1] === '/'
    let j = closing ? 2 : 1
    NAME_AT.lastIndex = j
    const nm = NAME_AT.exec(text)
    if (!nm) return null
    const name = nm[0].toLowerCase()
    j += nm[0].length
    if (closing || name.includes(':')) {
        const end = text.indexOf('>', j)
        return end === -1 ? null : { end: end + 1, name, closing, selfClose: false, attrs: [] }
    }
    const attrs: ReadTag['attrs'] = []
    for (;;) {
        while (j < text.length && /\s/.test(text[j])) j++
        if (j >= text.length) return null
        const c = text[j]
        if (c === '>') return { end: j + 1, name, closing, selfClose: false, attrs }
        if (c === '/') {
            if (text[j + 1] === '>') return { end: j + 2, name, closing, selfClose: true, attrs }
            j++
            continue
        }
        const start = j
        ATTR_NAME_AT.lastIndex = j
        const an = ATTR_NAME_AT.exec(text)
        if (!an) return null
        j += an[0].length
        let k = j
        while (k < text.length && /\s/.test(text[k])) k++
        let value = ''
        if (text[k] === '=') {
            j = k + 1
            while (j < text.length && /\s/.test(text[j])) j++
            const q = text[j]
            if (q === '"' || q === "'") {
                const e = text.indexOf(q, j + 1)
                if (e === -1) return null
                value = text.slice(j + 1, e)
                j = e + 1
            } else {
                UNQUOTED_AT.lastIndex = j
                value = UNQUOTED_AT.exec(text)![0]
                j += value.length
            }
        }
        attrs.push({ name: an[0].toLowerCase(), value, raw: text.slice(start, j) })
    }
}

/** Removes the HTML that acts: script-like elements (with their content), inputs, handlers and
 *  unsafe addresses. One left-to-right pass, linear in the text. */
function scrubTags(run: string): string {
    let nextGt = -1
    const closers = new Map<string, RegExp | null>()
    let out = ''
    let pos = 0
    let i = 0
    for (;;) {
        i = run.indexOf('<', i)
        if (i === -1) break
        if (nextGt < i) nextGt = run.indexOf('>', i)
        if (nextGt === -1) break
        if (nextGt - i >= MAX_TAG) {
            i = nextGt - MAX_TAG + 1
            continue
        }
        if (!/[A-Za-z/]/.test(run[i + 1] ?? '') || escapedAt(run, i)) {
            i++
            continue
        }
        const tag = readTag(run.slice(i, i + MAX_TAG))
        if (!tag) {
            i++
            continue
        }
        let replacement: string | null = null
        let end = i + tag.end
        if (tag.name.includes(':')) {
            if (DANGEROUS_SCHEME.test(tag.name)) replacement = ''
        } else if (DROP_TAG.has(tag.name)) {
            replacement = ''
            if (!tag.closing && DROP_WITH_CONTENT.has(tag.name)) {
                if (!closers.has(tag.name)) closers.set(tag.name, new RegExp(`</${tag.name}\\s*>`, 'gi'))
                const re = closers.get(tag.name)
                if (re) {
                    re.lastIndex = end
                    const c = re.exec(run)
                    if (c) end = c.index + c[0].length
                    else closers.set(tag.name, null)
                }
            }
        } else if (!tag.closing) {
            const kept = tag.attrs.filter(
                a => !(a.name.startsWith('on') || (ADDRESS_ATTRS_RAW.has(a.name) && unsafeAddress(a.value))),
            )
            if (kept.length !== tag.attrs.length) {
                replacement = `<${run.slice(i + 1).match(NAME_AT_ANY)![0]}${kept.map(a => ' ' + a.raw).join('')}${tag.selfClose ? '/' : ''}>`
            }
        }
        if (replacement === null) {
            i = end
            continue
        }
        out += run.slice(pos, i) + replacement
        pos = i = end
    }
    return out + run.slice(pos)
}
const NAME_AT_ANY = /^[A-Za-z][^\s/>]*/

const UNSAFE_LINK = /(!?)\[([^[\]]*)\]\(\s*(?:<\s*)?(?:javascript|vbscript|data):/gi

/** Links and images whose address is unsafe become their text; unsafe reference definitions go. */
function scrubLinks(text: string): string {
    const lastParen = text.lastIndexOf(')')
    let out = ''
    let last = 0
    UNSAFE_LINK.lastIndex = 0
    for (let m = UNSAFE_LINK.exec(text); m; m = UNSAFE_LINK.exec(text)) {
        const bracket = m.index + m[1].length
        if (escapedAt(text, bracket) || UNSAFE_LINK.lastIndex > lastParen) continue
        const close = text.indexOf(')', UNSAFE_LINK.lastIndex)
        const bang = m[1] === '!' && escapedAt(text, m.index) ? '!' + m[2] : m[1] === '!' ? '' : m[2]
        out += text.slice(last, m.index) + bang
        last = UNSAFE_LINK.lastIndex = close + 1
    }
    return (out + text.slice(last)).replace(
        /^[ \t]*(?:>[ \t]*)*\[[^\]\n]*\]:[ \t]*(?:<[ \t]*)?(?:javascript|vbscript|data):.*$/gim,
        '',
    )
}

/** Raw HTML that survives conversion (a table with merged cells, say) keeps its structure and
 *  loses everything that acts. Unsafe addresses a converter wrote as markdown links go too. */
export function scrubRawHtml(markdown: string): string {
    return mapProse(markdown, run => scrubLinks(scrubTags(run)))
}

/** A link to a place on the page itself (`#part`) points at the page's address, which is where
 *  the saved note's reader can follow it. Footnote marks (`[^1]`) stay as they are. */
function absolutizeFragmentLinks(markdown: string, url: string): string {
    let base: string
    try {
        const u = new URL(url)
        u.hash = ''
        base = u.href.replace(/\(/g, '%28').replace(/\)/g, '%29')
    } catch {
        return markdown
    }
    return mapProse(markdown, run =>
        run.replace(/(?<!\\)\]\(#((?:\\.|[^()\s<>\\])*)/g, (_m, frag: string) => `](${base}${frag ? '#' + frag : ''}`),
    )
}

/** Math typed on the page, where every backslash is one the converter wrote. LaTeX a page carries in
 *  its markup is written without escapes, so `\\{` and `\\begin` there are the page's own. */
const CONVERTER_ESCAPED = /^(?:[^\\]|\\[\\`*_[\]<>#+\-=~.])*$/
/** Two footnote marks side by side read as one reference link, so a space parts them. */
function spaceFootnoteMarks(markdown: string): string {
    return mapProse(markdown, run => run.replace(/(?<!\\)(\[\^[^\]\s]+\])(?=\[\^)/g, '$1 '))
}

/** A converter escapes `_`, `\` and `*` in a page's plain `$…$` text; undo it so the math reads. */
function unescapeMath(markdown: string): string {
    return segments(markdown)
        .map(s => {
            if (s.kind !== 'math') return s.text
            const plain = latexMarks(CONVERTER_ESCAPED.test(s.text) ? s.text.replace(/\\([^])/g, '$1') : s.text)
            // What is no longer one math span without its escapes keeps them.
            const still = segments(plain)
            return still.length === 1 && still[0].kind === 'math' ? plain : latexMarks(s.text)
        })
        .join('')
}

/** The converter indents what stands in a list item by one tab, four columns. The content of an
 *  item numbered 100 or more starts at a fifth, so in a note with one each tab becomes as many
 *  spaces as its item needs, and the item's code and paragraphs stay in it. */
function widenLists(markdown: string): string {
    if (!/^\t*\d{3,}[.)]\s/m.test(markdown)) return markdown
    const lines = markdown.split('\n')
    const widths: number[] = []
    const tabsOf = (line: string) => /^\t*/.exec(line)![0].length
    const widen = (i: number, depth: number) => {
        const own = Math.min(depth, tabsOf(lines[i]))
        let spaces = 0
        for (let k = 0; k < own; k++) spaces += widths[k] ?? 4
        lines[i] = ' '.repeat(spaces) + lines[i].slice(own)
    }
    for (let i = 0; i < lines.length; i++) {
        const tabs = tabsOf(lines[i])
        const mark = /^\t*([-*+]|\d+[.)])\s/.exec(lines[i])
        if (lines[i].trim() !== '') widths.length = Math.min(widths.length, tabs)
        if (mark) widths[tabs] = Math.max(4, mark[1].length + 1)
        const last = fenceAt(lines, i)?.last ?? i
        widen(i, tabs)
        while (i < last) widen(++i, mark ? tabs + 1 : tabs)
    }
    return lines.join('\n')
}

/** A list item must not run into the unindented block below it as a lazy continuation. */
function separateBlocks(markdown: string): string {
    const lines = markdown.split('\n')
    const out: string[] = []
    for (let i = 0; i < lines.length; i++) {
        const fence = fenceAt(lines, i)
        const afterItem = /^\s*(?:[-*+]|\d+[.)])\s/.test(out[out.length - 1] ?? '')
        if (!fence && afterItem && !/^(?:$|\s|(?:[-*+]|\d+[.)])\s)/.test(lines[i])) out.push('')
        const last = fence?.last ?? i
        while (i < last) out.push(lines[i++])
        out.push(lines[i])
    }
    return out.join('\n')
}

function oneLine(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    const text = value.replace(/\s+/g, ' ').trim()
    return text === '' ? undefined : text
}

/** `YYYY-MM-DD` from a date a page states, or undefined when it does not parse. */
function isoDay(value: unknown): string | undefined {
    const text = oneLine(value)
    if (!text) return undefined
    const lead = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(text)
    if (lead) {
        const [y, m, d] = [Number(lead[1]), Number(lead[2]), Number(lead[3])]
        const check = new Date(Date.UTC(y, m - 1, d))
        return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d
            ? `${lead[1]}-${lead[2]}-${lead[3]}`
            : undefined
    }
    const month = /^(\d{4})(?:-(0[1-9]|1[0-2]))?$/.exec(text)
    if (month) return `${month[1]}-${month[2] ?? '01'}-01`
    // The day the page wrote: the zone is dropped and the rest read as local time.
    const wall = text.replace(
        /(\d:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*[AP]M)?)\s*(?:Z|UTC?|GMT|[ECMP][SD]T)?\s*(?:[+-]\d{2}:?\d{2})?\s*(?:\([^)]*\))?$/i,
        '$1',
    )
    const d = new Date(wall)
    if (Number.isNaN(d.getTime())) return undefined
    return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function countWords(markdown: string): number {
    const text = markdown
        .replace(/!\[[^[\]]*\]\([^()[\]]*\)/g, ' ')
        .replace(/\[([^[\]]*)\]\([^()[\]]*\)/g, '$1')
    return text.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)

/** A page that is a picture or draws itself with scripts often has no text, but still names itself
 *  for link previews (`og:title`, `og:image`, `og:description`). This is that preview as a page of
 *  its own, so it goes through the same cleaning as any other; null when there is too little. */
function previewPage(html: string, url: string): string | null {
    const { document } = parseHTML(html)
    const metas = Array.from(document.querySelectorAll('meta')) as unknown as Element[]
    const read = (...names: string[]) => {
        for (const name of names)
            for (const m of metas) {
                const key = (m.getAttribute('property') ?? m.getAttribute('name') ?? '').toLowerCase()
                const value = key === name ? oneLine(m.getAttribute('content')) : undefined
                if (value) return value
            }
    }
    const title = read('og:title', 'twitter:title')
    const text = read('og:description', 'twitter:description', 'description')
    let image = read('og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src')
    try {
        const abs = image && new URL(image, url)
        image = abs && /^https?:$/.test(abs.protocol) ? abs.href : undefined
    } catch {
        image = undefined
    }
    if (!title || (!image && !text)) return null
    const site = read('og:site_name')
    return `<html><head><title>${escapeHtml(title)}</title><meta property="og:title" content="${escapeHtml(title)}">${
        site ? `<meta property="og:site_name" content="${escapeHtml(site)}">` : ''
    }</head><body><article>${image ? `<p><img src="${escapeHtml(image)}" alt=""></p>` : ''}<p>${escapeHtml(text ?? title)}</p></article></body></html>`
}

/** `url` is the page's final address: relative links and images resolve against it. A page with no
 *  readable text becomes its link preview: title, picture and description. Throws AppError
 *  `CLIP_EMPTY` (422) when it has neither. Makes no network request. */
export async function pageToNote(html: string, url: string): Promise<PageNote> {
    try {
        return await convertPage(html, url)
    } catch (e) {
        const preview = e instanceof AppError && e.code === 'CLIP_EMPTY' ? previewPage(html, url) : null
        if (!preview) throw e
        return convertPage(preview, url)
    }
}

async function convertPage(html: string, url: string): Promise<PageNote> {
    const empty = () =>
        new AppError(
            'CLIP_EMPTY',
            'this page has no readable text. it may need a login, or be drawn by scripts.',
            422,
        )
    const { document } = parseHTML(html)
    sanitizeDocument(document as unknown as Document, url)
    let result
    try {
        result = await Defuddle(document as unknown as Document, url, { markdown: true, useAsync: false })
    } catch {
        throw empty()
    }

    let markdown = widenLists(String(result.content ?? ''))
    markdown = separateBlocks(
        spaceFootnoteMarks(unescapeMath(absolutizeFragmentLinks(scrubRawHtml(mathmlToText(markdown)), url))),
    )
    // Read below a blank line, as it stands in the note: a leading `---` is a rule, not frontmatter.
    markdown = quietNote('\n' + inertMarkdown(markdown).trim()).slice(1)
    const words = countWords(markdown)
    if (words < 1) throw empty()

    const title =
        oneLine(result.title) ??
        oneLine(document.title) ??
        (() => {
            try {
                const u = new URL(url)
                return u.hostname + (u.pathname === '/' ? '' : u.pathname)
            } catch {
                return 'web page'
            }
        })()
    return {
        title,
        author: oneLine(result.author),
        published: isoDay(result.published),
        site: oneLine(result.site),
        markdown,
        words,
    }
}
