// core/src/pdfPages.ts
// Rewrite a PDF's pages: keep, reorder, delete, and insert pages from images, other PDFs or blanks.
// What hangs on a page follows it: its highlights (annotations inside the PDF), its ink and bookmarks
// (the `.draw` sidecar) and its transcript text (the companion note).
//
// pdf-lib and the FileAccess seam only, no node:fs or Bun, so the iPad's in-process core runs it.
// The one node-bound piece, HEIC conversion, is a dynamic import that fails soft.
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFImage, PDFName, PDFNumber, PDFPage, PDFRawStream, PDFRef, PDFStream, type PDFObject } from 'pdf-lib'
import { AppError } from './error'
import { getFileAccess, type FileAccess } from './fileAccess'
import { companionPathFor, inkSidecarFor, isImagePath, isPdfPath } from './fileKinds'
import { parseDoc, serializeDoc, type DrawingDoc } from './drawing/model'
import { applyPdfHighlightEdits, readPdfHighlights } from './drawing/pdfHighlights'
import type { Highlight } from './drawing/model'
import { readTranscript, remapTranscriptPages } from './transcript'

/** One page of the rewritten PDF, in order. */
export type PageSource =
    | { page: number } // 1-based page of THIS pdf (moving/keeping it)
    | { file: string; page?: number } // a vault-relative image or pdf; a pdf with no page = all its pages
    | { data: string; name: string } // base64 bytes of an image or pdf the user dropped (name gives the kind by extension); pdf = all pages
    | { blank: true } // an empty page the size of the page before it (or the first page)
    | { with: number; marksOf?: number; textOf?: number } // 1-based page of the `with` pdf; `marksOf` = this pdf's page whose ink, bookmarks and highlights it takes; `textOf` = this pdf's page whose transcript it keeps (without it, its text is read again)

/** The other pdf a merge takes pages from: a vault file, or the bytes of one the user picked. */
export type WithPdf = { file: string } | { data: string; name: string }

/** New page i holds old page `sources[i]` (0-based), or null for a page that is new. */
export type PageMap = (number | null)[]

// ---------------------------------------------------------------------------------------------
// Pure remaps

/** The sidecar after the rewrite: each kept page's ink, images and highlights move to its new index,
 *  dropped pages' ink and bookmarks go, new pages are empty. A page used twice has its ink on both;
 *  its bookmark stays on the first. `margin`, `dark` and `paper` are untouched. */
export function remapDrawingDoc(doc: DrawingDoc, sources: PageMap): DrawingDoc {
    const pages = sources.map(src => {
        const old = src === null ? undefined : doc.pages[src]
        return old ? structuredClone(old) : { strokes: [] }
    })
    const next: DrawingDoc = { ...doc, pages }
    if (doc.bookmarks) {
        const firstNew = new Map<number, number>()
        sources.forEach((src, i) => {
            if (src !== null && !firstNew.has(src)) firstNew.set(src, i)
        })
        next.bookmarks = doc.bookmarks.flatMap(b => {
            const to = firstNew.get(b.page)
            return to === undefined ? [] : [{ ...b, page: to }]
        })
    }
    return next
}

// ---------------------------------------------------------------------------------------------
// Resolving the order

type Source =
    | { kind: 'copy'; key: string; index: number; marksOf?: number; textOf?: number } // page `index` (0-based) of the loaded pdf `key`; `marksOf` / `textOf` = this pdf's 0-based page whose marks / text it takes
    | { kind: 'image'; bytes: Uint8Array; format: 'jpeg' | 'png' }
    | { kind: 'blank' }

const THIS = ''
const WITH = 'with'

const bad = (message: string, status = 400, code = 'EINVAL') => new AppError(code, message, status)

function checkRel(file: unknown): string {
    if (typeof file !== 'string' || file === '' || file.startsWith('/') || file.split('/').includes('..'))
        throw bad('file must be a vault-relative path')
    return file
}

function decode(data: unknown): Uint8Array {
    if (typeof data !== 'string' || data === '') throw bad('data must be base64 bytes')
    const b64 = data.replace(/^data:[^,]*,/, '')
    try {
        const bin = atob(b64)
        const out = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
        return out
    } catch {
        throw bad('data must be base64 bytes')
    }
}

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v)

/** jpeg or png as pdf-lib can embed them; a HEIC is converted when the desktop converter is there. */
async function imageFor(bytes: Uint8Array): Promise<{ bytes: Uint8Array; format: 'jpeg' | 'png' }> {
    if (startsWith(bytes, [0xff, 0xd8])) return { bytes, format: 'jpeg' }
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return { bytes, format: 'png' }
    try {
        const heic = await import('./heic')
        if (heic.looksLikeHeic(bytes)) return { bytes: await heic.convertHeicToJpeg(bytes), format: 'jpeg' }
    } catch (e) {
        if (e instanceof AppError) throw e
    }
    throw bad('only jpeg and png images can be added to a pdf', 415, 'UNSUPPORTED_FILE')
}

async function loadPdf(bytes: Uint8Array, name: string): Promise<PDFDocument> {
    try {
        return await PDFDocument.load(bytes, { updateMetadata: false })
    } catch {
        throw bad(`cannot read ${name} as a pdf`, 400, 'PDF_UNREADABLE')
    }
}

type Resolver = {
    docs: Map<string, PDFDocument>
    sources: Source[]
}

async function resolveOrder(
    fa: FileAccess,
    root: string,
    rel: string,
    self: PDFDocument,
    order: PageSource[],
    withPdf?: WithPdf,
): Promise<Resolver> {
    const docs = new Map<string, PDFDocument>([[THIS, self]])
    const withDoc = async (): Promise<PDFDocument> => {
        const have = docs.get(WITH)
        if (have) return have
        if (!withPdf || typeof withPdf !== 'object') throw bad('a with page needs the with pdf')
        let doc: PDFDocument
        if ('data' in withPdf) {
            if (typeof withPdf.name !== 'string' || !isPdfPath(withPdf.name)) throw bad('the with file must be a pdf')
            doc = await loadPdf(decode(withPdf.data), withPdf.name)
        } else {
            const file = checkRel(withPdf.file)
            if (!isPdfPath(file)) throw bad('the with file must be a pdf')
            const bytes = await fa.readBinary(root, file).catch(() => null)
            if (!bytes) throw bad(`no such file: ${file}`, 404, 'ENOENT')
            doc = await loadPdf(bytes, file)
        }
        docs.set(WITH, doc)
        return doc
    }
    const sources: Source[] = []
    const selfCount = self.getPageCount()

    const pdfAll = (key: string, doc: PDFDocument, page: number | undefined, name: string) => {
        const n = doc.getPageCount()
        if (page !== undefined) {
            if (!Number.isInteger(page) || page < 1 || page > n)
                throw bad(`${name} has no page ${page} (it has ${n})`)
            sources.push({ kind: 'copy', key, index: page - 1 })
            return
        }
        for (let i = 0; i < n; i++) sources.push({ kind: 'copy', key, index: i })
    }

    const kindOf = (name: string): 'pdf' | 'image' => {
        if (isPdfPath(name)) return 'pdf'
        if (isImagePath(name)) return 'image'
        throw bad(`only images and pdfs can be added to a pdf: ${name}`, 415, 'UNSUPPORTED_FILE')
    }

    for (const entry of order) {
        const e = entry as Record<string, unknown> | null
        if (!e || typeof e !== 'object') throw bad('each order entry must be an object')
        if ('with' in e) {
            const doc = await withDoc()
            const n = doc.getPageCount()
            const page = e.with
            if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > n)
                throw bad(`the with pdf has no page ${String(page)} (it has ${n})`)
            const marks = e.marksOf
            if (marks !== undefined && (typeof marks !== 'number' || !Number.isInteger(marks) || marks < 1 || marks > selfCount))
                throw bad(`marksOf ${String(marks)} is out of range (the pdf has ${selfCount})`)
            const text = e.textOf
            if (text !== undefined && (typeof text !== 'number' || !Number.isInteger(text) || text < 1 || text > selfCount))
                throw bad(`textOf ${String(text)} is out of range (the pdf has ${selfCount})`)
            sources.push({
                kind: 'copy',
                key: WITH,
                index: page - 1,
                ...(marks !== undefined ? { marksOf: marks - 1 } : {}),
                ...(text !== undefined ? { textOf: text - 1 } : {}),
            })
        } else if ('blank' in e) {
            if (e.blank !== true) throw bad('blank must be true')
            sources.push({ kind: 'blank' })
        } else if ('data' in e) {
            if (typeof e.name !== 'string') throw bad('a dropped file needs a name')
            const bytes = decode(e.data)
            if (kindOf(e.name) === 'pdf') {
                const key = `data:${docs.size}`
                const doc = await loadPdf(bytes, e.name)
                docs.set(key, doc)
                pdfAll(key, doc, undefined, e.name)
            } else {
                const img = await imageFor(bytes)
                sources.push({ kind: 'image', ...img })
            }
        } else if ('file' in e) {
            const file = checkRel(e.file)
            const page = e.page === undefined ? undefined : (e.page as number)
            if (file === rel) {
                pdfAll(THIS, self, page, file)
            } else if (kindOf(file) === 'pdf') {
                let doc = docs.get(file)
                if (!doc) {
                    const bytes = await fa.readBinary(root, file).catch(() => null)
                    if (!bytes) throw bad(`no such file: ${file}`, 404, 'ENOENT')
                    doc = await loadPdf(bytes, file)
                    docs.set(file, doc)
                }
                pdfAll(file, doc, page, file)
            } else {
                const bytes = await fa.readBinary(root, file).catch(() => null)
                if (!bytes) throw bad(`no such file: ${file}`, 404, 'ENOENT')
                const img = await imageFor(bytes)
                sources.push({ kind: 'image', ...img })
            }
        } else if ('page' in e) {
            const page = e.page
            if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > selfCount)
                throw bad(`page ${String(page)} is out of range (the pdf has ${selfCount})`)
            sources.push({ kind: 'copy', key: THIS, index: page - 1 })
        } else {
            throw bad('an order entry needs page, file, data or blank')
        }
    }
    return { docs, sources }
}

// ---------------------------------------------------------------------------------------------
// Building the new document

/** A page's size as a reader shows it: its box, swapped when the page is rotated a quarter turn. */
function shownSize(page: PDFPage): { width: number; height: number } {
    const { width, height } = page.getSize()
    const turn = ((page.getRotation().angle % 360) + 360) % 360
    return turn === 90 || turn === 270 ? { width: height, height: width } : { width, height }
}

const LETTER = { width: 612, height: 792 }

async function build(self: PDFDocument, r: Resolver): Promise<PDFDocument> {
    const out = await PDFDocument.create({ updateMetadata: false })
    const title = self.getTitle()
    const author = self.getAuthor()
    const subject = self.getSubject()
    const keywords = self.getKeywords()
    if (title) out.setTitle(title)
    if (author) out.setAuthor(author)
    if (subject) out.setSubject(subject)
    if (keywords) out.setKeywords([keywords])

    // One copyPages call per source pdf shares fonts and images between its pages; a page used a
    // second time is copied again on its own, since one page object cannot sit in the tree twice.
    const wanted = new Map<string, number[]>()
    for (const s of r.sources) {
        if (s.kind !== 'copy') continue
        const list = wanted.get(s.key) ?? []
        if (!list.includes(s.index)) list.push(s.index)
        wanted.set(s.key, list)
    }
    const copied = new Map<string, PDFPage>()
    for (const [key, indices] of wanted) {
        const pages = await out.copyPages(r.docs.get(key)!, indices)
        indices.forEach((idx, i) => copied.set(`${key}#${idx}`, pages[i]))
    }

    // A new page takes its size from the page before it, else from the first page that has one.
    const firstCopy = r.sources.find(s => s.kind === 'copy') as Extract<Source, { kind: 'copy' }> | undefined
    const firstSize = firstCopy ? shownSize(copied.get(`${firstCopy.key}#${firstCopy.index}`)!) : LETTER
    const placed: PDFPage[] = []
    const neighbour = () => (placed.length ? shownSize(placed[placed.length - 1]) : firstSize)

    for (const s of r.sources) {
        if (s.kind === 'copy') {
            const id = `${s.key}#${s.index}`
            let page = copied.get(id)
            if (page) copied.delete(id)
            else page = (await out.copyPages(r.docs.get(s.key)!, [s.index]))[0]
            out.addPage(page)
            placed.push(page)
        } else if (s.kind === 'blank') {
            const { width, height } = neighbour()
            placed.push(out.addPage([width, height]))
        } else {
            let img: PDFImage
            try {
                img = s.format === 'jpeg' ? await out.embedJpg(s.bytes) : await out.embedPng(s.bytes)
            } catch {
                throw bad('cannot read an image as a jpeg or png', 400, 'EINVAL')
            }
            const { width } = neighbour()
            const height = (width * img.height) / img.width
            const page = out.addPage([width, height])
            page.drawImage(img, { x: 0, y: 0, width, height })
            placed.push(page)
        }
    }
    return out
}

// ---------------------------------------------------------------------------------------------
// The rewrite

const notRewritable = (reason: string) =>
    new AppError('PDF_NOT_WRITABLE', `this pdf cannot be rewritten (${reason})`, 409)

async function readOrNull(fa: FileAccess, root: string, rel: string): Promise<string | null> {
    return fa.readNote(root, rel).catch(e => {
        if ((e as { code?: string })?.code === 'ENOENT') return null
        throw e
    })
}

/** How many pages `bytes` holds, by walking the page tree (not the `/Count` it claims). Counts an
 *  encrypted pdf too. */
export async function pdfBytesPageCount(bytes: Uint8Array, rel: string): Promise<number> {
    try {
        return (await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true })).getPageCount()
    } catch {
        throw bad(`cannot read ${rel} as a pdf`, 400, 'PDF_UNREADABLE')
    }
}

/** How many pages the pdf has. Counts an encrypted pdf too. */
export async function pdfPageCount(root: string, rel: string): Promise<{ pages: number }> {
    checkRel(rel)
    if (!isPdfPath(rel)) throw bad(`not a pdf: ${rel}`)
    const fa = await getFileAccess()
    const bytes = await fa.readBinary(root, rel).catch(() => null)
    if (!bytes) throw bad(`no such file: ${rel}`, 404, 'ENOENT')
    return { pages: await pdfBytesPageCount(bytes, rel) }
}

const hex = (d: ArrayBuffer) => Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('')
const sha = async (b: Uint8Array) => hex(await crypto.subtle.digest('SHA-256', b as BufferSource))

// keys that differ between two saves of the same page: sizes, back-links, tagging and metadata
const FINGERPRINT_SKIP = new Set(['/Length', '/Parent', '/StructParent', '/StructParents', '/Metadata'])
// deeper than any real resources tree: a hostile nesting ends here as an error, not a stack overflow
const FINGERPRINT_DEPTH = 300

/** What the pages of `bytes` are: how many, in what order, and each one's whole drawing state: its
 *  boxes, rotation, content streams and everything its resources reach (fonts, images with their
 *  masks, patterns, forms, resource names), streams by their encoded bytes. Annotations (highlights),
 *  object numbers and metadata are left out, so writing a highlight into the pdf leaves it unchanged.
 *  pdf-lib only, so it runs on the iPad too. */
export async function pagesFingerprint(bytes: Uint8Array, rel: string): Promise<string> {
    let doc: PDFDocument
    try {
        doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true })
    } catch {
        throw bad(`cannot read ${rel} as a pdf`, 400, 'PDF_UNREADABLE')
    }
    const ctx = doc.context
    const streamHash = new Map<object, Promise<string>>()
    const hashOf = (st: PDFStream) => {
        let h = streamHash.get(st)
        if (!h) streamHash.set(st, (h = sha(st.getContents())))
        return h
    }
    const look = (o: PDFObject | undefined): PDFObject | undefined => (o instanceof PDFRef ? ctx.lookup(o) : o)
    const isEmptyDict = (o: PDFObject | undefined) => o instanceof PDFDict && o.keys().length === 0
    // A canonical text of `o` and everything it reaches. A container met twice in one walk is `#<n>`
    // (n = the order it was first met), which also ends a cycle. Strings are quoted, so no value can
    // be read as another's separator.
    const walk = async (o: PDFObject | undefined, seen: Map<object, number>, depth: number): Promise<string> => {
        if (depth > FINGERPRINT_DEPTH) throw bad(`cannot read ${rel} as a pdf`, 400, 'PDF_UNREADABLE')
        const v = look(o)
        if (v === undefined) return 'u'
        if (v instanceof PDFArray || v instanceof PDFDict || v instanceof PDFStream) {
            const hit = seen.get(v)
            if (hit !== undefined) return `#${hit}`
            seen.set(v, seen.size)
            if (v instanceof PDFArray) {
                const items: string[] = []
                for (const item of v.asArray()) items.push(await walk(item, seen, depth + 1))
                return `[${items.join(',')}]`
            }
            const d = v instanceof PDFStream ? v.dict : v
            const entries = d
                .entries()
                .map(([k, val]) => [k.toString(), val] as const)
                .filter(([k]) => !FINGERPRINT_SKIP.has(k))
                .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
            const pairs: string[] = []
            for (const [k, val] of entries) {
                if (isEmptyDict(look(val))) continue
                pairs.push(`${JSON.stringify(k)}:${await walk(val, seen, depth + 1)}`)
            }
            return `{${pairs.join(',')}}${v instanceof PDFStream ? `$${await hashOf(v)}` : ''}`
        }
        if (v instanceof PDFNumber) return String(v.asNumber())
        return JSON.stringify(v.toString())
    }
    // pdf-lib wraps a page's contents in a `q` stream and a `Q` stream when it saves; they draw nothing
    const wrapper = (st: PDFStream) => {
        if (st.getContents().length > 32) return false
        try {
            const raw = st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : st.getContents()
            return /^\s*[qQ]?\s*$/.test(String.fromCharCode(...raw))
        } catch {
            return false
        }
    }
    const resourcesText = new Map<object, Promise<string>>()
    const resourcesOf = (res: PDFObject | undefined) => {
        const r = look(res)
        if (r === undefined || isEmptyDict(r)) return Promise.resolve('u')
        let t = resourcesText.get(r)
        if (!t) resourcesText.set(r, (t = walk(r, new Map(), 0)))
        return t
    }
    const pages: string[] = []
    for (const page of doc.getPages()) {
        const parts: string[] = []
        for (const key of ['MediaBox', 'CropBox']) parts.push(await walk(page.node.getInheritableAttribute(PDFName.of(key)), new Map(), 0))
        parts.push(await resourcesOf(page.node.getInheritableAttribute(PDFName.of('Resources'))))
        parts.push(`r${page.getRotation().angle}`)
        const c = look(page.node.get(PDFName.of('Contents')))
        const streams = c instanceof PDFArray ? c.asArray().map(look) : [c]
        for (const st of streams) if (st instanceof PDFStream && !wrapper(st)) parts.push(await hashOf(st))
        pages.push(parts.join(';'))
    }
    return sha(new TextEncoder().encode(`${pages.length}|${pages.join('|')}`))
}

/** Rewrite the pdf `rel` to hold exactly `order`'s pages, in that order. With `expect` (a
 *  `pagesFingerprint`), a pdf whose pages are others writes nothing and throws `PDF_CHANGED`. Its sidecar `.draw` and its
 *  companion note's transcript are remapped to match. Marks every path before writing it. An order
 *  that keeps every page where it is writes nothing. */
export async function rewritePdfPages(
    root: string,
    rel: string,
    order: PageSource[],
    opts: { mark?: (paths: string[]) => void; with?: WithPdf; expect?: string } = {},
): Promise<{ pages: number }> {
    checkRel(rel)
    if (!isPdfPath(rel)) throw bad(`not a pdf: ${rel}`)
    if (!Array.isArray(order) || order.length === 0) throw bad('a pdf needs at least one page')
    const fa = await getFileAccess()
    const bytes = await fa.readBinary(root, rel).catch(() => null)
    if (!bytes) throw bad(`no such file: ${rel}`, 404, 'ENOENT')
    // the plan was made from other pages than these: applying it would drop or misplace pages
    if (opts.expect !== undefined && (await pagesFingerprint(bytes, rel)) !== opts.expect)
        throw new AppError('PDF_CHANGED', `${rel} changed since its pages were matched, so nothing was saved; merge again`, 409)

    const state = await readPdfHighlights(bytes)
    if (!state.writable) throw notRewritable(state.reason)
    const self = await loadPdf(bytes, rel)
    const resolved = await resolveOrder(fa, root, rel, self, order, opts.with)
    if (resolved.sources.length === 0) throw bad('a pdf needs at least one page')

    // `sources` says whose text a page has, `marks` whose ink, bookmarks and highlights: the same old
    // page for a kept page; for a page replaced by a newer version of it, `marks` always and the text
    // only when the newer page has nothing new written on it (`textOf`).
    const sources: PageMap = resolved.sources.map(s =>
        s.kind === 'copy' && s.key === THIS ? s.index : s.kind === 'copy' && s.textOf !== undefined ? s.textOf : null,
    )
    const marks: PageMap = resolved.sources.map((s, i) => (s.kind === 'copy' && s.marksOf !== undefined ? s.marksOf : sources[i]!))
    const selfCount = self.getPageCount()
    const untouched = resolved.sources.every((s, i) => s.kind === 'copy' && s.key === THIS && s.index === i)
    if (sources.length === selfCount && untouched) return { pages: selfCount }
    // A replaced page's highlights are drawn onto the new page after the build, in page space, so
    // they keep their place on a page of another size.
    const carried = resolved.sources.flatMap((s, i) =>
        s.kind === 'copy' && s.marksOf !== undefined
            ? (state.pages[s.marksOf] ?? []).map((highlight: Highlight) => ({ page: i, highlight }))
            : [],
    )

    // Read and remap the sidecars before anything is written, so one that cannot be read stops the
    // rewrite instead of leaving a pdf whose ink points at other pages.
    const sidecarPath = inkSidecarFor(rel)
    const sidecarText = await readOrNull(fa, root, sidecarPath)
    let sidecar: string | null = null
    if (sidecarText !== null && sidecarText.trim() !== '') {
        let doc: DrawingDoc
        try {
            doc = parseDoc(sidecarText)
        } catch {
            throw new AppError('DRAW_UNREADABLE', `cannot read ${sidecarPath}, so ${rel} was not changed`, 409)
        }
        sidecar = serializeDoc(remapDrawingDoc(doc, marks))
    }
    const companionPath = companionPathFor(rel)
    const companionText = await readOrNull(fa, root, companionPath)
    let companion: string | null = null
    if (companionText !== null && readTranscript(companionText).length > 0) {
        const next = remapTranscriptPages(companionText, sources)
        if (next !== companionText) companion = next
    }

    const out = await build(self, resolved)
    let written = await out.save()
    if (carried.length) written = await applyPdfHighlightEdits(written, { add: carried, remove: [] })

    // a write that landed while this one was being built is not ours to overwrite
    const now = await fa.readBinary(root, rel).catch(() => null)
    if (!now || now.length !== bytes.length || now.some((x, i) => x !== bytes[i]))
        throw new AppError('PDF_CHANGED', `${rel} changed while it was being saved, so nothing was saved; try again`, 409)
    opts.mark?.([rel, ...(sidecar !== null ? [sidecarPath] : []), ...(companion !== null ? [companionPath] : [])])
    await fa.writeBinary(root, rel, written)
    if (sidecar !== null) await fa.writeNote(root, sidecarPath, sidecar)
    if (companion !== null) await fa.writeNote(root, companionPath, companion)
    return { pages: out.getPageCount() }
}
