import { unzipSync } from 'fflate'
import { Parser } from 'htmlparser2'
import { AppError } from './error'
import type { PageText } from './transcript'

export type EpubChapter = { index: number; href: string; title: string }
export type EpubBook = { title: string; chapters: EpubChapter[] }

type ManifestItem = { id: string; href: string; mediaType: string; properties: string }
type Opf = { title: string; manifest: Map<string, ManifestItem>; spine: string[]; tocId: string; opfDir: string }

const invalid = (why: string) => new AppError('EPUB_INVALID', `Not a readable epub: ${why}`, 400)

const dec = new TextDecoder()
const text = (b: Uint8Array) => dec.decode(b).replace(/^﻿/, '')

const TEXTY = /\.(x?html?|xml|opf|ncx)$/i

/** Unzip, inflating only the entries `keep` accepts. */
function unzip(bytes: Uint8Array, keep: (name: string) => boolean): Record<string, Uint8Array> {
    try {
        return unzipSync(bytes, { filter: f => keep(f.name) })
    } catch {
        throw invalid('the zip could not be read')
    }
}

const safeDecode = (s: string) => {
    try {
        return decodeURIComponent(s)
    } catch {
        return s
    }
}

/** Resolve `ref` against the zip entry `from`, dropping any fragment or query. */
function resolve(from: string, ref: string): string {
    const clean = safeDecode(ref.split('#')[0].split('?')[0])
    const parts = clean.startsWith('/') ? [] : from.split('/').slice(0, -1)
    for (const seg of clean.split('/')) {
        if (seg === '..') parts.pop()
        else if (seg !== '.' && seg !== '') parts.push(seg)
    }
    return parts.join('/')
}

function parseXml(src: string, handlers: ConstructorParameters<typeof Parser>[0]) {
    const p = new Parser(handlers, { xmlMode: true, decodeEntities: true })
    p.write(src)
    p.end()
}

const local = (name: string) => name.slice(name.indexOf(':') + 1).toLowerCase()

function parseOpf(files: Record<string, Uint8Array>): { opf: Opf; opfPath: string } {
    const container = files['META-INF/container.xml']
    if (!container) throw invalid('no META-INF/container.xml')
    let opfPath = ''
    parseXml(text(container), {
        onopentag(name, a) {
            if (local(name) === 'rootfile' && !opfPath) opfPath = a['full-path'] ?? ''
        },
    })
    const opfBytes = opfPath ? files[opfPath] : undefined
    if (!opfBytes) throw invalid('the package document is missing')
    const manifest = new Map<string, ManifestItem>()
    const spine: string[] = []
    let title = ''
    let tocId = ''
    let inTitle = false
    parseXml(text(opfBytes), {
        onopentag(name, a) {
            const n = local(name)
            if (n === 'title' && !title) inTitle = true
            else if (n === 'item' && a.id)
                manifest.set(a.id, {
                    id: a.id,
                    href: a.href ?? '',
                    mediaType: a['media-type'] ?? '',
                    properties: a.properties ?? '',
                })
            else if (n === 'spine') tocId = a.toc ?? ''
            else if (n === 'itemref' && a.idref) spine.push(a.idref)
        },
        ontext(t) {
            if (inTitle) title += t
        },
        onclosetag(name) {
            if (local(name) === 'title') inTitle = false
        },
    })
    const opfDir = opfPath.split('/').slice(0, -1).join('/')
    return { opf: { title: title.trim(), manifest, spine, tocId, opfDir }, opfPath }
}

/** Zip entry path of a manifest href. */
const entryOf = (opfPath: string, href: string) => resolve(opfPath, href)

/** entry path -> title, from an EPUB 3 nav document. */
function navTitles(src: string, navPath: string): Map<string, string> {
    const out = new Map<string, string>()
    let navDepth = 0
    let tocNav = false
    let seenToc = false
    let href: string | null = null
    let label = ''
    const p = new Parser(
        {
            onopentag(name, a) {
                if (name === 'nav') {
                    const t = a['epub:type'] ?? a.type ?? ''
                    if (!navDepth && (/\btoc\b/.test(t) || (!seenToc && !t))) {
                        tocNav = true
                        seenToc = true
                    }
                    navDepth++
                } else if (name === 'a' && tocNav && navDepth) {
                    href = a.href ?? ''
                    label = ''
                }
            },
            ontext(t) {
                if (href !== null) label += t
            },
            onclosetag(name) {
                if (name === 'a' && href !== null) {
                    const e = resolve(navPath, href)
                    const t = label.replace(/\s+/g, ' ').trim()
                    if (href && t && !out.has(e)) out.set(e, t)
                    href = null
                } else if (name === 'nav') {
                    navDepth--
                    if (!navDepth) tocNav = false
                }
            },
        },
        { xmlMode: false, decodeEntities: true },
    )
    p.write(src)
    p.end()
    return out
}

/** entry path -> title, from an EPUB 2 toc.ncx. */
function ncxTitles(src: string, ncxPath: string): Map<string, string> {
    const out = new Map<string, string>()
    const labels: string[] = []
    let inLabel = false
    parseXml(src, {
        onopentag(name, a) {
            const n = local(name)
            if (n === 'navpoint') labels.push('')
            else if (n === 'navlabel') inLabel = true
            else if (n === 'content' && labels.length) {
                const t = labels[labels.length - 1].replace(/\s+/g, ' ').trim()
                const e = resolve(ncxPath, a.src ?? '')
                if (t && !out.has(e)) out.set(e, t)
            }
        },
        ontext(t) {
            if (inLabel && labels.length) labels[labels.length - 1] += t
        },
        onclosetag(name) {
            const n = local(name)
            if (n === 'navlabel') inLabel = false
            else if (n === 'navpoint') labels.pop()
        },
    })
    return out
}

type Parsed = { book: EpubBook; files: Record<string, Uint8Array> }

function load(bytes: Uint8Array): Parsed {
    const files = unzip(bytes, n => TEXTY.test(n) || n === 'META-INF/container.xml')
    const { opf, opfPath } = parseOpf(files)
    const nav = [...opf.manifest.values()].find(i => i.properties.split(/\s+/).includes('nav'))
    const ncx =
        opf.manifest.get(opf.tocId) ?? [...opf.manifest.values()].find(i => i.mediaType === 'application/x-dtbncx+xml')
    const titles = new Map<string, string>()
    if (ncx) {
        const p = entryOf(opfPath, ncx.href)
        if (files[p]) for (const [k, v] of ncxTitles(text(files[p]), p)) titles.set(k, v)
    }
    if (nav) {
        const p = entryOf(opfPath, nav.href)
        if (files[p]) for (const [k, v] of navTitles(text(files[p]), p)) titles.set(k, v)
    }
    const chapters: EpubChapter[] = []
    for (const id of opf.spine) {
        const item = opf.manifest.get(id)
        if (!item || !/html/i.test(item.mediaType)) continue
        const href = entryOf(opfPath, item.href)
        if (!files[href]) continue
        chapters.push({ index: chapters.length + 1, href, title: titles.get(href) ?? '' })
    }
    if (chapters.length === 0) throw invalid('the spine lists no readable chapters')
    return { book: { title: opf.title, chapters }, files }
}

export function readEpub(bytes: Uint8Array): EpubBook {
    return load(bytes).book
}

// ---- xhtml -> markdown ----

const SKIP = new Set(['script', 'style', 'head', 'title', 'noscript'])
const BLOCK = new Set(['p', 'div', 'section', 'article', 'aside', 'header', 'footer', 'figure', 'figcaption', 'dd', 'dt', 'address'])

type Block = { text: string; tight: boolean }

export function xhtmlToMarkdown(src: string, href: string): string {
    const blocks: Block[] = []
    let cur = ''
    let prefix = ''
    let tight = false
    let skip = 0
    let pre = 0
    let quote = 0
    const lists: { ordered: boolean; n: number }[] = []
    const tables: { rows: string[][]; row: string[]; saved: string }[] = []

    const quotePrefix = () => '> '.repeat(quote)
    const flush = () => {
        suspendMarks()
        const body = pre ? cur.replace(/^\n+|\s+$/g, '') : cur.replace(/[ \t]*\n[ \t]*/g, '\n').trim()
        cur = ''
        if (!body) {
            prefix = ''
            tight = false
            return
        }
        const lines = body.split('\n')
        const first = prefix
        const rest = prefix ? ' '.repeat(prefix.length) : ''
        const out = lines.map((l, i) => quotePrefix() + (i === 0 ? first : rest) + l).join('\n')
        blocks.push({ text: out, tight })
        prefix = ''
        tight = false
    }
    const addInline = (s: string) => {
        cur += s.trim() && marks.some(m => !m.on) ? emitOpens(s) : s
    }
    // Emphasis markers are written lazily, hugging the words: an empty or space-only span writes
    // nothing, a nested span repeating an active mark is not doubled, and a span cut by a block
    // end is closed there and reopened in the next block.
    const marks: { mark: string; on: boolean; dup: boolean }[] = []
    const active = (mark: string) => marks.some(m => m.on && m.mark === mark)
    const openMark = (mark: string) => marks.push({ mark, on: false, dup: false })
    const emitOpens = (s: string) => {
        const lead = s.match(/^\s*/)![0]
        let out = lead
        for (const m of marks) {
            if (m.on) continue
            m.dup = active(m.mark)
            m.on = true
            if (!m.dup) out += m.mark
        }
        return out + s.slice(lead.length)
    }
    const closeOne = (m: { mark: string; on: boolean; dup: boolean }) => {
        if (!m.on || m.dup) return
        const tail = cur.match(/\s*$/)![0]
        cur = cur.slice(0, cur.length - tail.length) + m.mark + tail
    }
    const closeMark = (_mark: string) => {
        const m = marks.pop()
        if (m) closeOne(m)
    }
    const suspendMarks = () => {
        for (let i = marks.length - 1; i >= 0; i--) {
            closeOne(marks[i])
            marks[i].on = false
        }
    }
    const renderTable = (rows: string[][]) => {
        const width = Math.max(...rows.map(r => r.length))
        const cell = (s: string) => s.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
        const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i] ?? '')).join(' | ')} |`
        const out = [line(rows[0]), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`]
        for (const r of rows.slice(1)) out.push(line(r))
        return out.join('\n')
    }

    const resolveImg = (src: string) => {
        if (!src || src.startsWith('data:')) return ''
        if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return ''
        const entry = resolve(href, src).replace(/[ #?()%]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
        return `epub:${entry}`
    }
    const image = (src: string, alt: string) => {
        const target = resolveImg(src)
        const text = alt.replace(/[\[\]\n]/g, ' ').trim()
        if (target) addInline(`![${text}](${target})`)
        else if (text) addInline(text)
    }

    const parser = new Parser(
        {
            onopentag(name, a) {
                if (SKIP.has(name)) {
                    skip++
                    return
                }
                if (skip) return
                if (/^h[1-6]$/.test(name)) {
                    flush()
                    prefix = `${'#'.repeat(Number(name[1]))} `
                } else if (BLOCK.has(name) || name === 'tr') flush()
                else if (name === 'ul' || name === 'ol') {
                    flush()
                    lists.push({ ordered: name === 'ol', n: 0 })
                } else if (name === 'li') {
                    flush()
                    const l = lists[lists.length - 1]
                    const indent = '    '.repeat(Math.max(0, lists.length - 1))
                    if (l?.ordered) prefix = `${indent}${++l.n}. `
                    else prefix = `${indent}- `
                    tight = true
                } else if (name === 'blockquote') {
                    flush()
                    quote++
                } else if (name === 'pre') {
                    flush()
                    pre++
                    cur += '```\n'
                } else if (name === 'br') cur += '\n'
                else if (name === 'hr') flush()
                else if (name === 'table') {
                    flush()
                    tables.push({ rows: [], row: [], saved: '' })
                } else if (name === 'td' || name === 'th') {
                    const t = tables[tables.length - 1]
                    if (t) {
                        t.saved = cur
                        cur = ''
                    }
                } else if (name === 'b' || name === 'strong') openMark('**')
                else if (name === 'i' || name === 'em') openMark('*')
                else if (name === 'img') image(a.src ?? '', a.alt ?? '')
                else if (name === 'image') image(a['xlink:href'] ?? a.href ?? '', '')
            },
            ontext(t) {
                if (skip) return
                addInline(pre ? t : t.replace(/\s+/g, ' '))
            },
            onclosetag(name) {
                if (SKIP.has(name)) {
                    skip = Math.max(0, skip - 1)
                    return
                }
                if (skip) return
                if (/^h[1-6]$/.test(name) || BLOCK.has(name)) flush()
                else if (name === 'ul' || name === 'ol') {
                    flush()
                    lists.pop()
                } else if (name === 'li') flush()
                else if (name === 'blockquote') {
                    flush()
                    quote = Math.max(0, quote - 1)
                } else if (name === 'pre') {
                    cur += '\n```'
                    pre--
                    flush()
                } else if (name === 'td' || name === 'th') {
                    const t = tables[tables.length - 1]
                    if (t) {
                        t.row.push(cur)
                        cur = t.saved
                        t.saved = ''
                    }
                } else if (name === 'tr') {
                    const t = tables[tables.length - 1]
                    if (t && t.row.length) t.rows.push(t.row)
                    if (t) t.row = []
                } else if (name === 'table') {
                    const t = tables.pop()
                    if (t && t.rows.length) {
                        flush()
                        blocks.push({ text: quotePrefix() + renderTable(t.rows).replace(/\n/g, `\n${quotePrefix()}`), tight: false })
                    }
                } else if (name === 'b' || name === 'strong') closeMark('**')
                else if (name === 'i' || name === 'em') closeMark('*')
            },
        },
        { xmlMode: false, decodeEntities: true, recognizeSelfClosing: true },
    )
    parser.write(src)
    parser.end()
    flush()

    let md = ''
    blocks.forEach((b, i) => {
        if (i) md += b.tight && blocks[i - 1].tight ? '\n' : '\n\n'
        md += b.text
    })
    return md
        .replace(/ /g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

export function epubChapterTexts(bytes: Uint8Array): PageText[] {
    const { book, files } = load(bytes)
    return book.chapters.map(c => ({ page: c.index, text: xhtmlToMarkdown(text(files[c.href]), c.href) }))
}

const MIME: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    css: 'text/css',
    xhtml: 'application/xhtml+xml',
    html: 'text/html',
    htm: 'text/html',
    xml: 'application/xml',
    ncx: 'application/x-dtbncx+xml',
    ttf: 'font/ttf',
    otf: 'font/otf',
    woff: 'font/woff',
    woff2: 'font/woff2',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
}

export function epubEntry(bytes: Uint8Array, entry: string): { bytes: Uint8Array; mime: string } | null {
    const want = entry.replace(/^\/+/, '')
    const files = unzip(bytes, n => n === want)
    const data = files[want]
    if (!data) return null
    const ext = want.split('.').pop()?.toLowerCase() ?? ''
    return { bytes: data, mime: MIME[ext] ?? 'application/octet-stream' }
}
