// core/test/pdfMerge.test.ts — merging a newer version of a PDF: pages drawn as ink with pdf.js and
// matched, the plan, and the write (every page takes the newer picture; kept pages keep their text and
// marks, updated pages their marks but not their text, new pages arrive empty).
import { describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mergeEvidence, mergeOrder, mergePdf, pageLooks, planPdfMerge } from '../src/pdfMerge'
import { ADDED_MIN, planMerge } from '../src/pdfMergePlan'
import { addedInk, newPage, oldPage, pageLikeness, type PageLook } from '../src/pdfPageLikeness'
import { rewritePdfPages } from '../src/pdfPages'
import { applyPdfHighlightEdits, readPdfHighlights } from '../src/drawing/pdfHighlights'
import { emptyDoc, parseDoc, serializeDoc } from '../src/drawing/model'
import { readTranscript } from '../src/transcript'
import { AppError } from '../src/error'
import { makeVault, tempDir } from './helpers'
import { createServer } from '../src/server'
import { createLocalBackend } from '../src/localBackend'
import { readRunRecords } from '../src/runRegistry'
import { mergeRunProgress, startMergeRun, stopMergeRun } from '../src/pdfMergeRuns'
import { BACKENDS } from '../src/agentBackends/catalog'
import { pdfOfBars, pdfOfWidths, type BarPage } from './pdfFixtures'
import { agentFetch, ownerFetch } from './support/ownerFetch'

process.env.BISMUTH_RUN_DIR ??= tempDir('bismuth-pdfmerge-run-')

const pdf = pdfOfBars
type Spec = BarPage
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')

const COMPANION = ['---', 'transcribed: ai', '---', '<!-- bismuth:transcript:start -->', '### Page 1', '', 'one', '', '### Page 2', '', 'two', '', '### Page 3', '', 'three', '<!-- bismuth:transcript:end -->', ''].join('\n')

async function vault(old: Spec[], next: Spec[]) {
    const doc = { ...emptyDoc(), pages: old.map((_, n) => ({ strokes: [{ t: 'pen', c: '#000', w: 2, pts: [n + 1, n + 1, 255] }] })), bookmarks: [{ id: 'b3', page: 2, label: 'three' }] }
    const v = makeVault({ 'n.pdf.md': COMPANION, 'n.pdf.draw': serializeDoc(doc as never) })
    writeFileSync(join(v, 'n.pdf'), await pdf(old))
    writeFileSync(join(v, 'n2.pdf'), await pdf(next))
    return v
}

const like = (a: PageLook, b: PageLook) => pageLikeness(oldPage(a), newPage(b), 4)

describe('drawn pages compared', () => {
    test('the same page reframed is alike with nothing added, a line written on adds ink', async () => {
        const [a, moved, written] = await pageLooks(await pdf([{ id: 1 }, { id: 1, shift: 8 }, { id: 1, extra: true }]))
        expect(like(a!, moved!)).toBeGreaterThan(0.8)
        expect(addedInk(a!.ink, moved!.ink)).toBeLessThan(ADDED_MIN)
        expect(like(a!, written!)).toBeGreaterThan(0.8)
        expect(addedInk(a!.ink, written!.ink)).toBeGreaterThanOrEqual(ADDED_MIN)
    })
})

describe('planPdfMerge', () => {
    test('every page photographed again, the last one written on, and a page appended', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: 1, shift: 6 }, { id: 2, shift: 6 }, { id: 3, shift: 6, extra: true }, { id: 4 }])
        const plan = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' })
        expect(plan.steps).toEqual([
            { kind: 'keep', page: 0, from: 0 },
            { kind: 'keep', page: 1, from: 1 },
            { kind: 'update', page: 2, from: 2 },
            { kind: 'add', from: 3 },
        ])
        expect([plan.pages, plan.kept, plan.updated, plan.added, plan.only]).toEqual([4, 2, 1, 1, 0])
    })

    test('with no page in common, every old page stays and the newer pages go after them', async () => {
        // the newer pages are blank: nothing on them is like the old pages
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }])
        writeFileSync(join(v, 'n2.pdf'), await pdfOfWidths([400, 400, 400]))
        const plan = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' })
        expect(plan.steps).toEqual([
            { kind: 'only', page: 0 },
            { kind: 'only', page: 1 },
            { kind: 'add', from: 0 },
            { kind: 'add', from: 1 },
            { kind: 'add', from: 2 },
        ])
        expect([plan.kept, plan.updated]).toEqual([0, 0])
    })

    test('picked bytes plan the same as a vault file', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }, { id: 5 }])
        const plan = await planPdfMerge(v, 'n.pdf', { data: b64(readFileSync(join(v, 'n2.pdf'))), name: 'n v2.pdf' })
        expect(plan.added).toBe(1)
        expect(mergeOrder(plan.steps)).toEqual([{ with: 1, marksOf: 1, textOf: 1 }, { with: 2, marksOf: 2, textOf: 2 }, { with: 3 }])
    })
})

describe('mergePdf', () => {
    test('every page is the newer picture; kept pages keep text and marks, an updated page its marks, a new page nothing', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: 1 }, { id: 2 }, { id: 3, extra: true }, { id: 4 }])
        const path = join(v, 'n.pdf')
        const hl = { id: 'h', c: '#ffee00', rects: [{ x: 100, y: 100, w: 200, h: 20 }] }
        writeFileSync(path, await applyPdfHighlightEdits(readFileSync(path), { add: [{ page: 0, highlight: hl }, { page: 2, highlight: hl }], remove: [] }))

        await mergePdf(v, 'n.pdf', { file: 'n2.pdf' })

        const merged = readFileSync(path)
        const got = await pageLooks(merged)
        const want = await pageLooks(readFileSync(join(v, 'n2.pdf')))
        expect(got.map((g, i) => like(want[i]!, g) > 0.99)).toEqual([true, true, true, true])

        const hls = await readPdfHighlights(merged)
        expect(hls.pages.map(p => p.length)).toEqual([1, 0, 1, 0])
        expect(hls.pages[2]![0]!.rects[0]!.x).toBeCloseTo(100, 0)

        const draw = parseDoc(readFileSync(join(v, 'n.pdf.draw'), 'utf8'))
        expect(draw.pages.map(p => p.strokes[0]?.pts[0] ?? -1)).toEqual([1, 2, 3, -1])
        expect(draw.bookmarks).toEqual([{ id: 'b3', page: 2, label: 'three' }])

        expect(readTranscript(readFileSync(join(v, 'n.pdf.md'), 'utf8'))).toEqual([
            { page: 1, text: 'one' },
            { page: 2, text: 'two' },
        ])
    })

    test('a with page out of range is refused before anything is written', async () => {
        const v = await vault([{ id: 1 }], [{ id: 1 }])
        const before = readFileSync(join(v, 'n.pdf'))
        const err = await rewritePdfPages(v, 'n.pdf', [{ page: 1 }, { with: 3 }], { with: { file: 'n2.pdf' } }).catch(e => e)
        expect((err as AppError).message).toBe('the with pdf has no page 3 (it has 1)')
        expect(readFileSync(join(v, 'n.pdf')).equals(before)).toBe(true)
    })
})

describe('progress and stopping', () => {
    test('the plan counts each page of both pdfs drawn, then compared, the total once both are open', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }, { id: 3 }])
        const seen: { done: number; total: number }[] = []
        await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, { onProgress: p => seen.push(p) })
        // 2 + 3 pages drawn, then the 3 newer pages compared and the 2 old ones looked at closer
        expect(seen.at(-1)).toEqual({ done: 10, total: 10 })
        expect(seen.map(p => p.done)).toEqual([...seen.map(p => p.done)].sort((a, b) => a - b))
        expect(seen.filter(p => p.total > 0).every(p => p.total === 10)).toBe(true)
    })

    test('a run asked to stop ends with MERGE_STOPPED before drawing every page', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: 1 }, { id: 2 }, { id: 3 }])
        const run = startMergeRun('r1')
        let drawn = 0
        const err = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, {
            onProgress: p => {
                run.onProgress(p)
                drawn = p.done
                if (p.done === 1) stopMergeRun('r1')
            },
            stopped: run.stopped,
        }).catch(e => e)
        expect((err as AppError).code).toBe('MERGE_STOPPED')
        expect(drawn).toBeLessThan(9)
        expect(mergeRunProgress('r1').done).toBe(drawn)
    })

    test('an unknown run reads as nothing drawn', () => {
        expect(mergeRunProgress('nope')).toEqual({ done: 0, total: 0 })
    })
})

describe('routes', () => {
    test('POST /pdf/merge/plan plans, POST /pdf/pages with the bytes writes it, a hidden newer file is refused', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2, extra: true }, { id: 3 }])
        writeFileSync(join(v, 'secret.pdf'), readFileSync(join(v, 'n2.pdf')))
        writeFileSync(join(v, 'secret.pdf.md'), '---\nvisibility: hidden\n---\n')
        const server = createServer({ vault: v, port: 0 })
        try {
            const token = readRunRecords().find(r => r.vault === v)?.token ?? ''
            const call = (path: string, body: unknown, restricted = false) =>
                (restricted ? agentFetch : ownerFetch)(`http://localhost:${server.port}${path}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', ...(restricted ? {} : { 'X-Bismuth-Token': token }) },
                    body: JSON.stringify(body),
                })
            const w = { data: b64(readFileSync(join(v, 'n2.pdf'))), name: 'n2.pdf' }
            const res = await call('/pdf/merge/plan', { file: 'n.pdf', with: w })
            expect(res.status).toBe(200)
            const plan = (await res.json()) as { steps: unknown[]; updated: number; added: number }
            expect([plan.updated, plan.added]).toEqual([1, 1])
            // a run with an id is forgotten once its plan returns; stopping an unknown run is harmless
            expect(await call('/pdf/merge/plan', { file: 'n.pdf', with: w, id: 'run-1' }).then(r => r.status)).toBe(200)
            expect(await (await call('/pdf/merge/progress', { id: 'run-1' })).json()).toEqual({ done: 0, total: 0 })
            expect((await call('/pdf/merge/stop', { id: 'run-1' })).status).toBe(200)
            expect((await call('/pdf/merge/progress', {})).status).toBe(400)
            expect((await call('/pdf/merge/plan', { file: 'n.pdf', with: { file: 'secret.pdf' } }, true)).status).toBe(403)
            expect((await call('/pdf/merge/plan', { file: 'n.pdf', with: { file: 'n.pdf.md' } })).status).toBe(400)

            const order = mergeOrder(plan.steps as never)
            const wrote = await call('/pdf/pages', { file: 'n.pdf', order, with: w })
            expect(wrote.status).toBe(200)
            expect(await wrote.json()).toMatchObject({ pages: 3 })
            expect(readTranscript(readFileSync(join(v, 'n.pdf.md'), 'utf8')).map(p => p.page)).toEqual([1])
        } finally {
            server.stop(true)
        }
    })

    test('the in-process backend writes a merge order but cannot plan one', async () => {
        const v = await vault([{ id: 1 }], [{ id: 1 }, { id: 2 }])
        const be = createLocalBackend({ vault: v } as Parameters<typeof createLocalBackend>[0])
        const err = await be.dispatch('POST', '/pdf/merge/plan', { file: 'n.pdf', with: { file: 'n2.pdf' } }).catch(e => e)
        expect((err as AppError).code).toBe('MERGE_UNAVAILABLE')
        expect(await be.dispatch('POST', '/pdf/merge/progress', { id: 'x' })).toEqual({ done: 0, total: 0 })
        expect(await be.dispatch('POST', '/pdf/pages', { file: 'n.pdf', order: [{ page: 1 }, { with: 2 }], with: { file: 'n2.pdf' } })).toMatchObject({ pages: 2 })
    })
})

describe('the server while a plan runs', () => {
    test('a request due after the first page is drawn is answered before the last one', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: 1 }, { id: 2 }, { id: 3 }])
        let doneWhenAnswered = -1
        let done = 0
        await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, {
            onProgress: p => {
                done = p.done
                if (p.done === 1) setTimeout(() => (doneWhenAnswered = done), 0)
            },
        })
        expect(doneWhenAnswered).toBeGreaterThan(0)
        expect(doneWhenAnswered).toBeLessThan(9)
    })
})

describe('the ai method', () => {
    // every backend counts as installed: `auto` picks whichever the chat provider default names
    const installed = () => Object.keys(BACKENDS)
    const answer = (a: { new: number; old: number | null; changed?: boolean }[]) => async () => JSON.stringify(a)

    test('a merge whose answers move a page, leave one out and add one keeps each old page marks on its merged page', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: 3 }, { id: 1 }, { id: 9 }])
        const path = join(v, 'n.pdf')
        const hl = (x: number) => ({ id: `h${x}`, c: '#ffee00', rects: [{ x, y: 100, w: 60, h: 20 }] })
        writeFileSync(path, await applyPdfHighlightEdits(readFileSync(path), { add: [{ page: 0, highlight: hl(100) }, { page: 1, highlight: hl(150) }, { page: 2, highlight: hl(200) }], remove: [] }))

        // newer page 1 is old page 3, newer page 2 is old page 1, newer page 3 is new; old page 2 is left out
        const plan = await mergePdf(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', deps: { installed, runTurn: answer([{ new: 1, old: 3, changed: false }, { new: 2, old: 1, changed: false }, { new: 3, old: null }]) } })
        expect(plan.method).toBe('ai')
        expect([plan.pages, plan.kept, plan.updated, plan.added, plan.only]).toEqual([4, 2, 0, 1, 1])
        expect(plan.steps).toEqual([
            { kind: 'keep', page: 2, from: 0 },
            { kind: 'keep', page: 0, from: 1 },
            { kind: 'only', page: 1 },
            { kind: 'add', from: 2 },
        ])

        const merged = readFileSync(path)
        const hls = await readPdfHighlights(merged)
        expect(hls.pages.map(p => p.map(h => Math.round(h.rects[0]!.x)))).toEqual([[200], [100], [150], []])
        const draw = parseDoc(readFileSync(join(v, 'n.pdf.draw'), 'utf8'))
        expect(draw.pages.map(p => p.strokes[0]?.pts[0] ?? -1)).toEqual([3, 1, 2, -1])
        expect(draw.bookmarks).toEqual([{ id: 'b3', page: 0, label: 'three' }])
        expect(readTranscript(readFileSync(join(v, 'n.pdf.md'), 'utf8'))).toEqual([
            { page: 1, text: 'three' },
            { page: 2, text: 'one' },
            { page: 3, text: 'two' },
        ])
    })

    test('a changed page is updated: it keeps its marks but its text is read again', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
        const plan = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', deps: { installed, runTurn: answer([{ new: 1, old: 1, changed: false }, { new: 2, old: 2, changed: true }]) } })
        expect(plan.steps).toEqual([{ kind: 'keep', page: 0, from: 0 }, { kind: 'update', page: 1, from: 1 }])
    })

    test('the setting picks the method when none is given, and the plan says which ran', async () => {
        const v = await vault([{ id: 1 }], [{ id: 1 }])
        writeFileSync(join(v, '.settings'), 'pdfMerge:\n  method: ai\n')
        const plan = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, { deps: { installed, runTurn: answer([{ new: 1, old: 1, changed: false }]) } })
        expect(plan.method).toBe('ai')
        // an explicit method beats the setting
        expect((await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'algorithm' })).method).toBe('algorithm')
    })

    test('a turn that fails leaves the pdf, its companion and its .draw byte for byte as they were', async () => {
        const v = await vault([{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
        const files = ['n.pdf', 'n.pdf.md', 'n.pdf.draw']
        const before = files.map(f => readFileSync(join(v, f)))
        const err = await mergePdf(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', deps: { installed, runTurn: async () => { throw new Error('logged out') } } }).catch(e => e)
        expect((err as AppError).message).toBe('logged out')
        expect(files.map(f => readFileSync(join(v, f)).equals(before[files.indexOf(f)]!))).toEqual([true, true, true])
    })

    test('a file hidden from ai is refused for ai on either channel, its companion counts, the algorithm is unaffected', async () => {
        const v = await vault([{ id: 1 }], [{ id: 1 }])
        writeFileSync(join(v, 'secret.pdf'), readFileSync(join(v, 'n2.pdf')))
        writeFileSync(join(v, 'secret.pdf.md'), '---\nvisibility: hidden\n---\n')
        const deps = { installed, runTurn: answer([{ new: 1, old: 1, changed: false }]) }
        const err = await planPdfMerge(v, 'n.pdf', { file: 'secret.pdf' }, { method: 'ai', deps }).catch(e => e)
        expect([(err as AppError).statusCode, (err as AppError).message]).toEqual([403, 'secret.pdf is hidden from ai; the algorithm can match it'])
        writeFileSync(join(v, 'n.pdf.md'), '---\nvisibility: chat-only\n---\n')
        expect(((await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', deps }).catch(e => e)) as AppError).statusCode).toBe(403)
        expect((await planPdfMerge(v, 'n.pdf', { file: 'secret.pdf' }, { method: 'algorithm' })).method).toBe('algorithm')
    })

    test('stopping a run ends its ai turn with MERGE_STOPPED in under a second', async () => {
        const v = await vault([{ id: 1 }], [{ id: 1 }])
        const run = startMergeRun('ai-run')
        const runTurn = (t: { signal?: AbortSignal }) => new Promise<string>((_, reject) => t.signal?.addEventListener('abort', () => reject(new Error('turn stopped'))))
        setTimeout(() => stopMergeRun('ai-run'), 150)
        const t0 = Date.now()
        const err = await planPdfMerge(v, 'n.pdf', { file: 'n2.pdf' }, { method: 'ai', ...run, deps: { installed, runTurn } }).catch(e => e)
        expect((err as AppError).code).toBe('MERGE_STOPPED')
        expect(Date.now() - t0).toBeLessThan(1000)
    })

    test('POST /pdf/merge/plan refuses a method that is neither algorithm nor ai', async () => {
        const v = await vault([{ id: 1 }], [{ id: 1 }])
        const server = createServer({ vault: v, port: 0 })
        try {
            const token = readRunRecords().find(r => r.vault === v)?.token ?? ''
            const res = await ownerFetch(`http://localhost:${server.port}/pdf/merge/plan`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'X-Bismuth-Token': token },
                body: JSON.stringify({ file: 'n.pdf', with: { file: 'n2.pdf' }, method: 'magic' }),
            })
            expect(res.status).toBe(400)
            const ok = await ownerFetch(`http://localhost:${server.port}/pdf/merge/plan`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'X-Bismuth-Token': token },
                body: JSON.stringify({ file: 'n.pdf', with: { file: 'n2.pdf' }, method: 'algorithm' }),
            })
            expect(((await ok.json()) as { method: string }).method).toBe('algorithm')
        } finally {
            server.stop(true)
        }
    })
})

describe('typed pages', () => {
    const WORDS = 'the river bank holds many small stones while early settlers carried water over long winding paths through quiet valleys and measured every season by the colour of grass'.split(' ')
    /** Each page its own text, light body type set full or a few lines at `at`, or nothing for `_`. */
    const typed = async (pages: (number | '_')[], lines = 46, from = 720) => {
        const { PDFDocument, StandardFonts } = await import('pdf-lib')
        const doc = await PDFDocument.create()
        const font = await doc.embedFont(StandardFonts.TimesRoman)
        for (const p of pages) {
            const page = doc.addPage([612, 792])
            if (p === '_') continue
            let at = p * 7919
            for (let l = 0; l < lines; l++) {
                const words: string[] = []
                while (words.join(' ').length < 80) words.push(WORDS[(at = (at * 1103515245 + 12345) & 0x7fffffff) % WORDS.length]!)
                page.drawText(words.join(' '), { x: 72, y: from - l * 14, size: 11.5, font })
            }
        }
        return doc.save()
    }
    const plan = async (a: Uint8Array, b: Uint8Array) =>
        planMerge(await mergeEvidence(await pageLooks(a), await pageLooks(b))).map(s =>
            s.kind === 'add' ? `+${s.from}` : s.kind === 'only' ? `~${s.page}` : `${s.kind === 'keep' ? '=' : '>'}${s.page}:${s.from}`,
        )

    test('light type is not taken for an empty page: other pages never replace it', async () => {
        expect(await plan(await typed([1, 2, 3]), await typed([6, 7, 8]))).toEqual(['~0', '~1', '~2', '+0', '+1', '+2'])
        expect(await plan(await typed([1, 2, 3]), await typed([1, 4, 2, 3]))).toEqual(['=0:0', '+1', '=1:2', '=2:3'])
    })

    test('a few lines at the foot are a page too', async () => {
        expect(await plan(await typed([1, 2], 2, 50), await typed([1, 5], 2, 50))).toEqual(['=0:0', '~1', '+1'])
    })

    test('copies of one form merge with an unchanged copy of themselves', async () => {
        const pdf = await typed([9, 9, 9, 4])
        expect(await plan(pdf, pdf)).toEqual(['=0:0', '=1:1', '=2:2', '=3:3'])
    })

    test('a page with next to nothing on it is not taken for an empty one', async () => {
        const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
        const faint = async (text: string, shade: number) => {
            const doc = await PDFDocument.load(await typed([1, '_', 2]))
            const font = await doc.embedFont(StandardFonts.TimesRoman)
            doc.getPage(1).drawText(text, { x: 200, y: 400, size: 11.5, font, color: rgb(shade, shade, shade) })
            return doc.save()
        }
        for (const old of [await faint('x = 4', 0), await faint('a whole sentence in pale grey', 0.86)])
            expect(await plan(old, await typed([1, '_', 2]))).toEqual(['=0:0', '~1', '+1', '=2:2'])
    })

    test('an empty page is never replaced by a written one', async () => {
        expect(await plan(await typed([1, '_', 2]), await typed([1, 3, 2]))).toEqual(['=0:0', '~1', '+1', '=2:2'])
        expect(await plan(await typed([1, '_', 2]), await typed([1, '_', 2]))).toEqual(['=0:0', '=1:1', '=2:2'])
    })
})
