// core/src/pdfMerge.ts
// Merge a newer version of a PDF into the one in the vault: draw every page of both small as a map of
// its ink, match the pages (pdfMergePlan.ts), and either return the plan or write it through
// rewritePdfPages. Desktop and CLI only: pdf.js and @napi-rs/canvas draw the pages, so the iPad's
// in-process core never imports this module.
import { createCanvas } from '@napi-rs/canvas'
import { AppError } from './error'
import { getFileAccess } from './fileAccess'
import { inkSidecarFor, isPdfPath } from './fileKinds'
import { mergeMethodOf } from './drawing/mergeMethod'
import { parseDoc } from './drawing/model'
import { loadPdfjs, PdfjsCanvasFactory } from './drawing/pdfHighlightText'
import { pagesFingerprint, pdfBytesPageCount, rewritePdfPages, type PageSource, type WithPdf } from './pdfPages'
import {
    asMergeMethod,
    INK_H,
    INK_W,
    pageMatch,
    planFromMatches,
    planMerge,
    type MergeMethod,
    type MergeStep,
    type PageMatch,
} from './pdfMergePlan'
import type { AiMergeDeps } from './pdfMergeAi'
import type { MergeRunProgress } from './pdfMergeRuns'

/** Width a page is drawn at before it is averaged down to its ink map: five pixels a cell. */
const DRAW_W = 200
/** Radius, in drawn pixels, of the patch whose brightest pixel stands for the paper under a pixel:
 *  wider than a pen stroke, narrower than the shading across a photographed page. */
const PAPER_R = 8
/** Darkness below the paper, as a share of it, that is still paper: scan noise and faint grain. */
const PAPER_GRAIN = 0.12

type PdfjsPage = {
    getViewport(o: { scale: number }): { width: number; height: number }
    render(o: unknown): { promise: Promise<void> }
    cleanup(): void
}

/** What a page drawing reports: the page count once the PDF is open, then each page as it is drawn;
 *  `stopped` is asked before each page, and true ends the drawing with `MERGE_STOPPED`. */
export type InkHooks = {
    opened?: (pages: number) => void
    drew?: () => void
    stopped?: () => boolean
}

/** A turn of the event loop. pdf.js draws on this thread and its awaits settle as microtasks, and
 *  matching is plain arithmetic, so without one after each step the server answers nothing else
 *  (the progress poll, other panes) until the whole plan is made. */
const yieldTurn = () => new Promise(r => setTimeout(r, 0))

/** Every page of `bytes` as an INK_W x INK_H map of ink: how much darker than its paper each area is,
 *  so grey, shaded or cleaned-up scans of one page map alike. The page is stretched to the map. */
export async function pageInk(bytes: Uint8Array, hooks: InkHooks = {}): Promise<Float32Array[]> {
    const pdfjs = await loadPdfjs()
    const task = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        verbosity: 0,
        disableFontFace: true,
        useWorkerFetch: false,
        CanvasFactory: PdfjsCanvasFactory,
    })
    try {
        const doc = (await task.promise) as unknown as { numPages: number; getPage(n: number): Promise<PdfjsPage> }
        const out: Float32Array[] = []
        hooks.opened?.(doc.numPages)
        for (let n = 1; n <= doc.numPages; n++) {
            if (hooks.stopped?.()) throw new AppError('MERGE_STOPPED', 'the comparison was stopped', 409)
            const page = await doc.getPage(n)
            const vp = page.getViewport({ scale: DRAW_W / page.getViewport({ scale: 1 }).width })
            const w = Math.max(1, Math.ceil(vp.width))
            const h = Math.max(1, Math.ceil(vp.height))
            const canvas = createCanvas(w, h)
            const ctx = canvas.getContext('2d')
            ctx.fillStyle = '#fff'
            ctx.fillRect(0, 0, w, h)
            // annotations (highlights above all) are the reader's, not the page's: drawn, they would
            // make every highlighted page look written on
            await page.render({ canvasContext: ctx, viewport: vp, canvas, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise
            const px = ctx.getImageData(0, 0, w, h).data
            const grey = new Float32Array(w * h)
            for (let i = 0; i < w * h; i++) grey[i] = 0.299 * px[i * 4]! + 0.587 * px[i * 4 + 1]! + 0.114 * px[i * 4 + 2]!
            const paper = brightestNear(grey, w, h, PAPER_R)
            const sum = new Float32Array(INK_W * INK_H)
            const count = new Float32Array(INK_W * INK_H)
            for (let y = 0; y < h; y++) {
                const row = Math.min(INK_H - 1, Math.floor((y * INK_H) / h)) * INK_W
                for (let x = 0; x < w; x++) {
                    const i = y * w + x
                    const k = row + Math.min(INK_W - 1, Math.floor((x * INK_W) / w))
                    sum[k] += Math.max(0, (paper[i]! - grey[i]!) / Math.max(paper[i]!, 1) - PAPER_GRAIN)
                    count[k]++
                }
            }
            for (let k = 0; k < sum.length; k++) sum[k] = count[k] ? sum[k]! / count[k]! : 0
            out.push(sum)
            page.cleanup()
            hooks.drew?.()
            await yieldTurn()
        }
        return out
    } catch (e) {
        if (e instanceof AppError) throw e
        console.error('[pdf merge] drawing a page failed:', e)
        throw new AppError('PDF_UNREADABLE', 'cannot draw the pdf pages', 400)
    } finally {
        await (task as unknown as { destroy(): Promise<void> }).destroy().catch(() => {})
    }
}

/** Each pixel's brightest neighbour within `r` (a square), in two passes. */
function brightestNear(g: Float32Array, w: number, h: number, r: number): Float32Array {
    const t = new Float32Array(w * h)
    const o = new Float32Array(w * h)
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            let m = 0
            for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) m = Math.max(m, g[y * w + xx]!)
            t[y * w + x] = m
        }
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            let m = 0
            for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) m = Math.max(m, t[yy * w + x]!)
            o[y * w + x] = m
        }
    return o
}

export type MergePlan = {
    /** What matched the pages. */
    method: MergeMethod
    /** Fingerprint of the old pdf's pages as they were matched: a save made with it refuses when they changed. */
    of: string
    steps: MergeStep[]
    /** Pages in the merged pdf. */
    pages: number
    kept: number
    updated: number
    added: number
    /** Pages only the vault's copy has, kept where they were. */
    only: number
}


async function withBytes(root: string, w: WithPdf): Promise<Uint8Array> {
    if (!w || typeof w !== 'object') throw new AppError('EINVAL', 'with must be a file or data', 400)
    if ('data' in w) {
        if (typeof w.data !== 'string' || typeof w.name !== 'string' || !isPdfPath(w.name))
            throw new AppError('EINVAL', 'the newer version must be a pdf', 400)
        return Uint8Array.from(atob(w.data.replace(/^data:[^,]*,/, '')), c => c.charCodeAt(0))
    }
    if (typeof w.file !== 'string' || !isPdfPath(w.file)) throw new AppError('EINVAL', 'the newer version must be a pdf', 400)
    const fa = await getFileAccess()
    const b = await fa.readBinary(root, w.file).catch(() => null)
    if (!b) throw new AppError('ENOENT', `no such file: ${w.file}`, 404)
    return b
}

export type PlanOptions = {
    /** What matches the pages; absent: the PDF's own, else the vault's `pdfMerge.method` setting. */
    method?: MergeMethod
    /** Steps done so far, after each one: a page of either PDF drawn, or an old page matched against
     *  the newer ones; `total` is 0 until both PDFs are open. */
    onProgress?: (p: MergeRunProgress) => void
    /** Asked before each page: true stops the plan with `MERGE_STOPPED`. */
    stopped?: () => boolean
    /** Aborted by a stop: ends the turn the ai method waits on. */
    signal?: AbortSignal
    /** What the ai method runs its turns with; tests inject a fake. */
    deps?: AiMergeDeps
}

/** What matches the pages of a merge into `rel` when the caller names no method: the one picked for this
 *  PDF in the app (its `.draw` sidecar), else the vault's `pdfMerge.method` setting. The settings reader
 *  is loaded on demand: it is bound to Bun. */
export async function defaultMergeMethod(root: string, rel: string): Promise<MergeMethod> {
    let fallback: MergeMethod = 'algorithm'
    try {
        const { readSettings } = await import('./settings')
        fallback = asMergeMethod(((await readSettings(root))?.data?.pdfMerge as { method?: unknown } | undefined)?.method)
    } catch {
        // no settings to read: the algorithm
    }
    try {
        const fa = await getFileAccess()
        return mergeMethodOf(parseDoc(await fa.readNote(root, inkSidecarFor(rel))), fallback)
    } catch {
        // no sidecar, or one that cannot be read
        return fallback
    }
}

/** Which old page of `rel` each page of the newer version `w` is, kept or updated, and which pages are
 *  added. With no page in common, every old page stays and the newer pages are added after them. */
export async function planPdfMerge(root: string, rel: string, w: WithPdf, opts: PlanOptions = {}): Promise<MergePlan> {
    if (!isPdfPath(rel)) throw new AppError('EINVAL', `not a pdf: ${rel}`, 400)
    if (opts.stopped?.()) throw new AppError('MERGE_STOPPED', 'the comparison was stopped', 409)
    const fa = await getFileAccess()
    const mine = await fa.readBinary(root, rel).catch(() => null)
    if (!mine) throw new AppError('ENOENT', `no such file: ${rel}`, 404)
    const of = await pagesFingerprint(mine, rel)
    const method = opts.method ?? (await defaultMergeMethod(root, rel))
    if (method === 'ai') {
        // loaded only now: the iPad's in-process core never reaches the ai matcher
        const ai = await import('./pdfMergeAi')
        const other = (w as { file?: unknown } | undefined)?.file
        await ai.refuseHiddenFromAi(root, typeof other === 'string' ? [rel, other] : [rel])
        const settings = await ai.readMergeSettings(root)
        const theirs = await withBytes(root, w)
        // the reader's page count and the rewrite's must agree, or the plan names pages the write never sees
        const aiMine = await ai.pdfPageCount(mine)
        const aiTheirs = await ai.pdfPageCount(theirs)
        await checkCount(rel, mine, aiMine)
        await checkCount(newerName(w), theirs, aiTheirs)
        const answers = await ai.aiMatchPages(
            mine,
            theirs,
            {
                target: { provider: settings.provider, model: settings.model, chatProvider: settings.chatProvider },
                signal: opts.signal,
                stopped: opts.stopped,
            },
            opts.deps,
        )
        await checkCount(newerName(w), theirs, answers.length)
        return summary('ai', of, planFromMatches(answers, aiMine))
    }
    // The steps are every page of both PDFs drawn (both at once), then each old page matched against
    // every newer one, which takes about as long as drawing a page; known once both are open.
    const counts: (number | undefined)[] = [undefined, undefined]
    let done = 0
    const report = () => {
        const total = counts[0] !== undefined && counts[1] !== undefined ? 2 * counts[0] + counts[1] : 0
        opts.onProgress?.({ done, total })
    }
    const hooks = (side: 0 | 1): InkHooks => ({
        opened: n => {
            counts[side] = n
            report()
        },
        drew: () => {
            done++
            report()
        },
        stopped: opts.stopped,
    })
    // both files are read before either is drawn, so a drawing that stops early always has a listener
    const theirs = await withBytes(root, w)
    const [a, b] = await Promise.all([pageInk(mine, hooks(0)), pageInk(theirs, hooks(1))])
    const scores: PageMatch[][] = []
    for (const g of a) {
        if (opts.stopped?.()) throw new AppError('MERGE_STOPPED', 'the comparison was stopped', 409)
        scores.push(b.map(h => pageMatch(g, h)))
        done++
        report()
        await yieldTurn()
    }
    await checkCount(rel, mine, a.length)
    await checkCount(newerName(w), theirs, b.length)
    return summary('algorithm', of, planMerge(scores, b.length))
}

const newerName = (w: WithPdf) => ('file' in w ? w.file : w.name)

/** A pdf whose `/Count` is wrong is drawn with one page count and rewritten with another: refuse it. */
async function checkCount(name: string, bytes: Uint8Array, planned: number) {
    const held = await pdfBytesPageCount(bytes, name)
    if (held !== planned)
        throw new AppError('PDF_UNREADABLE', `${name} says it has ${planned} pages but holds ${held}, so it cannot be merged`, 400)
}

function summary(method: MergeMethod, of: string, steps: MergeStep[]): MergePlan {
    const count = (k: MergeStep['kind']) => steps.filter(s => s.kind === k).length
    return { method, of, steps, pages: steps.length, kept: count('keep'), updated: count('update'), added: count('add'), only: count('only') }
}

/** The rewrite order a plan stands for (1-based pages, as rewritePdfPages takes them). */
export function mergeOrder(steps: MergeStep[]): PageSource[] {
    return steps.map(s =>
        s.kind === 'only'
            ? { page: s.page + 1 }
            : s.kind === 'keep'
              ? { with: s.from + 1, marksOf: s.page + 1, textOf: s.page + 1 }
              : s.kind === 'update'
              ? { with: s.from + 1, marksOf: s.page + 1 }
              : { with: s.from + 1 },
    )
}

/** Plan the merge and write it: `rel` then holds the merged pages. */
export async function mergePdf(
    root: string,
    rel: string,
    w: WithPdf,
    opts: PlanOptions & { mark?: (paths: string[]) => void } = {},
): Promise<MergePlan> {
    // the newer vault file is read again by the rewrite; if it changed during the plan, the plan names pages that are gone
    const other = (w as { file?: unknown } | undefined)?.file
    const fa = await getFileAccess()
    const readOther = async () => (typeof other === 'string' ? await fa.readBinary(root, other).catch(() => null) : null)
    const before = await readOther()
    const plan = await planPdfMerge(root, rel, w, opts)
    const after = await readOther()
    const same = before === after || (before && after && before.length === after.length && before.every((x, i) => x === after[i]))
    if (!same) throw new AppError('PDF_CHANGED', `${other} changed while its pages were matched, so nothing was saved; merge again`, 409)
    await rewritePdfPages(root, rel, mergeOrder(plan.steps), { mark: opts.mark, with: w, expect: plan.of })
    return plan
}
