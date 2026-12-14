// core/test/pdfMergeWrite.test.ts — the merge write path never applies a plan to pages other than the
// ones it was made from, and a stop that beats its run is not lost.
import { describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument, PDFName } from 'pdf-lib'
import { getFileAccess, setFileAccess } from '../src/fileAccess'
import { mergePdf, planPdfMerge } from '../src/pdfMerge'
import { pagesFingerprint } from '../src/pdfFingerprint'
import { rewritePdfPages } from '../src/pdfPages'
import { applyPdfHighlightEdits } from '../src/drawing/pdfHighlights'
import { mergeRunProgress, startMergeRun, stopMergeRun, endMergeRun } from '../src/pdfMergeRuns'
import { BACKENDS } from '../src/agentBackends/catalog'
import { createServer } from '../src/server'
import { readRunRecords } from '../src/runRegistry'
import type { AppError } from '../src/error'
import { makeVault, tempDir } from './helpers'
import { pdfOfBars, pdfOfTransparentPngs, withPageCount, type BarPage } from './pdfFixtures'
import { ownerFetch } from './support/ownerFetch'

process.env.BISMUTH_RUN_DIR ??= tempDir('bismuth-pdfmergewrite-run-')

const installed = () => Object.keys(BACKENDS)

async function vault(old: BarPage[], next: BarPage[]) {
    const v = makeVault({ 'n.pdf.md': '---\ntranscribed: ai\n---\n', 'n.pdf.draw': '' })
    writeFileSync(join(v, 'n.pdf'), await pdfOfBars(old))
    writeFileSync(join(v, 'n2.pdf'), await pdfOfBars(next))
    return v
}

/** A pdf of pages that are one image each: every page's content stream reads `/Im0 Do`. */
async function imagePages(grays: number[]): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    for (const g of grays) {
        const page = doc.addPage([200, 200])
        const img = doc.context.stream(new Uint8Array([g, g, g, g]), {
            Type: 'XObject',
            Subtype: 'Image',
            Width: 2,
            Height: 2,
            ColorSpace: 'DeviceGray',
            BitsPerComponent: 8,
        })
        page.node.setXObject(PDFName.of('Im0'), doc.context.register(img))
        page.pushOperators()
        const content = doc.context.stream('q 200 0 0 200 0 0 cm /Im0 Do Q')
        page.node.set(PDFName.of('Contents'), doc.context.register(content))
    }
    return doc.save()
}

describe('a plan names the pages it was made from', () => {
    test('a page added while ai reads is refused and nothing is written', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
        writeFileSync(join(v, 'n.pdf.draw'), '')
        const three = await pdfOfBars([{ id: 1 }, { id: 2 }, { id: 3 }])
        const runTurn = async () => {
            writeFileSync(join(v, 'n.pdf'), three)
            return JSON.stringify([{ new: 1, old: 1, changed: false }, { new: 2, old: 2, changed: false }])
        }
        const err = await mergePdf(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', deps: { installed, runTurn } }).catch(e => e)
        expect((err as AppError).code).toBe('PDF_CHANGED')
        expect((err as AppError).statusCode).toBe(409)
        expect(Buffer.compare(readFileSync(join(v, 'n.pdf')), Buffer.from(three))).toBe(0)
        expect(readFileSync(join(v, 'n.pdf.draw'), 'utf8')).toBe('')
        expect(readFileSync(join(v, 'n.pdf.md'), 'utf8')).toBe('---\ntranscribed: ai\n---\n')
    })

    test('a reorder at the same page count is refused', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
        const { of } = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' })
        const swapped = await pdfOfBars([{ id: 2 }, { id: 1 }])
        writeFileSync(join(v, 'n.pdf'), swapped)
        const err = await rewritePdfPages(v, 'n.pdf', [{ page: 2 }, { page: 1 }], { expect: of }).catch(e => e)
        expect((err as AppError).code).toBe('PDF_CHANGED')
        expect(Buffer.compare(readFileSync(join(v, 'n.pdf')), Buffer.from(swapped))).toBe(0)
    })

    test('two image-only pages swapped are refused', async () => {
        const a = await imagePages([10, 200])
        const b = await imagePages([200, 10])
        expect(await pagesFingerprint(a, 'a.pdf')).not.toBe(await pagesFingerprint(b, 'b.pdf'))
        expect(await pagesFingerprint(a, 'a.pdf')).toBe(await pagesFingerprint(await imagePages([10, 200]), 'a.pdf'))
        const v = makeVault({})
        writeFileSync(join(v, 'n.pdf'), b)
        const err = await rewritePdfPages(v, 'n.pdf', [{ page: 2 }, { page: 1 }], { expect: await pagesFingerprint(a, 'n.pdf') }).catch(e => e)
        expect((err as AppError).code).toBe('PDF_CHANGED')
    })

    test('a highlight written between plan and save does not refuse', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }, { id: 3 }])
        const plan = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' })
        const path = join(v, 'n.pdf')
        const h = { id: 'h1', c: '#ffee00', rects: [{ x: 100, y: 100, w: 60, h: 20 }] }
        writeFileSync(path, await applyPdfHighlightEdits(readFileSync(path), { add: [{ page: 0, highlight: h }], remove: [] }))
        const r = await rewritePdfPages(v, 'n.pdf', [{ page: 1 }, { page: 2 }, { blank: true }], { expect: plan.of })
        expect(r.pages).toBe(3)
    })

    test('the newer file changing during the plan is refused', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
        const before = readFileSync(join(v, 'n.pdf'))
        const longer = await pdfOfBars([{ id: 1 }, { id: 2 }, { id: 3 }])
        const runTurn = async () => {
            writeFileSync(join(v, 'n2.pdf'), longer)
            return JSON.stringify([{ new: 1, old: 1, changed: false }, { new: 2, old: 2, changed: false }])
        }
        const err = await mergePdf(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', deps: { installed, runTurn } }).catch(e => e)
        expect((err as AppError).code).toBe('PDF_CHANGED')
        expect((err as AppError).message).toContain('n2.pdf')
        expect(Buffer.compare(readFileSync(join(v, 'n.pdf')), Buffer.from(before))).toBe(0)
    })

    test('POST /pdf/pages with a stale expect answers 409, a fresh one 200, a non-string 400', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
        const { of } = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' })
        const server = createServer({ vault: v, port: 0 })
        try {
            const token = readRunRecords().find(r => r.vault === v)?.token ?? ''
            const call = (expect: unknown) =>
                ownerFetch(`http://localhost:${server.port}/pdf/pages`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'X-Bismuth-Token': token },
                    body: JSON.stringify({ file: 'n.pdf', order: [{ page: 2 }, { page: 1 }], expect }),
                })
            expect((await call(7)).status).toBe(400)
            writeFileSync(join(v, 'n.pdf'), await pdfOfBars([{ id: 1 }, { id: 2 }, { id: 3 }]))
            const res = await call(of)
            expect(res.status).toBe(409)
            expect(await res.text()).toContain('has other pages now than when they were read')
            writeFileSync(join(v, 'n.pdf'), await pdfOfBars([{ id: 1 }, { id: 2 }]))
            expect((await call(of)).status).toBe(200)
        } finally {
            server.stop(true)
        }
    })
})

const maskA = [0, 0, 0, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 0, 0, 0]
const maskB = [255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255]

describe('the fingerprint is the whole drawing state of the pages', () => {
    test('two transparent png pages swapped differ', async () => {
        const ab = await pdfOfTransparentPngs([maskA, maskB])
        const ba = await pdfOfTransparentPngs([maskB, maskA])
        expect(await pagesFingerprint(ab, 'a.pdf')).not.toBe(await pagesFingerprint(ba, 'b.pdf'))
        expect(await pagesFingerprint(ab, 'a.pdf')).toBe(await pagesFingerprint(await pdfOfTransparentPngs([maskA, maskB]), 'a.pdf'))
    })

    test('a crop box change differs', async () => {
        const make = async (crop?: [number, number, number, number]) => {
            const doc = await PDFDocument.create()
            const page = doc.addPage([200, 200])
            if (crop) page.setCropBox(...crop)
            return doc.save()
        }
        const none = await pagesFingerprint(await make(), 'a.pdf')
        const one = await pagesFingerprint(await make([0, 0, 100, 100]), 'a.pdf')
        const two = await pagesFingerprint(await make([0, 0, 120, 100]), 'a.pdf')
        expect(new Set([none, one, two]).size).toBe(3)
    })

    test('a 300 page pdf is fingerprinted quickly', async () => {
        const bytes = await pdfOfBars(Array.from({ length: 300 }, (_, i) => ({ id: i })))
        const t = performance.now()
        await pagesFingerprint(bytes, 'big.pdf')
        console.log(`pagesFingerprint of 300 pages: ${Math.round(performance.now() - t)} ms`)
    })

    test('a hostile deep nesting is an error, not a crash', async () => {
        const doc = await PDFDocument.create()
        const page = doc.addPage([100, 100])
        let inner: ReturnType<typeof doc.context.obj> = doc.context.obj([])
        for (let i = 0; i < 5000; i++) inner = doc.context.obj([inner])
        page.node.set(PDFName.of('Resources'), doc.context.obj({ Deep: inner }))
        const err = await pagesFingerprint(await doc.save(), 'deep.pdf').catch(e => e)
        expect((err as AppError).code).toBe('PDF_UNREADABLE')
    })
})

describe('a highlight written on a pdf the reader cannot open', () => {
    const variants: [string, (b: Uint8Array) => Uint8Array][] = [
        ['a leading newline', b => Buffer.concat([Buffer.from('\n'), b])],
        [
            'a wrong startxref',
            b => Buffer.from(Buffer.from(b).toString('latin1').replace(/startxref\s+\d+/, 'startxref\n7'), 'latin1'),
        ],
    ]
    for (const [name, damage] of variants)
        test(`${name}: the first and the second highlight do not refuse the save`, async () => {
            const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }, { id: 3 }])
            const path = join(v, 'n.pdf')
            writeFileSync(path, damage(readFileSync(path)))
            const plan = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' })
            for (const n of [1, 2]) {
                const h = { id: `h${n}`, c: '#ffee00', rects: [{ x: 100, y: 100 + n * 30, w: 60, h: 20 }] }
                writeFileSync(path, await applyPdfHighlightEdits(readFileSync(path), { add: [{ page: 0, highlight: h }], remove: [] }))
                expect(await pagesFingerprint(readFileSync(path), 'n.pdf')).toBe(plan.of)
            }
            expect((await rewritePdfPages(v, 'n.pdf', [{ page: 1 }, { page: 2 }, { blank: true }], { expect: plan.of })).pages).toBe(3)
        })
})

describe('a write that lands during the save', () => {
    test('is not overwritten', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
        const { of } = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' })
        const other = await pdfOfBars([{ id: 9 }, { id: 8 }])
        const fa = await getFileAccess()
        let done = false
        setFileAccess({
            ...fa,
            readBinary: async (root, rel) => {
                const b = await fa.readBinary(root, rel)
                if (rel === 'n2.pdf' && !done) {
                    done = true
                    writeFileSync(join(v, 'n.pdf'), other)
                }
                return b
            },
        })
        try {
            const err = await rewritePdfPages(v, 'n.pdf', [{ with: 1 }, { with: 2 }], { expect: of, with: { file: 'n2.pdf' } }).catch(e => e)
            expect((err as AppError).code).toBe('PDF_CHANGED')
            expect((err as AppError).message).toContain('while it was being saved')
            expect(Buffer.compare(readFileSync(join(v, 'n.pdf')), Buffer.from(other))).toBe(0)
        } finally {
            setFileAccess(fa)
        }
        expect(done).toBe(true)
    })
})

describe('a pdf whose page count is wrong is refused', () => {
    const three = [{ id: 1 }, { id: 2 }, { id: 3 }]
    for (const method of ['algorithm', 'ai'] as const)
        for (const side of ['n.pdf', 'n2.pdf'])
            test(`${method}, ${side}`, async () => {
                const v = await vault(three, three)
                writeFileSync(join(v, side), await withPageCount(readFileSync(join(v, side)), 2))
                let called = false
                const runTurn = async () => {
                    called = true
                    return '[]'
                }
                const err = await mergePdf(v, 'n.pdf', { file: 'n2.pdf' }, { method, deps: { installed, runTurn } }).catch(e => e)
                expect((err as AppError).code).toBe('PDF_UNREADABLE')
                expect((err as AppError).message).toBe(`${side} says it has 2 pages but holds 3, so it cannot be merged`)
                expect(called).toBe(false)
            })
})

describe('a stop that arrives first', () => {
    test('is kept for the run that starts on it', () => {
        stopMergeRun('early-1')
        const run = startMergeRun('early-1')
        expect(run.stopped()).toBe(true)
        expect(run.signal.aborted).toBe(true)
        expect(mergeRunProgress('early-1')).toEqual({ done: 0, total: 0 })
        endMergeRun('early-1')
        expect(startMergeRun('early-1').stopped()).toBe(false)
        endMergeRun('early-1')
    })

    test('ends the plan before any page goes to the ai', async () => {
        const v = await vault([{ id: 1 }], [{ id: 1 }])
        stopMergeRun('early-2')
        const run = startMergeRun('early-2')
        let called = false
        const runTurn = async () => {
            called = true
            return '[]'
        }
        const err = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', ...run, deps: { installed, runTurn } }).catch(e => e)
        expect((err as AppError).code).toBe('MERGE_STOPPED')
        expect(called).toBe(false)
        endMergeRun('early-2')
    })
})
