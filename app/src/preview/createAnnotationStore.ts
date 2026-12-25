// app/src/preview/createAnnotationStore.ts
// The ONE owner of a binary's `.draw` sidecar while its preview is open (annotationTypes.ts's
// AnnotationStore). Moved verbatim out of PageInk.tsx, which used to run this persistence
// inline: `api.read` on path change, a 600ms debounced save, flush-then-reload on
// a path switch, flush on cleanup, and a registerSidecarFlush hook keyed by the binary so
// FileTree's move/delete protocol can await a pending save before it acts. Extracted so ink,
// highlights and bookmarks (task 3/4) can all edit through one debounce/undo/writer instead of
// each component running its own.
//
// WHERE A PDF'S HIGHLIGHTS SAVE. The doc in memory always holds them (so undo/redo, HighlightLayer,
// extend-on-overlap and dark mode work one way), but for a PDF they are stored IN THE PDF: a flush
// diffs them against the last saved/loaded PDF set (highlightSaveDiff.ts) and sends the edits
// through `api.editPdfHighlights`, and the sidecar is written WITHOUT any `highlights` key, only
// when its other content changed. A sidecar that still holds highlights is moved into the PDF once,
// on open (`api.migratePdfHighlights`). A PDF Bismuth cannot rewrite (encrypted, signed; the server
// answers 409 PDF_NOT_WRITABLE) keeps them in the sidecar exactly as an image does
// (`highlightStore() === 'sidecar'`). PdfPages hands the PDF's own highlights over through
// `setPdfHighlights`.
//
// A highlight Bismuth makes (or extends) keeps its in-memory id after a save. The PDF knows it by
// `pdfHighlightId` over the quads of its rects, so each successful add records that id
// (`Session.fileIds`) and a later REMOVE is sent under it; an id with no record is translated from
// the rects the PDF was last given for it.
//
// In sidecar mode on a PDF, the highlights other apps embedded in it show next to the sidecar's
// (`Session.pdfOnly`) and `saveSidecar` keeps them out of the file.
//
// A migrate on open races the document PdfPages is loading, which may have been read before the
// move. Whichever of the migrate answer and the document's highlight report lands first, the doc
// ends up holding the report plus every moved highlight it lacks, matched by the id the PDF stores
// each under (`withMigrated`). `highlightsSettled` turns true once that report is taken in.
//
// Must be called under a Solid owner (a component body, or createRoot) — it registers effects
// and cleanup that need somewhere to be disposed.
import {
    createEffect,
    createMemo,
    createSignal,
    on,
    onCleanup,
    untrack,
} from 'solid-js'
import type { Accessor } from 'solid-js'
import { api } from '../api'
import {
    emptyDoc,
    parseDoc,
    serializeDoc,
    type DrawingDoc,
    type Highlight,
    type HighlightRect,
} from '../../../core/src/drawing/model'
import {
    ensurePages,
    fitImage,
    pageBoxFor,
} from '../../../core/src/drawing/pageInk'
import { resolveHighlightColor } from '../../../core/src/drawing/pageHighlights'
import { PDF_HIGHLIGHT_YELLOW } from '../../../core/src/theme/tokens'
import type {
    PdfHighlightEdits,
    PdfPageGeom,
} from '../../../core/src/drawing/pdfHighlights'
import { pushFailureToast } from '../ui/ToastHost'
import { NotSaved, registerLastSave, registerSidecarFlush } from '../editorRegistry'
import { deletedSince, followMoves, moveMark, type MoveMark } from '../editor/moveTrail'
import { originOf } from '../fileOrigin'
import { onServerChange } from '../serverVersion'
import { mergeDoc, mergeInk } from './mergeInk'
import { cancelSelfWrite, expectSelfWrite, pdfReplaced } from './pdfDocCache'
import {
    applyEditsToPages,
    diffHighlights,
    isEmptyEdits,
    sameHighlight,
} from './highlightSaveDiff'
import type { AnnotationLoadState, AnnotationStore } from './annotationTypes'

/** How long edits are gathered before a save. */
const SAVE_DELAY = 600
/** A save that keeps failing retries at 600ms, doubling, up to this. */
const RETRY_CAP = 30000

/** Where `path` is after the moves since `mark`. `<file>.<ext>.draw` also moves with `<file>.<ext>`,
 *  which is the only path such a move names. */
function followInk(path: string, mark: MoveMark): string {
    const moved = followMoves(path, mark)
    if (moved !== path || !/\.[^./]+\.draw$/.test(path)) return moved
    return `${followMoves(path.slice(0, -'.draw'.length), mark)}.draw`
}

/** A save whose file is gone: there is nowhere to send it. */
class FileGone extends Error {
    constructor() {
        super('its file was moved or deleted')
    }
}

/** A sidecar created by the in-place surface: blank paper (the source IS the surface), and no
 *  embedded image — see the contract in PageInk.tsx's header. */
const freshDoc = (): DrawingDoc => {
    const d = emptyDoc()
    d.paper.bg = 'blank'
    return d
}

const isPdfPath = (p: string) => /\.pdf$/i.test(p)

/** The doc's highlights per page (index = page), the shape the diff works on. */
const highlightsOf = (d: DrawingDoc): Highlight[][] =>
    d.pages.map(p => p.highlights ?? [])

/** Whether two sets of highlights (index = page) hold the same highlights, a page past either end none.
 *  By place and colour, not id: a highlight saved here is reported by the PDF under the id the PDF gives it. */
function sameSets(a: Highlight[][], b: Highlight[][]): boolean {
    for (let p = 0; p < Math.max(a.length, b.length); p++) {
        const left = [...(b[p] ?? [])]
        if ((a[p] ?? []).length !== left.length) return false
        for (const h of a[p] ?? []) {
            const k = left.findIndex(o => sameHighlight(h, o))
            if (k < 0) return false
            left.splice(k, 1)
        }
    }
    return true
}

/** `d` written and read back, so equal marks compare equal however they were made. */
const normalized = (d: DrawingDoc): DrawingDoc => parseDoc(serializeDoc(d))

/** `d` without any highlight — what a PDF's sidecar holds. */
function stripHighlights(d: DrawingDoc): DrawingDoc {
    return {
        ...d,
        pages: d.pages.map(p => {
            if (!p.highlights) return p
            const { highlights: _gone, ...rest } = p
            return rest
        }),
    }
}

/** The default highlight colour is stored as the hex it resolves to in a PDF; in memory it stays
 *  'hl', so a new highlight still extends one read back from the file. */
const inMemoryColor = (h: Highlight): Highlight =>
    h.c.toLowerCase() === PDF_HIGHLIGHT_YELLOW.toLowerCase() ? { ...h, c: 'hl' } : h

/** `d` with its highlights replaced by `pages` (index = page); a PDF page past `pages` has none. */
function withPdfHighlights(d: DrawingDoc, pages: Highlight[][]): DrawingDoc {
    const base = ensurePages(d, pages.length)
    return {
        ...base,
        pages: base.pages.map((p, i) => {
            const hs = (pages[i] ?? []).map(inMemoryColor)
            if (hs.length) return { ...p, highlights: hs }
            if (!p.highlights) return p
            const { highlights: _gone, ...rest } = p
            return rest
        }),
    }
}

/** `d` without the highlights whose id is in `pages` (index = page). */
function withoutHighlightIds(d: DrawingDoc, pages: Highlight[][]): DrawingDoc {
    const ids = new Set(pages.flat().map(h => h.id))
    if (ids.size === 0) return d
    return {
        ...d,
        pages: d.pages.map(p => {
            if (!p.highlights?.some(h => ids.has(h.id))) return p
            const hs = p.highlights.filter(h => !ids.has(h.id))
            if (hs.length) return { ...p, highlights: hs }
            const { highlights: _gone, ...rest } = p
            return rest
        }),
    }
}

/** `d` plus every highlight of `pages` (index = page) whose id `d` does not already hold. */
function withForeignHighlights(d: DrawingDoc, pages: Highlight[][]): DrawingDoc {
    const have = new Set(d.pages.flatMap(p => (p.highlights ?? []).map(h => h.id)))
    if (!pages.some(p => p.some(h => !have.has(h.id)))) return d
    const base = ensurePages(d, pages.length)
    return {
        ...base,
        pages: base.pages.map((p, i) => {
            const extra = (pages[i] ?? []).filter(h => !have.has(h.id))
            return extra.length
                ? { ...p, highlights: [...(p.highlights ?? []), ...extra] }
                : p
        }),
    }
}

type Box = { x: number; y: number; w: number; h: number }

/** A rect in box `from` re-expressed in box `to`: what the migrate route does to a sidecar
 *  highlight when the sidecar's page box is not the PDF's fit box (core/src/pdfHighlightStore.ts). */
const rebox = (r: HighlightRect, from: Box, to: Box): HighlightRect => ({
    x: to.x + (r.x - from.x) * (to.w / from.w),
    y: to.y + (r.y - from.y) * (to.h / from.h),
    w: r.w * (to.w / from.w),
    h: r.h * (to.h / from.h),
})

type PdfHighlightsModule = typeof import('../../../core/src/drawing/pdfHighlights')

/** The sidecar highlights a migrate on open moved into the PDF (index = page), with the sidecar
 *  they came from (its page boxes) — kept until the open document's report takes them in. */
type Migrated = {
    from: DrawingDoc
    pages: Highlight[][]
    mod: PdfHighlightsModule
}

/** A save that meets a PDF the server cannot rewrite (409 PDF_NOT_WRITABLE) or does not have
 *  (404 ENOENT: a backend without that file) falls back to the sidecar. The HTTP transport throws
 *  `Error(<response text>)` and the response text is the AppError's message, so the match is on
 *  the code (a thrown AppError, as the fake transport does) or on that message. */
function isNotWritable(e: unknown): boolean {
    return /PDF_NOT_WRITABLE|cannot be rewritten|ENOENT|not found:/i.test(errorText(e))
}

/** The PDF's pages were rearranged since the edit was made. */
export const isRearranged = (e: unknown) => /PDF_CHANGED|were rearranged/.test(errorText(e))

/** An error's code and words: over HTTP only the words arrive. */
function errorText(e: unknown): string {
    const code = (e as { code?: unknown } | null)?.code
    return `${typeof code === 'string' ? code : ''} ${e instanceof Error ? e.message : String(e)}`
}

/** Everything one loaded file's saves need, so a save still running when the path switches keeps
 *  working against the file it started on. */
type Session = {
    sidecar: string
    binary: string
    mode: 'pdf' | 'sidecar'
    /** The PDF's highlights as last loaded from or saved to it (index = page). */
    saved: Highlight[][]
    /** The serialized highlight-free doc last known to be in the sidecar (PDF mode). */
    sidecarKey: string | null
    /** The sidecar's text as this session last read or wrote it, '' for none. */
    onDisk: string
    /** A standalone drawing (`sidecar` and `binary` are one path): which file its ink was read from,
     *  apart from the name, so a save finds it after a rename in Finder (fileOrigin.ts). */
    file?: string
    /** Where the app thinks a standalone drawing is, while `sidecar` already names where it was renamed to. */
    toldAt?: string
    /** The pages were rearranged under it: nothing it holds may be saved. */
    stale?: boolean
    /** What this store held when it last agreed with `onDisk`; the same text unless another writer's
     *  changes are in the file too. */
    base: string
    /** Highlights made here -> the id the PDF stores them under, for the ones whose rects changed
     *  after they were read from the PDF (an extend keeps the old in-memory id). */
    fileIds: Map<string, string>
    /** Highlights that live in the PDF only (sidecar mode on a PDF Bismuth cannot rewrite): shown
     *  from the doc, never written to the sidecar. */
    pdfOnly: Highlight[][] | null
    /** Moved from the sidecar on open; the first PDF report afterwards is merged with them. */
    migrated: Migrated | null
    /** When the files had the paths in `sidecar` and `binary`. */
    moveMark: MoveMark
    /** They were deleted in the app. */
    gone?: boolean
    /** The store has switched away from this file or closed. */
    left?: boolean
    /** The save running now, or the last one, did not land. */
    failed?: boolean
    retryDelay?: number
}

/** A `.draw` page rather than the ink of a picture or PDF. */
const standalone = (sess: Session): boolean => sess.sidecar === sess.binary

/** Unsaved ink of files no store shows any more, each waiting to be sent again. */
type Held = { sess: Session; d: DrawingDoc; timer: ReturnType<typeof setTimeout>; send: () => void }
const held = new Set<Held>()
const unhold = (sess: Session) => {
    for (const h of held) {
        if (h.sess !== sess) continue
        clearTimeout(h.timer)
        held.delete(h)
    }
}
// the app is closing: one last try
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => held.forEach(h => h.send()))
}

/** Saves still running per sidecar path. A store that mounts (a tab returning) waits for the
 *  previous store's saves of its sidecar before it reads it, so it never reads a stale copy. */
const pendingSaves = new Map<string, Promise<void>>()
registerLastSave(async () => {
    held.forEach(h => h.send())
    await Promise.all(pendingSaves.values())
    if (held.size > 0) throw new NotSaved([...held].map(h => h.sess.binary))
})

export type AnnotationStoreOptions = {
    /** Called with the PDF's highlights as of each successful save into it (index = page). */
    onPdfSaved?: (pages: Highlight[][]) => void
    /** The geometry (pdf.js `page.view` + `/Rotate`) of a 0-based page, for translating a
     *  Bismuth-made highlight's id to the one the PDF gives it. Absent or undefined = keep the id. */
    pageGeom?: (page: number) => PdfPageGeom | undefined
    /** The document an edit starts from when there is no file yet; blank paper by default. */
    fresh?: () => DrawingDoc
    /** The file could not be read, or is not a drawing: nothing will be written to it. */
    onLoadError?: (e: unknown) => void
}

export default function createAnnotationStore(
    sidecarPath: Accessor<string>,
    binaryPath: Accessor<string>,
    opts?: AnnotationStoreOptions,
): AnnotationStore {
    const [doc, setDoc] = createSignal<DrawingDoc | null>(null)
    const [loadState, setLoadState] =
        createSignal<AnnotationLoadState>('loading')
    const [highlightStore, setHighlightStore] = createSignal<'pdf' | 'sidecar'>(
        'sidecar',
    )
    const [highlightsSettled, setHighlightsSettled] = createSignal(false)
    const fresh = opts?.fresh ?? freshDoc

    // ── Persistence ─────────────────────────────────────────────────────────────────────────
    let loadToken = 0
    let dirty = false
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    let session: Session = {
        sidecar: '',
        binary: '',
        mode: 'sidecar',
        saved: [],
        sidecarKey: null,
        onDisk: '',
        base: '',
        fileIds: new Map(),
        pdfOnly: null,
        migrated: null,
        moveMark: moveMark(),
    }
    // Saves run one after another: two overlapping read-modify-writes of one PDF would lose edits.
    let saveChain: Promise<void> = Promise.resolve()
    let saving = 0
    // The PDF's highlights that arrived (setPdfHighlights) before the sidecar finished loading.
    let pendingPdf: Highlight[][] | null = null
    // The sidecar was written by something else while this store could not take it in.
    let behind = false
    // Counts the saves begun and the reads, to tell a read that a later one has overtaken.
    let saves = 0
    let reads = 0
    // Bumped to open the sidecar again, with the highlights of the rearranged PDF that asked for it.
    const [reloads, setReloads] = createSignal(0)
    let reported: { path: string; pages: Highlight[][] } | null = null
    // The pages of the PDF whose highlights were reported last, as `pdfPageInfo` names them: a highlight save
    // carries it, so one drawn just before another program rearranged the pages is refused, not misplaced.
    let pagesOf: { binary: string; of: Promise<string | undefined> } | null = null

    const setMode = (sess: Session, mode: 'pdf' | 'sidecar') => {
        sess.mode = mode
        if (sess === session) setHighlightStore(mode)
    }

    /** Write `text` over the sidecar as this store read it. One that changed since (another window, or the
     *  PDF's pages rearranged) gets this store's changes on top, or keeps its own when they would land on
     *  other pages; either way `catchUp` then shows what the file holds. */
    const writeInk = async (sess: Session, text: string): Promise<void> => {
        for (let tries = 0; tries < 4; tries++) {
            // a file that is gone or blank holds nobody's ink: this store's goes back whole
            const merged = sess.base === sess.onDisk || !sess.onDisk.trim() ? { text, lost: false } : mergeInk(sess.base, text, sess.onDisk)
            if (merged === null) {
                // half written when it was read: it may be whole by now
                const now = await api.read(sess.sidecar)
                if (now === sess.onDisk) throw new Error('its file cannot be read')
                sess.onDisk = now
                continue
            }
            const put = merged.text
            const r = await api.writeChecked(sess.sidecar, put, sess.onDisk, sess.file ? { from: sess.file } : undefined)
            if (r.conflict && r.movedTo !== undefined) {
                // renamed outside the app: merge into the file where it is now
                goTo(sess, r.movedTo, await api.read(r.movedTo))
                continue
            }
            // gone with no new place: a save being sent again never recreates it
            if (r.conflict && r.current === '' && inkFailStreak && sess.onDisk.trim()) throw new FileGone()
            if (!r.conflict || r.current === put) {
                sess.base = text
                sess.onDisk = put
                if (standalone(sess)) sess.file = r.file ?? sess.file
                if (merged.lost) dropped(sess)
                renamedOutside(sess)
                return
            }
            sess.onDisk = r.current
            // not renamed: the drawing was rewritten where it lies, and is this file now
            if (standalone(sess)) sess.file = r.file ?? sess.file
        }
        throw new Error('its file keeps changing')
    }
    /** The file is at `path` now, holding `onDisk`. */
    const goTo = (sess: Session, path: string, onDisk: string) => {
        settle(sess)
        if (standalone(sess)) {
            sess.toldAt ??= sess.sidecar
            sess.binary = path
        }
        sess.sidecar = path
        sess.moveMark = moveMark()
        sess.onDisk = onDisk
    }
    /** A standalone drawing found renamed outside the app is told like any other move, so its tab follows
     *  it. Only once nothing is on its way to the file: the tab opens it again. */
    const renamedOutside = (sess: Session) => {
        const from = sess.toldAt
        sess.toldAt = undefined
        if (!from || from === sess.sidecar || sess !== session || sess.left) return
        window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from, to: sess.sidecar, outside: true } }))
        sess.moveMark = moveMark() // `sidecar` is there already
    }
    /** The PDF's pages were rearranged, so what this store holds names other pages: it saves nothing more and
     *  takes no edits until the PDF is shown anew (`setPdfHighlights`), which opens the sidecar again. */
    const goStale = (sess: Session) => {
        if (sess.stale) return
        sess.stale = true
        pdfReplaced(sess.binary)
    }
    const dropped = (sess: Session) => {
        pushFailureToast('The pages of this PDF were rearranged, so what was just added was not kept')
        goStale(sess)
    }
    /** Refuses an edit on pages that are not the PDF's any more, and says so. */
    const refuses = (): boolean => {
        if (!session.stale) return false
        pushFailureToast('The pages of this PDF were rearranged, so nothing was added; open it again to write on it')
        return true
    }

    /** The part of `d` the sidecar holds: without the highlights that live in the PDF. */
    const inkOf = (sess: Session, d: DrawingDoc): DrawingDoc =>
        sess.mode === 'pdf' ? stripHighlights(d) : sess.pdfOnly ? withoutHighlightIds(d, sess.pdfOnly) : d
    /** `ink` from the sidecar with the highlights `from` shows that live in the PDF. */
    const dress = (sess: Session, ink: DrawingDoc, from: DrawingDoc): DrawingDoc =>
        sess.mode === 'pdf' ? withPdfHighlights(ink, highlightsOf(from)) : sess.pdfOnly ? withForeignHighlights(ink, sess.pdfOnly) : ink

    /** Show what another window or program put in the sidecar as soon as it is there, with this store's
     *  edits not saved yet on top: on a page both drew on, both windows' strokes. Undo and redo keep
     *  working and never take the other window's ink away. While a save runs it waits: the save merges,
     *  and this runs again after it. A file that cannot be read, or is gone, leaves the view as it is. */
    const catchUp = async (): Promise<void> => {
        const sess = session
        const ready = () => sess === session && !sess.stale && saving === 0 && untrack(loadState) === 'ready'
        while (behind && ready()) {
            behind = false
            const seen = saves
            const read = ++reads
            const text = await api.read(sess.sidecar).catch(() => null)
            if (sess !== session || read !== reads) return
            if (text === null) {
                behind = true
                return
            }
            const file = originOf(sess.sidecar, text)
            // Another file has the name now, or none: ask core whether the drawing was renamed outside the
            // app, and go with it, instead of taking the other file's ink in. It names a
            // text the file cannot hold, so core refuses it and nothing is written, also when both files
            // hold the same (two new, empty drawings).
            if (sess.file && file !== sess.file && ready() && seen === saves) {
                const probe = await api.writeChecked(sess.sidecar, sess.onDisk, `${text} `, { from: sess.file }).catch(() => null)
                const to = probe?.conflict ? probe.movedTo : undefined
                const moved = to === undefined ? undefined : await api.read(to).catch(() => null)
                if (sess !== session || read !== reads) return
                if (!probe || moved === null) {
                    behind = true
                    return
                }
                if (!ready() || seen !== saves) {
                    behind = true // a save began meanwhile: look once more
                    continue
                }
                if (to !== undefined && moved !== undefined) {
                    goTo(sess, to, moved)
                    return renamedOutside(sess)
                }
                sess.file = file ?? sess.file
            }
            // a drawing that had no file when it opened has one now
            if (standalone(sess)) sess.file ??= file
            if (!ready() || seen !== saves) behind = true
            else sess.onDisk = text
        }
        if (!ready() || sess.base === sess.onDisk || !sess.onDisk.trim()) return
        let theirs: DrawingDoc
        let was: DrawingDoc
        try {
            theirs = parseDoc(sess.onDisk)
            was = sess.base.trim() ? parseDoc(sess.base) : fresh()
        } catch {
            return
        }
        const cur = untrack(doc)
        if (theirs.arranged !== cur?.arranged) return goStale(sess)
        if (sess.mode === 'pdf') {
            // highlights in the sidecar are moved into the PDF when it is opened, not here
            if (theirs.pages.some(p => p.highlights?.length)) return
            sess.sidecarKey = serializeDoc(stripHighlights(theirs))
        }
        // what the other writer changed since this store last agreed with the file, put on what this store
        // shows and on every state its undo and redo go back to
        const [w, t] = [normalized(was), normalized(theirs)]
        const rebase = (d: DrawingDoc) => dress(sess, mergeDoc(w, normalized(inkOf(sess, d)), t), d)
        sess.base = sess.onDisk
        undoStack = undoStack.map(rebase)
        redoStack = redoStack.map(rebase)
        setDoc(rebase(cur ?? fresh()))
    }

    /** The same for the sidecar's writes, apart from the highlights' so neither clears the other's. */
    let inkFailStreak = false
    let inkRetryDelay = SAVE_DELAY

    const saveSidecar = (sess: Session, d: DrawingDoc): Promise<void> =>
        writeInk(sess, serializeDoc(sess.pdfOnly ? withoutHighlightIds(d, sess.pdfOnly) : d)).then(
            () => {
                inkFailStreak = false
                inkRetryDelay = SAVE_DELAY
            },
            (e: unknown) => {
                if (!inkFailStreak) pushFailureToast(`Couldn't save ink: ${(e as Error).message}`, e)
                inkFailStreak = true
                // held in memory, with nothing to send it to until the next edit
                if (e instanceof FileGone) return
                sess.failed = true
                // still unsaved: keep it pending and send it again with backoff
                sess.sidecarKey = null
                // unless a newer save, of all of it, is already on its way
                if (!sess.left && saving < 2) {
                    dirty = true
                    scheduleSave(inkRetryDelay)
                    inkRetryDelay = Math.min(inkRetryDelay * 2, RETRY_CAP)
                }
            },
        )

    /** The id the PDF stores `h` under, or undefined when the page geometry is not known. */
    const fileIdOf = (
        m: typeof import('../../../core/src/drawing/pdfHighlights'),
        page: number,
        h: Highlight,
    ): string | undefined => {
        const g = opts?.pageGeom?.(page)
        if (!g) return undefined
        return m.pdfHighlightId(
            page,
            m.rectsToQuads(h.rects, g),
            resolveHighlightColor(h.c).toLowerCase(),
        )
    }

    /** `edits` with every remove translated to the id the PDF knows the highlight by. */
    async function withPdfIds(
        sess: Session,
        edits: PdfHighlightEdits,
    ): Promise<PdfHighlightEdits> {
        if (edits.remove.length === 0) return edits
        const m = await import('../../../core/src/drawing/pdfHighlights')
        return {
            ...edits,
            remove: edits.remove.map(r => {
                const known = sess.fileIds.get(r.id)
                if (known) return { ...r, id: known }
                if (r.id.startsWith('pdf-')) return r
                const h = sess.saved[r.page]?.find(x => x.id === r.id)
                const id = h ? fileIdOf(m, r.page, h) : undefined
                return id ? { ...r, id } : r
            }),
        }
    }

    /** Backoff state for a save that keeps failing for a reason other than a conflict. */
    let failStreak = false
    let retryDelay = SAVE_DELAY

    /** Points `sess` at where its files are now. False when they were deleted. */
    const settle = (sess: Session): boolean => {
        const sidecar = followInk(sess.sidecar, sess.moveMark)
        const binary = followMoves(sess.binary, sess.moveMark)
        sess.gone ||= deletedSince(sess.sidecar, sess.moveMark) || deletedSince(sess.binary, sess.moveMark)
        // a new mark only with a new path: one made while another file is asked to take this name would mix them up
        if (sidecar !== sess.sidecar || binary !== sess.binary) sess.moveMark = moveMark()
        sess.sidecar = sidecar
        sess.binary = binary
        return !sess.gone
    }

    /** One save of `d`. Never rejects. */
    async function persist(sess: Session, d: DrawingDoc): Promise<void> {
        if (sess.stale || !settle(sess)) return
        if (sess.mode === 'sidecar') return saveSidecar(sess, d)
        const next = highlightsOf(d)
        const edits = diffHighlights(sess.saved, next)
        if (!isEmptyEdits(edits)) {
            try {
                const sent = await withPdfIds(sess, edits)
                const of = pagesOf?.binary === sess.binary ? await pagesOf.of : undefined
                // armed only now, so a change another program makes while the fingerprint is read is not taken for this save's echo
                expectSelfWrite(sess.binary)
                const res = await api.editPdfHighlights(sess.binary, sent, d.arranged ?? null, of)
                if (res.rewrote) pdfReplaced(sess.binary, true)
                failStreak = false
                retryDelay = SAVE_DELAY
                sess.saved = next
                // An add whose id the PDF will not keep (a Bismuth-made one, or an extended one)
                // is known by the id the PDF gives it from now on.
                const m = await import('../../../core/src/drawing/pdfHighlights')
                for (const a of edits.add) {
                    const id = fileIdOf(m, a.page, a.highlight)
                    if (id) sess.fileIds.set(a.highlight.id, id)
                }
                opts?.onPdfSaved?.(
                    next.map(p => p.map(h => ({ ...h, id: sess.fileIds.get(h.id) ?? h.id }))),
                )
            } catch (e) {
                // The write failed, so the server publishes no change for it: disarm the gate or
                // it would swallow the next real external change.
                cancelSelfWrite(sess.binary)
                if (isNotWritable(e)) {
                    // Everything, highlights included, goes to the sidecar from here on. The
                    // highlights the PDF already holds stay out of the sidecar.
                    sess.pdfOnly = sess.saved
                    setMode(sess, 'sidecar')
                    return saveSidecar(sess, d)
                }
                if (isRearranged(e)) {
                    cancelSelfWrite(sess.binary)
                    return dropped(sess)
                }
                // One toast per streak of failures, not one per retry.
                if (!failStreak) pushFailureToast(`Couldn't save highlights: ${(e as Error).message}`, e)
                failStreak = true
                sess.failed = true
                // Neither store has the edit yet: keep it pending and retry with backoff.
                if (!sess.left) {
                    dirty = true
                    scheduleSave(retryDelay)
                    retryDelay = Math.min(retryDelay * 2, RETRY_CAP)
                }
            }
        }
        const stripped = stripHighlights(d)
        const key = serializeDoc(stripped)
        if (key === sess.sidecarKey) return
        sess.sidecarKey = key
        return saveSidecar(sess, stripped)
    }

    /** `persist`, and for a file this store has left, keeping what did not land to send again. */
    const send = async (sess: Session, d: DrawingDoc): Promise<void> => {
        sess.failed = false
        await persist(sess, d)
        unhold(sess)
        if (!sess.left || !sess.failed) return
        const delay = sess.retryDelay ?? SAVE_DELAY
        sess.retryDelay = Math.min(delay * 2, RETRY_CAP)
        const again = () => {
            clearTimeout(entry.timer)
            enqueue(sess, d)
        }
        const entry: Held = { sess, d, timer: setTimeout(again, delay), send: again }
        held.add(entry)
    }

    const enqueue = (sess: Session, d: DrawingDoc) => {
        saving++
        saves++
        saveChain = saveChain
            .then(() => send(sess, d))
            .catch(() => {})
            .finally(() => {
                saving--
                void catchUp()
            })
        pendingSaves.set(sess.sidecar, saveChain)
        const mine = saveChain
        void mine.then(() => {
            if (pendingSaves.get(sess.sidecar) === mine)
                pendingSaves.delete(sess.sidecar)
        })
    }

    // Returns a Promise so it can be AWAITED — both by FileTree's flush-before-move/delete
    // protocol (registered below via registerSidecarFlush) and a consumer's own cleanup —
    // rather than merely scheduled. It settles once every earlier save has too.
    const flush = (): Promise<void> => {
        clearTimeout(saveTimer)
        saveTimer = undefined
        if (dirty) {
            const d = untrack(doc)
            dirty = false
            if (d) enqueue(session, d)
        }
        return saveChain
    }
    // `flush` does not say when a save failed: a move goes on, since what is unsaved follows the file
    onCleanup(
        registerLastSave(async () => {
            await flush()
            if (session.failed) throw new NotSaved([session.binary])
        }),
    )
    const scheduleSave = (delay = SAVE_DELAY) => {
        clearTimeout(saveTimer)
        saveTimer = setTimeout(flush, delay)
    }

    /** Takes the PDF's highlights as the doc's, with no undo entry and a fresh history. */
    const applyPdfHighlights = (pages: Highlight[][]) => {
        const cur = untrack(doc)
        resetHistory()
        // Every id in the doc is now the PDF's own.
        session.fileIds.clear()
        if (!cur && pages.every(p => p.length === 0)) {
            session.saved = []
            return
        }
        const next = withPdfHighlights(cur ?? fresh(), pages)
        session.saved = highlightsOf(next)
        setDoc(next)
    }

    /** Sidecar mode on a PDF: the PDF's own highlights show next to the sidecar's, without an undo
     *  entry, and `saveSidecar` keeps them out of the file. */
    const applyForeignHighlights = (pages: Highlight[][]) => {
        const cur = untrack(doc)
        const prev = session.pdfOnly
        session.pdfOnly = pages
        if (!cur && pages.every(p => p.length === 0)) return
        const base = (cur && prev ? withoutHighlightIds(cur, prev) : cur) ?? fresh()
        const next = withForeignHighlights(base, pages)
        if (next !== cur) setDoc(next)
    }

    /** `pages` (a PDF report) plus each migrated highlight it does not hold, matched by the id the
     *  PDF stores it under: a document read before the move and one read after it give the same
     *  set. A page whose geometry is unknown keeps the sidecar's rects and ids as they are. */
    const withMigrated = (mig: Migrated, pages: Highlight[][]): Highlight[][] =>
        pages.map((hs, i) => {
            const moved = mig.pages[i]
            if (!moved?.length) return hs
            const g = opts?.pageGeom?.(i)
            const have = new Set(hs.map(h => h.id))
            const asPdf = moved.map(h => {
                if (!g) return h
                const nat = mig.mod.pageNatSize(g)
                const own = pageBoxFor(mig.from, i, nat.w, nat.h)
                const fit = fitImage(nat.w, nat.h)
                const rects = h.rects.map(r => rebox(r, own, fit))
                const id = mig.mod.pdfHighlightId(i, mig.mod.rectsToQuads(rects, g))
                return { ...h, rects, id }
            })
            return [...hs, ...asPdf.filter(h => !have.has(h.id))]
        })

    /** Merges a pending migrate into a PDF report, once; the merged set is what the PDF holds, so
     *  a returning tab's cached document is handed it too. */
    const takeMigrated = (sess: Session, pages: Highlight[][]): Highlight[][] => {
        const mig = sess.migrated
        if (!mig) return pages
        sess.migrated = null
        const merged = withMigrated(mig, pages)
        opts?.onPdfSaved?.(merged)
        return merged
    }

    /** Read the pages of the PDF as now shown, for the next highlight saves to carry. Never while edits drawn on
     *  the pages shown before are unsaved: their save must carry the pages they were drawn on. */
    const readPagesOf = () => {
        const bin = untrack(binary)
        if (!isPdfPath(bin)) return void (pagesOf = null)
        pagesOf = { binary: bin, of: api.pdfPageInfo(bin).then(r => r.of, () => undefined) }
    }
    const setPdfHighlights = (pages: Highlight[][]) => {
        if (!dirty && saving === 0) readPagesOf()
        const state = untrack(loadState)
        // A cached document reports before the sidecar has loaded: keep it for the end of the load.
        if (state !== 'ready') {
            pendingPdf = pages
            return
        }
        if (session.stale) {
            reported = { path: session.sidecar, pages }
            setReloads(n => n + 1)
            return
        }
        if (session.mode === 'sidecar') {
            if (isPdfPath(session.binary)) applyForeignHighlights(pages)
            setHighlightsSettled(true)
            return
        }
        const token = loadToken
        const sess = session
        pages = takeMigrated(session, pages)
        if (!dirty && saving === 0) {
            // the set already shown (a file read again with nothing changed): the undo history stays
            if (sameSets(pages.map(p => p.map(inMemoryColor)), session.saved)) return void setHighlightsSettled(true)
            applyPdfHighlights(pages)
            setHighlightsSettled(true)
            return
        }
        // Unsaved edits: save them first, then show the PDF's set with what that save put in it (the PDF now
        // holds both, and the reload the save causes is not announced). What is still unsaved is worked out
        // after the save: an edit whose save failed, or one made while it ran, stays on top and is sent again.
        const before = sess.saved
        void flush().then(() => {
            // refused: the PDF is loaded again, and that report is the one to show
            if (token !== loadToken || sess.stale || sess !== session) return
            if (sess.mode === 'sidecar') {
                applyForeignHighlights(pages)
                setHighlightsSettled(true)
                return
            }
            const shown = applyEditsToPages(pages, diffHighlights(before, sess.saved))
            const cur = untrack(doc)
            const unsaved = cur ? diffHighlights(sess.saved, highlightsOf(cur)) : null
            // a highlight made here and saved is known in the PDF's set by the id the PDF gave it, unless the set
            // shown holds it by its own id (the report was read before the save)
            const shownIds = new Set(shown.flat().map(h => h.id))
            if (unsaved) unsaved.remove = unsaved.remove.map(r => (shownIds.has(r.id) ? r : { ...r, id: sess.fileIds.get(r.id) ?? r.id }))
            applyPdfHighlights(shown)
            setHighlightsSettled(true)
            // the pages shown are now the PDF's, unless edits drawn on the earlier ones are still to send
            if (!unsaved || isEmptyEdits(unsaved)) return void readPagesOf()
            const now = untrack(doc) ?? fresh()
            setDoc(withPdfHighlights(now, applyEditsToPages(highlightsOf(now), unsaved)))
            dirty = true
            scheduleSave()
        })
    }

    // ── Undo (session-scoped) ───────────────────────────────────────────────────────────────
    let undoStack: DrawingDoc[] = []
    let redoStack: DrawingDoc[] = []
    const resetHistory = () => {
        undoStack = []
        redoStack = []
    }
    /** Apply a user edit: snapshot for undo, then save. No-op unless a doc has actually loaded
     *  (nothing to draw over yet, or the read failed and drawing is refused) — AND no-op when
     *  `fn` hands back its input unchanged (a caller like `addHighlight` with empty rects, or
     *  `removeHighlight`/`removeBookmark` with an id that isn't there): no undo entry, no dirty
     *  flag, no scheduled save. Without this, a no-op edit on a file with no sidecar yet writes
     *  an empty `.draw` into existence, breaking the "nothing is written until the user actually
     *  edits" contract (chunk-1 review). */
    const edit = (fn: (d: DrawingDoc) => DrawingDoc) => {
        if (untrack(loadState) !== 'ready' || refuses()) return
        // No document yet (no sidecar, or one that was not a drawing): undoing the first stroke
        // goes back to an empty page, not to nothing.
        const cur = untrack(doc) ?? fresh()
        const next = fn(cur)
        if (next === cur) return
        undoStack.push(cur)
        redoStack = []
        setDoc(next)
        dirty = true
        scheduleSave()
    }
    const undo = () => {
        if (refuses()) return
        const prev = undoStack.pop()
        const cur = untrack(doc)
        if (!prev || !cur) return
        redoStack.push(cur)
        setDoc(prev)
        dirty = true
        scheduleSave()
    }
    const redo = () => {
        if (refuses()) return
        const next = redoStack.pop()
        const cur = untrack(doc)
        if (!next || !cur) return
        undoStack.push(cur)
        setDoc(next)
        dirty = true
        scheduleSave()
    }

    // Memoized: `on()` has NO equality check of its own (chunk-1 review) — it re-runs `fn`
    // whenever the accessor it wraps is NOTIFIED, not when the value it returns actually
    // changes. `sidecarPath`/`binaryPath` are caller-supplied accessors that may sit downstream
    // of a signal that fires on every re-render (a parent memo that isn't itself equality-
    // checked); without memoizing here, a re-notify carrying the SAME path string would still
    // flush, reset undo and re-read the sidecar mid-session, silently dropping an edit made
    // during the resulting 'loading' window. `createMemo` gives the primitive-equality check
    // `on(sidecarPath, …)` needs, regardless of what the caller's own accessor does.
    const sidecar = createMemo(sidecarPath)
    const binary = createMemo(binaryPath)

    onCleanup(
        onServerChange(change => {
            // no paths: anything may have changed (the connection was lost meanwhile)
            if (change.paths.length && !change.paths.includes(session.sidecar)) return
            if (untrack(loadState) === 'failed') return void setReloads(n => n + 1)
            behind = true
            void catchUp()
        }),
    )

    createEffect(
        on([sidecar, reloads], ([path]) => {
            const token = ++loadToken
            dirty = false
            behind = false
            // a load that failed has not used its report yet
            pendingPdf = reported?.path === path ? reported.pages : path === session.sidecar ? pendingPdf : null
            reported = null
            resetHistory()
            setDoc(null)
            setLoadState('loading')
            setHighlightsSettled(false)
            const bin = binary()
            const sess: Session = {
                sidecar: path,
                binary: bin,
                mode: 'sidecar',
                saved: [],
                sidecarKey: null,
                onDisk: '',
                base: '',
                fileIds: new Map(),
                pdfOnly: null,
                migrated: null,
                moveMark: moveMark(),
            }
            session = sess
            setHighlightStore('sidecar')
            const finishLoad = async (text: string) => {
                if (token !== loadToken) return
                sess.base = sess.onDisk = text
                if (standalone(sess)) sess.file = originOf(path, text)
                let parsed: DrawingDoc | null = null
                if (text.trim()) {
                    try {
                        parsed = parseDoc(text)
                    } catch (e) {
                        // Present but unreadable: fail the load so edit() (which no-ops
                        // unless 'ready') can never overwrite the sidecar with a fresh doc.
                        console.warn(`[page-ink] ${path} is not a drawing; left untouched`)
                        setLoadState('failed')
                        opts?.onLoadError?.(e)
                        return
                    }
                }
                setDoc(parsed)
                // ink a store left unsaved for this file is newer than the file: take it over, and send it
                const kept = [...held].findLast(h => followInk(h.sess.sidecar, h.sess.moveMark) === path)
                if (kept) {
                    unhold(kept.sess)
                    if (settle(kept.sess)) {
                        const { base, mode, saved, fileIds, pdfOnly } = kept.sess
                        Object.assign(sess, { base, saved, fileIds, pdfOnly })
                        // the file at this name may be another one than the ink was drawn in
                        if (standalone(sess) && kept.sess.file && kept.sess.file !== sess.file) {
                            sess.file = kept.sess.file
                            sess.onDisk = kept.sess.onDisk
                            behind = true
                        }
                        setMode(sess, mode)
                        setDoc(kept.d)
                        dirty = true
                        setLoadState('ready')
                        const report = pendingPdf
                        pendingPdf = null
                        if (report) setPdfHighlights(report)
                        else if (!isPdfPath(bin)) setHighlightsSettled(true)
                        void catchUp()
                        scheduleSave()
                        return
                    }
                }
                if (!isPdfPath(bin)) {
                    setLoadState('ready')
                    setHighlightsSettled(true)
                    return
                }
                // A PDF: its highlights live in the PDF. The sidecar keeps everything else.
                setMode(sess, 'pdf')
                sess.sidecarKey = serializeDoc(stripHighlights(parsed ?? fresh()))
                if (parsed?.pages.some(p => p.highlights?.length)) {
                    // The sidecar still holds highlights: move them into the PDF, once. They stay
                    // on screen from the doc until the reloaded PDF hands its own set over.
                    expectSelfWrite(bin)
                    const moved = await api
                        .migratePdfHighlights(bin)
                        .catch(() => ({ moved: 0, writable: false }))
                    if (token !== loadToken) return
                    if (moved.moved) {
                        // the file as the move left it, which may hold what another window drew meanwhile
                        sess.base = sess.sidecarKey
                        sess.onDisk = await api.read(path).catch(() => sess.onDisk)
                    }
                    if (token !== loadToken) return
                    if (!moved.writable || moved.moved === 0) cancelSelfWrite(bin)
                    else if ('rewrote' in moved && moved.rewrote) pdfReplaced(bin, true)
                    if (moved.writable) {
                        // The PDF now holds the sidecar's highlights and its own: show both, from
                        // the document's report whenever it lands (before this, or after).
                        const sidecarSet = highlightsOf(parsed)
                        sess.saved = sidecarSet
                        const mod = await import('../../../core/src/drawing/pdfHighlights')
                        if (token !== loadToken) return
                        sess.migrated = { from: parsed, pages: sidecarSet, mod }
                        if (pendingPdf) {
                            applyPdfHighlights(takeMigrated(sess, pendingPdf))
                            setHighlightsSettled(true)
                            readPagesOf()
                        }
                        pendingPdf = null
                    } else {
                        setMode(sess, 'sidecar')
                        if (pendingPdf) {
                            applyForeignHighlights(pendingPdf)
                            setHighlightsSettled(true)
                        }
                        pendingPdf = null
                    }
                } else if (pendingPdf) {
                    applyPdfHighlights(pendingPdf)
                    setHighlightsSettled(true)
                    readPagesOf()
                    pendingPdf = null
                }
                setLoadState('ready')
                void catchUp()
            }
            ;(pendingSaves.get(path) ?? Promise.resolve())
                .then(() => api.read(path, { fresh: true }))
                .then(finishLoad, (e: unknown) => {
                    if (token !== loadToken) return
                    setLoadState('failed')
                    opts?.onLoadError?.(e)
                })
            // Register this binary's flush with the global registry so FileTree's
            // flush-before-move/delete protocol (flushSidecarsAtOrUnder) can find and await
            // it — this writer has no EditorView, so it takes no part in the CodeMirror-only
            // flushers otherwise (chunk-1 review). A function of its own each time: the last one
            // is unregistered after this one is registered.
            const unregister = registerSidecarFlush(binary(), () => flush())
            // The app closing or reloading runs no Solid cleanup, so an edit still inside the
            // debounce would be lost: send it as the page goes away, as the note editor does.
            if (typeof window !== 'undefined') {
                const onHide = () => void flush()
                window.addEventListener('pagehide', onHide)
                onCleanup(() => window.removeEventListener('pagehide', onHide))
            }
            // Runs before the next sidecar loads (and on this store's own cleanup): land the
            // old file's edits against the old path while `loadedPath` and `doc` still describe
            // it. Unregister AFTER the flush settles (not before), so a flush FileTree triggers
            // mid-teardown can still find this entry.
            onCleanup(() => {
                sess.left = true
                void flush().then(unregister)
            })
        }),
    )

    return {
        doc,
        loadState,
        edit,
        undo,
        redo,
        canUndo: () => undoStack.length > 0,
        canRedo: () => redoStack.length > 0,
        resetHistory,
        flush,
        unsaved: () => dirty,
        stale: () => !!session.stale,
        setPdfHighlights,
        highlightStore,
        highlightsSettled,
    }
}
