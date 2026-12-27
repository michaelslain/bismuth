import {
    batch,
    createComputed,
    createEffect,
    createMemo,
    createSignal,
    on,
    onCleanup,
    mapArray,
    onMount,
    Show,
    untrack,
    type Component,
} from 'solid-js'
import { api } from '../api'
import { dismissToast, pushToast, pushFailureToast } from '../ui/toastStore'
import { matchesKeybinding } from '../keybindings'
import { claimNativeDrop } from '../nativeDropRouting'
import { pointInDropRect, type NativeDragDetail } from '../nativeDrop'
import { FONT_STACKS, settings, setSettings } from '../settings'
import { acquireAnnotationStore, flushAnnotationStore, retireAnnotationStore, storeEpoch, whenReady } from '../preview/sharedAnnotationStore'
import HighlightColorMenu from '../preview/HighlightColorMenu'
import { highlightColor, highlightTint, setHighlightColor } from '../preview/highlightColor'
import BarSettings from '../ui/BarSettings'
import IconButton from '../ui/IconButton'
import Readout from '../ui/Readout'
import SegmentedToggle from '../ui/SegmentedToggle'
import FilePicker from '../ui/FilePicker'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import ZoomSteps from '../ui/ZoomSteps'
import PdfZoom from '../preview/PdfZoom'
import createPreviewZoom, { type PreviewZoom } from '../preview/createPreviewZoom'
import { attachZoomGestures } from '../preview/zoomGesture'
import { registerPreviewPane, type PreviewReadMode } from '../preview/previewPanes'
import createPaneLeafId from '../preview/createPaneLeafId'
import { anchorPageZoom } from './book/anchorPageZoom'
import { ContextMenu, type MenuItem } from '../ui/ContextMenu'
import { addPaneMenuItems } from '../paneMenuExtras'
import { registerSidecarFlush } from '../editorRegistry'
import { isRearranged } from '../preview/createAnnotationStore'
import { copyText } from '../ui/copyText'
import { onPdfReplaced, pdfReplaced } from '../preview/pdfDocCache'
import type { ViewBarSlots } from '../ui/ViewBar'
import {
    bookPageRefs,
    expandLeaves,
    kindOf,
    spreadFor,
    stepSpread,
    type BookLayout,
    type Spread,
} from '../../../core/src/bases/bookPages'
import type { BookLeaf } from '../../../core/src/bases/bookPages'
import { bookBookmarks, leafBookmarkTarget } from '../../../core/src/bases/bookBookmarks'
import type { Row, ViewConfig } from '../../../core/src/bases/types'
import { linesInRegion } from '../../../core/src/bookMarks'
import type { Bookmark, DrawingDoc } from '../../../core/src/drawing/model'
import { addBookmark, removeBookmark, renameBookmark } from '../../../core/src/drawing/pageBookmarks'
import type { PageText, TranscribeEngine, TranscriptEngine } from '../../../core/src/transcript'
import { looksLikeMath } from '../../../core/src/mathDetect'
import { createFaceLoader, decodeEpubEntry, defaultFaceDeps, faceDeps, forgetPdf, holdPdfBytes, releasePdfBytes, type Face, type RegionRequest } from './bookFaces'
import { aiReadout, compareEtaMs, compareReadout } from './mergeProgress'
import { endMergeMatch, holdMergeMatch, mergeMatchById, releaseMergeMatch, savingMergeMatch, startMergeMatch, waitingMerge, type MergeMatch, type MergeOutcome } from '../running/mergeMatches'
import { mergeSummary, stagedOfPlan } from './mergeLayout'
import { asMergeMethod, type MergeMethod } from '../../../core/src/pdfMergePlan'
import { darkenCanvas } from './darkCanvas'
import { photosIn } from '../preview/pdfDarkImages'
import { writeConfig } from './baseSettingsIO'
import { paneTakesKey } from './paneKeys'
import { isTypingTarget } from '../editableTarget'
import { usePaneChrome } from '../ui/paneChrome'
import BookPageEditor, { type EditTile } from './BookPageEditor'
import { isFileDrag } from './cardImageDrop'
import { intakeFiles, readNativeBytes } from './bookIntake'
import { saveBookRows, type Staged } from './book/saveBookRows'
import createTextScale from './book/createTextScale'
import { createLeaf, createLeafNav } from './book/createLeafNav'
import { clamp } from '../math'
import { pushUndoToast } from '../undoToast'
import { basename } from '../fileIntake'
import MathPrompt from './MathPrompt'
import BookBookmarksPanel from './BookBookmarksPanel'
import BookHighlightLayer from './BookHighlightLayer'
import type { AnnotationStore } from '../preview/annotationTypes'
import { createEditHistory, createPageStores, pageSlots, readSidecars } from './bookPageStores'
import { chapterLabel, chapterReadout, clampAspect, fitBook, folioFor, isCoverSection, PAGE_ASPECT, PAGE_MIN_W, pageCountsKnown, pageReadout, readoutFor, sectionTitle, stepFromKey, transcriptChanged } from './bookNav'
import BookSpread from './BookSpread'
import BookScroll from './BookScroll'
import TextPageTurn from './TextPageTurn'
import { drawSpreadFace, drawTextFace } from './textFace'
import { lastChange } from '../serverVersion'
import MergeMethodToggle from './MergeMethodToggle'
import ReadModeSwitch, { type ReadFlow, type ReadView } from './ReadModeSwitch'
import FlipNav from './FlipNav'
import FlowToggle from './FlowToggle'
import { TEXT_FONT_FAMILY, TEXT_SCALES } from './bookText'
import TranscriptDoc from './TranscriptDoc'
import CheckCrop from './CheckCrop'
import type { TranscriptPageHandle } from './TranscriptPage'
import TranscriptSection from './TranscriptSection'
import SideBySide, { type SideBySideRow } from './SideBySide'
import BookPageImage from './BookPageImage'
import PageReadout from '../preview/PageReadout'
import PageStatus from './PageStatus'
import TranscribeAll from './TranscribeAll'
import TranscribeProgress from './TranscribeProgress'
import type { LocateBox } from './LocateLayer'
import { boxesForQuote, lineAtPoint } from './transcriptLocate'
import { onceByKey } from './onceByKey'
import { createTranscription, type TranscriptionController } from './transcription'
import type { TextLine } from '../../../core/src/visionOcr'
import PageTurnLayer, { TURN_MS, type SpreadFaces } from './PageTurnLayer'
import PagedBook, { type PagedAt, type PagedBookHandle } from './PagedBook'
import BookFind from './BookFind'
import { contentsRows } from './bookPages'
import { findInBook } from './bookProse'
import styles from './BookView.module.css'

export type BookViewProps = {
    rows: Row[]
    view: ViewConfig
    basePath?: string
    ownsRows: boolean
    onChange: () => void
    onBarSlots: (slots: ViewBarSlots | undefined) => void
    /** The bar's add-pages button and the empty state's `[ + pages ]`. Unset until intake is wired. */
    onAddPages?: () => void
    /** The transcription controller; a story hands in one over a fake job client. Unset: the view makes its own. */
    transcription?: TranscriptionController
    /** Read these page files instead of the rows' page column: an image or PDF opened on its own. */
    files?: string[]
    /** Set when something else owns the reading mode (the PDF and image preview): a pick on the
     *  `pages | text | side by side` and `scroll | flip` pickers, or a layout pick, goes here and
     *  nothing is written to a base. */
    onReadView?: (view: ReadView) => void
    onReadFlow?: (flow: ReadFlow) => void
    onLayout?: (layout: BookLayout) => void
    /** The page zoom (1 = fit), owned by the caller: the PDF and image preview hands in the viewer's
     *  own, so reading the same file another way keeps the zoom. Unset: the view keeps its own. */
    zoom?: PreviewZoom
    /** Dark pages, owned by the caller (the preview keeps it per file in the sidecar). Unset: a
     *  base's `bookDark` key, else `appearance.pdfDarkMode`. */
    dark?: () => boolean
    onDark?: (on: boolean) => void
    /** What matches the pages of a merge, owned by the caller (the preview keeps it per pdf in the
     *  sidecar). Unset: the `pdfMerge.method` setting until this view is told otherwise. */
    mergeMethod?: () => MergeMethod
    onMergeMethod?: (method: MergeMethod) => void
    /** Where to open: a notebook page, and how far down it the reader was (0..1). */
    start?: { leaf: number; frac?: number }
    /** Where the reader is, as a notebook page and how far into it, whenever that changes. */
    onPosition?: (at: { leaf: number; frac: number; chapter?: { index: number; count: number; title: string } }) => void
    /** Whether the pane's bar rests quiet (reading a flipped book) and whether a tap on the page woke it. */
    onBarRest?: (rest: { quiet: boolean; awake: boolean }) => void
}

/** The faces of a spread. */
type Faces = { left?: Face; right?: Face }
type Shown = { key: string; faces: Faces }
type Turn = {
    id: number
    /** Shorter while more turns wait behind this one, so a burst of presses keeps up. */
    durationMs?: number
    direction: 'forward' | 'back'
    from: SpreadFaces
    to: SpreadFaces
    target: number
    toShown: Shown
}

/** How many pages from the front set a book's page shape. Within the face cache, so sampling
 *  them costs no extra loads later. */
const PAGE_SHAPE_SAMPLE = 5

const medianOf = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b)
    const m = s.length >> 1
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Run `fn` when the browser is idle, or after a frame where it has no idle callback. */
const whenIdle = (fn: () => void) => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 300 })
    else setTimeout(fn, 16)
}

const PAD = 32
const NO_PAGE_PICTURES = 'an epub has no page pictures'
/** Turns that may wait behind the one running; presses past it are dropped. */
const MAX_WAITING = 4
/** A turn's length with `waiting` more behind it: the full turn alone, down to under half in a burst. */
const turnMsFor = (waiting: number) => Math.round(TURN_MS / (1 + 0.5 * Math.min(waiting + 1, 3)))
/** Pages built ahead of a side by side flip, each way: two, so a quick second turn finds its picture drawn. */
const FLIP_AHEAD = 2
/** Pointer travel before a press on a page becomes a drag instead of a click. */
const DRAG_SLOP = 6

const asLayer = (f: Faces): SpreadFaces => ({
    left: f.left?.kind === 'ready' ? f.left.source : null,
    right: f.right?.kind === 'ready' ? f.right.source : null,
})

const missingName = (f: Face | undefined): string | undefined =>
    f?.kind === 'missing' ? f.name : undefined

// Counted over every reader, not one: a merge left in one is picked up by the next with its tiles' keys,
// and two readers can hold the bytes of two picked files of one name.
let stagedSeq = 0
let mergeSeq = 0

/** An open book: two pages meeting at a spine (one page when the pane is narrow), turned by
 *  dragging a page toward the spine, clicking its outer third, or the page-turn keys. The bar
 *  contribution (readout, the tool icons and the display panel) goes up through `onBarSlots`. */
const BookView: Component<BookViewProps> = props => {
    // In a split, only the focused book answers its keys (paneKeys.ts).
    const chrome = usePaneChrome()
    // the `of` each file's pages were last read as, to tell a pdf that changed since; '' when a rewrite
    // came before the answer
    const seenOf = new Map<string, string>()
    const noting = new Map<string, object>()
    const notePages = (file: string) => {
        if (seenOf.has(file) || noting.has(file)) return
        const mine = {}
        noting.set(file, mine)
        const done = (of?: string) => {
            if (noting.get(file) !== mine) return
            noting.delete(file)
            if (of && !seenOf.has(file)) seenOf.set(file, of)
        }
        void api.pdfPageInfo(file).then(
            now => done(now.of),
            () => done(),
        )
    }
    /** How many times a file's pages were read again: a page number from before one names another page. */
    const rereads = new Map<string, number>()
    const faces = createFaceLoader(defaultFaceDeps)
    const loader: typeof faces = {
        ...faces,
        face: l => {
            if (l.ref.kind === 'pdf') notePages(l.ref.file)
            return faces.face(l)
        },
    }
    let host!: HTMLDivElement

    // ── transcription: the server runs a job per file; this view shows its progress and the text ──
    const ownTranscription = !props.transcription
    const transcription =
        props.transcription ??
        createTranscription({
            client: api,
            book: props.basePath,
            math: () => settings.transcription.math as 'ask' | 'careful' | 'fast' | 'ai',
            setMath: m => setSettings('transcription', 'math', m),
            toast: pushToast,
        })
    onCleanup(() => ownTranscription && transcription.dispose())


    // ── pages ──
    const refs = createMemo(() =>
        props.files
            ? props.files.flatMap((file, rowIndex) => {
                  const kind = kindOf(file)
                  return kind ? [{ file, kind, rowIndex }] : []
              })
            : bookPageRefs(props.rows, props.view),
    )
    const [counts, setCounts] = createSignal<ReadonlyMap<string, number>>(new Map())
    // the latest request per file: a count that lands after a newer ask is stale and dropped
    const asked = new Map<string, symbol>()
    /** An epub's chapters, by file: each is one leaf, its title the section's divider. */
    const [epubChapters, setEpubChapters] = createSignal<ReadonlyMap<string, { index: number; title: string }[]>>(new Map())
    const isEpubRef = (r: { kind: string }) => r.kind === 'epub'
    // bumped when a file's pages were rewritten, so its page count is asked again
    const [recount, setRecount] = createSignal(0)
    // bumped with it, for the pictures a page in view already holds and the lines found on it
    const [redrawn, setRedrawn] = createSignal(0)
    createEffect(() => {
        recount()
        for (const r of refs()) {
            if ((r.kind !== 'pdf' && !isEpubRef(r)) || asked.has(r.file)) continue
            const token = Symbol(r.file)
            asked.set(r.file, token)
            const done = (n: number) => {
                if (asked.get(r.file) === token) setCounts(m => new Map(m).set(r.file, n))
            }
            if (isEpubRef(r)) {
                api.epubInfo(r.file).then(
                    info => {
                        if (asked.get(r.file) !== token) return
                        setEpubBookTitles(m => new Map(m).set(r.file, info.title ?? ''))
                        setEpubChapters(m => new Map(m).set(r.file, info.chapters))
                        done(info.chapters.length)
                    },
                    () => done(0),
                )
                continue
            }
            loader.pdfPageCount(r.file).then(done, () => done(0))
        }
    })
    const leaves = createMemo(() => expandLeaves(refs(), counts()))
    /** Until a PDF's page count arrives it holds one stand-in page, so the place cannot be told yet
     *  and nothing may read `cur()` as where the reader is. */
    const counted = createMemo(() => pageCountsKnown(refs(), counts()))
    const count = () => leaves().length
    /** Every page of this reader is an epub chapter: text only, no transcription, no page pictures. */
    const allEpub = createMemo(() => leaves().length > 0 && leaves().every(l => isEpubRef(l.ref)))
    const [epubBookTitles, setEpubBookTitles] = createSignal<ReadonlyMap<string, string>>(new Map())
    /** A section's title: the book's, else its opening heading; undefined when it has neither (or is the cover). */
    const epubSectionTitle = (file: string, page: number, text: string) =>
        sectionTitle(page, epubChapters().get(file)?.[page - 1]?.title, text)
    const epubTitle = (file: string, page: number, text = '') =>
        epubSectionTitle(file, page, text) ??
        (isCoverSection(page, text) ? epubChapters().get(file)?.[page - 1]?.title?.trim() || 'cover' : chapterLabel(page, undefined))


    // ── transcripts: loaded for every page file, since text mode sets them all ──
    // `arranged`: the page order the text was read in, sent back with every edit of one page
    type Transcript = { engine?: TranscriptEngine; at?: string; pages: PageText[]; arranged?: string | null }
    const [transcripts, setTranscripts] = createSignal<ReadonlyMap<string, Transcript>>(new Map())

    // ── mode: what shows (the pages, their transcription, or each page beside its text) and how it
    // moves (one long column, or a page at a time) ──
    const asView = (v: unknown): ReadView => (v === 'text' || v === 'side' ? v : 'pages')
    // unset, the pages and text flip and side by side scrolls; `bookMode: scroll` is the pages scrolled
    const asFlow = (mode: unknown, flow: unknown): ReadFlow =>
        flow === 'scroll' || flow === 'flip' ? flow : mode === 'scroll' || mode === 'side' ? 'scroll' : 'flip'
    const [viewReq, setViewReq] = createSignal<ReadView>(asView(props.view.bookMode))
    const [flow, setFlow] = createSignal<ReadFlow>(asFlow(props.view.bookMode, props.view.bookFlow))
    createEffect(
        on(
            () => [props.view.bookMode, props.view.bookFlow] as const,
            ([m, f]) => {
                setViewReq(asView(m))
                setFlow(asFlow(m, f))
            },
            { defer: true },
        ),
    )
    const textAvailable = () => {
        for (const t of transcripts().values()) if (t.pages.some(p => p.text.trim())) return true
        return false
    }
    // A file opened on its own may read as text before it has any: its pages show as not yet
    // transcribed while the transcription runs.
    const textAllowed = () => !!props.files || textAvailable() || transcription.progress() !== undefined
    /** What the stage and the page maths follow: scrolled pages keep the pages stage, hidden, under them. */
    const mode = (): ReadView => (allEpub() ? 'text' : viewReq() !== 'pages' && !textAllowed() ? 'pages' : viewReq())
    /** The pages scrolled, turned, or the text: where a switch keeps the place, it tells these apart. */
    const readMode = (): 'scroll' | ReadView => (mode() === 'pages' && flow() === 'scroll' ? 'scroll' : mode())
    const scrolling = () => readMode() === 'scroll'
    const texty = () => mode() !== 'pages'
    /** Text or side by side a page at a time. */
    const flipping = () => texty() && flow() === 'flip'


    // ── dark pages: the PDF viewer's dark mode, on scans and text pages alike ──
    const [darkPick, setDarkPick] = createSignal<boolean | undefined>()
    createEffect(on(() => props.view.bookDark, () => setDarkPick(undefined), { defer: true }))
    const dark = (): boolean =>
        props.dark ? props.dark() : (darkPick() ?? props.view.bookDark ?? settings.appearance.pdfDarkMode)
    const toggleDark = () => {
        const next = !dark()
        if (props.onDark) return props.onDark(next)
        setDarkPick(next)
        const path = props.basePath
        if (path) void writeConfig(path, 'bookDark', next, props.onChange)
    }
    // One dark copy per page picture, made once: the still spread, the curl and scroll share it.
    const darkCopies = new WeakMap<object, HTMLCanvasElement>()
    // a face already turned dark is never turned again (that would turn it back toward light)
    const darkMade = new WeakSet<object>()
    const shade = (f: Face | undefined): Face | undefined => {
        if (!f || f.kind !== 'ready' || !dark() || darkMade.has(f.source as object)) return f
        let c = darkCopies.get(f.source as object)
        if (!c) {
            const src = f.source as { width: number; height: number }
            c = document.createElement('canvas')
            c.width = Math.max(1, Number(src.width))
            c.height = Math.max(1, Number(src.height))
            c.getContext('2d', { willReadFrequently: true })!.drawImage(f.source, 0, 0)
            darkenCanvas(c, f.source, photosIn(f.source as object))
            darkCopies.set(f.source as object, c)
            darkMade.add(c)
        }
        return { kind: 'ready', source: c }
    }
    const chooseView = (next: ReadView) => {
        if (props.onReadView) return props.onReadView(next)
        setViewReq(next)
        const path = props.basePath
        if (!path) return
        // the flow stays as it was: an unset one follows the view, so it is written down first
        const keep = props.view.bookFlow === undefined ? flow() : undefined
        void writeConfig(path, 'bookMode', next, () =>
            keep ? writeConfig(path, 'bookFlow', keep, props.onChange) : props.onChange(),
        )
    }
    const chooseFlow = (next: ReadFlow) => {
        if (props.onReadFlow) return props.onReadFlow(next)
        setFlow(next)
        const path = props.basePath
        if (path) void writeConfig(path, 'bookFlow', next, props.onChange)
    }


    // ── layout ──
    const [requested, setRequested] = createSignal<BookLayout>(props.view.bookLayout ?? 'spread')
    createEffect(
        on(
            () => props.view.bookLayout,
            v => setRequested(v ?? 'spread'),
            { defer: true },
        ),
    )
    /** The book's key in the page memory: its base, or the file opened on its own. */
    const memoryKey = () => props.basePath ?? (props.files ? `file:${props.files.join('|')}` : undefined)
    const [leaf, setLeaf] = createLeaf(props, memoryKey)
    const [pane, setPane] = createSignal({ w: 0, h: 0 })
    // Every page's shape, as its face loads (width over height, keyed by file and PDF page).
    const [shapes, setShapes] = createSignal<ReadonlyMap<string, number>>(new Map())
    const shapeKey = (l: { ref: { file: string }; pdfPage?: number }) => `${l.ref.file}#${l.pdfPage ?? 0}`
    const noteShape = (l: { ref: { file: string }; pdfPage?: number } | undefined, f: Face | undefined) => {
        if (!l || f?.kind !== 'ready') return
        const src = f.source as { width?: number; height?: number }
        const w = Number(src.width)
        const h = Number(src.height)
        if (!(w > 0 && h > 0) || shapes().get(shapeKey(l)) === w / h) return
        setShapes(m => new Map(m).set(shapeKey(l), w / h))
    }
    /** The book's typical page shape: the median of every page shape known so far. */
    const pageAspect = createMemo(() => {
        const all = [...shapes().values()]
        return all.length ? clampAspect(medianOf(all)) : PAGE_ASPECT
    })
    /** In pages mode the pages on screen set the size: the wider of the two, so each fills its half
     *  and neither is cut. A page not loaded yet counts as the book's typical shape. */
    const spreadAspect = () => {
        const ls = leaves()
        if (ls.length === 0) return pageAspect()
        const lay: BookLayout = requested() === 'spread' && pane().w - PAD >= PAGE_MIN_W * 2 ? 'spread' : 'single'
        const s = spreadFor(clamp(leaf(), 0, ls.length - 1), ls.length, lay)
        const on = [s.left, s.right].flatMap(i => (i === undefined ? [] : [shapes().get(shapeKey(ls[i])) ?? pageAspect()]))
        return clampAspect(Math.max(...on))
    }
    const fit = createMemo(() =>
        fitBook(
            { w: Math.max(0, pane().w - PAD), h: Math.max(0, pane().h - PAD) },
            requested(),
            spreadAspect(),
        ),
    )
    const layout = () => fit().layout
    const measured = () => pane().w > 0 && pane().h > 0
    let observer: ResizeObserver | undefined
    const observe = (el: HTMLDivElement) => {
        observer ??= new ResizeObserver(entries => {
            // The stage's border box less its padding: a scrollbar zoomed pages bring takes room
            // from the content box, and fitting to that would shrink the pages as it appears.
            const t = entries[0].target as HTMLElement
            const b = entries[0].borderBoxSize?.[0]
            if (!b) return setPane({ w: entries[0].contentRect.width, h: entries[0].contentRect.height })
            const cs = getComputedStyle(t)
            const edge = (a: string, c: string) => (parseFloat(cs.getPropertyValue(a)) || 0) + (parseFloat(cs.getPropertyValue(c)) || 0)
            // a stage that is not shown (display: none) measures 0: no pane, never a negative one
            setPane({
                w: b.inlineSize > 0 ? Math.max(0, b.inlineSize - edge('padding-left', 'padding-right') - edge('border-left-width', 'border-right-width')) : 0,
                h: b.blockSize > 0 ? Math.max(0, b.blockSize - edge('padding-top', 'padding-bottom') - edge('border-top-width', 'border-bottom-width')) : 0,
            })
        })
        observer.observe(el)
    }
    onCleanup(() => observer?.disconnect())

    // ── the text: every page file's transcript, by page ──
    const pageTextOf = (l: { ref: { file: string }; pdfPage?: number }) =>
        transcripts().get(l.ref.file)?.pages.find(p => p.page === (l.pdfPage ?? 1))?.text ?? ''
    /** The lines of a page flagged for review (an empty `line` flags the page as read empty). */
    const pageChecksOf = (l: { ref: { file: string }; pdfPage?: number }) =>
        transcripts().get(l.ref.file)?.pages.find(p => p.page === (l.pdfPage ?? 1))?.checks
    const { textScale, stepText } = createTextScale()

    // ── page zoom: the pages of a flipped book and the pictures of side by side grow past fit and
    // the pane pans both ways ──
    const pagesStill = () => mode() === 'pages' && flow() === 'flip'
    const zoomable = () => !staged() && (mode() === 'side' || pagesStill())
    const scrollerEl = () => host.querySelector<HTMLElement>('[data-page-scroll]:not([data-hidden]), [data-side-by-side]')
    const ownZoom = props.zoom
        ? undefined
        : createPreviewZoom({ min: 1, max: 8, anchor: (apply, x, y) => anchorPageZoom(scrollerEl(), apply, x, y) })
    const zoomCtl = (): PreviewZoom => props.zoom ?? ownZoom!
    // a shared controller reaches below fit for the scrolled viewer; pages smaller than the pane show
    // nothing more, so the reader takes fit as its floor
    const pageZoom = () => (zoomable() ? Math.max(1, zoomCtl().zoom()) : 1)
    const stepZoom = (factor: number) => {
        const c = zoomCtl()
        // the scrolled viewer may have left the shared zoom below fit; the reader steps from fit
        if (pageZoom() * factor < 1) c.fit()
        else if (c.zoom() < 1) c.jump(factor)
        else c.stepBy(factor)
    }
    const pinchZoom = (factor: number, x: number, y: number) => {
        const c = zoomCtl()
        c.pinch(Math.max(factor, 1 / c.zoom()), x, y)
    }
    // While the reader shows, a hand-in controller anchors against the reader's pages, not the scrolled viewer's.
    createEffect(() => {
        const c = props.zoom
        if (!c) return
        onCleanup(c.anchorWith((apply, x, y) => anchorPageZoom(scrollerEl(), apply, x, y)))
    })
    onMount(() => onCleanup(attachZoomGestures(host, pinchZoom, zoomable)))
    // A reader that is not the preview's own is a book base in a pane: it registers itself so the
    // page and zoom can be read and driven (`bismuth app zoom`).
    onMount(() => {
        if (props.zoom) return
        const modeName = (): PreviewReadMode =>
            scrolling() ? 'scroll' : mode() === 'text' ? 'text' : mode() === 'side' ? 'side by side' : 'flip'
        // the pane tree reuses a leaf element under a new id, so the id is watched, not read once
        const leaf = createPaneLeafId(host)
        createEffect(() => {
            const leafId = leaf()
            if (!leafId) return
            onCleanup(
                registerPreviewPane(leafId, {
                    state: () => ({
                        path: props.basePath ?? '',
                        kind: leaves()[0]?.ref.kind === 'pdf' ? 'pdf' : 'image',
                        page: cur() + 1,
                        pageCount: count(),
                        zoom: pageZoom(),
                        mode: modeName(),
                    }),
                    zoomBy: stepZoom,
                    zoomTo: z => zoomCtl().jump(Math.max(1, z)),
                    fit: () => zoomCtl().fit(),
                }),
            )
        })
    })
    /** Text mode's face: the prose font the notes are set in (`appearance.proseFont`). */
    const family = () => FONT_STACKS[settings.appearance.proseFont] ?? FONT_STACKS['Libron'] ?? TEXT_FONT_FAMILY

    const chooseLayout = (next: BookLayout) => {
        setRequested(next)
        if (props.onLayout) return props.onLayout(next)
        const path = props.basePath
        if (!path) return
        // Absent is the default (two pages when they fit), so choosing it removes the key.
        void writeConfig(path, 'bookLayout', next === 'single' ? 'single' : undefined, props.onChange)
    }

    // ── where we are ──
    const { cur, spread } = createLeafNav({ leaf, setLeaf, count, counted, layout, measured, memoryKey })

    // ── the place: shared by every mode, so a switch keeps the page ──
    const keyOfLeaf = (l: { ref: { file: string }; pdfPage?: number }) => `${l.ref.file}#${l.pdfPage ?? 0}`
    const leafIndexOf = (key: string) => untrack(leaves).findIndex(l => keyOfLeaf(l) === key)
    const [docAt, setDocAt] = createSignal<{ key: string; frac?: number }>()
    const [docFrac, setDocFrac] = createSignal(props.start?.frac ?? 0)
    let docKey: string | undefined
    /** A notebook page the next switch into text or side by side lands on (show on page). */
    let jumpTo: number | undefined
    const placeDoc = (index: number, frac = 0) => {
        const l = untrack(leaves)[index]
        if (!l) return
        docKey = keyOfLeaf(l)
        setDocFrac(frac)
        setDocAt({ key: docKey, frac })
    }
    const onDocAt = (a: { key: string; frac: number }) => {
        docKey = a.key
        setDocFrac(a.frac)
        const i = leafIndexOf(a.key)
        if (i >= 0) setLeaf(i)
    }
    /** Text and side by side: on to the page before or after the one in view. */
    const stepDoc = (dir: 1 | -1, animate = true) => {
        const next = clamp(cur() + dir, 0, count() - 1)
        if (next === cur()) return
        batch(() => {
            if (flipping()) {
                docTurnId++
                if (animate) startTextTurn(docTurnId, dir === 1 ? 'forward' : 'back')
                else setTextTurn(null)
            }
            setLeaf(next)
            placeDoc(next)
        })
    }
    // ── a page turn in text and side by side: text alone curls as one page, side by side as an open book ──
    const [textTurn, setTextTurn] = createSignal<{
        id: number
        box: { left: number; top: number; w: number; h: number }
        from: HTMLCanvasElement
        to?: HTMLCanvasElement
        direction: 'forward' | 'back'
    } | null>(null)
    let docTurnId = 0
    let mainEl: HTMLDivElement | undefined
    /** What turns: the whole text pane, or side by side's row (its picture and text, an open book). */
    const textTurnEl = () => host.querySelector<HTMLElement>(mode() === 'side' ? '[data-side-by-side] [data-row-key]' : '[data-transcript-doc]')
    const pictureReady = (el: HTMLElement) => !el.querySelector('[data-page-image]:not([data-face-ready])')
    const turnFace = (el: HTMLElement) => {
        const text = el.querySelector<HTMLElement>('[data-side-text]')
        return text ? drawSpreadFace(el, text) : drawTextFace(el)
    }
    /** Up over the page now going, then the page arriving is drawn once it has laid out (an editor fills in a frame late). */
    const startTextTurn = (id: number, direction: 'forward' | 'back') => {
        setTextTurn(null)
        const el = textTurnEl()
        if (!el || !mainEl || !pictureReady(el)) return
        const [r, m] = [el.getBoundingClientRect(), mainEl.getBoundingClientRect()]
        if (r.width === 0 || r.height === 0) return
        setTextTurn({ id, box: { left: r.left - m.left, top: r.top - m.top, w: r.width, h: r.height }, from: turnFace(el), direction })
        requestAnimationFrame(() =>
            requestAnimationFrame(() => {
                if (textTurn()?.id !== id) return
                const arriving = textTurnEl()
                // a page whose picture is still loading just appears, rather than curling in blank
                if (!arriving || !pictureReady(arriving)) return void setTextTurn(null)
                const to = turnFace(arriving)
                setTextTurn(t => (t?.id === id ? { ...t, to } : t))
            }),
        )
    }
    /** The page in view, which flipping shows on its own. */
    const curKey = createMemo(() => {
        const l = leaves()[cur()]
        return l ? keyOfLeaf(l) : undefined
    })
    // scroll ↔ flip keeps the page
    createEffect(on(flow, () => texty() && placeDoc(untrack(cur), untrack(docFrac)), { defer: true }))
    createComputed(
        on(readMode, (m, prev) => {
            if (m === prev) return
            // opening before the pages are counted: the effect below places it once they are
            if (prev === undefined && !untrack(counted)) return
            const was = prev === 'text' || prev === 'side'
            if (m === 'text' || m === 'side') {
                if (jumpTo !== undefined) {
                    placeDoc(jumpTo)
                    jumpTo = undefined
                } else if (was && docKey !== undefined) setDocAt({ key: docKey, frac: untrack(docFrac) })
                else {
                    const s = untrack(spread)
                    placeDoc(prev === 'pages' ? (s.left ?? s.right ?? untrack(cur)) : untrack(cur), prev === undefined ? untrack(docFrac) : 0)
                }
            } else if (was && docKey !== undefined) {
                const i = leafIndexOf(docKey)
                if (i >= 0) setLeaf(i)
            }
        }),
    )
    // pages that arrive after the switch (a PDF's page count) can leave the place unset or unknown
    createEffect(() => {
        if (!texty() || !counted() || leaves().length === 0) return
        const at = untrack(docAt)
        if (!at || leafIndexOf(at.key) < 0) placeDoc(untrack(cur), at ? 0 : untrack(docFrac))
    })

    // ── faces ──
    const [shown, setShown] = createSignal<Shown | undefined>()
    const keyOf = (s: Spread) =>
        (dark() ? 'dark|' : '') +
        `${redrawn()}|` + // a load of pages since rewritten lands under a key nothing asks for
        [s.left, s.right]
            .map(i => (i === undefined ? '-' : `${leaves()[i]?.ref.file}#${leaves()[i]?.pdfPage ?? 0}`))
            .join('|')
    // A spread worked out against an older page list (one queued before a save rewrote the pages)
    // can name a leaf the book no longer has: that side loads as no page rather than throwing.
    const loadSpread = async (s: Spread): Promise<Faces> => {
        const l = leaves()
        const at = (i: number | undefined) => (i === undefined ? undefined : l[i])
        const [left, right] = await Promise.all([at(s.left) && loader.face(at(s.left)!), at(s.right) && loader.face(at(s.right)!)])
        noteShape(at(s.left), left)
        noteShape(at(s.right), right)
        return { left: shade(left), right: shade(right) }
    }
    const peekSpread = (s: Spread): Faces | null => {
        const l = leaves()
        if ((s.left !== undefined && !l[s.left]) || (s.right !== undefined && !l[s.right])) return null
        const left = s.left === undefined ? undefined : loader.peek(l[s.left])
        const right = s.right === undefined ? undefined : loader.peek(l[s.right])
        if ((s.left !== undefined && !left) || (s.right !== undefined && !right)) return null
        return { left: shade(left), right: shade(right) }
    }

    // The first few pages' shapes are read at once, so the typical shape is known before turning.
    createEffect(() => {
        const sample = leaves().slice(0, PAGE_SHAPE_SAMPLE)
        for (const l of sample) if (!isEpubRef(l.ref)) void loader.face(l).then(f => noteShape(l, f))
    })
    let loadToken = 0
    const [prefetched, setPrefetched] = createSignal(false)
    createEffect(() => {
        setPrefetched(false)
        if (mode() !== 'pages') return

        const s = spread()
        const lay = layout()
        const n = count()
        const key = keyOf(s)
        // every run retires the prefetch the last one queued, even one that loads nothing: a save
        // that rewrote the pages leaves a single stand-in page until they are counted again, and a
        // prefetch still holding the old count would ask for pages past it
        const token = ++loadToken
        if (n === 0) return setShown(undefined)
        if (!counted()) return
        // The spreads either side load once the browser is idle, so the turn that just ended and
        // the pages on screen never wait behind them (a text page is drawn on the main thread).
        const prefetch = () =>
            whenIdle(() => {
                if (token !== loadToken) return
                const ps: Promise<unknown>[] = []
                for (const dir of [1, -1] as const) {
                    const t = stepSpread(cur(), n, lay, dir)
                    if (t !== cur()) ps.push(loadSpread(spreadFor(t, n, lay)))
                }
                void Promise.all(ps).then(() => token === loadToken && setPrefetched(true))
            })
        if (untrack(shown)?.key === key) return prefetch()
        void loadSpread(s).then(faces => {
            if (token !== loadToken) return
            setShown({ key, faces })
            prefetch()
        })
    })

    // ── turning ──
    const [turn, setTurn] = createSignal<Turn | null>(null)
    const [drag, setDrag] = createSignal<{ x: number; y: number } | null>(null)
    const [turnState, setTurnState] = createSignal<'idle' | 'turning' | 'settled'>('idle')
    let turnId = 0
    let starting = false

    const commit = (t: Turn) =>
        batch(() => {
            setLeaf(t.target)
            setShown(t.toShown)
            setTurn(null)
            setTurnState('settled')
        })
    /** Take the turn back: the book stays on the pages it was leaving. */
    const endTurn = () => {
        waiting.length = 0
        // the page box may be drawn anew before the pointer lets go, and never hear of it
        press = undefined
        setDrag(null)
        if (!turn()) return
        batch(() => {
            setTurn(null)
            setTurnState('settled')
        })
    }
    const finishNow = () => {
        const t = turn()
        if (t && !drag()) commit(t)
    }

    const begin = async (dir: 1 | -1, at?: { x: number; y: number }): Promise<boolean> => {
        if (drag() || count() === 0) return false
        // a zoomed page is panned, not turned: the next page just comes up
        if (pageZoom() > 1) {
            setLeaf(stepSpread(cur(), count(), layout(), dir))
            return false
        }
        // a turn cut short takes the turns waiting behind it with it
        if (turn()) waiting.length = 0
        finishNow()
        const from = untrack(shown)
        const target = stepSpread(cur(), count(), layout(), dir)
        if (!from || target === cur()) return false
        const ts = spreadFor(target, count(), layout())
        let toFaces = peekSpread(ts)
        if (!toFaces) {
            starting = true
            const startedAt = cur()
            const startedIn = mode()
            const drawnAs = redrawn()
            try {
                toFaces = await loadSpread(ts)
            } finally {
                starting = false
            }
            // the pages loaded after a switch to the other mode, or a rewrite: their spread no longer exists
            if (turn() || cur() !== startedAt || mode() !== startedIn || redrawn() !== drawnAs) return false
        }
        batch(() => {
            setTurn({
                id: ++turnId,
                direction: dir === 1 ? 'forward' : 'back',
                from: asLayer(from.faces),
                to: asLayer(toFaces),
                target,
                toShown: { key: keyOf(ts), faces: toFaces },
            })
            setDrag(at ?? null)
            setTurnState('turning')
        })
        return true
    }

    // Key and click turns run one after another, so a burst of presses lands one spread each. A press
    // while a turn runs the same way waits behind it rather than cutting it short; the waiting turns
    // then run back to back on the same turn layer, quicker the more are waiting.
    let chain: Promise<unknown> = Promise.resolve()
    const waiting: (1 | -1)[] = []
    const dirOf = (t: Turn): 1 | -1 => (t.direction === 'forward' ? 1 : -1)
    /** Where the turn running now and every waiting one will have landed. */
    const landing = () => {
        const t = turn()
        let at = t ? t.target : cur()
        for (const d of waiting) at = stepSpread(at, count(), layout(), d)
        return at
    }
    const turnBy = (dir: 1 | -1) => {
        const t = turn()
        if (t && !drag() && dirOf(t) === dir) {
            if (waiting.length >= MAX_WAITING) return
            waiting.push(dir)
            // the spread it will land on loads now, so its turn starts the moment the one before ends
            void loadSpread(spreadFor(landing(), count(), layout()))
            return
        }
        waiting.length = 0
        chain = chain.then(() => begin(dir)).catch(() => false)
    }
    /** The next waiting turn, started on the layer the last one used, or false when its pages are not in yet. */
    const chainNext = (t: Turn, dir: 1 | -1): boolean => {
        const target = stepSpread(t.target, count(), layout(), dir)
        if (target === t.target) return false
        const ts = spreadFor(target, count(), layout())
        const toFaces = peekSpread(ts)
        if (!toFaces) return false
        batch(() => {
            setLeaf(t.target)
            setShown(t.toShown)
            setTurn({
                id: ++turnId,
                direction: dir === 1 ? 'forward' : 'back',
                from: asLayer(t.toShown.faces),
                to: asLayer(toFaces),
                target,
                toShown: { key: keyOf(ts), faces: toFaces },
                durationMs: turnMsFor(waiting.length),
            })
            setTurnState('turning')
        })
        return true
    }

    const onSettled = (t: Turn) => (committed: boolean) => {
        if (turn()?.id !== t.id) return
        if (!committed) {
            waiting.length = 0
            return batch(() => {
                setTurn(null)
                setTurnState('settled')
            })
        }
        const next = waiting.shift()
        if (next === undefined) return commit(t)
        if (chainNext(t, next)) return
        // its pages are not in yet: the layer holds the landed spread, flat, until they are, then
        // the burst goes on from there on the same layer
        const ts = spreadFor(stepSpread(t.target, count(), layout(), next), count(), layout())
        void loadSpread(ts).then(
            () => {
                if (turn()?.id !== t.id) return
                if (!chainNext(t, next)) {
                    waiting.length = 0
                    commit(t)
                }
            },
            () => {
                if (turn()?.id !== t.id) return
                waiting.length = 0
                commit(t)
            },
        )
    }

    // ── keys ──
    onMount(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!paneTakesKey(e, host, chrome?.focused) || isTypingTarget(e.target) || scrolling()) return
            const dir = stepFromKey(
                e,
                {
                    next: settings.keybindings['book-next-page'],
                    prev: settings.keybindings['book-prev-page'],
                },
                matchesKeybinding,
            )
            if (!dir || drag()) return
            e.preventDefault()
            if (pagedText()) return pagedH?.turn(dir, { animate: !e.repeat })
            // text and side by side move a page through the column (or flip to it); the curl is the pages'
            // a held key runs through the pages: drawing and curling each one would only stutter
            if (texty()) return stepDoc(dir, !e.repeat)
            turnBy(dir)
        }
        window.addEventListener('keydown', onKey)
        onCleanup(() => window.removeEventListener('keydown', onKey))
    })

    // ── dragging ──
    let press: { x: number; y: number; dir: 1 | -1; id: number } | undefined
    const local = (e: PointerEvent) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
        return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width }
    }
    const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0 || drag() || turn() || mode() !== 'pages' || pageZoom() > 1) return
        const p = local(e)
        const f = p.x / p.w
        const dir: 1 | -1 | 0 =
            layout() === 'single' ? (f >= 0.5 ? 1 : -1) : f >= 0.75 ? 1 : f <= 0.25 ? -1 : 0
        if (dir === 0) return
        press = { x: p.x, y: p.y, dir, id: e.pointerId }
    }
    const onPointerMove = (e: PointerEvent) => {
        if (!press || e.pointerId !== press.id) return
        const p = local(e)
        if (drag()) return setDrag({ x: p.x, y: p.y })
        if (starting || turn() || Math.hypot(p.x - press.x, p.y - press.y) < DRAG_SLOP) return
        const el = e.currentTarget as HTMLElement
        const id = e.pointerId
        const dir = press.dir
        void begin(dir, { x: p.x, y: p.y }).then(ok => {
            if (!ok) {
                press = undefined
                return
            }
            // released while the next spread was loading: let the leaf settle on its own
            if (!press || press.id !== id) {
                setDrag(null)
                return
            }
            try {
                el.setPointerCapture(id)
            } catch {
                // a synthetic pointer has nothing to capture
            }
        })
    }
    const onPointerEnd = (e: PointerEvent) => {
        if (!press || e.pointerId !== press.id) return
        press = undefined
        if (drag()) setDrag(null)
    }


    // ── transcription: the text of each page, and what runs to fill it ──
    // A read that crosses a save could bring back the text from before it, so reads wait for the
    // file's saves and one overtaken by a save is made again.
    const savesInFlight = new Map<string, number>()
    const readAfterSaves = new Set<string>()
    let saveCount = 0
    let readCount = 0
    /** Per file, the latest read to have answered: one begun before it is of an older text. */
    const answered = new Map<string, number>()
    const loadTranscript = (file: string): Promise<void> => {
        if (savesInFlight.get(file)) {
            readAfterSaves.add(file)
            return Promise.resolve()
        }
        const startedAt = saveCount
        const mine = ++readCount
        const stamp = transcription.stamp()
        return api.storedTranscript(file).then(
            t => {
                if (startedAt !== saveCount) return loadTranscript(file)
                if (mine < (answered.get(file) ?? 0)) return
                answered.set(file, mine)
                // the pages were rearranged: typing not yet saved is of the older order, so it goes out
                // under that one, to be refused, before the text is replaced
                const had = transcripts().get(file)
                if (had && had.arranged !== t.arranged) {
                    flushTyping(file)
                    if (/\.pdf$/i.test(file)) void recheckPages(file)
                    if (startedAt !== saveCount) return loadTranscript(file)
                }
                setTranscripts(m => new Map(m).set(file, t))
                transcription.settle(
                    file,
                    t.pages.map(p => p.page),
                    stamp,
                )
            },
            () => undefined,
        )
    }
    onCleanup(transcription.onWrote(file => void loadTranscript(file)))
    const loaded = new Set<string>()
    // Its text changed from outside (an agent, another window): every page shows it, and a page with
    // typing not yet saved keeps that typing (TranscriptPage). Our own saves make no event.
    createEffect(
        on(
            lastChange,
            change => {
                for (const file of loaded) if (transcriptChanged(change.paths, file)) void loadTranscript(file)
            },
            { defer: true },
        ),
    )
    createEffect(() => {
        for (const r of refs()) {
            if (loaded.has(r.file)) continue
            loaded.add(r.file)
            void loadTranscript(r.file)
            transcription.adopt(r.file)
        }
    })
    // Automatic transcription tries each file once per session, silently; a page that stays empty shows the button.
    createEffect(() => {
        const t = transcripts()
        // an epub's text is the book, not a transcription: it fills on open whatever `auto` says
        for (const l of leaves())
            if (t.has(l.ref.file) && !pageTextOf(l).trim() && (isEpubRef(l.ref) || settings.transcription.auto)) transcription.auto(l.ref.file)
    })
    // Pages the built-in reader transcribed before math was looked for keep its garbled formulas:
    // once per file a session those that look like math get the `transcription.math` treatment.
    createEffect(() => {
        for (const [file, tr] of transcripts()) {
            if (tr.engine !== 'on-device') continue
            const pages = tr.pages.filter(p => looksLikeMath(p.text)).map(p => p.page)
            if (pages.length > 0) transcription.storedMath(file, pages)
        }
    })
    /** Notebook pages that have no text, among files whose transcript has loaded. */
    const emptyLeaves = createMemo(() => {
        const t = transcripts()
        const out: number[] = []
        leaves().forEach((l, i) => {
            if (!isEpubRef(l.ref) && t.has(l.ref.file) && !pageTextOf(l).trim()) out.push(i)
        })
        return out
    })
    const transcribeAll = () => {
        const byFile = new Map<string, number[]>()
        for (const i of emptyLeaves()) {
            const l = leaves()[i]
            byFile.set(l.ref.file, [...(byFile.get(l.ref.file) ?? []), l.pdfPage ?? 1])
        }
        for (const [f, pages] of byFile) transcription.start(f, { pages })
    }
    const readAgain = (leafIndex: number, engine: TranscribeEngine) => {
        const l = leaves()[leafIndex]
        if (l) transcription.start(l.ref.file, { pages: [l.pdfPage ?? 1], engine })
    }

    // ── text mode and side by side: one editable section per page ──
    const handles = new Map<string, TranscriptPageHandle>()
    const pageRef = (key: string, h: TranscriptPageHandle | undefined) => {
        if (!h) return void handles.delete(key)
        handles.set(key, h)
    }
    const flushTyping = (file: string) => {
        for (const [key, h] of [...handles]) if (leaves()[leafIndexOf(key)]?.ref.file === file) h.flush()
    }
    const arrangedOf = (file: string) => transcripts().get(file)?.arranged
    /** Text typed before the file's own was read: it is saved once that is in, if the page held none and the
     *  pages are still those it was typed on. */
    const unreadText = new Map<string, string>()
    /** The message saying what was typed on a page was not saved, by page. */
    const unreadToasts = new Map<string, number>()
    const saveUnread = async (key: string, file: string, page: number, typed: string) => {
        const waiting = unreadText.has(key)
        unreadText.set(key, typed)
        // more typing while the read is on its way: the one waiting for it saves the latest
        if (waiting) return
        const pagesThen = rereads.get(file)
        await loadTranscript(file)
        await rechecks.get(file)?.done
        const text = unreadText.get(key)
        // later typing was saved by itself once the text was in
        if (text === undefined) return
        unreadText.delete(key)
        const t = untrack(transcripts).get(file)
        if (t && rereads.get(file) === pagesThen && !t.pages.find(p => p.page === page)?.text) return saveText(key, text)
        // one message per page typed on, holding the latest text: each pause would otherwise add another
        const shown = unreadToasts.get(key)
        if (shown !== undefined) dismissToast(shown)
        unreadToasts.set(
            key,
            pushFailureToast(`couldn't read the text of ${basename(file)} in time, so what you typed on page ${page} was not saved`, undefined, {
                ttl: 0,
                action: { label: 'copy the text', onClick: () => copyText(text) },
            }),
        )
    }
    const saveText = (key: string, text: string) => {
        const l = leaves()[leafIndexOf(key)]
        // its page left the book while the typing waited to be saved
        if (!l)
            return void pushFailureToast('the page you were typing on is gone, so what you typed was not saved', undefined, {
                ttl: 0,
                action: { label: 'copy the text', onClick: () => copyText(text) },
            })
        const page = l.pdfPage ?? 1
        // which page order this was typed on is not known, and text may be there that was never shown
        if (l.ref.kind === 'pdf' && !untrack(transcripts).has(l.ref.file)) return void saveUnread(key, l.ref.file, page, text)
        unreadText.delete(key)
        setTranscripts(m => {
            const t = m.get(l.ref.file) ?? { pages: [] }
            const pages = t.pages.some(p => p.page === page)
                ? t.pages.map(p => (p.page === page ? { ...p, text } : p))
                : [...t.pages, { page, text }]
            return new Map(m).set(l.ref.file, { ...t, pages })
        })
        const file = l.ref.file
        saveCount++
        savesInFlight.set(file, (savesInFlight.get(file) ?? 0) + 1)
        api.setTranscriptPage(file, page, text, arrangedOf(file))
            .catch(e => {
                if (!isRearranged(e)) return pushFailureToast(`couldn't save the text: ${(e as Error).message}`, e)
                readAfterSaves.add(file)
                // stays until dismissed: the text is nowhere else once the page is read again
                pushFailureToast(`the pages of ${basename(file)} were rearranged, so what you typed on page ${page} was not saved`, e, {
                    ttl: 0,
                    action: { label: 'copy the text', onClick: () => copyText(text) },
                })
            })
            .finally(() => {
                const left = (savesInFlight.get(file) ?? 1) - 1
                if (left > 0) return void savesInFlight.set(file, left)
                savesInFlight.delete(file)
                if (readAfterSaves.delete(file)) void loadTranscript(file)
            })
    }
    /** `[ looks right ]` on a check: it goes from the page at once, then from the companion. */
    const approveCheck = (key: string, line: string) => {
        const l = leaves()[leafIndexOf(key)]
        if (!l) return
        const page = l.pdfPage ?? 1
        setTranscripts(m => {
            const t = m.get(l.ref.file)
            if (!t) return m
            const pages = t.pages.map(p => {
                if (p.page !== page || !p.checks) return p
                const at = p.checks.findIndex(c => c.line === line)
                return at < 0 ? p : { ...p, checks: p.checks.filter((_, i) => i !== at) }
            })
            return new Map(m).set(l.ref.file, { ...t, pages })
        })
        const file = l.ref.file
        api.approveTranscriptCheck(file, page, line, arrangedOf(file)).catch(e => {
            pushFailureToast(`couldn't approve the line: ${(e as Error).message}`, e)
            if (isRearranged(e)) void loadTranscript(file)
        })
    }
    /** The scan strip a flagged line was read from, found through the page's on-device line boxes. */
    const cropOf = (key: string, line: string) => {
        const l = leaves()[leafIndexOf(key)]
        if (!l || line === '') return undefined
        return (
            <CheckCrop
                face={() => loader.face(l).then(f => shade(f)!)}
                boxes={() => pageLines(l).then(lines => boxesForQuote(lines, line))}
            />
        )
    }
    const multiFile = createMemo(() => new Set(leaves().map(l => l.ref.file)).size > 1)
    const lonelyImage = createMemo(() => leaves().length === 1 && leaves()[0].ref.kind === 'image')
    /** Each page's section, made once per page: text and labels are read live, so an edit or a
     *  finished page never rebuilds a section (which would move the scroll and the caret). */
    const leafKeys = createMemo(() => leaves().map(keyOfLeaf), [], {
        equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]),
    })
    const docPages = (() => {
        const mapped = mapArray(leafKeys, (key, i) => {
            const l = () => leaves()[i()]
            const page = untrack(() => l().pdfPage ?? 1)
            const file = untrack(() => l().ref.file)
            const kind = untrack(() => l().ref.kind)
            const name = basename(file)
            const text = createMemo(() => pageTextOf(l()))
            const checks = createMemo(() => pageChecksOf(l()))
            const stateOf = () => transcription.pageState(file, page)
            return {
                key,
                /** An epub section's chapter label: its running head and its opener. */
                get chapter() {
                    return kind === 'epub' ? epubSectionTitle(file, page, text()) : undefined
                },
                /** The epub's cover jacket: no opener, folio or running head. */
                get bare() {
                    return kind === 'epub' && isCoverSection(page, text())
                },
                get label() {
                    if (lonelyImage()) return undefined
                    if (kind === 'epub') return multiFile() ? `${name} // ${epubTitle(file, page, text())}` : epubTitle(file, page, text())
                    if (kind === 'image') return multiFile() ? name : `page ${page}`
                    return multiFile() ? `${name} // page ${page}` : `page ${page}`
                },
                get text() {
                    return text()
                },
                get checks() {
                    return checks()
                },
                // an `epub:<entry>` image in a chapter's text is an entry of this section's own file; only an
                // epub section draws figures, so a PDF or image transcript keeps its text plain
                resolveImage:
                    kind === 'epub'
                        ? (target: string) => api.epubResourceUrl(file, decodeEpubEntry(target.replace(/^epub:/, '')))
                        : undefined,
                onApprove: (line: string) => approveCheck(key, line),
                crop: (line: string) => cropOf(key, line),
                status: kind === 'epub' ? undefined : (
                    <PageStatus
                        state={stateOf()}
                        empty={transcripts().has(file) && !text().trim() && !transcription.pageState(file, page) && !checks()?.some(c => c.line === '')}
                        onRetry={() => transcription.start(file, { pages: [page] })}
                    />
                ),
            }
        })
        return createMemo(() => mapped())
    })()
    const flipPages = createMemo(() => docPages().filter(p => p.key === curKey()))

    // ── paged text: the sections laid out as the pages of a book ──
    let pagedH: PagedBookHandle | undefined
    const [pagedAt, setPagedAt] = createSignal<PagedAt>()
    const [awake, setAwake] = createSignal(false)
    /** Text a page at a time is the paged reader; scrolled text keeps the editors in one column. */
    const pagedText = () => !staged() && mode() === 'text' && flow() === 'flip'
    createEffect(on(pagedText, v => !v && setPagedAt(undefined)))
    const pagedSections = (() => {
        const mapped = mapArray(docPages, p => ({
            get key() {
                return p.key
            },
            get text() {
                return p.text
            },
            get opener() {
                return p.chapter
            },
            get bare() {
                return p.bare
            },
            get head() {
                return p.chapter ?? p.label ?? ''
            },
            get resolveImage() {
                return p.resolveImage
            },
            get status() {
                return p.status
            },
        }))
        return createMemo(() => mapped())
    })()
    /** The epub's own title, else the file name without its extension, else the base's name. */
    const bookTitle = (): string => {
        const f = leaves()[0]?.ref.file
        if (f) return epubBookTitles().get(f)?.trim() || basename(f).replace(/\.[^.]+$/, '')
        return basename(props.basePath ?? '').replace(/(\.base\.jsonl|\.[^.]+)$/, '')
    }
    const onPagedAt = (at: PagedAt) => {
        const l = leaves()[at.leaf]
        if (!l) return
        batch(() => {
            if (at.start !== pagedAt()?.start || at.leaf !== pagedAt()?.leaf) setAwake(false)
            setPagedAt(at)
            docKey = keyOfLeaf(l)
            setDocFrac(at.frac)
            setLeaf(at.leaf)
        })
    }
    createEffect(() => {
        const quiet = !staged() && (pagedText() || (mode() === 'pages' && flow() === 'flip'))
        props.onBarRest?.({ quiet, awake: quiet && awake() })
    })

    onCleanup(() => props.onBarRest?.({ quiet: false, awake: false }))

    // ── contents: an epub's chapters, as a menu at the button ──
    const [contentsMenu, setContentsMenu] = createSignal<{ x: number; y: number } | null>(null)
    const goSection = (i: number) => (pagedText() ? pagedH?.goToSection(i) : jump(i))
    const contentsItems = (): MenuItem[] => {
        const heads = pagedSections().map(s => s.head)
        const at = pagedText() ? pagedAt() : undefined
        const rows = at
            ? contentsRows(heads, at.starts, at.exact, at.leaf)
            : heads.map((label, i) => ({ label, detail: '', current: i === cur() }))
        return rows.map((r, i) => ({
            label: r.label,
            detail: r.detail || undefined,
            icon: r.current ? 'Check' : undefined,
            onSelect: () => goSection(i),
        }))
    }

    // ── find in the book: the matches over every section's text ──
    const [findOpen, setFindOpen] = createSignal(false)
    const [findQuery, setFindQuery] = createSignal('')
    const [findAt, setFindAt] = createSignal(0)
    const hits = createMemo(() => (findOpen() && findQuery().trim() ? findInBook(docPages().map(p => p.text), findQuery()) : []))
    const revealHit = (h: { leaf: number; from: number; to: number }) => {
        if (pagedText()) return pagedH?.reveal(h.leaf, h.from, h.to)
        const p = docPages()[h.leaf]
        if (!p) return
        placeDoc(h.leaf)
        const words = p.text.slice(h.from, h.to)
        requestAnimationFrame(() => handles.get(p.key)?.reveal(words, { from: h.from, focus: false }))
    }
    const stepFind = (dir: 1 | -1) => {
        const n = hits().length
        if (n === 0) return
        const next = dir === 1 ? (findAt() % n) + 1 : findAt() <= 1 ? n : findAt() - 1
        setFindAt(next)
        revealHit(hits()[next - 1])
    }
    const closeFind = () => {
        setFindOpen(false)
        setFindQuery('')
        setFindAt(0)
    }
    onMount(() => {
        const onFindKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || mode() !== 'text' || staged() || host.offsetParent === null) return
            if (!(e.target instanceof Node) || !host.contains(e.target)) return
            if (!matchesKeybinding(e, settings.keybindings.find)) return
            e.preventDefault()
            setFindOpen(true)
        }
        window.addEventListener('keydown', onFindKey)
        onCleanup(() => window.removeEventListener('keydown', onFindKey))
    })

    // ── locate: a selection in a section boxes its lines on the page image, and back ──
    // Dragging a selection asks for a page's lines on every update, and each read starts a helper.
    const loadPageLines = onceByKey((l: { ref: { file: string }; pdfPage?: number }) => `${redrawn()}|${keyOfLeaf(l)}`, async (l: { ref: { file: string }; pdfPage?: number }): Promise<TextLine[]> => {
        const page = l.pdfPage ?? 1
        const res = await api.transcriptLines(l.ref.file, [page])
        return res.pages.find(p => p.page === page)?.lines ?? []
    })
    const pageLines = (l: { ref: { file: string }; pdfPage?: number }): Promise<TextLine[]> =>
        loadPageLines(l).catch(() => [])
    const [located, setLocated] = createSignal<{ key: string; boxes: LocateBox[] }>()
    let locateToken = 0
    const onSideSelect = (leafIndex: number, selection: string) => {
        const l = leaves()[leafIndex]
        if (!l) return
        const key = keyOfLeaf(l)
        const token = ++locateToken
        if (!selection.trim()) return setLocated(cur => (cur?.key === key ? undefined : cur))
        void pageLines(l).then(lines => token === locateToken && setLocated({ key, boxes: boxesForQuote(lines, selection) }))
    }
    const onPagePoint = (leafIndex: number, x: number, y: number) => {
        const l = leaves()[leafIndex]
        if (!l) return
        void pageLines(l).then(lines => {
            const line = lineAtPoint(lines, x, y)
            if (line) handles.get(keyOfLeaf(l))?.reveal(line.text)
        })
    }
    const showOnPage = (leafIndex: number, selection: string) => {
        const l = leaves()[leafIndex]
        if (!l) return
        const key = keyOfLeaf(l)
        const token = ++locateToken
        void pageLines(l).then(lines => token === locateToken && setLocated({ key, boxes: boxesForQuote(lines, selection) }))
        jumpTo = leafIndex
        chooseView('side')
    }

    // ── a page's right-click menu ──
    const [pageMenu, setPageMenu] = createSignal<{ x: number; y: number; items: MenuItem[] } | null>(null)
    /** A page's own rows: read it again with a chosen reader. */
    const pageMenuItems = (leafIndex: number, extra: MenuItem[] = []): MenuItem[] => [
        ...extra,
        { label: 'read again on-device', icon: 'RefreshCw', onSelect: () => readAgain(leafIndex, 'on-device') },
        { label: 'read again with the math reader', icon: 'Sigma', onSelect: () => readAgain(leafIndex, 'marker') },
        { label: 'read again with ai', icon: 'Sparkles', onSelect: () => readAgain(leafIndex, 'ai') },
    ]
    /** Inside a pane the page's rows join the pane's own menu (split, close): one menu every time.
     *  On its own (a story) the book shows them itself. */
    const openPageMenu = (e: MouseEvent, items: MenuItem[]) => {
        if (host.closest('[data-pane-leaf]')) return addPaneMenuItems(e, items)
        e.preventDefault()
        e.stopPropagation()
        setPageMenu({ x: e.clientX, y: e.clientY, items })
    }
    const onBoxContextMenu = (e: MouseEvent) => {
        if (mode() !== 'pages' || turn() || armed()) return
        const sp = spread()
        const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
        const right = (e.clientX - box.left) / box.width >= 0.5
        const leafIndex = layout() === 'spread' ? (right ? sp.right : sp.left) : (sp.left ?? sp.right)
        if (leafIndex === undefined || !leaves()[leafIndex]) return
        openPageMenu(e, pageMenuItems(leafIndex))
    }
    const onSectionMenu = (e: MouseEvent, key: string, selection: string) => {
        const i = leafIndexOf(key)
        // an epub chapter has no page to show on, and reading it again would drop hand edits and marks
        if (i < 0 || isEpubRef(leaves()[i].ref)) return
        const extra: MenuItem[] =
            selection.trim() && mode() === 'text'
                ? [{ label: 'show on page', icon: 'Search', onSelect: () => showOnPage(i, selection) }]
                : []
        openPageMenu(e, pageMenuItems(i, extra))
    }
    // The notebook pages on screen: the spread's own leaves.
    const visibleLeaves = createMemo(() => {
        const s = spread()
        return [s.left, s.right].filter((i): i is number => i !== undefined)
    })


    // ── annotations: boxes and bookmarks go through the preview's annotation store ──
    // One store per page FILE on screen, shared with the PDF/image preview of the same file: it
    // loads the file's `.draw` sidecar, saves a PDF's boxes inside the PDF and an image's in the
    // sidecar, and owns that file's undo stack. A PDF's highlight ids hash its page geometry, which
    // the face loader records as it renders each page.
    const history = createEditHistory()
    const leaseStore = (file: string) => {
        const lease = acquireAnnotationStore(file, { pageGeom: i => loader.pdfPageGeom(file, i) })
        // A PDF holds its own highlights; take them in only when no holder of the shared store has,
        // since setting them again resets the store's undo history.
        if (/\.pdf$/i.test(file) && !untrack(() => lease.store.highlightsSettled?.()))
            void api.pdfHighlights(file).then(
                r => lease.store.setPdfHighlights(r.pages),
                () => undefined,
            )
        return lease
    }
    const pageStores = createPageStores(
        file => {
            const lease = leaseStore(file)
            return { store: lease.store, dispose: () => void lease.release() }
        },
        { onRetire: f => history.forget(f), beforeFlush: f => rechecks.get(f)?.done },
    )
    let closed = false
    let lastEpochs = ''
    onCleanup(() => {
        closed = true
        void pageStores.close()
    })
    // A file's store is the shared one, which waits for any earlier holder's pending saves itself.
    createEffect(() => {
        const wanted = visibleLeaves()
            .map(i => leaves()[i]?.ref.file)
            .filter((f): f is string => !!f)
        // A file whose pages were rewritten has a fresh shared store: let the old one go first.
        const epochs = wanted.map(f => `${f}@${storeEpoch(f)}`).join('|')
        untrack(() => {
            if (closed) return
            if (epochs !== lastEpochs) {
                const before = new Set(lastEpochs.split('|'))
                const stale = wanted.filter(f => !before.has(`${f}@${storeEpoch(f)}`))
                if (stale.length) pageStores.sync(pageStores.files().filter(f => !stale.includes(f)))
                lastEpochs = epochs
            }
            pageStores.sync(wanted)
        })
    })
    const editFile = (file: string, fn: (d: DrawingDoc) => DrawingDoc) => {
        // an edit that waits takes its place in the undo order as it is made
        askFirst(file)
        const waits = rechecks.has(file)
        if (waits && untrack(() => pageStores.get(file))) history.record(file)
        onPages(file, store => {
            const before = untrack(store.doc)
            store.edit(fn)
            const changed = untrack(store.doc) !== before
            if (waits && !changed) history.unrecord(file)
            else if (!waits && changed) history.record(file)
        })
    }
    onMount(() => {
        const onUndoKey = (e: KeyboardEvent) => {
            if (!paneTakesKey(e, host, chrome?.focused) || isTypingTarget(e.target)) return
            const redo = matchesKeybinding(e, settings.keybindings['ink-redo'])
            if (!redo && !matchesKeybinding(e, settings.keybindings['ink-undo'])) return
            // behind the edits that wait for a rewritten file's pages
            const of = (file: string) =>
                pageStores.get(file) && { undo: () => onPages(file, s => s.undo()), redo: () => onPages(file, s => s.redo()) }
            if (redo ? history.redo(of) : history.undo(of)) e.preventDefault()
        }
        window.addEventListener('keydown', onUndoKey)
        onCleanup(() => window.removeEventListener('keydown', onUndoKey))
    })

    // Settled seam: every page on screen has its sidecar loaded (and a PDF's own highlights taken
    // in, which resets the store's undo history), so an edit will take and stay undoable.
    const annotationsReady = () =>
        slots().length > 0 &&
        slots().every(sl => {
            const store = pageStores.get(sl.file)
            return store?.loadState() === 'ready' && (!/\.pdf$/i.test(sl.file) || store.highlightsSettled?.() !== false)
        })

    // region highlights
    const [armed, setArmed] = createSignal(false)
    const [colorMenu, setColorMenu] = createSignal<{ x: number; y: number } | null>(null)
    const sizeOf = (f: Face | undefined) => {
        if (f?.kind !== 'ready') return undefined
        const src = f.source as { width?: number; height?: number }
        return { w: Number(src.width), h: Number(src.height) }
    }
    const slots = createMemo(() => {
        const s = shown()
        const sp = spread()
        if (!s || s.key !== keyOf(sp)) return []
        return pageSlots({
            spread: sp,
            layout: layout(),
            pageSize: zPage(),
            leaves: leaves(),
            sizes: { left: sizeOf(s.faces.left), right: sizeOf(s.faces.right) },
        })
    })
    // The transcript lines under a new box gain `==marks==`; where on-device recognition is
    // unavailable the box is all that saves.
    const markRegion = async (l: BookLeaf, region: { x: number; y: number; w: number; h: number }) => {
        const page = l.pdfPage ?? 1
        const arranged = arrangedOf(l.ref.file)
        try {
            const res = await api.transcriptLines(l.ref.file, [page])
            const lines = res.pages.find(p => p.page === page)?.lines ?? []
            const quotes = linesInRegion(lines, region)
            if (quotes.length === 0) return
            await api.markTranscript({ file: l.ref.file, page, add: quotes, arranged })
            await loadTranscript(l.ref.file)
        } catch (e) {
            // anything else: no recognition here
            if (!isRearranged(e)) return
            pushFailureToast(`the pages of ${basename(l.ref.file)} were rearranged, so the text under the highlight was not marked`)
            await loadTranscript(l.ref.file)
        }
    }

    // text highlights: a selection inside a section becomes `==mark==`, or unwraps when it is inside one
    const onHighlightClick = () => {
        if (pagedText()) {
            pagedH?.toggleMark()
            return
        }
        if (texty()) {
            // a flipped page's neighbours keep their editors, and any selection, while hidden
            const shown = flipping() ? [handles.get(curKey() ?? '')] : [...handles.values()]
            for (const h of shown) if (h?.selection()) return h.toggleMark()
            return
        }
        setArmed(v => !v)
    }
    // the highlight-text key is the bar's highlight button: in text it marks the selection, which
    // sits inside a section's editor, so this listens on the window rather than past the editor
    onMount(() => {
        const onHighlightKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || e.repeat || !texty() || host.offsetParent === null) return
            if (!(e.target instanceof Node) || !host.contains(e.target)) return
            if (!matchesKeybinding(e, settings.keybindings['highlight-text'])) return
            e.preventDefault()
            onHighlightClick()
        }
        window.addEventListener('keydown', onHighlightKey)
        onCleanup(() => window.removeEventListener('keydown', onHighlightKey))
    })


    // bookmarks
    const [bookmarksOpen, setBookmarksOpen] = createSignal(false)
    const toggleBookmarks = () => setBookmarksOpen(v => !v)
    const bookFiles = createMemo(() => [...new Set(leaves().map(l => leafBookmarkTarget(l).file))], [], {
        equals: (a, b) => a.join('\n') === b.join('\n'),
    })
    const [sidecars, setSidecars] = createSignal<ReadonlyMap<string, DrawingDoc | null>>(new Map())
    // One read per page file when the panel opens (or the file list changes, or a file's pages were
    // rewritten); no store is kept for a page off screen.
    createEffect(() => {
        if (!bookmarksOpen()) return
        sidecarsRev()
        void readSidecars(bookFiles(), api.read).then(fresh =>
            // a page on screen already holds a newer doc than the file does
            setSidecars(prev => {
                const m = new Map(fresh)
                for (const f of pageStores.files()) if (prev.has(f)) m.set(f, prev.get(f)!)
                return m
            }),
        )
    })
    // A page turned away from keeps its last doc here, since the file may not have caught up yet.
    createEffect(() => {
        for (const f of pageStores.files()) {
            const store = pageStores.get(f)
            if (store?.loadState() !== 'ready') continue
            const doc = store.doc()
            untrack(() => {
                if (sidecars().get(f) !== doc) setSidecars(m => new Map(m).set(f, doc))
            })
        }
    })
    const bookmarks = createMemo(() => {
        if (!bookmarksOpen()) return []
        const docs = new Map(sidecars())
        for (const f of pageStores.files()) {
            const store = pageStores.get(f)
            if (store?.loadState() === 'ready') docs.set(f, store.doc())
        }
        return bookBookmarks(docs, leaves())
    })
    // A row keeps its object while nothing about it changes, so the list does not rebuild its DOM
    // every time a store reports a doc.
    const rowCache = new Map<string, Bookmark>()
    const rows = createMemo<Bookmark[]>(() =>
        bookmarks().map(b => {
            const key = `${b.id}|${b.leaf}|${b.label}`
            let row = rowCache.get(key)
            if (!row) rowCache.set(key, (row = { id: b.id, page: b.leaf, label: b.label }))
            return row
        }),
    )
    /** Straight to a page (a bookmark, a typed number): any turn under way ends first. */
    const jump = (page: number) => {
        waiting.length = 0
        finishNow()
        batch(() => {
            docTurnId++
            setTextTurn(null)
            setLeaf(page)
            if (pagedText()) pagedH?.goToSection(page)
            else if (texty()) placeDoc(page)
        })
    }

    const firstLeaf = () => visibleLeaves()[0]
    const bookmarksReady = () => {
        const i = firstLeaf()
        const f = i === undefined ? undefined : leaves()[i]?.ref.file
        return !!f && pageStores.get(f)?.loadState() === 'ready'
    }
    const addBookmarkHere = () => {
        const i = mode() === 'pages' ? firstLeaf() : cur()
        const l = i === undefined ? undefined : leaves()[i]
        if (i === undefined || !l) return
        const t = leafBookmarkTarget(l)
        editFile(t.file, d => addBookmark(d, t.page, isEpubRef(l.ref) ? epubTitle(l.ref.file, l.pdfPage ?? 1, pageTextOf(l)) : `Page ${i + 1}`))
    }
    // A bookmark on a page off screen has no store of the book's own.
    const editBookmark = (id: string, fn: (d: DrawingDoc) => DrawingDoc) => {
        const b = bookmarks().find(x => x.id === id)
        if (!b) return
        if (pageStores.get(b.file)) return editFile(b.file, fn)
        // Off screen: lease the shared store (so an open preview of the same file sees the edit),
        // apply it once the sidecar is in, and give the lease back (the last holder's release flushes).
        const lease = leaseStore(b.file)
        void whenReady(lease.store)
            .then(() => {
                lease.store.edit(fn)
                const doc = lease.store.doc()
                setSidecars(m => new Map(m).set(b.file, doc))
            })
            .catch(() => undefined)
            .finally(() => void lease.release())
    }

    const [sidecarsRev, setSidecarsRev] = createSignal(0)
    // ── edit pages: a sorter over the pages, saved at once on `save` ──
    // A PDF opened on its own edits the PDF itself, one page per tile; a book base edits its rows,
    // one tile per row (a PDF row is all of its pages), and never the files.
    const [staged, setStaged] = createSignal<Staged[] | null>(null)
    const [stagedDirty, setStagedDirty] = createSignal(false)
    /** One page as shown: the fit, times the zoom. Not beside pageZoom: the fit reads `staged`, so
     *  the memo can only run once that signal exists. */
    const zPage = createMemo(() => ({ w: fit().pageSize.w * pageZoom(), h: fit().pageSize.h * pageZoom() }))
    const [savingPages, setSavingPages] = createSignal(false)
    const pdfFile = () => (props.files?.length === 1 && kindOf(props.files[0]) === 'pdf' ? props.files[0] : undefined)
    const canEditPages = () => !!pdfFile() || (!props.files && !!props.basePath && props.ownsRows)
    const thumbs = createFaceLoader(faceDeps(200, 260), 400)
    const pagesInOrder = (n: number): Staged[] => Array.from({ length: n }, (_, at) => ({ key: `p${at}`, kind: 'page' as const, at }))
    const openPageEditor = () => {
        setStaged(pagesInOrder(pdfFile() ? leaves().length : refs().length))
        setStagedDirty(false)
        void readOpenPages()
        // a match of this pdf that no view shows is this sorter's. Taken once the pages are being read: laid
        // out sooner, it would be replaced by the pages read
        const waiting = untrack(() => (holds() ? undefined : waitingMerge(pdfFile())))
        if (waiting && holdMergeMatch(waiting.id)) setHolds(waiting.id)
    }
    // the fingerprint of the pdf's pages the sorter's tiles stand for: a save sends it, so a pdf whose
    // pages changed on disk since is refused instead of losing the ones that arrived
    let pagesOf: string | undefined
    let pagesReadAt = 0
    // the sorter is held while its pages are read, so every edit is made on the pages on disk
    const [readingPages, setReadingPages] = createSignal(false)
    let readSeq = 0
    const saveInk = async (file: string) => {
        await rechecks.get(file)?.done
        if (!(await flushAnnotationStore(file))) throw new Error('what is drawn on them could not be saved')
    }
    /** Read which pages the open pdf holds on disk and lay those out: the reader may have drawn it before
     *  another program changed it. */
    const readOpenPages = async () => {
        const file = pdfFile()
        const seq = ++readSeq
        pagesOf = undefined
        if (!file) return
        setReadingPages(true)
        try {
            // the ink may be read again with the pages, so what is unsaved goes first
            await saveInk(file)
            const now = await api.pdfPageInfo(file)
            if (seq !== readSeq) return
            pagesOf = now.of
            pagesReadAt = Date.now()
            readAgainUnless(file, now.of)
            if (staged()?.length !== now.pages) setStaged(pagesInOrder(now.pages))
        } catch (e) {
            if (seq !== readSeq) return
            // a merge is kept for the next time the sorter opens, and does not open it by itself again
            passedOver = untrack(holds)
            leaveMatch()
            leavePageEditor()
            pushFailureToast(`couldn't read the pages: ${(e as Error).message}`, e)
        } finally {
            if (seq === readSeq) setReadingPages(false)
        }
    }
    // a remove's undo only means something while the sorter is open
    let undoToasts: number[] = []
    const dropUndos = () => {
        for (const id of undoToasts) dismissToast(id)
        undoToasts = []
    }
    // ── merge a newer version: its pages are read from the picked bytes until save or cancel ──
    // `matched` 0: no page in common, so every newer page was added after the old ones
    // `data`: the picked file, sent again when the pages are saved
    type Merging = { key: string; name: string; data: string; matched: number }
    const [merging, setMerging] = createSignal<Merging | null>(null)
    const [methodPick, setMethodPick] = createSignal<MergeMethod | undefined>()
    const mergeMethod = (): MergeMethod => (props.mergeMethod ? props.mergeMethod() : (methodPick() ?? asMergeMethod(settings.pdfMerge.method)))
    const chooseMergeMethod = (m: MergeMethod) => (props.onMergeMethod ? props.onMergeMethod(m) : setMethodPick(m))
    // the id of the match of this pdf with a newer one, when this view holds it: it outlives the view
    // (running/mergeMatches.ts), so leaving the page and coming back finds it where it was
    const [holds, setHolds] = createSignal<string | undefined>()
    const match = createMemo(() => mergeMatchById(holds()))
    const comparing = () => {
        const m = match()
        return m && !m.outcome ? m : undefined
    }
    /** Forget the match, and stop it on the server when it still compares. */
    const dropMatch = () => {
        const id = untrack(holds)
        if (id) endMergeMatch(id)
        setHolds(undefined)
    }
    /** Let go of the match, which runs on, with a merge laid out kept as it stands. */
    const leaveMatch = () =>
        untrack(() => {
            const id = holds()
            const now = staged()
            if (id) releaseMergeMatch(id, merging() && now ? { staged: now, before: beforeMerge } : undefined)
            setHolds(undefined)
            laidOut = undefined
        })
    const endMerge = () => {
        const m = merging()
        if (m) releasePdfBytes(m.key)
        setMerging(null)
    }
    const closePageEditor = () => {
        dropMatch()
        leavePageEditor()
    }
    /** The sorter goes, and its match stays. */
    const leavePageEditor = () => {
        readSeq++
        setReadingPages(false)
        dropUndos()
        endMerge()
        setStaged(null)
    }
    // another page came to the front: App ends the match when the pdf's tab closes for good
    onCleanup(() => {
        // one being saved is ended by that save, or waits again when it fails
        leaveMatch()
        leavePageEditor()
    })
    const stage = (next: Staged[]) => {
        setStaged(next)
        setStagedDirty(true)
    }
    const editTiles = createMemo<EditTile[]>(() => {
        // a reload of the open pdf redraws every tile, whether or not the count changed
        recount()
        return (staged() ?? []).map((st, i) => {
            if (st.kind === 'file') return { key: st.key, label: st.file.name, pending: true }
            if (st.kind === 'blank') return { key: st.key, label: 'blank page', pending: true }
            if (st.kind === 'with') {
                const m = merging()
                const leaf = m ? { ref: { file: m.key, kind: 'pdf' as const, rowIndex: -1 }, pdfPage: st.from + 1 } : undefined
                return {
                    key: st.key,
                    label: st.textOf !== undefined ? `${i + 1}` : `${i + 1} // ${st.marksOf !== undefined ? 'updated' : 'new'}`,
                    face: leaf ? () => thumbs.face(leaf) : undefined,
                }
            }
            if (pdfFile()) {
                const l = leaves()[st.at]
                return { key: st.key, label: `${i + 1}`, face: l ? () => thumbs.face(l) : undefined }
            }
            const r = refs()[st.at]
            const own = leaves().filter(x => x.ref.rowIndex === r?.rowIndex)
            const label = r?.kind === 'pdf' ? `${basename(r.file)} // ${own.length} ${own.length === 1 ? 'page' : 'pages'}` : `${i + 1}`
            return { key: st.key, label, face: own[0] ? () => thumbs.face(own[0]) : undefined }
        })
    })
    const moveStaged = (from: number, to: number) => {
        const next = [...(staged() ?? [])]
        const [m] = next.splice(from, 1)
        next.splice(to, 0, m)
        stage(next)
    }
    const removeStaged = (i: number) => {
        const before = staged() ?? []
        const key = merging()?.key
        stage(before.filter((_, k) => k !== i))
        // nothing is written until save, so undo puts the sorter back as it was
        undoToasts.push(
            pushUndoToast(`removed page ${i + 1}`, () => {
                // a save in flight was built from the grid as it is, so the grid stays as it is
                if (!staged() || savingPages() || merging()?.key !== key) return
                setStaged(before)
            }),
        )
    }
    const addStaged = (at: number, files: File[]) => {
        const ok = files.filter(f => /\.(png|jpe?g|pdf)$/i.test(f.name) || (!pdfFile() && kindOf(f.name)))
        if (ok.length < files.length)
            pushToast(pdfFile() ? 'only jpeg, png and pdf files can be added to a pdf' : 'only images and PDFs can be pages')
        const next = [...(staged() ?? [])]
        next.splice(at, 0, ...ok.map(file => ({ key: `f${++stagedSeq}`, kind: 'file' as const, file })))
        if (ok.length) stage(next)
    }
    /** Finder files dropped on the sorter in the desktop app: read by path, added before tile `at`. */
    const addStagedPaths = (at: number, paths: string[]) =>
        void Promise.all(paths.map(async p => new File([await readNativeBytes(p)], basename(p)))).then(
            files => addStaged(at, files),
            () => pushFailureToast("couldn't read the dropped files"),
        )
    /** Every page of the old pdf in order, as the sorter opens: the old pages a plan names. */
    const plainPages = (plan: { kept: number; updated: number; only: number }): Staged[] =>
        pagesInOrder(plan.kept + plan.updated + plan.only)
    /** The sorter as it was before the merge: `undo merge` puts it back. */
    let beforeMerge: Staged[] = []
    const mergeNote = createMemo(() => {
        const c = comparing()
        if (c?.method === 'ai') return aiReadout(c.source.name, c.elapsedMs)
        if (c) return compareReadout(c.source.name, c.progress, c.progress && compareEtaMs(c.first, Date.now(), c.progress))
        const m = merging()
        return m ? mergeSummary(m.name, !!m.matched, staged() ?? []) : undefined
    })
    // which pages the reader draws when it opens, so opening the sorter on them reads nothing again and
    // keeps the ink's undo
    createEffect(() => {
        const file = pdfFile()
        if (file) notePages(file)
    })
    /** Match the pages of `f` with the open PDF by `method`, while the head says how it goes. */
    const mergeIn = (f: File, method?: MergeMethod) => {
        const file = pdfFile()
        // `closed`: a file dialog can answer after the reader went, and nothing would let go of that match
        if (closed || !file || savingPages() || comparing() || readingPages()) return
        if (!/\.pdf$/i.test(f.name)) return void pushToast('only a pdf can be merged in')
        if (waitingMerge(file)) return void pushToast('this pdf has a merge open already; press cancel to go to it')
        const id = startMergeMatch(file, f, method ?? mergeMethod(), api, base64Of)
        if (!id) return void pushToast('another pane is merging into this pdf, or a merge of it is being saved')
        setHolds(id)
    }
    /** What the match found, laid out in the sorter, unsaved; or why it failed. */
    const layOut = (file: string, { source, method, startedAt, draft }: MergeMatch, outcome: MergeOutcome) => {
        if (!outcome.ok) {
            dropMatch()
            // the ai could not match: the algorithm can, on the same picked file
            // the ai's failure stays until dismissed or the sorter closes, for someone who looked away
            const id = pushFailureToast(outcome.error.message, outcome.error, {
                ...(method === 'ai' ? { ttl: 0 } : {}),
                action:
                    method === 'ai'
                        ? {
                              label: 'use the algorithm',
                              onClick: () => {
                                  if (!staged() || merging()) return
                                  // matching again would replace pages changed by hand since
                                  if (stagedDirty()) return void pushToast('save or cancel these changes first')
                                  mergeIn(source, 'algorithm')
                              },
                          }
                        : undefined,
            })
            if (method === 'ai') undoToasts.push(id)
            return
        }
        const { plan, bytes, data } = outcome
        // the pages were read after the match began and are not the ones it matched: the pdf changed while
        // nobody looked, so the plan is of pages that are gone
        if (pagesReadAt > startedAt && pagesOf !== plan.of) {
            if (draft) pushToast(`${basename(file)} changed since its pages were laid out, so they are matched again`)
            return mergeAgain(source, method)
        }
        // the plan is of the pdf on disk now, and the grid still draws what was read when the sorter
        // opened: read it again unless the pages are those of the last plan. Almost every tile of a merge
        // is a page of the newer pdf, so redrawing the few old ones costs little; a pdf reordered at
        // the same length must not show the old pictures.
        readAgainUnless(file, plan.of)
        // the sorter was untouched when the merge started (the button is off while dirty, and the editor is
        // held while matching), so it was every page of the pdf the plan names, which may have changed on disk
        beforeMerge = draft?.before ?? plainPages(plan)
        endMerge()
        const key = `::merge/${++mergeSeq}/${source.name}`
        holdPdfBytes(key, bytes)
        setMerging({ key, name: source.name, data, matched: plan.kept + plan.updated })
        pagesOf = plan.of
        // come back to, it is as it was left
        stage(draft?.staged ?? stagedOfPlan(plan.steps))
    }
    const mergeAgain = (source: File, method: MergeMethod) => {
        dropMatch()
        mergeIn(source, method)
    }
    // laid out once the sorter is open and its pages are read; a match laid out stays until the merge is
    // saved, undone or cancelled, so looking at another page does not lose it
    let laidOut: string | undefined
    createEffect(() => {
        const file = pdfFile()
        const m = match()
        if (!file || !m?.outcome || m.file !== file || laidOut === m.id || !staged() || readingPages()) return
        laidOut = m.id
        const outcome = m.outcome
        untrack(() => layOut(file, m, outcome))
    })
    // this pdf has a match that no view shows, from another visit or a pane that closed: the sorter opens on it
    let passedOver: string | undefined
    createEffect(() => {
        const m = waitingMerge(pdfFile())
        if (!m || m.id === passedOver || !counted() || staged()) return
        untrack(openPageEditor)
    })
    const undoMerge = () => {
        // their undo no longer applies to the pages put back
        dropUndos()
        setStaged(beforeMerge)
        setStagedDirty(false)
        endMerge()
        dropMatch()
        // the pdf may have changed while the merge was laid out
        void readOpenPages()
    }
    const addBlank = (at: number) => {
        const next = [...(staged() ?? [])]
        next.splice(at, 0, { key: `b${++stagedSeq}`, kind: 'blank' })
        stage(next)
    }
    const base64Of = (f: File) =>
        new Promise<string>((resolve, reject) => {
            const r = new FileReader()
            r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
            r.onerror = () => reject(r.error ?? new Error('could not read the file'))
            r.readAsDataURL(f)
        })
    /** This book's pictures, page count and transcript of `file` are read again. Keeps `counts`, so the
     *  sorter stays up while the pages are counted. */
    const rereadPages = (file: string, keepEdits = false) => {
        // typing on a page the file may have lost goes out while that page is still here
        flushTyping(file)
        loader.forget(file)
        thumbs.forget(file)
        forgetPdf(file)
        asked.delete(file)
        // before anything is drawn again, which notes the pages anew
        seenOf.delete(file)
        noting.delete(file)
        rereads.set(file, (rereads.get(file) ?? 0) + 1)
        if (!keepEdits) dropHeld(file)
        setRecount(n => n + 1)
        setRedrawn(n => n + 1)
        locateToken++
        setLocated(undefined)
        if (visibleLeaves().some(i => leaves()[i]?.ref.file === file)) {
            endTurn()
            setShown(undefined)
        } else if (turn() || drag()) endTurn() // it may be turning to the old picture of one of these pages
        void loadTranscript(file)
        setSidecarsRev(n => n + 1)
        if (/\.pdf$/i.test(file)) notePages(file)
    }
    /** `rereadPages`, and everything else that holds the old pages reads them again too: other panes, and
     *  the ink. */
    const rereadAll = (file: string) => {
        rereadPages(file)
        tellingOthers = true
        pdfReplaced(file)
        tellingOthers = false
        retireAnnotationStore(file)
    }
    // ── a pdf rewritten outside this book: by another program, or another window ──
    let tellingOthers = false
    /** One file whose pages are being asked about. */
    type Recheck = {
        /** What was done to its pages meanwhile, in order. */
        steps: ((store: AnnotationStore) => void)[]
        /** The PDF's highlights are still to be read again for the new pages. */
        marksDue: boolean
        /** Counts the asks: a later rewrite overtakes the one before. */
        turn: number
        store: AnnotationStore | undefined
        done: Promise<void>
        finish: () => void
    }
    const rechecks = new Map<string, Recheck>()
    /** Files whose highlights could not be read for the pages now shown: their next change reads them. */
    const marksOwed = new Set<string>()
    /** The pages of `file` are not those its held edits were made on: they go, and so does its undo. */
    const dropHeld = (file: string) => {
        const held = rechecks.get(file)
        history.forget(file)
        if (!held?.steps.length) return
        held.steps = []
        pushFailureToast(`the pages of ${basename(file)} were rearranged, so what was just added was not kept`)
    }
    /** Files that may have been rewritten while the connection was lost, waiting their turn to be asked about. */
    const unasked = new Set<string>()
    /** An edit to one of them asks about it at once. */
    const askFirst = (file: string) => {
        if (unasked.delete(file)) void recheckPages(file)
    }
    /** Run `step` on the file's store: now, or once its pages are known to be those on screen. */
    const onPages = (file: string, step: (store: AnnotationStore) => void) => {
        askFirst(file)
        const waiting = rechecks.get(file)
        const store = pageStores.get(file) ?? waiting?.store
        if (!store) return
        if (!waiting) return step(store)
        // its page may have come up only after the ask began
        waiting.store = store
        waiting.steps.push(step)
    }
    /** From here on what is done to the pages of `file` waits for `recheckPages` to end. */
    const holdEdits = (file: string): Recheck => {
        const held = rechecks.get(file)
        if (held) return held
        let finish = () => {}
        const done = new Promise<void>(go => (finish = go))
        const mine: Recheck = { steps: [], marksDue: false, turn: 0, store: undefined, done, finish }
        rechecks.set(file, mine)
        // the file is about to be moved or deleted: what is held goes in first
        const off = registerSidecarFlush(file, async () => {
            if (!mine.steps.length) return
            await done
            await mine.store?.flush()
        })
        void done.then(off)
        return mine
    }
    // The app is closing: there is no waiting for an answer, so what is held is saved as drawn. Most
    // rewrites keep the pages (highlights added elsewhere), and one by Bismuth that moved them is refused.
    onMount(() => {
        const onPageHide = () => {
            for (const held of rechecks.values()) {
                const { steps, store } = held
                if (!store || !steps.length) continue
                held.steps = []
                for (const step of steps) step(store)
                void store.flush()
            }
        }
        window.addEventListener('pagehide', onPageHide)
        // a closed book may still hold edits while it waits for its answers
        onCleanup(() => void Promise.all([...rechecks.values()].map(r => r.done)).then(() => window.removeEventListener('pagehide', onPageHide)))
    })
    /** Files rewritten while the sorter was open, which reads the pages itself; asked once it closes. */
    const afterSorter = new Set<string>()
    /** `file` was rewritten: read its pages again unless they are those on screen, and its highlights
     *  whatever its pages, and hold edits until that is known, since an edit names its page by number. */
    const recheckPages = async (file: string) => {
        // a book that closed still owes the edits it holds an answer
        if (closed && !rechecks.has(file)) return
        if (staged() && !closed) return void afterSorter.add(file)
        // an answer still to come would describe the new file, not what is drawn
        if (!seenOf.has(file)) seenOf.set(file, '')
        const ask = holdEdits(file)
        ask.store = untrack(() => pageStores.get(file)) ?? ask.store
        const turn = ++ask.turn
        const overtaken = () => ask.turn !== turn
        // a file caught half written reads as broken for a moment
        const read = async <T,>(ask: () => Promise<T>): Promise<T | undefined> => {
            for (const wait of [0, 300, 1000, 2000]) {
                if (wait) await new Promise(go => setTimeout(go, wait))
                const got = overtaken() ? undefined : await ask().catch(() => undefined)
                if (got || overtaken()) return got
            }
        }
        const now = await read(() => api.pdfPageInfo(file))
        if (overtaken()) return
        if (now && (seenOf.get(file) !== now.of || ask.store?.stale?.())) {
            // gone before anything else is awaited: a later ask would find the new pages unchanged
            dropHeld(file)
            if (!closed && staged()) afterSorter.add(file)
            else if (!closed) {
                rereadPages(file)
                seenOf.set(file, now.of)
                ask.marksDue = true
            }
        }
        // the same pages may hold other highlights: another window or Preview added or removed some
        if (now) ask.marksDue = true
        // one the server cannot read may still hold the same pages: what was done to it is kept
        if (ask.marksDue) {
            // what the preview does when it opens the file anew: the boxes as they are in it now
            // a save on its way goes first, or its end would put back the set from before the held edits
            await ask.store?.flush().catch(() => undefined)
            if (overtaken()) return
            const marks = await read(() => api.pdfHighlights(file))
            if (overtaken()) return
            if (marks) {
                ask.marksDue = false
                marksOwed.delete(file)
                ask.store?.setPdfHighlights(marks.pages)
            } else {
                marksOwed.add(file)
                if (ask.store) pushFailureToast(`couldn't read the highlights of ${basename(file)} again: open it anew before adding to it`)
            }
        }
        // a sidecar from before the rewrite is read again first, and takes no edit until it is in
        const ready = !ask.store || (await whenReady(ask.store).then(
            () => true,
            () => false,
        ))
        if (overtaken()) return
        if (!ready && ask.steps.length) {
            ask.steps = []
            history.forget(file)
            pushFailureToast(`couldn't read the ink of ${basename(file)}, so what was just added was not kept`)
        }
        rechecks.delete(file)
        for (const step of ask.steps) if (ask.store) step(ask.store)
        ask.finish()
        // it was never read there, so nothing tells its pages apart: draw them as they are now
        if (!now && !closed && !seenOf.get(file) && !staged()) rereadPages(file, true)
    }
    /** A highlight of this window went into `file`, which keeps its pages, so nothing waits on the answer. But
     *  another program may have moved them just before, its change passing for the echo of this save. */
    const checkAfterOwnSave = async (file: string) => {
        const now = await api.pdfPageInfo(file).catch(() => undefined)
        const seen = seenOf.get(file)
        if (now && seen && now.of !== seen) void recheckPages(file)
    }
    createEffect(() => {
        for (const file of new Set(refs().filter(r => r.kind === 'pdf').map(r => r.file)))
            onCleanup(onPdfReplaced(file, samePages => void (tellingOthers || (samePages ? checkAfterOwnSave(file) : recheckPages(file)))))
    })
    // the connection was lost meanwhile, or the change named no file: any of them may have been rewritten
    createEffect(
        on(
            lastChange,
            change => {
                // (a change of unknown files names no path either; a settings or graph one leaves the tree clean)
                if (change.paths.length > 0 || (change.dirty && !change.dirty.tree)) return
                // one at a time, those on screen first: each is read whole
                const onScreen = new Set(untrack(() => pageStores.files()))
                // one not yet asked about the first time is being read as it is now
                const files = [...seenOf.keys()].sort((a, b) => Number(onScreen.has(b)) - Number(onScreen.has(a)))
                files.forEach(file => unasked.add(file))
                void (async () => {
                    for (const file of files) if (unasked.delete(file)) await recheckPages(file)
                })()
            },
            { defer: true },
        ),
    )
    createEffect(() => {
        if (staged()) return
        const files = [...afterSorter]
        afterSorter.clear()
        untrack(() => files.forEach(file => void recheckPages(file)))
    })
    /** Read all of it again unless the pages last read were `of`: ink kept from another order would be
     *  saved back over the file. */
    const readAgainUnless = (file: string, of: string) => {
        if (seenOf.get(file) !== of) rereadAll(file)
        seenOf.set(file, of)
    }
    const afterRewrite = (file: string) => {
        setCounts(m => {
            const n = new Map(m)
            n.delete(file)
            return n
        })
        rereadAll(file)
    }
    const saveRows = (list: Staged[]) =>
        saveBookRows(
            props.basePath!,
            list,
            { rows: () => props.rows, refs },
            {
                rowDelete: (base, index) => api.rowDelete(base, index),
                rowReorder: (base, from, to) => api.rowReorder(base, from, to),
                intake: (file, base) => intakeFiles({ files: [file] }, base),
            },
        )
    /** A save that failed because the pdf has other pages now, or that wrote the pdf and then failed: the
     *  reader and its ink are read again, and the sorter starts over from the pages on disk. A merge
     *  stays laid out; it is undone or cancelled by hand. Any other failure leaves the sorter as it is. */
    const afterFailedSave = async () => {
        const file = pdfFile()
        if (!file || !staged()) return
        const now = await api.pdfPageInfo(file).catch(() => undefined)
        if (!now || now.of === pagesOf) return
        rereadAll(file)
        if (staged() && !merging()) {
            // an undo would put back tiles of pages that are gone, and leave out the ones that came
            dropUndos()
            setStaged(pagesInOrder(now.pages))
            setStagedDirty(false)
            void readOpenPages()
        }
    }
    const savePages = async () => {
        const list = staged()
        if (!list || savingPages() || readingPages()) return
        setSavingPages(true)
        // this view may be gone when the answer comes, and another one hold a newer match
        const matchId = holds()
        if (matchId) savingMergeMatch(matchId, true)
        try {
            const file = pdfFile()
            if (file) {
                // read before the files are, so a tab closed meanwhile does not drop the newer pdf
                const m = merging()
                const order = await Promise.all(
                    list.map(async st =>
                        st.kind === 'page'
                            ? { page: st.at + 1 }
                            : st.kind === 'blank'
                              ? { blank: true as const }
                              : st.kind === 'with'
                                ? {
                                      with: st.from + 1,
                                      ...(st.marksOf !== undefined ? { marksOf: st.marksOf + 1 } : {}),
                                      ...(st.textOf !== undefined ? { textOf: st.textOf + 1 } : {}),
                                  }
                                : { data: await base64Of(st.file), name: st.file.name },
                    ),
                )
                // unsaved ink or boxes go first, so nothing writes the old page order after
                await saveInk(file)
                const { of } = await api.pdfPages(file, order, m && list.some(st => st.kind === 'with') ? { data: m.data, name: m.name } : undefined, pagesOf)
                afterRewrite(file)
                // what the reader loads next, so opening the sorter again reads nothing twice
                if (of) seenOf.set(file, of)
            } else {
                await saveRows(list)
                props.onChange()
            }
            if (matchId) endMergeMatch(matchId)
            setLeaf(0)
            closePageEditor()
        } catch (e) {
            if (matchId) savingMergeMatch(matchId, false)
            pushFailureToast(`couldn't save the pages: ${(e as Error).message}`, e)
            await afterFailedSave()
        } finally {
            setSavingPages(false)
        }
    }

    // ── where the reader is, for the caller that opened it ──
    createEffect(() => {
        if (!props.onPosition || !counted() || leaves().length === 0) return
        // the epub chapter in view (one leaf per chapter): its number, the book's count and its title
        const chapterAt = (leaf: number) => {
            const l = leaves()[leaf]
            if (l?.ref.kind !== 'epub') return undefined
            const index = l.pdfPage ?? 1
            return { index, count: counts().get(l.ref.file) ?? 0, title: epubChapters().get(l.ref.file)?.[index - 1]?.title ?? '' }
        }
        if (scrolling()) return props.onPosition({ leaf: cur(), frac: 0, chapter: chapterAt(cur()) })
        if (texty()) return props.onPosition({ leaf: cur(), frac: docFrac(), chapter: chapterAt(cur()) })
        const s = spread()
        const at = s.left ?? s.right ?? 0
        props.onPosition({ leaf: at, frac: 0, chapter: chapterAt(at) })
    })


    // ── intake ──
    let picker: HTMLInputElement | undefined
    const takePages = async (input: { files?: File[]; paths?: string[] }) => {
        if (!props.basePath) return
        if (!props.ownsRows) {
            pushToast("this book's pages come from its source")
            return
        }
        // new pages are read by the transcript effect once the rows refresh
        const landed = await intakeFiles(input, props.basePath)
        if (landed.length) props.onChange()
    }
    const addPages = () => (props.onAddPages ? props.onAddPages() : picker?.click())
    const onDragOver = (e: DragEvent) => {
        if (isFileDrag(e.dataTransfer)) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault()
        void takePages({ files: Array.from(e.dataTransfer?.files ?? []) })
    }
    onMount(() => {
        const onNative = (e: Event) => {
            const d = (e as CustomEvent<NativeDragDetail>).detail
            if (d.type !== 'drop' || d.paths.length === 0) return
            if (!pointInDropRect(host.getBoundingClientRect(), d.x, d.y)) return
            // the sorter takes its own drops, where they land (BookPageEditor's onDropPaths)
            if (staged()) return
            if (!claimNativeDrop(d)) return
            void takePages({ paths: d.paths })
        }
        window.addEventListener('bismuth-native-drag', onNative)
        onCleanup(() => window.removeEventListener('bismuth-native-drag', onNative))
    })

    // ── bar ──
    onMount(() => {
        props.onBarSlots({
            readouts: (
                <Show when={count() > 0}>
                    <Show
                        when={pagedText() ? pagedAt() : undefined}
                        fallback={
                    <Readout
                        parts={[
                            <>
                                <PageReadout
                                    current={() => (scrolling() || texty() ? cur() : (spread().left ?? spread().right ?? 0))}
                                    count={count}
                                    onGo={jump}
                                    label={() =>
                                        allEpub()
                                            ? chapterReadout(cur() + 1, leaves().length)
                                            : scrolling() || texty()
                                            ? pageReadout(cur() + 1, Math.max(leaves().length, transcription.progress()?.total ?? 0))
                                            : readoutFor(spread(), count())
                                    }
                                />
                                <Show when={!allEpub()}>
                                    <TranscribeProgress transcription={transcription} />
                                </Show>
                            </>,
                        ]}
                    />
                        }
                    >
                        {at => (
                            <Readout
                                parts={[
                                    <>
                                        <Show when={allEpub()}>
                                            <Text as="span" inherit data-bar-drop="1" data-bar-menu-label="chapter">
                                                {pagedSections()[at().leaf]?.head ?? ''}
                                                {' // '}
                                            </Text>
                                        </Show>
                                        <PageReadout
                                            current={() => at().start}
                                            count={() => at().total}
                                            onGo={g => pagedH?.goToPage(g)}
                                            label={() => at().readout}
                                        />
                                        <Show when={!allEpub()}>
                                            <TranscribeProgress transcription={transcription} />
                                        </Show>
                                    </>,
                                ]}
                            />
                        )}
                    </Show>
                </Show>
            ),
            config: (
                <Show when={zoomable() && count() > 0}>
                    <PdfZoom
                        wide
                        class={styles.zoom}
                        menuLabel="page zoom"
                        zoom={pageZoom}
                        onZoomBy={stepZoom}
                        onFit={() => zoomCtl().fit()}
                        atMin={() => pageZoom() <= 1}
                        atMax={() => zoomCtl().atMax()}
                    />
                </Show>
            ),
            actions: (
                <>
                    <Show when={emptyLeaves().length > 0 && !transcription.progress()}>
                        <Text as="span" inherit data-bar-drop="3" data-bar-menu-label="transcribe">
                            <TextButton onClick={transcribeAll}>
                                {`transcribe ${emptyLeaves().length} ${emptyLeaves().length === 1 ? 'page' : 'pages'}`}
                            </TextButton>
                        </Text>
                    </Show>
                    <Show when={count() > 0 && !allEpub()}>
                        <Text as="span" inherit data-bar-drop="3" data-bar-menu-label="transcribe all">
                            <TranscribeAll files={[...new Set(refs().map(r => r.file))]} pages={count()} transcription={transcription} />
                        </Text>
                    </Show>
                    <Show when={allEpub() && count() > 1}>
                        <Text as="span" inherit data-bar-drop="2" data-bar-menu-label="contents">
                            <IconButton
                                icon="ListOrdered"
                                label="contents"
                                variant={contentsMenu() ? 'selected' : 'unselected'}
                                onClick={(e: MouseEvent) => {
                                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                                    setContentsMenu({ x: r.left, y: r.bottom })
                                }}
                            />
                        </Text>
                    </Show>
                    <Show when={mode() === 'text' && leaves().length > 0 && !staged()}>
                        <Text as="span" inherit data-bar-drop="2" data-bar-menu-label="find">
                            <IconButton
                                icon="Search"
                                label="find"
                                variant={findOpen() ? 'selected' : 'unselected'}
                                onClick={() => (findOpen() ? closeFind() : setFindOpen(true))}
                            />
                        </Text>
                    </Show>
                    <IconButton
                        icon="Highlighter"
                        label="highlight"
                        tint={armed() ? highlightTint(highlightColor()) : undefined}
                        title={
                            texty()
                                ? 'highlight the selected words, or take the highlight off a selection inside one'
                                : armed()
                                  ? 'drag on a page to highlight a region, click a box to remove it (click to cancel, right-click for colours)'
                                  : 'highlight a region of a page (right-click for colours)'
                        }
                        variant={armed() && !texty() ? 'selected' : 'unselected'}
                        disabled={leaves().length === 0}
                        onClick={onHighlightClick}
                        // The right-click is this button's own: bubbling on to PaneLeaf would open
                        // the pane menu, which closes this one (activeMenu.ts).
                        onContextMenu={(e: MouseEvent) => {
                            e.preventDefault()
                            e.stopPropagation()
                            if (leaves().length > 0) setColorMenu({ x: e.clientX, y: e.clientY })
                        }}
                    />
                    <Show when={colorMenu()}>
                        {m => (
                            <HighlightColorMenu
                                x={m().x}
                                y={m().y}
                                value={highlightColor()}
                                onPick={c => {
                                    setHighlightColor(c)
                                    setArmed(true)
                                }}
                                onClose={() => setColorMenu(null)}
                            />
                        )}
                    </Show>
                    <Text as="span" inherit data-bar-drop="2" data-bar-menu-label="bookmarks">
                        <IconButton
                            icon="Bookmark"
                            label="bookmarks"
                            variant={bookmarksOpen() ? 'selected' : 'unselected'}
                            onClick={toggleBookmarks}
                        />
                    </Text>
                    <Show when={!allEpub() && !(texty() && flipping())}>
                        <Text as="span" inherit data-bar-drop="2" data-bar-menu-label="dark pages">
                            <IconButton
                                icon="Moon"
                                label="dark pages"
                                variant={dark() ? 'selected' : 'unselected'}
                                onClick={toggleDark}
                            />
                        </Text>
                    </Show>
                    <Show when={canEditPages()}>
                        <Text as="span" inherit data-bar-drop="3" data-bar-menu-label="edit pages">
                            <IconButton
                                icon="LayoutGrid"
                                label="edit pages"
                                title="add, move and remove pages"
                                variant={staged() ? 'selected' : 'unselected'}
                                onClick={() => (staged() ? closePageEditor() : openPageEditor())}
                            />
                        </Text>
                    </Show>
                    <Show when={!props.files && !allEpub()}>
                        <Text as="span" inherit data-bar-drop="4" data-bar-menu-label="add pages">
                            <IconButton icon="Plus" label="add pages" title="add pages" quiet onClick={addPages} />
                        </Text>
                    </Show>
                    <Show when={leaves().length > 0 && !staged()}>
                        <BarSettings
                            label="display"
                            rows={[
                                {
                                    label: 'show',
                                    control: (
                                        <Show
                                            when={allEpub()}
                                            fallback={
                                                <ReadModeSwitch
                                                    view={mode()}
                                                    onView={chooseView}
                                                    textUnavailable={textAllowed() ? undefined : 'no page is transcribed yet'}
                                                />
                                            }
                                        >
                                            <SegmentedToggle<ReadView>
                                                options={[
                                                    { id: 'pages', label: 'pages', disabled: true, title: NO_PAGE_PICTURES },
                                                    { id: 'text', label: 'text' },
                                                    { id: 'side', label: 'side by side', disabled: true, title: NO_PAGE_PICTURES },
                                                ]}
                                                value="text"
                                                onChange={() => {}}
                                            />
                                        </Show>
                                    ),
                                },
                                {
                                    label: 'move by',
                                    control: <FlowToggle flow={flow()} onFlow={chooseFlow} />,
                                },
                                ...(allEpub() && !pagedText() ? [] : [{
                                    label: 'layout',
                                    control: (
                                        <SegmentedToggle<'auto' | 'single'>
                                            options={[
                                                {
                                                    id: 'auto',
                                                    label: 'auto',
                                                    title: 'two pages when the pane fits them, else one',
                                                },
                                                { id: 'single', label: 'single' },
                                            ]}
                                            value={requested() === 'single' ? 'single' : 'auto'}
                                            onChange={id => chooseLayout(id === 'single' ? 'single' : 'spread')}
                                        />
                                    ),
                                }]),
                                {
                                    label: 'text size',
                                    control: (
                                        <ZoomSteps
                                            zoom={textScale}
                                            onZoomOut={() => stepText(-1)}
                                            onZoomIn={() => stepText(1)}
                                            zoomOutDisabled={textScale() <= TEXT_SCALES[0]}
                                            zoomInDisabled={textScale() >= TEXT_SCALES[TEXT_SCALES.length - 1]}
                                            outLabel="smaller text"
                                            inLabel="larger text"
                                            menuLabel="text size"
                                            data-testid="book-text-size"
                                        />
                                    ),
                                },
                                ...(pdfFile()
                                    ? [{ label: 'merge by', control: <MergeMethodToggle method={mergeMethod()} onMethod={chooseMergeMethod} /> }]
                                    : []),
                            ]}
                        />
                    </Show>
                </>
            ),
        })
    })
    onCleanup(() => props.onBarSlots(undefined))

    const sideRows = (() => {
        const mapped = mapArray(docPages, (p, i) => {
            const l = () => leaves()[i()]
            return {
                key: p.key,
                get aspect() {
                    return shapes().get(shapeKey(l())) ?? pageAspect()
                },
                get hidden() {
                    return flipping() && p.key !== curKey()
                },
                image: () => (
                    <BookPageImage
                        face={() => loader.face(l()).then(f => (noteShape(l(), f), shade(f)!))}
                        rev={redrawn() * 2 + (dark() ? 1 : 0)}
                        label={`page ${i() + 1}`}
                        sharp={sharpOf(l)}
                        boxes={located()?.key === p.key ? located()!.boxes : []}
                        onPoint={(x, y) => onPagePoint(i(), x, y)}
                        onContextMenu={e => openPageMenu(e, pageMenuItems(i()))}
                        eager={flipping()}
                    />
                ),
                text: () => (
                    <TranscriptSection
                        page={p}
                        onSave={saveText}
                        pageRef={pageRef}
                        fontFamily={family()}
                        textScale={textScale()}
                        onSelect={sel => onSideSelect(i(), sel)}
                        onContextMenu={onSectionMenu}
                    />
                ),
            } satisfies SideBySideRow
        })
        return createMemo(() => mapped())
    })()
    /** Flipped: the page in view and those either side, built ahead so a turn only swaps which shows. */
    const flipRows = createMemo(() => {
        const c = cur()
        return sideRows().filter((_, n) => Math.abs(n - c) <= FLIP_AHEAD)
    })

    const boxSize = () => ({
        w: layout() === 'spread' ? zPage().w * 2 : zPage().w,
        h: zPage().h,
    })
    /** One window of a page drawn at display density, in dark pages when they are on. */
    const sharpOf = (leaf: () => BookLeaf | undefined) => async (req: RegionRequest) => {
        const l = leaf()
        const c = l ? await loader.region(l, req) : undefined
        if (c && dark()) {
            const original = document.createElement('canvas')
            original.width = c.width
            original.height = c.height
            original.getContext('2d')!.drawImage(c, 0, 0)
            darkenCanvas(c, original, photosIn(c))
        }
        return c
    }
    /** The leaf a still spread's side shows, while the spread on screen is the one the cursor is on. */
    const stillLeaf = (side: 'left' | 'right') => () => {
        const sp = spread()
        const i = side === 'left' ? sp.left : sp.right
        return i === undefined ? undefined : leaves()[i]
    }

    return (
        <div
            ref={host}
            class={styles.book}
            data-book
            data-turn-state={turnState()}
            data-book-prefetched={prefetched() ? '' : undefined}
            data-book-annotations-ready={annotationsReady() ? '' : undefined}
            onDragOver={onDragOver}
            onDrop={onDrop}
        >
            <FilePicker
                ref={el => (picker = el)}
                accept="image/*,application/pdf"
                multiple
                onPick={files => void takePages({ files: Array.from(files) })}
            />
            <div class={styles.main} ref={mainEl}>
                <Show
                    when={leaves().length > 0}
                    fallback={
                        <div class={styles.empty} data-book-empty>
                            <Text tone="muted">drop photos, scans or PDFs here</Text>
                            <TextButton onClick={addPages}>+ pages</TextButton>
                        </div>
                    }
                >
                    <Show when={staged()}>
                        <BookPageEditor
                            tiles={editTiles()}
                            shade={shade}
                            canBlank={!!pdfFile()}
                            canMerge={!!pdfFile()}
                            note={mergeNote()}
                            onMerge={f => mergeIn(f)}
                            onUndoMerge={merging() ? undoMerge : undefined}
                            dirty={stagedDirty()}
                            busy={savingPages()}
                            waiting={!!comparing()}
                            held={readingPages()}
                            onMove={moveStaged}
                            onRemove={removeStaged}
                            onAddFiles={addStaged}
                            onDropPaths={addStagedPaths}
                            onAddBlank={addBlank}
                            onSave={() => void savePages()}
                            onCancel={closePageEditor}
                        />
                    </Show>
                    <Show when={findOpen() && !staged() && mode() === 'text'}>
                        <BookFind
                            query={findQuery()}
                            onQuery={q => {
                                setFindQuery(q)
                                setFindAt(0)
                            }}
                            total={hits().length}
                            current={findAt()}
                            onStep={stepFind}
                            onClose={closeFind}
                        />
                    </Show>
                    <Show when={!staged() && pagedText() && counted() && leaves().length > 0}>
                        <PagedBook
                            className={styles.reader}
                            ref={h => (pagedH = h)}
                            sections={pagedSections()}
                            bookTitle={bookTitle()}
                            fontFamily={family()}
                            textScale={textScale()}
                            requested={requested()}
                            start={untrack(() => ({ leaf: cur(), frac: docFrac() }))}
                            onAt={onPagedAt}
                            onSave={saveText}
                            onWake={() => setAwake(true)}
                            onContextMenu={onSectionMenu}
                        />
                    </Show>
                    <Show when={!staged() && mode() === 'text' && !pagedText()}>
                        <TranscriptDoc
                            className={styles.reader}
                            pages={flipping() ? flipPages() : docPages()}
                            onSave={saveText}
                            at={docAt()}
                            onAt={onDocAt}
                            pageRef={pageRef}
                            fontFamily={family()}
                            textScale={textScale()}
                            onContextMenu={onSectionMenu}
                        />
                    </Show>
                    <Show when={!staged() && mode() === 'side'}>
                        <SideBySide className={styles.reader} zoom={pageZoom()} rows={flipping() ? flipRows() : sideRows()} flip={flipping()} at={docAt()} onAt={onDocAt} />
                    </Show>
                    <Show when={textTurn()}>
                        {t => (
                            <TextPageTurn
                                box={t().box}
                                from={t().from}
                                to={t().to}
                                direction={t().direction}
                                spread={mode() === 'side'}
                                turnKey={t().id}
                                onSettled={() => setTextTurn(c => (c?.id === t().id ? null : c))}
                            />
                        )}
                    </Show>
                    <Show when={!staged() && flipping() && !pagedText()}>
                        <FlipNav
                            page={cur() + 1}
                            pages={count()}
                            onStep={stepDoc}
                            onGo={jump}
                            label={allEpub() ? () => chapterReadout(cur() + 1, count()) : undefined}
                        />
                    </Show>
                    <Show when={scrolling() && !staged()}>
                        <BookScroll
                            leaves={leaves()}
                            face={l => loader.face(l).then(f => shade(f)!)}
                            aspect={pageAspect()}
                            target={cur()}
                            onPage={setLeaf}
                        />
                    </Show>
                    <div
                        ref={observe}
                        class={styles.stage}
                        classList={{ [styles.hidden]: scrolling() || texty() || !!staged(), [styles.zoomed]: pageZoom() > 1 }}
                        data-page-scroll
                        data-hidden={scrolling() || texty() || !!staged() ? '' : undefined}
                    >
                        <Show when={measured() && shown()}>
                            {s => (
                                <div
                                    class={styles.box}
                                    data-zoom-box
                                    style={{
                                        width: `${boxSize().w}px`,
                                        height: `${boxSize().h}px`,
                                    }}
                                    onPointerDown={onPointerDown}
                                    onPointerMove={onPointerMove}
                                    onPointerUp={onPointerEnd}
                                    onPointerCancel={onPointerEnd}
                                    onContextMenu={onBoxContextMenu}
                                >
                                    <Show
                                        when={turn()}
                                        fallback={
                                            <BookSpread
                                                faces={asLayer(s().faces)}
                                                layout={layout()}
                                                pageSize={zPage()}
                                                sharp={(side, req) =>
                                                    s().key === keyOf(spread()) ? sharpOf(stillLeaf(side))(req) : Promise.resolve(undefined)
                                                }
                                                sharpKey={side => `${s().key}|${side}`}
                                                missing={{
                                                    left: missingName(s().faces.left),
                                                    right: missingName(s().faces.right),
                                                }}
                                                onTurn={pageZoom() > 1 ? () => {} : turnBy}
                                            />
                                        }
                                    >
                                        {t => (
                                            <PageTurnLayer
                                                width={boxSize().w}
                                                height={boxSize().h}
                                                layout={layout()}
                                                from={t().from}
                                                to={t().to}
                                                direction={t().direction}
                                                drag={drag()}
                                                onSettled={committed => onSettled(t())(committed)}
                                                turnKey={t().id}
                                                durationMs={t().durationMs}
                                            />
                                        )}
                                    </Show>
                                    <Show when={!turn() && mode() === 'pages'}>
                                        <BookHighlightLayer
                                            slots={slots()}
                                            store={pageStores.get}
                                            armed={armed()}
                                            color={highlightColor()}
                                            edit={editFile}
                                            rereads={file => rereads.get(file) ?? 0}
                                            onHighlighted={() => setArmed(false)}
                                            onRegion={e => {
                                                const l = leaves()[e.leaf]
                                                if (l) onPages(l.ref.file, () => void markRegion(l, e.region))
                                            }}
                                        />
                                    </Show>
                                </div>
                            )}
                        </Show>
                        <Show when={measured() && shown() && pageZoom() === 1}>
                            <Text as="div" size="micro" tone="faint" class={styles.folio} data-book-folio>
                                {folioFor(spread(), count())}
                            </Text>
                        </Show>
                    </div>
                </Show>
            </div>
            <Show when={bookmarksOpen()}>
                <BookBookmarksPanel
                    bookmarks={rows()}
                    ready={bookmarksReady()}
                    onAdd={addBookmarkHere}
                    onJump={jump}
                    onRename={(id, label) => editBookmark(id, d => renameBookmark(d, id, label))}
                    onRemove={id => editBookmark(id, d => removeBookmark(d, id))}
                    unit={refs().length > 0 && refs().every(isEpubRef) ? 'chapter' : 'page'}
                />
            </Show>
            <Show when={contentsMenu()}>
                {m => <ContextMenu x={m().x} y={m().y} items={contentsItems()} onClose={() => setContentsMenu(null)} />}
            </Show>
            <Show when={pageMenu()}>
                {m => <ContextMenu x={m().x} y={m().y} items={m().items} onClose={() => setPageMenu(null)} />}
            </Show>
            {/* asked as soon as a running job finds math, and again with a fuller count while it runs */}
            <Show when={transcription.mathPending() > 0}>
                <MathPrompt
                    pages={transcription.mathPending()}
                    install={transcription.markerMissing()}
                    running={transcription.progress() !== undefined}
                    onChoose={(choice, remember) => transcription.chooseMath(choice, remember)}
                />
            </Show>
        </div>
    )
}

export default BookView
