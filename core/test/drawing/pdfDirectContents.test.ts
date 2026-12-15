// A page whose /Contents holds a stream inline (direct) instead of by reference is outside the PDF spec,
// but scripts that edit PDFs (pypdf, hand-built writers) produce it. Unpatched pdf.js keeps that stream as
// one shared object and reads it to its end on the first pass, so every later pass (a re-render at a new
// zoom, the text layer, print) drew nothing of it: the page showed only its referenced streams.
// patches/pdfjs-dist@6.1.200.patch reads every pass from a fresh copy.
import { describe, expect, test } from 'bun:test'
import { PDFArray, PDFDocument, PDFName, type PDFRef, type PDFRawStream } from 'pdf-lib'

const MAIN = '0 0 1 rg 10 10 50 50 re f 0 1 0 rg 70 10 50 50 re f'
const BADGE = '1 0 0 rg 150 150 20 20 re f'

async function pdfWith(contents: (ctx: PDFDocument['context']) => PDFArray | PDFRef | PDFRawStream) {
    const doc = await PDFDocument.create()
    const page = doc.addPage([200, 200])
    page.node.set(PDFName.of('Contents'), contents(doc.context))
    return doc.save({ useObjectStreams: false })
}

/** The number of operators each of three passes over page 1 yields. */
async function passes(bytes: Uint8Array): Promise<number[]> {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = pdfjs.getDocument({ data: bytes, verbosity: 0 })
    const page = await (await task.promise).getPage(1)
    const out = [
        (await page.getOperatorList()).fnArray.length,
        (await page.getOperatorList({ intent: 'print' })).fnArray.length,
        (await page.getOperatorList({ intent: 'any' })).fnArray.length,
    ]
    await task.destroy()
    return out
}

describe('pdf.js reads a direct content stream on every pass', () => {
    test('an array holding an inline stream beside a referenced one', async () => {
        const bytes = await pdfWith(ctx => {
            const arr = PDFArray.withContext(ctx)
            arr.push(ctx.stream(MAIN)) // direct: inline in the array
            arr.push(ctx.register(ctx.stream(BADGE)))
            return arr
        })
        expect(new TextDecoder('latin1').decode(bytes)).toMatch(/\[\s*<<[^>]*\/Length[^>]*>>\s*stream/)
        const [first, ...later] = await passes(bytes)
        expect(first).toBe(6)
        for (const n of later) expect(n).toBe(first)
    })

    test('a single inline stream', async () => {
        const [first, ...later] = await passes(await pdfWith(ctx => ctx.stream(MAIN)))
        expect(first).toBe(4)
        for (const n of later) expect(n).toBe(first)
    })

    test('referenced streams are unchanged', async () => {
        const bytes = await pdfWith(ctx => {
            const arr = PDFArray.withContext(ctx)
            arr.push(ctx.register(ctx.stream(MAIN)))
            arr.push(ctx.register(ctx.stream(BADGE)))
            return arr
        })
        expect(await passes(bytes)).toEqual([6, 6, 6])
    })
})
