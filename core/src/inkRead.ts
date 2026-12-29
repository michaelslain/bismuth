// core/src/inkRead.ts
// Reading the ink drawn in Bismuth into text (inkText.ts keeps it). Two ways in:
//  - `syncInkText`: the background pass of a running core, at boot and after ink changes. On-device
//    recognition only, so nothing leaves the computer and nothing is spent, and only while
//    `transcription.auto` is on. A picture is read once: ink with a reading is left alone.
//  - `readInk`: one file, asked for (`bismuth ink`), with the engine the `transcription` settings name.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mapWithConcurrency } from './concurrency'
import { inkDocumentOf, inkFileOf, isDrawPath } from './drawing/inkPages'
import type { Stroke } from './drawing/model'
import { AppError } from './error'
import { getFileAccess } from './fileAccess'
import { drawingUnits, inkedDocuments, noteUnits, pruneReadings, readings, storeReading, type InkReading, type InkUnit } from './inkText'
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

async function readStrokes(
    vault: string,
    doc: string,
    strokes: Stroke[],
    engine: InkReading['engine'],
    settings: TranscriptionSettings,
): Promise<InkReading> {
    // loaded when ink is read, not at boot: it brings the native canvas
    const { inkToPngs } = await import('./drawing/inkRaster')
    const dir = await mkdtemp(join(tmpdir(), 'bismuth-ink-'))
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
async function readAuto(vault: string, doc: string, strokes: Stroke[], settings: TranscriptionSettings) {
    let first: InkReading | null = null
    try {
        first = await readStrokes(vault, doc, strokes, 'on-device', settings)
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

/** The ink of one file as text, reading what has no reading yet. Naming an `engine` reads it all again. */
export async function readInk(vault: string, file: string, opts: { engine?: InkEngine } = {}): Promise<InkText[]> {
    const settings = await readTranscriptionSettings(vault)
    // marker reads printed math, not strokes: a vault set to it reads ink as auto does
    const set = settings.engine === 'on-device' || settings.engine === 'ai' ? settings.engine : 'auto'
    const engine: InkEngine = opts.engine ?? set
    const doc = await inkDocumentFor(vault, file)
    const out: InkText[] = []
    for (const u of await unitsOf(vault, doc)) {
        const where = { ...(u.page ? { page: u.page } : {}), ...(u.line ? { line: u.line } : {}) }
        const known = opts.engine ? undefined : (await readings(vault)).get(u.hash)
        if (known) {
            out.push({ ...where, ...known })
            continue
        }
        const got: { reading: InkReading; aiSkipped?: string } =
            engine === 'auto'
                ? await readAuto(vault, doc, u.strokes, settings)
                : { reading: await readStrokes(vault, doc, u.strokes, engine, settings) }
        // an agent's sandbox keeps the store closed: the text is still the answer
        await storeReading(vault, u.hash, got.reading).catch(() => {})
        out.push({ ...where, ...got.reading, ...(got.aiSkipped ? { aiSkipped: got.aiSkipped } : {}) })
    }
    return out
}

/** Long enough that a word is finished before it is read. */
const SETTLE_MS = 5000
const SCAN_CONCURRENCY = 16

type Pass = {
    pending: Set<string>
    full: boolean
    timer: ReturnType<typeof setTimeout> | null
    running: Promise<void> | null
    waiting: (() => void)[]
}
const passes = new Map<string, Pass>()
/** No on-device engine on this machine: found out once, not once per page. */
let absent = false

export const inkReadDeps: {
    settleMs: number
    /** Called with the documents whose ink has a new reading. */
    read: (vault: string, docs: string[]) => void | Promise<void>
} = {
    settleMs: SETTLE_MS,
    read: async (vault, docs) => {
        const [{ updateSearchIndex }, { syncVaultEmbeddings }] = await Promise.all([import('./search'), import('./vaultEmbed')])
        await updateSearchIndex(vault, docs)
        syncVaultEmbeddings(vault, docs)
    },
}

/** Test seam: forget every pass and what was found out about this machine. */
export function resetInkRead(): void {
    for (const p of passes.values()) if (p.timer) clearTimeout(p.timer)
    passes.clear()
    absent = false
}

async function everyInkedDocument(vault: string): Promise<string[]> {
    const fa = await getFileAccess()
    const [notes, files] = await Promise.all([fa.listMarkdown(vault), fa.listFiles(vault)])
    return [...notes, ...inkedDocuments(files)]
}

async function readDocuments(vault: string, docs: string[], settings: TranscriptionSettings): Promise<void> {
    for (const doc of docs) {
        let changed = false
        try {
            for (const u of await unitsOf(vault, doc)) {
                if ((await readings(vault)).has(u.hash)) continue
                await storeReading(vault, u.hash, await readStrokes(vault, doc, u.strokes, 'on-device', settings))
                changed = true
            }
        } catch (e) {
            if (isAbsent(e)) absent = true
            // one file that cannot be read must not stop the rest; its next change tries again
        }
        if (changed) await inkReadDeps.read(vault, [doc])
        if (absent) return
    }
}

async function run(vault: string, pass: Pass): Promise<void> {
    while (!absent && (pass.full || pass.pending.size)) {
        const settings = await readTranscriptionSettings(vault)
        const full = pass.full
        const named = [...pass.pending]
        pass.full = false
        pass.pending.clear()
        if (!settings.auto) return
        if (!full) {
            await readDocuments(vault, named, settings)
            continue
        }
        const live = new Set<string>()
        const inked: string[] = []
        let whole = true
        await mapWithConcurrency(await everyInkedDocument(vault), SCAN_CONCURRENCY, async doc => {
            try {
                const units = await unitsOf(vault, doc)
                if (units.length) inked.push(doc)
                for (const u of units) live.add(u.hash)
            } catch {
                whole = false
            }
        })
        // a file that did not open may hold ink whose reading would be thrown away
        if (whole) await pruneReadings(vault, live).catch(() => {})
        await readDocuments(vault, inked.sort(), settings)
    }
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
    const pass = passes.get(vault) ?? { pending: new Set<string>(), full: false, timer: null, running: null, waiting: [] }
    passes.set(vault, pass)
    if (changed) {
        const docs = inkedAmong(changed)
        if (!docs.length) return Promise.resolve()
        for (const d of docs) pass.pending.add(d)
    } else pass.full = true
    if (pass.timer) clearTimeout(pass.timer)
    pass.timer = setTimeout(() => {
        pass.timer = null
        pass.running ??= run(vault, pass)
            .catch(e => console.error('[ink] reading failed:', e))
            .finally(() => {
                pass.running = null
                if (!pass.timer) for (const done of pass.waiting.splice(0)) done()
            })
    }, inkReadDeps.settleMs)
    ;(pass.timer as { unref?: () => void }).unref?.()
    return new Promise(done => pass.waiting.push(done))
}
