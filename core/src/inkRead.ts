// core/src/inkRead.ts
// Reading the ink drawn in Bismuth into text (inkText.ts keeps it). Two ways in:
//  - `syncInkText`: the background pass of a running core, at boot and after ink changes. On-device
//    recognition only, so nothing leaves the computer and nothing is spent, and only while
//    `transcription.auto` is on. A picture is read once: ink with a reading is left alone.
//  - `readInk`: one file, asked for (`bismuth ink`), with the engine the `transcription` settings name.
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bismuthHome, vaultCacheKey } from './bismuthHome'
import { mapWithConcurrency } from './concurrency'
import { inkDocumentOf, inkFileOf, isDrawPath } from './drawing/inkPages'
import type { Stroke } from './drawing/model'
import { AppError } from './error'
import { getFileAccess } from './fileAccess'
import { drawingUnits, inkedDocuments, noteUnits, pruneReadings, readings, storeReading, takeAwaiting, type InkReading, type InkUnit, type StoreSpan } from './inkText'
import { AUTO_AI_BELOW, readInkPicture, readTranscriptionSettings, type TranscriptionSettings } from './transcribe'

export type InkEngine = 'auto' | 'on-device' | 'ai'

/** The ink of one page of a drawing, PDF or image, or of one drawing in a note (`line`: where it starts). */
export type InkText = {
    page?: number
    line?: number
    text: string
    engine: InkReading['engine']
    confidence?: number
    /** Why ai did not read ink the on-device engine read badly. */
    aiSkipped?: string
}

/** The handwriting on a document: a note, a drawing, or a PDF or image drawn on. */
async function unitsOf(vault: string, doc: string): Promise<InkUnit[]> {
    const fa = await getFileAccess()
    const draw = inkFileOf(doc)
    if (!draw) return doc.toLowerCase().endsWith('.md') ? noteUnits(await fa.readNote(vault, doc)) : []
    if (draw !== doc && !(await fa.statNote(vault, draw))) return []
    return drawingUnits(await fa.readNote(vault, draw))
}

/** Where the pictures of ink wait to be read: in a folder of the store for each vault, because agents are kept
 *  out of it and not out of the temp folder, and the ink may be a hidden note's. */
const pictureRoot = (vault: string): string => bismuthHome('cache', 'ink-text', `${vaultCacheKey(vault)}-pictures`)
const PICTURES = 'picture-'
/** Longer than any picture takes: an older folder is one a killed process left. */
const PICTURES_LEFT_MS = 60 * 60 * 1000

async function sweepPictures(vault: string): Promise<void> {
    for (const name of await readdir(pictureRoot(vault)).catch(() => [])) {
        if (!name.startsWith(PICTURES)) continue
        const dir = join(pictureRoot(vault), name)
        const s = await stat(dir).catch(() => null)
        if (s && Date.now() - s.mtimeMs > PICTURES_LEFT_MS) await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
}

async function readStrokes(
    vault: string,
    doc: string,
    strokes: Stroke[],
    engine: InkReading['engine'],
    settings: TranscriptionSettings,
): Promise<InkReading> {
    // loaded when ink is read, not at boot: it brings the native canvas
    const { inkToPngs } = await import('./drawing/inkRaster')
    await mkdir(pictureRoot(vault), { recursive: true })
    const dir = await mkdtemp(join(pictureRoot(vault), PICTURES))
    try {
        const parts: string[] = []
        const sure: number[] = []
        for (const [i, png] of inkToPngs(strokes).entries()) {
            const picture = join(dir, `${i}.png`)
            await writeFile(picture, png)
            const got = await readInkPicture(vault, doc, picture, engine, settings)
            if (got.text) parts.push(got.text)
            if (got.confidence !== undefined) sure.push(got.confidence)
        }
        const text = parts.join('\n')
        return { text, engine, ...(sure.length ? { confidence: Math.min(...sure) } : {}) }
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
}

const isAbsent = (e: unknown): boolean => e instanceof AppError && e.code === 'VISION_UNAVAILABLE'
const isPoor = (r: InkReading): boolean => !r.text || (r.confidence !== undefined && r.confidence < AUTO_AI_BELOW)

/** On-device first; ai for ink it reads as nothing or badly, or where it cannot run. A failed second
 *  reading keeps the first. */
async function readAuto(vault: string, doc: string, strokes: Stroke[], settings: TranscriptionSettings, had?: InkReading) {
    let first = had
    try {
        first ??= await readStrokes(vault, doc, strokes, 'on-device', settings)
    } catch (e) {
        if (!isAbsent(e)) throw e
    }
    if (first && !isPoor(first)) return { reading: first }
    try {
        return { reading: await readStrokes(vault, doc, strokes, 'ai', settings) }
    } catch (e) {
        if (!first) throw e
        return { reading: first, aiSkipped: (e as Error).message }
    }
}

/** The document a named file's ink is read as: itself, or the PDF or image a `.draw` belongs to when it is there. */
export async function inkDocumentFor(vault: string, file: string): Promise<string> {
    const doc = isDrawPath(file) ? inkDocumentOf(file) : file
    if (!doc) return file
    return doc === file || (await (await getFileAccess()).statNote(vault, doc)) ? doc : file
}

/** The ink of one file as text, reading what has no reading yet, and what the on-device engine read badly when
 *  the setting lets ai read it. Naming an `engine` reads it all again. */
export async function readInk(vault: string, file: string, opts: { engine?: InkEngine } = {}): Promise<InkText[]> {
    const settings = await readTranscriptionSettings(vault)
    // marker reads printed math, not strokes, and keeps pages on this computer: so does ink under it
    const set = settings.engine === 'auto' || settings.engine === 'ai' ? settings.engine : 'on-device'
    const engine: InkEngine = opts.engine ?? set
    const doc = await inkDocumentFor(vault, file)
    const out: InkText[] = []
    for (const u of await unitsOf(vault, doc)) {
        const where = { ...(u.page ? { page: u.page } : {}), ...(u.line ? { line: u.line } : {}) }
        const { unusedSince: _, ...stored } = (opts.engine ? undefined : (await readings(vault)).get(u.hash)) ?? {}
        const known = 'text' in stored ? (stored as InkReading) : undefined
        const poor = known?.engine === 'on-device' && isPoor(known) && engine !== 'on-device'
        if (known && !poor) {
            out.push({ ...where, ...known })
            continue
        }
        const got: { reading: InkReading; aiSkipped?: string } =
            engine === 'auto' || known
                ? await readAuto(vault, doc, u.strokes, settings, known)
                : { reading: await readStrokes(vault, doc, u.strokes, engine, settings) }
        // an agent's sandbox keeps the store closed: the text is still the answer
        if (got.reading !== known) await storeReading(vault, u.hash, got.reading).catch(() => {})
        out.push({ ...where, ...got.reading, ...(got.aiSkipped ? { aiSkipped: got.aiSkipped } : {}) })
    }
    return out
}

/** Long enough that a word is finished before it is read. */
const SETTLE_MS = 5000
/** How many settle times a pass waits at most while files keep changing. */
const MAX_SETTLES = 6
const SCAN_CONCURRENCY = 16

type Pass = {
    pending: Set<string>
    full: boolean
    timer: ReturnType<typeof setTimeout> | null
    /** When the oldest change it waits with came. */
    since: number
    /** The last pass found `transcription.auto` off. */
    off: boolean
    running: Promise<void> | null
    waiting: (() => void)[]
}
const passes = new Map<string, Pass>()
/** No on-device engine on this machine: found out once, not once per page. */
let absent = false

export const inkReadDeps: {
    settleMs: number
    /** Called with the documents whose ink has a new reading, and what storing it did to the store. */
    read: (vault: string, docs: string[], span?: StoreSpan) => void | Promise<void>
} = {
    settleMs: SETTLE_MS,
    read: async (vault, docs, span) => {
        const [{ indexInkReading }, { syncVaultEmbeddings }] = await Promise.all([import('./search'), import('./vaultEmbed')])
        await indexInkReading(vault, docs, span)
        syncVaultEmbeddings(vault, docs)
    },
}

/** Test seam: forget every pass and what was found out about this machine. */
export function resetInkRead(): void {
    for (const p of passes.values()) if (p.timer) clearTimeout(p.timer)
    passes.clear()
    absent = false
}

/** Every document ink is read from, and the `.draw` files whose PDF or image is missing. */
async function everyInkedDocument(vault: string): Promise<{ docs: string[]; strays: string[] }> {
    const fa = await getFileAccess()
    const [notes, files] = await Promise.all([fa.listMarkdown(vault), fa.listFiles(vault)])
    const docs = inkedDocuments(files)
    const held = new Set(docs.map(inkFileOf))
    return { docs: [...notes, ...docs], strays: files.filter(f => isDrawPath(f) && !held.has(f)) }
}

/** Reads the ink of `docs` that has no reading, a page at a time. False once `transcription.auto` is found
 *  off, and nothing more is read. */
async function readDocuments(vault: string, docs: string[]): Promise<boolean> {
    let on = true
    for (const doc of docs) {
        if (!on) break
        const spans: (StoreSpan | undefined)[] = []
        const read: string[] = []
        for (const u of await unitsOf(vault, doc).catch(() => [])) {
            try {
                const known = (await readings(vault)).get(u.hash)
                if (known) {
                    // back in a file: its days as unused ink are over
                    const { unusedSince, ...reading } = known
                    if (unusedSince !== undefined) spans.push(await storeReading(vault, u.hash, reading))
                    continue
                }
                if (absent) continue
                const settings = await readTranscriptionSettings(vault)
                on = settings.auto
                if (!on) break
                const reading = await readStrokes(vault, doc, u.strokes, 'on-device', settings)
                // `bismuth ink` may have read it meanwhile, with ai: that one stays
                if ((await readings(vault)).has(u.hash)) continue
                spans.push(await storeReading(vault, u.hash, reading))
                read.push(u.hash)
            } catch (e) {
                // one page that cannot be read must not stop the rest; its next change tries again
                absent ||= isAbsent(e)
            }
        }
        if (!spans.length) continue
        const whole = spans.every((s, i) => s && (i === 0 || spans[i - 1]!.to === s.from))
        // the same ink may stand in other files, taken in before it had a text
        const found = [...new Set([doc, ...takeAwaiting(vault, read)])]
        await inkReadDeps.read(vault, found, whole ? { from: spans[0]!.from, to: spans.at(-1)!.to } : undefined)
    }
    return on
}

async function run(vault: string, pass: Pass): Promise<void> {
    while (!absent && (pass.full || pass.pending.size)) {
        const full = pass.full
        const named = [...pass.pending]
        pass.full = false
        pass.pending.clear()
        pass.off = !(await readTranscriptionSettings(vault)).auto
        if (pass.off) return
        pass.off = !(await readDocuments(vault, full ? await survey(vault) : named))
        if (!pass.off) continue
        // on again before this pass was over: what it left out is read now
        if (!(await readTranscriptionSettings(vault)).auto) return
        pass.full = true
    }
}

/** The documents that hold ink, once the readings of ink in no file are sorted out. */
async function survey(vault: string): Promise<string[]> {
    await sweepPictures(vault)
    const live = new Set<string>()
    const inked: string[] = []
    let whole = true
    const { docs, strays } = await everyInkedDocument(vault)
    const stray = new Set(strays)
    await mapWithConcurrency([...docs, ...strays], SCAN_CONCURRENCY, async doc => {
        try {
            const units = await unitsOf(vault, doc)
            if (units.length && !stray.has(doc)) inked.push(doc)
            for (const u of units) live.add(u.hash)
        } catch {
            whole = false
        }
    })
    // a file that did not open may hold ink whose reading would be thrown away
    if (whole) await pruneReadings(vault, live).catch(() => {})
    return inked.sort()
}

/** The documents a batch of changed vault paths may have changed the ink of. */
const inkedAmong = (paths: string[]): string[] => [
    ...new Set(
        paths
            .filter(p => !p.split('/').some(seg => seg.startsWith('.')))
            .flatMap(p => (p.toLowerCase().endsWith('.md') ? [p] : (inkDocumentOf(p) ?? []))),
    ),
]

/** Have the ink of `changed` files (every file of the vault when absent, as at boot) read in the background
 *  once it has settled. Resolves when that pass is over; the watcher does not wait for it. */
export function syncInkText(vault: string, changed?: string[]): Promise<void> {
    if (absent) return Promise.resolve()
    const pass = passes.get(vault) ?? { pending: new Set<string>(), full: false, timer: null, since: 0, off: false, running: null, waiting: [] }
    passes.set(vault, pass)
    if (changed) {
        const docs = inkedAmong(changed)
        if (!docs.length) return Promise.resolve()
        for (const d of docs) pass.pending.add(d)
    } else pass.full = true
    if (pass.timer) clearTimeout(pass.timer)
    else pass.since = Date.now()
    const longest = pass.since + MAX_SETTLES * inkReadDeps.settleMs - Date.now()
    pass.timer = setTimeout(() => {
        pass.timer = null
        pass.running ??= run(vault, pass)
            .catch(e => console.error('[ink] reading failed:', e))
            .finally(() => {
                pass.running = null
                if (!pass.timer) for (const done of pass.waiting.splice(0)) done()
            })
    }, Math.max(0, Math.min(inkReadDeps.settleMs, longest)))
    ;(pass.timer as { unref?: () => void }).unref?.()
    return new Promise(done => pass.waiting.push(done))
}

/** `.settings` changed: with `transcription.auto` on again, the ink drawn while it was off is read. */
export async function followInkSetting(vault: string): Promise<void> {
    if (passes.get(vault)?.off && (await readTranscriptionSettings(vault)).auto) await syncInkText(vault)
}
