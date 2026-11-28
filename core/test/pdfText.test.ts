import { test, expect } from 'bun:test'
import { createPdfTextRunner, extractPdfPageTexts, extractPdfPageTextsInProcess } from '../src/pdfText'
import { readCachedPageTexts, writeCachedPageTexts, dropCachedPageTexts } from '../src/pdfTextCache'
import { useSpawnBudget } from './spawnBudget'

useSpawnBudget()

/** A valid PDF with one text line per page. */
function makePdf(pages: string[]): string {
    const objs: string[] = []
    const n = pages.length
    objs.push('<< /Type /Catalog /Pages 2 0 R >>')
    objs.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${n} >>`)
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    pages.forEach((t, i) => {
        const stream = `BT /F1 12 Tf 20 100 Td (${t}) Tj ET`
        objs.push(
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 6000 200] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
        )
        objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    })
    let out = '%PDF-1.4\n'
    const offs: number[] = []
    objs.forEach((o, i) => {
        offs.push(out.length)
        out += `${i + 1} 0 obj\n${o}\nendobj\n`
    })
    const xref = out.length
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
    for (const o of offs) out += `${String(o).padStart(10, '0')} 00000 n \n`
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    return out
}

const bytesOf = (pages: string[]) => new TextEncoder().encode(makePdf(pages))

test('worker output is identical to in-process output', async () => {
    const pages = ['alpha one', 'beta two', 'gamma three']
    const inProcess = await extractPdfPageTextsInProcess(bytesOf(pages))
    expect(inProcess).toEqual(pages)
    expect(await extractPdfPageTexts(bytesOf(pages))).toEqual(inProcess)
})

test('bytes that are not a PDF give no pages', async () => {
    expect(await extractPdfPageTexts(new TextEncoder().encode('%PDF-1.4 not really a pdf'))).toEqual([])
})

test('a timer fires while the worker reads a many-page PDF', async () => {
    const big = bytesOf(Array.from({ length: 500 }, (_, i) => `page number ${i} with some words`))
    let fired = -1
    const t0 = performance.now()
    const timer = new Promise<void>(r =>
        setTimeout(() => {
            fired = performance.now() - t0
            r()
        }, 20),
    )
    const done = extractPdfPageTexts(big).then(p => {
        expect(p).toHaveLength(500)
        return performance.now() - t0
    })
    await timer
    const finished = await done
    expect(fired).toBeGreaterThanOrEqual(0)
    expect(fired).toBeLessThan(finished)
})

test('a runner pointed at a missing worker falls back and resolves every queued job', async () => {
    const runner = createPdfTextRunner(new URL('./noSuchPdfTextWorker.ts', import.meta.url).href)
    const jobs = [['a one'], ['b two', 'b three'], ['c four']].map(p => runner.run(bytesOf(p)))
    expect(await Promise.all(jobs)).toEqual([['a one'], ['b two', 'b three'], ['c four']])
    expect(await runner.run(bytesOf(['d five']))).toEqual(['d five'])
})

test('the page text cache returns what was written for the same sig only, and drops', async () => {
    await writeCachedPageTexts('/v', 'x.pdf', '10:5', ['one', 'two'])
    expect(await readCachedPageTexts('/v', 'x.pdf', '10:5')).toEqual(['one', 'two'])
    expect(await readCachedPageTexts('/v', 'x.pdf', '10:6')).toBeNull()
    expect(await readCachedPageTexts('/other', 'x.pdf', '10:5')).toBeNull()
    await dropCachedPageTexts('/v', 'x.pdf')
    expect(await readCachedPageTexts('/v', 'x.pdf', '10:5')).toBeNull()
})
