// core/src/pdfFingerprint.ts
// What the pages of a PDF are, as one hash: two reads of a PDF with the same pages in the same order
// agree whatever was highlighted between them. pdf-lib only, so the iPad's in-process core runs it.
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, type PDFObject } from 'pdf-lib'
import { AppError } from './error'

const hex = (d: ArrayBuffer) => Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('')
/** The sha-256 of `b`, in hex. */
export const sha = async (b: Uint8Array) => hex(await crypto.subtle.digest('SHA-256', b as BufferSource))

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
        throw new AppError('PDF_UNREADABLE', `cannot read ${rel} as a pdf`, 400)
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
        if (depth > FINGERPRINT_DEPTH) throw new AppError('PDF_UNREADABLE', `cannot read ${rel} as a pdf`, 400)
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
