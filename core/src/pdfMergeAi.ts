// core/src/pdfMergeAi.ts
// Match the pages of a newer version of a PDF to the old one with an agent backend: each PDF becomes
// labelled contact sheets, the backend reads them in headless turns and says which old page each newer
// page is (pdfMergePlan.ts turns the answers into steps). Desktop and CLI only, and loaded by
// pdfMerge.ts only when the ai method runs.
import { createCanvas } from '@napi-rs/canvas'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { aiEngine, turnOn, type AiDeps } from './aiTurn'
import { runHeadlessTurn, TURN_ASKED, TURN_FAILED, TURN_TIMED_OUT, type HeadlessTurn } from './chatProviders/headlessTurn'
import { loadPdfjs, PdfjsCanvasFactory } from './drawing/pdfHighlightText'
import { AppError } from './error'
import { companionPathFor } from './fileKinds'
import { asMergeMethod, type MergeMethod, type PageAnswer } from './pdfMergePlan'
import { DEFAULTS } from './schema/settingsSchema'
import type { AiTarget } from './transcribe'

/** Contact sheet geometry, measured to read well for a backend: 3 columns by 2 rows, a cell 400 px wide
 *  with 620 px for the page under a 34 px bar naming it. */
const COLS = 3
const PER_SHEET = 6
const CELL_W = 400
const PAGE_H = 620
const BAR_H = 34
const SHEET_W = COLS * CELL_W
const SHEET_H = (PER_SHEET / COLS) * (BAR_H + PAGE_H)
const JPEG_QUALITY = 82
/** Tokens one sheet takes. */
const SHEET_TOKENS = 2_100
/** Images a backend takes in one turn: 60 sheets are about 125k tokens of a 200k context. A local model
 *  takes as many as its loaded window holds. */
const MAX_IMAGES = 60
/** Base64 bytes of images a backend accepts in one turn. */
const MAX_BASE64 = 24 * 1024 * 1024
/** A turn reading dozens of sheets takes minutes. */
const TURN_TIMEOUT_MS = 600_000

type Page = {
    getViewport(o: { scale: number }): { width: number; height: number }
    render(o: unknown): { promise: Promise<void> }
    cleanup(): void
}
type Doc = { numPages: number; getPage(n: number): Promise<Page> }
type Sheet = { data: string; pages: number[] }

export type AiMergeDeps = AiDeps

export type AiMergeOpts = {
    target: AiTarget
    signal?: AbortSignal
    /** Asked before each page is drawn: true stops the match with `MERGE_STOPPED`. */
    stopped?: () => boolean
}

export type MergeSettings = { method: MergeMethod; provider: string; model: string; chatProvider: unknown }

/** The vault's `pdfMerge` settings over the schema defaults. Loads the settings reader on demand,
 *  because it is bound to Bun. */
export async function readMergeSettings(root: string): Promise<MergeSettings> {
    const d = (DEFAULTS as unknown as { pdfMerge: Omit<MergeSettings, 'chatProvider'> }).pdfMerge
    let data: Record<string, unknown> = {}
    try {
        const { readSettings } = await import('./settings')
        data = (await readSettings(root))?.data ?? {}
    } catch {
        // no settings reader here: the defaults stand
    }
    const t = (data.pdfMerge ?? {}) as Record<string, unknown>
    const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback)
    return {
        method: asMergeMethod(t.method ?? d.method),
        provider: str(t.provider, d.provider),
        model: str(t.model, d.model),
        chatProvider: (data.chat as { provider?: unknown } | undefined)?.provider ?? (DEFAULTS as unknown as { chat: { provider: string } }).chat.provider,
    }
}

/** Refuse the ai method for a vault file hidden from ai on either channel (chat, daemon), the file or its
 *  companion; a vault whose visibility cannot be told refuses too. The algorithm reads nothing out. */
export async function refuseHiddenFromAi(root: string, files: string[]): Promise<void> {
    const { buildDenyPaths, isDeniedPath } = await import('./visibility')
    let deny: Awaited<ReturnType<typeof buildDenyPaths>>
    try {
        const [chat, daemon] = await Promise.all([buildDenyPaths(root, 'chat'), buildDenyPaths(root, 'daemon')])
        deny = [...chat, ...daemon]
    } catch {
        throw new AppError('FORBIDDEN', 'cannot tell what is hidden from ai, so ai cannot read this pdf; the algorithm can match it', 403)
    }
    for (const f of files)
        if (isDeniedPath(deny, f) || isDeniedPath(deny, companionPathFor(f)))
            throw new AppError('FORBIDDEN', `${f} is hidden from ai; the algorithm can match it`, 403)
}

const yieldTurn = () => new Promise(r => setTimeout(r, 0))
const stoppedError = () => new AppError('MERGE_STOPPED', 'the comparison was stopped', 409)

async function openPdf(bytes: Uint8Array) {
    const pdfjs = await loadPdfjs()
    const task = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        verbosity: 0,
        disableFontFace: true,
        useWorkerFetch: false,
        CanvasFactory: PdfjsCanvasFactory,
    })
    const destroy = () => (task as unknown as { destroy(): Promise<void> }).destroy().catch(() => {})
    try {
        const doc = (await task.promise) as unknown as Doc
        return { pdfjs, doc, close: destroy }
    } catch (e) {
        await destroy()
        console.error('[pdf merge] opening a pdf failed:', e)
        throw new AppError('PDF_UNREADABLE', 'cannot draw the pdf pages', 400)
    }
}

/** How many pages `bytes` has. */
export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
    const open = await openPdf(bytes)
    try {
        return open.doc.numPages
    } finally {
        await open.close()
    }
}

/** Every page of `doc` on contact sheets, six to a sheet, each cell labelled `<label> <page>` on a black
 *  bar with the page fitted whole on white. Annotations are the reader's, not the page's: not drawn. */
async function drawSheets(
    pdfjs: Awaited<ReturnType<typeof loadPdfjs>>,
    doc: Doc,
    label: string,
    gone: () => boolean,
): Promise<Sheet[]> {
    const sheets: Sheet[] = []
    try {
        for (let first = 1; first <= doc.numPages; first += PER_SHEET) {
            const sheet = createCanvas(SHEET_W, SHEET_H)
            const ctx = sheet.getContext('2d')
            ctx.fillStyle = '#fff'
            ctx.fillRect(0, 0, SHEET_W, SHEET_H)
            const pages: number[] = []
            for (let k = 0; k < PER_SHEET && first + k <= doc.numPages; k++) {
                if (gone()) throw stoppedError()
                const n = first + k
                const page = await doc.getPage(n)
                const base = page.getViewport({ scale: 1 })
                const vp = page.getViewport({ scale: Math.min(CELL_W / base.width, PAGE_H / base.height) })
                const w = Math.max(1, Math.min(CELL_W, Math.ceil(vp.width)))
                const h = Math.max(1, Math.min(PAGE_H, Math.ceil(vp.height)))
                const canvas = createCanvas(w, h)
                const pc = canvas.getContext('2d')
                pc.fillStyle = '#fff'
                pc.fillRect(0, 0, w, h)
                await page.render({ canvasContext: pc, viewport: vp, canvas, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise
                const x = (k % COLS) * CELL_W
                const y = Math.floor(k / COLS) * (BAR_H + PAGE_H)
                ctx.fillStyle = '#000'
                ctx.fillRect(x, y, CELL_W, BAR_H)
                ctx.fillStyle = '#fff'
                ctx.font = 'bold 22px sans-serif'
                ctx.textBaseline = 'middle'
                ctx.fillText(`${label} ${n}`, x + 10, y + BAR_H / 2)
                ctx.drawImage(canvas, x + Math.floor((CELL_W - w) / 2), y + BAR_H + Math.floor((PAGE_H - h) / 2))
                page.cleanup()
                pages.push(n)
                await yieldTurn()
            }
            sheets.push({ data: sheet.toBuffer('image/jpeg', JPEG_QUALITY).toString('base64'), pages })
        }
    } catch (e) {
        if (e instanceof AppError) throw e
        console.error('[pdf merge] drawing a page failed:', e)
        throw new AppError('PDF_UNREADABLE', 'cannot draw the pdf pages', 400)
    }
    return sheets
}

const tooLong = (detail: string) =>
    new AppError('MERGE_TOO_LONG', `the pdf is too long for ai to match (${detail}); the algorithm can match it`, 400)

function mergePrompt(oldSheets: number, newSheets: number, pages: number[]): string {
    return [
        `The attached images are contact sheets of two versions of one PDF, one label above each page. The first ${oldSheets} images are the OLD version (pages labelled "old 1", "old 2", ...), the next ${newSheets} are the NEWER version ("new 1", "new 2", ...).`,
        'A page of the newer version may be an old page scanned or exported again: cropped, tinted or framed differently, moved to another place, and perhaps with more written on it or lines crossed out since. Read what is written on each page and decide, for every new page, which old page it is.',
        'Two pages are the same page only when they carry the same content; a similar layout or the same title over different content is a different page. Each old page matches at most one new page.',
        '"changed" is true when the new page has anything the old page does not: words or lines added, crossed out or ticked, drawings, notes. Differences in scan, crop, tint or shadow are not changes.',
        `Reply with ONLY a JSON array holding one entry for every new page in order, ${pages.length} in all from "new":${pages[0]} to "new":${pages.at(-1)}, no code fence: [{"new":1,"old":3,"changed":false},{"new":2,"old":null}]`,
    ].join('\n')
}

/** The JSON array in a reply, with or without a code fence or words around it. */
function findArray(reply: string): unknown[] | undefined {
    const text = reply.trim()
    const candidates = [text, text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? '', text.slice(text.indexOf('['), text.lastIndexOf(']') + 1), text.slice(Math.max(0, text.search(/\[\s*\{/)), text.lastIndexOf(']') + 1)]
    for (const c of candidates) {
        try {
            const v = JSON.parse(c.trim())
            if (Array.isArray(v)) return v
        } catch {
            // the next candidate
        }
    }
    return undefined
}

/** What a turn's reply says of `pages` (1-based newer pages of that turn), or the fault that makes it
 *  unusable: every page exactly once, each `old` an existing old page or null, no old page twice or
 *  already taken by an earlier turn. */
function readReply(reply: string, pages: number[], oldCount: number, taken: ReadonlySet<number>): Map<number, PageAnswer> | string {
    const list = findArray(reply)
    if (!list) return 'it held no JSON array'
    const out = new Map<number, PageAnswer>()
    const usedOld = new Set<number>()
    for (const e of list) {
        const entry = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>
        const n = entry.new
        if (typeof n !== 'number' || !pages.includes(n)) return `"new":${JSON.stringify(n)} is not one of the new pages ${pages[0]} to ${pages.at(-1)}`
        if (out.has(n)) return `new page ${n} has two entries`
        const o = entry.old
        if (o !== null && (typeof o !== 'number' || !Number.isInteger(o) || o < 1 || o > oldCount))
            return `"old":${JSON.stringify(o)} of new page ${n} is neither null nor an old page from 1 to ${oldCount}`
        if (o !== null) {
            if (usedOld.has(o)) return `old page ${o} is given to two new pages`
            if (taken.has(o - 1)) return `old page ${o} is already matched to a page of an earlier turn`
            usedOld.add(o)
            if (typeof entry.changed !== 'boolean') return `"changed" of new page ${n} is neither true nor false`
        }
        out.set(n, { old: o === null ? null : o - 1, changed: o !== null && entry.changed === true })
    }
    const missing = pages.find(p => !out.has(p))
    return missing === undefined ? out : `new page ${missing} has no entry`
}

/** Which old page of `mine` each page of the newer `theirs` is, as an agent backend reads them:
 *  `answers[j]` is newer page j (0-based old page, or none) and whether it has anything the old page lacks. */
export async function aiMatchPages(
    mine: Uint8Array,
    theirs: Uint8Array,
    opts: AiMergeOpts,
    deps: AiMergeDeps = {},
): Promise<PageAnswer[]> {
    // the backend is known to read images before any page is drawn
    const engine = await aiEngine({ ...opts.target, images: true }, deps)
    const maxImages = engine.room === null ? MAX_IMAGES : Math.min(MAX_IMAGES, Math.floor(engine.room / SHEET_TOKENS))
    const run = deps.runTurn ?? runHeadlessTurn
    const gone = () => !!opts.signal?.aborted || !!opts.stopped?.()
    if (gone()) throw stoppedError()

    let a: Awaited<ReturnType<typeof openPdf>> | undefined
    let b: Awaited<ReturnType<typeof openPdf>> | undefined
    let dir: string | undefined
    try {
        a = await openPdf(mine)
        b = await openPdf(theirs)
        dir = await mkdtemp(join(tmpdir(), 'bismuth-merge-'))
        const oldCount = a.doc.numPages
        const newCount = b.doc.numPages
        // decided from the page counts: the old sheets go in every turn and at least one newer sheet must fit
        if (Math.ceil(oldCount / PER_SHEET) >= maxImages)
            throw tooLong(`its ${oldCount} old pages fill ${Math.ceil(oldCount / PER_SHEET)} of the ${maxImages} images a turn holds`)
        const oldSheets = await drawSheets(a.pdfjs, a.doc, 'old', gone)
        const oldBytes = oldSheets.reduce((s, x) => s + x.data.length, 0)
        if (oldBytes >= MAX_BASE64) throw tooLong('the old pages alone fill the size a turn holds')
        const newSheets = await drawSheets(b.pdfjs, b.doc, 'new', gone)

        const answers: PageAnswer[] = new Array(newCount)
        const taken = new Set<number>()
        let next = 0
        while (next < newSheets.length) {
            const batch: Sheet[] = []
            let bytes = oldBytes
            while (next < newSheets.length && oldSheets.length + batch.length < maxImages && bytes + newSheets[next]!.data.length <= MAX_BASE64) {
                bytes += newSheets[next]!.data.length
                batch.push(newSheets[next++]!)
            }
            if (!batch.length) throw tooLong('a newer sheet does not fit beside the old ones')
            const pages = batch.flatMap(s => s.pages)
            const images = [...oldSheets, ...batch].map(s => ({ media_type: 'image/jpeg', data: s.data }))
            const prompt =
                mergePrompt(oldSheets.length, batch.length, pages) +
                (taken.size ? `\nThese old pages are already matched to other new pages and are not available: ${[...taken].sort((x, y) => x - y).map(i => `old ${i + 1}`).join(', ')}.` : '')
            let fault: string | undefined
            let got: Map<number, PageAnswer> | undefined
            for (let attempt = 0; attempt < 2 && !got; attempt++) {
                const text = fault ? `${prompt}\nYour previous reply could not be used: ${fault}. Reply again with ONLY the JSON array.` : prompt
                const reply = await turn(run, { ...turnOn(engine, opts.target.vault), cwd: dir, text, images, timeoutMs: TURN_TIMEOUT_MS }, opts.signal, gone)
                const read = readReply(reply, pages, oldCount, taken)
                if (typeof read === 'string') fault = read
                else got = read
            }
            if (!got) throw new AppError('AI_UNREADABLE', 'ai did not give a usable match', 502)
            for (const [n, ans] of got) {
                answers[n - 1] = ans
                if (ans.old !== null) taken.add(ans.old)
            }
        }
        return answers
    } finally {
        await Promise.all([a?.close(), b?.close(), dir && rm(dir, { recursive: true, force: true })])
    }
}

const OWN_TURN_ERRORS: Record<string, string> = {
    [TURN_TIMED_OUT]: 'ai took too long to match the pages',
    [TURN_ASKED]: 'ai asked to use a tool, which matching pages does not allow',
    [TURN_FAILED]: 'ai could not match the pages',
}

/** What a failed turn says to the person: the app's own words for the errors headlessTurn makes (they name
 *  a backend), a backend's own message as it came. */
function turnMessage(e: unknown): string {
    const code = (e as { code?: unknown } | null)?.code
    if (typeof code === 'string' && OWN_TURN_ERRORS[code]) return OWN_TURN_ERRORS[code]
    return e instanceof Error ? e.message : String(e)
}

/** One turn that a stop ends at once: the backend's own message when it fails, `MERGE_STOPPED` when the run
 *  was stopped, whatever the turn did about its signal. */
async function turn(
    run: (t: HeadlessTurn) => Promise<string>,
    t: HeadlessTurn,
    signal: AbortSignal | undefined,
    gone: () => boolean,
): Promise<string> {
    if (gone()) throw stoppedError()
    let onAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(stoppedError())
        signal?.addEventListener('abort', onAbort, { once: true })
    })
    aborted.catch(() => {})
    try {
        const reply = await Promise.race([run({ ...t, ...(signal ? { signal } : {}) }), aborted])
        if (gone()) throw stoppedError()
        return reply
    } catch (e) {
        if (e instanceof AppError) throw e
        if (gone()) throw stoppedError()
        throw new AppError('AI_FAILED', turnMessage(e), 502)
    } finally {
        if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
}
