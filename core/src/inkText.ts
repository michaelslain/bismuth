// core/src/inkText.ts
// The text of the ink drawn in Bismuth. A reading belongs to the strokes it was read from, so it is kept
// by a hash of them, outside the vault, in `~/.bismuth/cache/ink-text/<sha1(vault)>.jsonl` (one JSON line
// each, the last one for a hash winning): ink moved to another page or note keeps its text, and changed ink
// has none until it is read again (inkRead.ts). Search, embeddings and `ask` take ink from here. Reached
// through a dynamic import() from search.ts, because the iPad's in-process core has no node:fs.
import { createHash } from 'node:crypto'
import { appendFile, mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { readPlain } from '@bismuth/memory'
import { writeFileAtomic } from './atomicWrite'
import { bismuthHome, vaultCacheKey } from './bismuthHome'
import { inkDocumentOf, inkFileOf, penStrokes } from './drawing/inkPages'
import { joinInkPieces } from './drawing/inkPieces'
import { parseDocOrEmpty, type Stroke } from './drawing/model'
import { scanNoteInk } from './drawing/noteInk'
import { getFileAccess } from './fileAccess'

export type InkReading = {
    text: string
    engine: 'on-device' | 'ai'
    /** 0..1, when the engine says how sure it is. */
    confidence?: number
    /** When a whole pass first found its ink in no file, in ms. */
    unusedSince?: number
}

/** Raised when a reading made before it is no longer good enough. */
const FORMAT = 1

export const inkTextFile = (vault: string): string => bismuthHome('cache', 'ink-text', `${vaultCacheKey(vault)}.jsonl`)

/** What a reading is kept by: the shape of the handwriting, whatever its colour. Null with none. */
export function inkHash(strokes: readonly Stroke[]): string | null {
    const pen = penStrokes(strokes)
    if (!pen.length) return null
    return createHash('sha1')
        .update(JSON.stringify(pen.map(s => [s.w, s.straight ?? false, s.pts])))
        .digest('hex')
}

type Held = { sig: string; readings: Map<string, InkReading> }
const held = new Map<string, Held>()

function parseReadings(raw: string): Map<string, InkReading> {
    const out = new Map<string, InkReading>()
    for (const line of raw.split('\n')) {
        if (!line) continue
        try {
            const v = JSON.parse(line) as Partial<InkReading> & { v?: unknown; hash?: unknown }
            if (v.v !== FORMAT || typeof v.hash !== 'string' || typeof v.text !== 'string') continue
            out.set(v.hash, {
                text: v.text,
                engine: v.engine === 'ai' ? 'ai' : 'on-device',
                ...(typeof v.confidence === 'number' ? { confidence: v.confidence } : {}),
                ...(typeof v.unusedSince === 'number' ? { unusedSince: v.unusedSince } : {}),
            })
        } catch {
            // a line a killed process left torn
        }
    }
    return out
}

const lineOf = (hash: string, r: InkReading): string => `${JSON.stringify({ v: FORMAT, hash, ...r })}\n`

/** Changes whenever a reading is stored, by this process or another. Empty with none. */
export async function readingsStamp(vault: string): Promise<string> {
    const s = await stat(inkTextFile(vault)).catch(() => null)
    return s ? `${s.size}:${s.mtimeMs}` : ''
}

/** Every reading of a vault by hash, read again whenever another process added to the file. */
export async function readings(vault: string): Promise<ReadonlyMap<string, InkReading>> {
    const file = inkTextFile(vault)
    try {
        const sig = await readingsStamp(vault)
        if (!sig) return new Map()
        const have = held.get(vault)
        if (have?.sig === sig) return have.readings
        const fresh = parseReadings(await readPlain(file))
        held.set(vault, { sig, readings: fresh })
        return fresh
    } catch {
        return new Map()
    }
}

/** The store's stamp before and after a reading, when nothing else was stored in between. */
export type StoreSpan = { from: string; to: string }

/** Keep one reading. Throws when the store cannot be written. */
export async function storeReading(vault: string, hash: string, reading: InkReading): Promise<StoreSpan | undefined> {
    const file = inkTextFile(vault)
    // on a line of its own even after one a killed process left torn
    const line = `\n${lineOf(hash, reading)}`
    await mkdir(dirname(file), { recursive: true })
    const from = await readingsStamp(vault)
    await appendFile(file, line, { mode: 0o600 })
    const to = await readingsStamp(vault)
    const grown = Number(to.split(':')[0]) - Number(from.split(':')[0] || 0)
    return grown === Buffer.byteLength(line) ? { from, to } : undefined
}

/** How long the reading of ink that is in no file is kept: a restored file has its text back, ai's included. */
const KEEP_UNUSED_MS = 30 * 24 * 60 * 60 * 1000

/** Mark the readings of ink that is in no file, and drop those marked long ago. */
export async function pruneReadings(vault: string, live: ReadonlySet<string>, now = Date.now()): Promise<void> {
    const stamp = await readingsStamp(vault)
    const all = await readings(vault)
    let changed = false
    const keep: string[] = []
    for (const [hash, { unusedSince, ...reading }] of all) {
        const since = live.has(hash) ? undefined : (unusedSince ?? now)
        if (since !== unusedSince) changed = true
        if (since !== undefined && now - since >= KEEP_UNUSED_MS) changed = true
        else keep.push(lineOf(hash, since === undefined ? reading : { ...reading, unusedSince: since }))
    }
    // a reading another process stores meanwhile must not be written over
    if (!changed || stamp !== (await readingsStamp(vault))) return
    await writeFileAtomic(inkTextFile(vault), keep.join(''), { mode: 0o600 })
}

/** One page of a drawing, or one piece of writing in a note, however many draw fences hold it. */
export type InkUnit = {
    strokes: Stroke[]
    hash: string
    /** 1-based page, in a drawing or on a PDF or image. */
    page?: number
    /** 1-based line its first fence starts on, in a note. */
    line?: number
}

/** The handwriting in a note's text. */
export function noteUnits(text: string): InkUnit[] {
    return joinInkPieces(scanNoteInk(text)).flatMap(({ strokes, blocks }) => {
        const hash = inkHash(strokes)
        return hash ? [{ strokes, hash, line: blocks[0]!.fromLine }] : []
    })
}

/** The handwriting in a `.draw` file's text, page by page. */
export function drawingUnits(text: string): InkUnit[] {
    return parseDocOrEmpty(text).pages.flatMap((p, i) => {
        const hash = inkHash(p.strokes)
        return hash ? [{ strokes: p.strokes, hash, page: i + 1 }] : []
    })
}

/** The page hashes of each `.draw`, so a search index build parses only the drawings that changed. */
const pageHashes = new Map<string, { sig: string; pages: { page: number; hash: string }[] }>()

async function pagesOf(vault: string, draw: string): Promise<{ page: number; hash: string }[]> {
    const fa = await getFileAccess()
    const key = `${vault}\0${draw}`
    const s = await fa.statNote(vault, draw)
    if (!s) {
        pageHashes.delete(key)
        return []
    }
    const sig = `${s.size}:${s.mtimeMs}`
    const known = pageHashes.get(key)
    if (known?.sig === sig) return known.pages
    let pages: { page: number; hash: string }[] = []
    try {
        pages = drawingUnits(await fa.readNote(vault, draw)).map(u => ({ page: u.page!, hash: u.hash }))
    } catch {
        // not a drawing any reader can open: no ink, until it changes
    }
    pageHashes.set(key, { sig, pages })
    return pages
}

/** The documents taken in while some of their ink had no text, by vault and hash: once any file with that ink
 *  is read, they are out of date too. */
const awaiting = new Map<string, Set<string>>()

function awaitText(vault: string, hash: string, doc: string): void {
    const key = `${vault}\0${hash}`
    const docs = awaiting.get(key)
    if (docs) docs.add(doc)
    else awaiting.set(key, new Set([doc]))
}

/** The documents that were waiting for the text of `hashes`, each once. */
export function takeAwaiting(vault: string, hashes: readonly string[]): string[] {
    const out = new Set<string>()
    for (const hash of hashes) {
        const key = `${vault}\0${hash}`
        for (const doc of awaiting.get(key) ?? []) out.add(doc)
        awaiting.delete(key)
    }
    return [...out]
}

/** The ink on a document's pages (a drawing, or a PDF or image drawn on), `[0]` being page 1. Empty when
 *  nothing on it is read, or the document is gone. */
export async function inkPageTexts(vault: string, doc: string): Promise<string[]> {
    const draw = inkFileOf(doc)
    if (!draw) return []
    if (draw !== doc && !(await (await getFileAccess()).statNote(vault, doc))) return []
    const pages = await pagesOf(vault, draw)
    if (!pages.length) return []
    const known = await readings(vault)
    const out: string[] = []
    for (const { page, hash } of pages) {
        if (!known.has(hash)) awaitText(vault, hash, doc)
        const text = known.get(hash)?.text.trim()
        if (text) out[page - 1] = text
    }
    return Array.from(out, t => t ?? '')
}

/** The documents of `files` that ink can be on, each once. */
export const inkedDocuments = (files: readonly string[]): string[] => {
    const all = new Set(files)
    return [...new Set(files.flatMap(f => inkDocumentOf(f) ?? []))].filter(d => all.has(d))
}

export type NoteWithInk = {
    text: string
    /** 1-based lines of `text` that are ink. */
    inkLines: number[]
}

/** A note's text with each drawing's stored strokes swapped for what they say, line for line, so a line
 *  number still names the same place in the note. Ink not read yet leaves its lines empty, and a named `doc`
 *  is among `takeAwaiting` once it is. */
export async function noteWithInk(vault: string, text: string, doc?: string): Promise<NoteWithInk> {
    if (!text.includes('draw')) return { text, inkLines: [] }
    const blocks = scanNoteInk(text)
    if (!blocks.length) return { text, inkLines: [] }
    const known = await readings(vault)
    const lines = text.split('\n')
    const inkLines: number[] = []
    // writing cut across fences is said once, in the first of them
    const hashes = new Map(noteUnits(text).map(u => [u.line, u.hash]))
    for (const b of blocks) {
        // a fence that holds no ink (an example, a broken one) keeps its words
        if (!b.strokes.length) continue
        const first = b.fromLine + 1
        // an unclosed fence runs to the end of the note and has no closing line to spare
        const last = /^\s*(`{3,}|~{3,})\s*$/.test(lines[b.toLine - 1] ?? '') ? b.toLine - 1 : b.toLine
        if (first > last) continue
        for (let n = first; n <= last; n++) lines[n - 1] = ''
        const hash = hashes.get(b.fromLine)
        if (hash && doc && !known.has(hash)) awaitText(vault, hash, doc)
        const read = hash && known.get(hash)?.text.replace(/\s+/g, ' ').trim()
        if (!read) continue
        lines[first - 1] = read
        inkLines.push(first)
    }
    return { text: lines.join('\n'), inkLines }
}
