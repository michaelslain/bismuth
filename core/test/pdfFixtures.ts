// A pdf made of pages of the given widths (200 points tall), and the widths read back: a page is
// recognised by its width. Lives in core/test so suites outside core can reach pdf-lib.
import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { PDFDict, PDFDocument, PDFName, PDFNumber, rgb } from 'pdf-lib'

export async function pdfOfWidths(widths: number[]): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    for (const w of widths) doc.addPage([w, 200])
    return doc.save()
}

export async function widthsOf(path: string): Promise<number[]> {
    return (await PDFDocument.load(readFileSync(path))).getPages().map(p => Math.round(p.getWidth()))
}

/** A page in `pdfOfBars`: `id` picks the bars only it has; `extra` adds one more short bar, as a line
 *  written on the page later; `shift` moves everything by that many points, as a page photographed
 *  again sits a little differently in its frame. */
export type BarPage = { id: number; extra?: boolean; shift?: number }

/** A pdf whose pages are drawn bars, so the pages look different to a merge, not just measure
 *  different: two pages with one id render the same. */
export async function pdfOfBars(pages: BarPage[]): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    for (const p of pages) {
        const page = doc.addPage([400, 560])
        const s = p.shift ?? 0
        // short bars scattered by id, so two ids differ wherever they are framed
        for (let k = 0; k < 14; k++) {
            const y = 60 + ((p.id * 7 + k * 13) % 28) * 16
            const x = 30 + ((p.id * 53 + k * 29) % 9) * 30
            page.drawRectangle({ x: x + s, y: y - s, width: 40 + ((p.id * 31 + k * 17) % 50), height: 8, color: rgb(0.1, 0.1, 0.1) })
        }
        if (p.extra) page.drawRectangle({ x: 200 + s, y: 24 - s, width: 150, height: 10, color: rgb(0.1, 0.1, 0.1) })
    }
    return doc.save()
}

export async function pageCountOf(path: string): Promise<number> {
    return (await PDFDocument.load(readFileSync(path))).getPageCount()
}

// A png of 4 x 4 black pixels whose alpha is `alpha` (16 values): the same ink on a different mask.
function blackPng(alpha: number[]): Uint8Array {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
        return c >>> 0
    })
    const crc = (b: Uint8Array) => {
        let c = 0xffffffff
        for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8)
        return (c ^ 0xffffffff) >>> 0
    }
    const chunk = (type: string, data: Uint8Array) => {
        const out = new Uint8Array(12 + data.length)
        const view = new DataView(out.buffer)
        view.setUint32(0, data.length)
        out.set(new TextEncoder().encode(type), 4)
        out.set(data, 8)
        view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)))
        return out
    }
    const head = new Uint8Array(13)
    const hv = new DataView(head.buffer)
    hv.setUint32(0, 4)
    hv.setUint32(4, 4)
    head.set([8, 6, 0, 0, 0], 8)
    const raw = new Uint8Array(4 * (1 + 16))
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) raw[y * 17 + 1 + x * 4 + 3] = alpha[y * 4 + x]!
    const parts = [
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', head),
        chunk('IDAT', new Uint8Array(deflateSync(raw))),
        chunk('IEND', new Uint8Array(0)),
    ]
    return Buffer.concat(parts)
}

/** A pdf of pages that are one black png each, drawn on a transparent background: each page's `alpha`
 *  picks the mask only it has, so two pages hold the same ink pixels and differ in their `/SMask`. */
export async function pdfOfTransparentPngs(masks: number[][]): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    for (const m of masks) {
        const page = doc.addPage([200, 200])
        page.drawImage(await doc.embedPng(blackPng(m)), { x: 0, y: 0, width: 200, height: 200 })
    }
    return doc.save()
}

/** `bytes` with its page tree's `/Count` set to `count`, as a pdf made by a careless writer has it. */
export async function withPageCount(bytes: Uint8Array, count: number): Promise<Uint8Array> {
    const doc = await PDFDocument.load(bytes)
    doc.catalog.lookup(PDFName.of('Pages'), PDFDict).set(PDFName.of('Count'), PDFNumber.of(count))
    return doc.save({ useObjectStreams: false })
}
