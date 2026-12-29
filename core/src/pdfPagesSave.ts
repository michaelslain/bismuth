// core/src/pdfPagesSave.ts
// Write a PDF whose pages were rewritten together with what hangs on them: the ink and bookmarks in its
// `.draw` sidecar and the transcript in its companion note, both by page number. The three files cannot
// be replaced in one step, so a small record of the save (`<pdf>.pages-save`) is written first and
// removed last. A crash in between leaves the record behind, and whoever reads next finishes the save
// from it, or drops it when the PDF itself was never replaced.
//
// The FileAccess seam only, no node:fs or Bun, so the iPad's in-process core runs it.
import { AppError } from './error'
import type { FileAccess } from './fileAccess'
import { askTogether, holdChecks, holdNote } from './noteWriteLock'
import { companionPathFor, inkSidecarFor, isPdfPath, pagesSaveFor as recordFor, SAVE_RECORD } from './fileKinds'
import { parseDoc, serializeDoc, type DrawingDoc } from './drawing/model'
import { pagesFingerprint, sha } from './pdfFingerprint'
import { readTranscript, remapTranscriptPages, withCompanion } from './transcript'

/** New page i holds old page `sources[i]` (0-based), or null for a page that is new. */
export type PageMap = (number | null)[]

/** The sidecar after the rewrite: each kept page's ink, images and highlights move to its new index,
 *  dropped pages' ink and bookmarks go, new pages are empty. A page used twice has its ink on both;
 *  its bookmark stays on the first. `margin`, `dark` and `paper` are untouched. */
export function remapDrawingDoc(doc: DrawingDoc, sources: PageMap): DrawingDoc {
    const pages = sources.map(src => {
        const old = src === null ? undefined : doc.pages[src]
        return old ? structuredClone(old) : { strokes: [] }
    })
    const next: DrawingDoc = { ...doc, pages }
    if (doc.bookmarks) {
        const firstNew = new Map<number, number>()
        sources.forEach((src, i) => {
            if (src !== null && !firstNew.has(src)) firstNew.set(src, i)
        })
        next.bookmarks = doc.bookmarks.flatMap(b => {
            const to = firstNew.get(b.page)
            return to === undefined ? [] : [{ ...b, page: to }]
        })
    }
    return next
}

/** How long the record of another process that still runs is left to it. Past this its number belongs to
 *  some other program, or it is stuck. */
const PENDING_MS = 60_000
/** How long a reader waits for a save another process is making, in steps of `WAIT_STEP_MS`. */
const WAIT_MS = 3000
const WAIT_STEP_MS = 50

/** This process, where there are others (not on the iPad). */
const self = (globalThis as { process?: { pid?: number; kill?: (pid: number, signal: 0) => unknown } }).process
/** Whether `pid` is another process that is running. */
function runsElsewhere(pid: number | null): boolean {
    if (pid === null || !self?.kill || pid === self.pid) return false
    try {
        self.kill(pid, 0)
        return true
    } catch (e) {
        return (e as { code?: string }).code === 'EPERM'
    }
}

/** One state of a file: the hash of its bytes and, for the PDF, of its pages (null when they cannot be
 *  read), which still names it after a highlight was written into it. */
type PdfState = { bytes: string; pages: string | null }
/** What a side file hashed to before the save and what it should after it: all of a `.draw`, only the
 *  transcript of a companion note, whose own words and properties may change freely. */
type SideState = { was: string; now: string }
type SaveRecord = {
    /** The save's own name, and the process making it. */
    id: string
    by: number | null
    was: PdfState
    now: PdfState
    /** Whose ink and bookmarks, and whose text, each new page takes. */
    marks: PageMap
    sources: PageMap
    /** The new `arranged` of the sidecar, null when no page moved. */
    arranged: string | null
    draw: SideState | null
    note: SideState | null
}

const sameBytes = (a: Uint8Array | null, b: Uint8Array) => a !== null && a.length === b.length && a.every((x, i) => x === b[i])
const encode = (text: string) => new TextEncoder().encode(text)
const shaText = (text: string) => sha(encode(text))
const stateOf = async (bytes: Uint8Array, rel: string): Promise<PdfState> => ({
    bytes: await sha(bytes),
    pages: await pagesFingerprint(bytes, rel).catch(() => null),
})

export async function readOrNull(fa: FileAccess, root: string, rel: string): Promise<string | null> {
    return fa.readNote(root, rel).catch(async e => {
        if ((e as { code?: string })?.code === 'ENOENT' || (await fa.statNote(root, rel)) === null) return null
        throw e
    })
}

const transcriptKey = (text: string) => shaText(JSON.stringify(readTranscript(text)))

/** The sidecar in the new page order. `arranged` marks it, so a window still holding the old one can tell,
 *  even when only pages without ink moved; a PDF with no sidecar gets one holding only that. Null: every
 *  page stayed where it was. */
function remapDraw(text: string, marks: PageMap, arranged: string | null): string {
    if (text.trim() === '') return arranged === null ? text : serializeDoc({ v: 1, kind: 'drawing', paper: { bg: 'blank' }, pages: marks.map(() => ({ strokes: [] })), arranged })
    const next = remapDrawingDoc(parseDoc(text), marks)
    return serializeDoc(arranged === null ? next : { ...next, arranged })
}
/** The companion with its transcript in the new page order. */
const remapNote = (text: string, sources: PageMap) => (readTranscript(text).length ? remapTranscriptPages(text, sources) : text)

const held = new Map<string, Promise<unknown>>()
/** Run `work` once every earlier holder of this PDF in this process is done. */
export function holdPages<T>(root: string, rel: string, work: () => Promise<T>): Promise<T> {
    const key = `${root}\0${rel}`
    const run = (held.get(key) ?? Promise.resolve()).then(work, work)
    const settled = run.catch(() => {})
    held.set(key, settled)
    void settled.then(() => {
        if (held.get(key) === settled) held.delete(key)
    })
    return run
}

/** Bring one side file from its old page order to the new one. Reads it fresh, so ink or text saved
 *  while the PDF was being rewritten moves too; a file that is already right is left as it is. With
 *  `known`, only a text that hashes to `state.was` is moved: after a crash nothing else says which
 *  order a changed file is in. */
async function settle(
    fa: FileAccess,
    root: string,
    rel: string,
    state: SideState | null,
    key: (text: string) => Promise<string>,
    remap: (text: string) => string,
    known: boolean,
    mark?: (paths: string[]) => void,
): Promise<void> {
    // Read and written under the file's hold, so a jot appended meanwhile is kept.
    await holdNote(root, rel, async () => {
        const text = (await readOrNull(fa, root, rel)) ?? ''
        const hash = await key(text)
        if (hash === state?.now) return
        if (known && hash !== state?.was) {
            if (state) console.warn(`[pdf pages] ${rel} changed after a save of its pages was cut short, so it is left as it is`)
            return
        }
        const next = remap(text)
        if (next === text) return
        mark?.([rel])
        await fa.writeBinary(root, rel, encode(next))
    })
}

/** Replace the PDF `rel` with `save.now` (its bytes are `save.was` when the save was prepared; a PDF
 *  with others is refused, and so is one another process is saving), which had `count` pages, and move its
 *  ink, bookmarks and transcript to match. A side file that
 *  cannot be read stops the save before anything is written. Answers the fingerprint of the pages
 *  written. Runs under `holdPages`. */
export async function savePages(
    fa: FileAccess,
    root: string,
    rel: string,
    save: { was: Uint8Array; now: Uint8Array; marks: PageMap; sources: PageMap; count: number },
    mark?: (paths: string[]) => void,
): Promise<string | null> {
    const drawPath = inkSidecarFor(rel)
    const notePath = companionPathFor(rel)
    const stays = Array.from({ length: save.count }, (_, i) => save.marks[i] === i).every(Boolean)
    const arranged = stays ? null : crypto.randomUUID()
    const toDraw = (text: string) => remapDraw(text, save.marks, arranged)
    const toNote = (text: string) => remapNote(text, save.sources)
    const sideState = async (found: string | null, key: (text: string) => Promise<string>, remap: (text: string) => string): Promise<SideState | null> => {
        const text = found ?? ''
        const next = remap(text)
        return next === text ? null : { was: await key(text), now: await key(next) }
    }
    const sides = async () => {
        const drawText = await readOrNull(fa, root, drawPath)
        const draw = await sideState(drawText, shaText, toDraw).catch(() => {
            throw new AppError('DRAW_UNREADABLE', `cannot read ${drawPath}, so ${rel} was not changed`, 409)
        })
        return { draw, note: await sideState(await readOrNull(fa, root, notePath), transcriptKey, toNote) }
    }
    const before = await sides()
    await askTogether(holdChecks(root, [rel, ...(before.draw ? [drawPath] : []), ...(before.note ? [notePath] : []), recordFor(rel)]))
    let record: SaveRecord = {
        id: crypto.randomUUID(),
        by: self?.pid ?? null,
        was: await stateOf(save.was, rel),
        now: await stateOf(save.now, rel),
        marks: save.marks,
        sources: save.sources,
        arranged,
        ...before,
    }
    // one save at a time: a record already there is another process's
    const path = recordFor(rel)
    const create = async (bytes: Uint8Array) => {
        if (fa.createBinary) return fa.createBinary(root, path, bytes)
        if ((await fa.statNote(root, path)) !== null) return false
        await fa.writeBinary(root, path, bytes)
        return true
    }
    mark?.([path])
    if (!(await create(encode(JSON.stringify(record)))))
        throw new AppError('PAGES_BUSY', `another program is saving the pages of ${rel}, so nothing was saved; try again`, 409)
    // a save stalled past PENDING_MS (a sleeping laptop) may have been settled by another process since
    const isOurs = async () => parseRecord((await readOrNull(fa, root, path)) ?? '')?.id === record.id
    const drop = async () => {
        mark?.([path])
        if (await isOurs()) await fa.removeFile(root, path)
    }
    try {
        // another save may have moved the side files between that reading and this save's turn
        const held = await sides()
        if (JSON.stringify(held) !== JSON.stringify(before)) {
            record = { ...record, ...held }
            mark?.([path])
            await fa.writeBinary(root, path, encode(JSON.stringify(record)))
        }
        // a write that landed while this one was being built is not ours to overwrite
        const there = await fa.readBinary(root, rel).catch(() => null)
        if (!sameBytes(there, save.was))
            throw new AppError('PDF_CHANGED', `${rel} changed while it was being saved, so nothing was saved; try again`, 409)
    } catch (e) {
        await drop().catch(() => {})
        throw e
    }
    try {
        // settled by another process while this one stalled: its record is gone, so nothing would finish this save
        if (!(await isOurs()))
            throw new AppError('PAGES_BUSY', `another program took over the pages of ${rel}, so nothing was saved; try again`, 409)
        mark?.([rel])
        await fa.writeBinary(root, rel, save.now)
    } catch (e) {
        // unless the write failed after the new PDF was in place, the old one stands, whole
        if (!sameBytes(await fa.readBinary(root, rel).catch(() => null), save.now)) {
            await drop().catch(() => {})
            throw e
        }
    }
    // lost while the PDF was written: whoever took it may have moved the side files, or not seen the new PDF
    // yet, so only a file known to be in the old order is moved
    const known = !(await isOurs())
    try {
        await settle(fa, root, drawPath, record.draw, shaText, toDraw, known, mark)
        await withCompanion(notePath, () => settle(fa, root, notePath, record.note, transcriptKey, toNote, known, mark))
    } catch (e) {
        console.error(`[pdf pages] moving the ink and transcript of ${rel} failed:`, e)
        throw new AppError('PAGES_HALF_SAVED', `the pages of ${rel} were saved, but not yet its ink and transcript; open it again to finish`, 500)
    }
    // everything is saved: a record that cannot go now (a scanner on Windows holding it) is settled and
    // removed by the next reader
    await drop().catch(e => console.warn(`[pdf pages] removing ${path} failed, so the next read removes it:`, e))
    return record.now.pages
}

function parseRecord(text: string): SaveRecord | null {
    const isMap = (m: unknown): m is PageMap => Array.isArray(m) && m.every(p => p === null || (Number.isInteger(p) && (p as number) >= 0))
    const isSide = (s: unknown) => s === null || (typeof (s as SideState)?.was === 'string' && typeof (s as SideState)?.now === 'string')
    try {
        const r = JSON.parse(text) as SaveRecord
        const ok = typeof r?.id === 'string' && (r.by === null || Number.isInteger(r.by)) && typeof r?.was?.bytes === 'string' && typeof r?.now?.bytes === 'string' && isMap(r.marks) && isMap(r.sources) && (r.arranged === null || typeof r.arranged === 'string') && isSide(r.draw) && isSide(r.note)
        return ok ? r : null
    } catch {
        return null
    }
}

/** Settle a save of `rel`'s pages that was cut short, if there is one: when the PDF is the new one,
 *  its ink and transcript are moved to match; when it is still the old one, the save never happened
 *  and only the record goes. A save another process is still making is waited for, and left to it when
 *  it takes long. Runs under `holdPages`. */
export async function finishSavedPages(fa: FileAccess, root: string, rel: string, mark?: (paths: string[]) => void): Promise<void> {
    const path = recordFor(rel)
    const idThere = async () => parseRecord((await readOrNull(fa, root, path)) ?? '')?.id
    let record: SaveRecord | null
    for (let waited = 0; ; waited += WAIT_STEP_MS) {
        const stat = await fa.statNote(root, path)
        const text = stat && (await readOrNull(fa, root, path))
        if (stat === null || text === null) return
        record = parseRecord(text)
        if (record === null) break
        // read again once its process is known to be gone: that one may have finished and left the place to
        // another's record in between
        if (!runsElsewhere(record.by) || Date.now() - stat.mtimeMs >= PENDING_MS) {
            if ((await idThere()) === record.id) break
            continue
        }
        if (waited >= WAIT_MS) return
        await new Promise(r => setTimeout(r, WAIT_STEP_MS))
    }
    if (record !== null && self?.pid !== undefined && record.by !== self.pid) {
        // taken over under a new id, so whoever else comes by waits, and its first process, woken up, stops
        record = { ...record, id: crypto.randomUUID(), by: self.pid }
        mark?.([path])
        await fa.writeBinary(root, path, encode(JSON.stringify(record)))
    }
    const id = record?.id
    // only a PDF that is gone ends the save: one that cannot be read now may be read next time
    const bytes = (await fa.statNote(root, rel)) === null ? null : await fa.readBinary(root, rel)
    const drop = async () => {
        mark?.([path])
        if ((await idThere()) === id) await fa.removeFile(root, path).catch(() => {})
    }
    if (record === null || bytes === null) {
        console.warn(`[pdf pages] ${path} names no save that can be finished, so it is removed`)
        return drop()
    }
    const { was, now, marks, sources, arranged, draw, note } = record
    const here = await stateOf(bytes, rel)
    const pagesTell = here.pages !== null && was.pages !== now.pages
    const isNow = here.bytes === now.bytes || (here.bytes !== was.bytes && pagesTell && here.pages === now.pages)
    const isWas = !isNow && (here.bytes === was.bytes || (pagesTell && here.pages === was.pages))
    if (isNow) {
        await settle(fa, root, inkSidecarFor(rel), draw, shaText, t => remapDraw(t, marks, arranged), true, mark)
        const notePath = companionPathFor(rel)
        await withCompanion(notePath, () => settle(fa, root, notePath, note, transcriptKey, t => remapNote(t, sources), true, mark))
    } else if (!isWas) {
        console.warn(`[pdf pages] ${rel} was replaced after a save of its pages was cut short, so its ink and transcript are left as they are`)
    }
    await drop()
}

/** The PDF `path` belongs to: itself, or the one it is the `.draw` or companion note of. */
const pdfOf = (path: string) => [path, path.replace(/\.(draw|md)$/, '')].find(p => isPdfPath(p))

/** `work` that writes a PDF, its `.draw` or its companion note, with a save cut short settled first and no
 *  save of the PDF's pages in this process running beside it. Any other path just runs it. */
export async function besidePages<T>(fa: FileAccess, root: string, path: string, work: () => Promise<T>): Promise<T> {
    const rel = pdfOf(path)
    if (rel === undefined) return work()
    return holdPages(root, rel, async () => {
        await finishSavedPages(fa, root, rel).catch(e => console.error(`[pdf pages] finishing a save of ${rel} failed:`, e))
        return work()
    })
}

/** `finishSavedPages` for a path about to be read: the PDF itself, its `.draw` or its companion note.
 *  Any other path, and a PDF with no save cut short, costs at most one stat. A save running in this
 *  process is waited for, so its files are never read half moved. The files it moves are not marked as
 *  self-written: the watcher sees them change, so whatever else shows them reads them again. Never
 *  throws: a save that cannot be finished now is left for the next reader. */
export async function settlePagesFor(fa: FileAccess, root: string, path: string): Promise<void> {
    const rel = pdfOf(path)
    if (rel === undefined) return
    try {
        if ((await fa.statNote(root, recordFor(rel))) === null) return
        await holdPages(root, rel, () => finishSavedPages(fa, root, rel))
    } catch (e) {
        console.error(`[pdf pages] finishing a save of ${rel} failed:`, e)
    }
}

/** Every save in the vault that was cut short, settled: what a starting server runs. */
export async function settleAllPages(fa: FileAccess, root: string): Promise<void> {
    for (const path of await fa.listFiles(root))
        if (path.endsWith(SAVE_RECORD)) await settlePagesFor(fa, root, path.slice(0, -SAVE_RECORD.length))
}
