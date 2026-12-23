// app/src/preview/PdfPages.tsx
// Renders a PDF as a vertically-stacked, fit-width page stack (pdf.js), replacing the old
// `<iframe>` embed in PreviewView. Only pages in the current scroll viewport (+ overscan) are
// rasterized — see `pageLayout.ts` for the pure layout/visibility math this drives.
//
// DATA SEAM: `load()` returns the PDF's bytes — PreviewView passes `fetch(assetUrl).arrayBuffer()`;
// a story feeds it a PDF built in-browser with jspdf. This is what lets a Storybook story render
// real pages without hitting `/asset` (the fake transport's base is `fake://storybook`, so a
// `src`-shaped prop could never load there).
//
// LAZY pdf.js: this component IS imported statically by PreviewView, so pdf.js itself is loaded
// via a dynamic `import('./pdfjsSetup')` here (not a top-level import) — that's what keeps the
// `pdfjs` manual chunk (vite.config.ts) off the boot bundle. `pdfjsSetup.ts` sets up the worker
// via STATIC imports of pdfjs-dist + the worker `?url` asset — see that module's header for why
// the worker import specifically has to stay static rather than living inline in this dynamic
// import.
//
// NAVIGATION SEAMS (all optional): `onPageCount` + `onCurrentPage` report where the reader is,
// `onOutline` hands over the document's embedded outline with real page indices (pdfOutline.ts),
// and `controller` hands out `scrollToPage` once the scroll element exists. `marginRatio` adds
// drawable margin paper to the right of every page (pageLayout.ts has the geometry).
//
// PAGE FRAME: the stack sits on the scroll element's own `--editor` desk with a `pad`-px
// gutter on every side (pageLayout.ts's new `pad` parameter), so the desk stays visible around
// the page even at fit width. `pad` is read ONCE, from `--sp-6`'s resolved computed value on the
// scroll element itself (falling back to `16` if that ever fails to parse) — never a hand-typed
// literal, so it follows the token rather than a copy of it. `errorAction` is an optional extra
// control (e.g. PreviewView's "open in default app") rendered under the load-failure message.
import { api } from '../api'
import { recordError } from '../recordError'
import {
    batch,
    children,
    createEffect,
    createMemo,
    createSignal,
    For,
    on,
    onCleanup,
    Show,
    untrack,
    type JSX,
} from 'solid-js'
import EmptyState, { Loading } from '../ui/EmptyState'
import type {
    OutlineNode,
    PdfPagesController,
    PdfPosition,
} from './annotationTypes'
import { resolveOutline, type RawOutlineItem } from './pdfOutline'
import {
    anchorAt,
    currentPageIndex,
    layoutPages,
    pointAnchorAt,
    positionAt,
    scrollForPointAnchor,
    scrollTopForAnchor,
    scrollTopForPage,
    scrollTopForPosition,
    visiblePageRange,
    type PageBox,
    type PageSize,
    type PointAnchor,
    type ReadingAnchor,
} from './pageLayout'
import type { Highlight } from '../../../core/src/drawing/model'
import type { PdfPageGeom } from '../../../core/src/drawing/pdfHighlights'
import { onPdfReplaced, pdfCache, rasterStash, type LoadedPdf } from './pdfDocCache'
import {
    hideHighlightPainting,
    loadHighlightDeps,
    readDocHighlights,
    type HideStorage,
} from './pdfAnnotHighlights'
import PdfPageCanvas from './PdfPageCanvas'
import ScratchPaper from './ScratchPaper'
import styles from './PdfPages.module.css'
import { glideTo, stopGlide } from '../smoothScroll'

const GAP = 16 // px between stacked pages
const OVERSCAN = 1 // pages rendered beyond the viewport on each side
// How long the scroll element must go without a scroll event before it counts as settled — what
// PdfPageCanvas waits for before building a text layer (see its `scrolling` prop).
const SCROLL_SETTLE_MS = 150

// A row whose index the layout no longer has (a document shrinking under a live row for one tick).
const NO_BOX: PageBox = { top: 0, left: 0, w: 0, h: 0, marginW: 0 }

const sameRange = (a: [number, number], b: [number, number]) =>
    a[0] === b[0] && a[1] === b[1]

// The margin is the SCRATCH surface, not more of the page: it takes
// the raised `--surface-1` note surface, one step above the `--editor` desk, + hairline
// (ScratchPaper.tsx — `var(--surface-1)` / `var(--rule-soft)`) rather than matching the PDF
// page's own fixed white the way it used to. It still gets its
// position and sizing from THIS file's `.pdf-margin` class below (flat, like the page — no shadow),
// since those are page-stack layout concerns, not part of the reusable surface. PageInk resolves ink
// drawn on the page proper against the LIGHT theme bucket (dark ink on paper) and ink drawn on
// this strip against the DARK bucket (note ink) — see PageInk.tsx's header for why.

export type PdfPagesProps = {
    load: () => Promise<ArrayBuffer> // data seam — the buffered path: stories, the in-process (mobile) backend
    /** The document's URL (an http(s) `/asset` URL). When set, pdf.js streams it with range
     *  requests — page 1 paints before the file has finished transferring, and no copy of the
     *  bytes is made on this side — and `load` is not called. Unset: `load` supplies the bytes. */
    url?: string
    zoom: number // 1 = fit width
    class?: string
    /** Called whenever layout changes; Task 5 positions one ink canvas per page from these. */
    onLayout?: (layout: {
        boxes: PageBox[]
        sizes: PageSize[]
        scrollEl: HTMLElement
    }) => void
    /** The inclusive `[first, last]` page range that has DOM (the viewport plus overscan); fires
     *  when it changes. A per-page overlay windows itself to it, so its cost per zoom frame
     *  follows what is on screen, not the document's page count. */
    onVisibleRange?: (range: [number, number]) => void
    /** Rendered INSIDE the scroll content, above the page canvases, so it scrolls with them. */
    overlay?: JSX.Element
    /** Margin paper to the right of every page, as a fraction of the page's rendered width.
     *  Page + margin together keep the `zoom` width. 0 / omitted = no margin. */
    marginRatio?: number
    /** The grab strip for the line between page `index` and its scratch strip (PreviewView's
     *  EdgeHandle). Rendered for every visible page that has a strip, in a slot standing on that
     *  line, AFTER `overlay` so it sits above the ink and scratch-note layers. */
    scratchEdge?: (index: number) => JSX.Element
    /** Once per loaded document: its embedded outline, `[]` when it has none. */
    onOutline?: (outline: OutlineNode[]) => void
    /** The page one third down the viewport (0-based); fires when it changes, and once per
     *  loaded document. */
    onCurrentPage?: (index: number) => void
    /** The loaded document's page count, once per document. */
    onPageCount?: (n: number) => void
    /** Once per loaded document (and again when it reloads after an external change): every
     *  page's `/Highlight` annotations as Bismuth highlights, `length` = page count. Passing it
     *  says the caller draws them (HighlightLayer), so pdf.js is told not to paint them itself.
     *  Without it (a note embed) pdf.js paints each highlight's own appearance stream. */
    onPdfHighlights?: (pages: Highlight[][]) => void
    /** Once per loaded document (cache hit or fresh): every page's `/MediaBox`+`/CropBox` view and
     *  `/Rotate`, which a PDF highlight's id is hashed over. */
    onPageGeoms?: (g: PdfPageGeom[]) => void
    /** Handed the navigation controller once the scroll element exists (again after a reload
     *  recreates it). */
    controller?: (c: PdfPagesController) => void
    /** Extra action rendered under the "Couldn't load PDF" message (e.g. PreviewView's "open in
     *  default app" for a Tauri-only format pdf.js can't parse). Absent renders nothing extra. */
    errorAction?: JSX.Element
    /** When set, the loaded document survives unmount in a session cache keyed by this string,
     *  so a remount with the same key skips fetch + parse and paints its last frame at once. */
    cacheKey?: string
    /** The document's vault-relative path. With `url` set, its highlights come from the server's
     *  light reader (`api.pdfHighlights`) instead of `getAnnotations()` on every page, which makes
     *  pdf.js text-extract (and range-fetch) each highlighted page. */
    highlightsPath?: string
    /** PDF dark mode: every page raster renders inverted + hue-rotated (PdfPageCanvas). The
     *  scratch strip beside a page is not a page and keeps its own ground. */
    dark?: boolean
    /** Applied once per loaded document, as soon as the scroll element is measured. */
    initialPosition?: PdfPosition
    /** Fires on every scroll of the ready scroll element and after a jump or restore. Never fires
     *  from a load's reset to the top, never for a document that is no longer current, never
     *  while an `initialPosition` restore is still pending, and never from a scroll element that
     *  is detached, unmeasured (zero width/height) or has no laid-out pages — so a teardown can
     *  never overwrite a remembered position with `{ index: 0, yFraction: 0 }`. */
    onPosition?: (p: PdfPosition) => void
}

type PdfjsModule = typeof import('pdfjs-dist')
type PDFPageProxy = import('pdfjs-dist').PDFPageProxy

type PdfjsSetupModule = typeof import('./pdfjsSetup')
let pdfjsSetupPromise: Promise<PdfjsSetupModule> | undefined

/** The ETag `/asset` serves for `url` right now (a 1-byte range request), or undefined when the
 *  request fails or the server sends none. */
async function readValidator(url: string): Promise<string | undefined> {
    try {
        const r = await fetch(url, { headers: { Range: 'bytes=0-0' } })
        return r.headers.get('etag') ?? undefined
    } catch {
        return undefined
    }
}

/** Load pdfjs-dist + its shared worker (see pdfjsSetup.ts), exactly once per session, behind a
 *  dynamic import so pdfjs stays out of the boot bundle. */
function loadPdfjsSetup(): Promise<PdfjsSetupModule> {
    pdfjsSetupPromise ??= import('./pdfjsSetup')
    return pdfjsSetupPromise
}

type Status = 'loading' | 'ready' | 'error'

// Identity of one loaded document (see `LoadedPdf.id`): minted per miss, carried by the cache
// entry so a hit reuses it. Keys the scroll element + page rows and tags stashed rasters.
let nextDocId = 1

function PdfPages(props: PdfPagesProps) {
    let scrollRef: HTMLDivElement | undefined
    // `scrollRef` as a signal, for the ONE effect that must re-run when the element appears: the
    // `onLayout` report. A cache-hit remount flips `status` to 'ready' inside the boot effect,
    // BEFORE `<Show>` has created the scroll div — so the report ran once with no element, bailed,
    // and (tracking only `status`) never ran again. PreviewView paints highlights, ink and scratch
    // notes solely from those boxes, so every annotation vanished on returning to a cached PDF.
    const [scrollEl, setScrollEl] = createSignal<HTMLDivElement>()

    // Resolved ONCE via Solid's `children()` helper. `props.overlay` is a getter (an inline
    // `overlay={<X/>}` at the call site compiles to one), and reading a getter prop twice — once
    // for `<Show when>`, once to insert — creates TWO instances of X, each mounting and running
    // its own effects (fix 2). `children()` memoizes the resolved JSX so both the presence check
    // and the insert read the SAME node.
    const overlay = children(() => props.overlay)
    // Same reasoning as `overlay` above: `props.errorAction` is a getter, so the presence check and
    // the insert in the error branch below must both read THIS resolved value — reading the prop
    // directly (as a leftover `<Show when={props.errorAction}>` from a parallel stub did) mints a
    // new instance per read.
    const errorAction = children(() => props.errorAction)

    const [status, setStatus] = createSignal<Status>('loading')
    const [sizes, setSizes] = createSignal<PageSize[]>([])
    const [containerW, setContainerW] = createSignal(0)
    const [containerH, setContainerH] = createSignal(0)
    const [scrollTop, setScrollTop] = createSignal(0)
    // The document currently shown (0 = none yet). A cache HIT switching A→B never leaves
    // 'ready', so without this key the `<Show>`/`<For>` below would REUSE A's scroll element
    // (native offset still A's) and A's page canvases, whose only re-render trigger is a box SIZE
    // change — two letter-size PDFs would keep A's pixels on screen under B.
    const [docId, setDocId] = createSignal(0)
    // Page-frame gutter, in px. Read ONCE from the scroll element's own computed style (so it
    // follows whatever `--sp-6` resolves to for this app instance) as soon as it's connected to
    // the document; `16` is both the initial guess (rendering starts before that microtask runs,
    // matching the resolved `--sp-6`) and the fallback if the custom property is ever missing/
    // unparseable — see setScrollRef.
    const [pad, setPad] = createSignal(16)

    let pdfjs: PdfjsModule | undefined
    let pages: PDFPageProxy[] = []
    // The document's annotation storage: highlight annotations are marked `noView` in it, and
    // every page render uses it (PdfPageCanvas), so pdf.js never paints a highlight itself.
    let annotStorage: HideStorage | undefined
    // Bumped on every (re)load so a slow load() that resolves after a newer one started can't
    // clobber state it no longer owns.
    let loadToken = 0
    // The in-flight/most recent `getDocument()` task. Every task runs on the session's ONE shared
    // worker (`pdfjsSetup.ts`'s `sharedWorker()`), so `destroy()` (on the task, which forwards to
    // the resolved document) frees that document and its transport and leaves the shared worker
    // alive. Left undestroyed, every uncached PDF opened — and every PDF→PDF switch in a reused
    // pane — leaks the parsed document's caches.
    let loadingTask: ReturnType<PdfjsModule['getDocument']> | undefined
    // The document CURRENTLY shown, i.e. the `loadToken` value active when boot() last reached
    // 'ready' — `report()` (onPosition) guards on this so a superseded document (a newer boot()
    // already in flight) never reports a position for the one that's about to disappear.
    let readyToken = -1
    // Handle to the currently-acquired `pdfCache` entry (cache-hit or freshly-`put` path),
    // released — never destroyed directly, that's the cache's call — on the next boot() and on
    // unmount.
    let cacheRelease: (() => void) | undefined
    // The reading anchor: the page + fraction under the viewport's VERTICAL MIDDLE, plus the
    // horizontal xFraction and whether the reader was pinned to the very top (scrollTop 0 stays 0
    // across a reflow rather than drifting down as page 1 grows — see the reflow effect below).
    // Set wherever the current offset genuinely reflects where the reader is — the scroll handler,
    // and the end of applyJump (a controller jump or the initial-position restore) — and cleared in
    // boot() so a fresh/switched document never re-anchors to the PREVIOUS document's place.
    let anchor: (ReadingAnchor & { xFraction: number; atTop: boolean }) | undefined
    // Set only for the duration of a `controller.zoomAt` call: the reflow that zoom causes keeps
    // THIS page point under the pointer instead of the middle anchor above.
    let pointAnchor: PointAnchor | undefined
    let pointPinTop = false

    function reportHighlights(token: number, highlights: Promise<Highlight[][]>) {
        void highlights.then(
            h => {
                if (token === loadToken) props.onPdfHighlights?.(h)
            },
            () => {
                /* a document whose annotations cannot be read just has none to show */
            },
        )
    }

    /** Called by a page canvas right before it renders: marks the page's highlights `noView`. */
    const hidePageHighlights = async (page: PDFPageProxy) => {
        if (annotStorage) await hideHighlightPainting(page, annotStorage)
    }

    function reportPageGeoms() {
        props.onPageGeoms?.(
            pages.map(p => ({
                view: [...p.view] as [number, number, number, number],
                rotate: p.rotate,
            })),
        )
    }
    async function boot() {
        const token = ++loadToken
        anchor = undefined
        const staleRelease = cacheRelease
        cacheRelease = undefined
        staleRelease?.()

        const cacheKey = props.cacheKey
        const hit = cacheKey ? pdfCache.acquire(cacheKey) : undefined
        if (hit) {
            // SYNCHRONOUS hit path — no `await` before 'ready', so a remount with the same key
            // never renders <Loading/>, never calls props.load, and re-reports onPageCount/
            // onOutline/onCurrentPage exactly as a first load would (the effects below key off
            // `status`/`sizes` regardless of how they got set).
            cacheRelease = hit.release
            pdfjs = hit.value.doc.pdfjs
            pages = hit.value.doc.pages
            annotStorage = hit.value.doc.annotationStorage
            setSizes(hit.value.doc.sizes)
            setScrollTop(0)
            readyToken = token
            // A different document than the one shown recreates the scroll element + rows (a
            // fresh element starts at offset 0); the same document re-acquired keeps them.
            setDocId(hit.value.doc.id)
            reportPageGeoms()
            setStatus('ready')
            if (props.initialPosition) setPendingJump({ restore: true })
            void hit.value.doc.outline.then(o => {
                if (token === loadToken) props.onOutline?.(o)
            })
            reportHighlights(token, hit.value.doc.highlights)
            return
        }

        setStatus('loading')
        setSizes([])
        pages = []
        // A PDF→PDF switch in a reused pane does not remount this component — reset the scroll
        // OFFSET along with the DOM (the `<Show>` below unmounts/remounts the scroll div while
        // status leaves 'ready', which already resets its native scrollTop to 0). Without this,
        // `visiblePageRange` keeps computing against the OLD document's scroll position, so the
        // new document's first pages stay blank until the user manually scrolls.
        setScrollTop(0)
        const staleTask = loadingTask
        loadingTask = undefined
        if (staleTask) void staleTask.destroy()
        try {
            const url = props.url
            const [setup, bytes] = await Promise.all([
                loadPdfjsSetup(),
                url ? undefined : props.load(),
            ])
            if (token !== loadToken) return
            const mod = setup.pdfjs
            pdfjs = mod
            // URL: pdf.js range-loads and streams it. Bytes: getDocument transfers the buffer to
            // the worker (detaching it) — hand it a copy so a caller still holding `bytes` never
            // sees it go detached out from under it.
            // Started before the document: it is one 1-byte range request and needs nothing from it.
            const validator = url ? readValidator(url) : undefined
            const task = mod.getDocument(
                url
                    ? {
                          url,
                          worker: setup.sharedWorker(),
                          // Ranges only. With streaming on, pdf.js also reads the WHOLE body to
                          // its end alongside the ranges (88 MB for a scan); streaming off makes
                          // its first request a ranged one and fetches the rest on demand.
                          disableStream: true,
                          disableAutoFetch: true,
                          rangeChunkSize: 262144,
                      }
                    : {
                          data: new Uint8Array(bytes!.slice(0)),
                          worker: setup.sharedWorker(),
                      },
            )
            loadingTask = task
            const doc = await task.promise
            if (token !== loadToken) {
                // A newer boot() already started (and destroyed whatever `loadingTask` held when
                // IT ran) — this task lost the race, so destroy it directly rather than leaving
                // it to the next boot() (which only knows about the CURRENT `loadingTask`).
                void task.destroy()
                return
            }
            pages = await Promise.all(
                Array.from({ length: doc.numPages }, (_, i) =>
                    doc.getPage(i + 1),
                ),
            )
            const docPages = pages
            if (token !== loadToken) return
            // Resolved in the background — the pages never wait on it. Computed whenever a
            // caller wants it NOW (onOutline) or LATER (a future cache-hit remount that passes
            // onOutline even if this particular load didn't).
            const outline =
                props.onOutline || cacheKey
                    ? resolveOutline({
                          getOutline: () =>
                              doc.getOutline() as Promise<RawOutlineItem[] | null>,
                          getDestination: id => doc.getDestination(id),
                          getPageIndex: ref =>
                              doc.getPageIndex(
                                  ref as Parameters<typeof doc.getPageIndex>[0],
                              ),
                      })
                    : Promise.resolve<OutlineNode[]>([])
            if (props.onOutline) {
                void outline.then(o => {
                    if (token === loadToken) props.onOutline?.(o)
                })
            }
            annotStorage = doc.annotationStorage
            // Read in the background — the pages never wait on it. Hiding happens per page,
            // just before that page renders (PdfPageCanvas), so a render never beats it.
            const highlights = (
                url && props.highlightsPath
                    ? api
                          .pdfHighlights(props.highlightsPath)
                          .then(r =>
                              r.writable
                                  ? r.pages
                                  : loadHighlightDeps().then(deps =>
                                        readDocHighlights(docPages, deps),
                                    ),
                          )
                          .catch(() =>
                              loadHighlightDeps().then(deps =>
                                  readDocHighlights(docPages, deps),
                              ),
                          )
                    : loadHighlightDeps().then(deps =>
                          readDocHighlights(docPages, deps),
                      )
            )
            const loadedSizes = pages.map(p => {
                const v = p.getViewport({ scale: 1 })
                return { w: v.width, h: v.height }
            })
            setSizes(loadedSizes)
            reportPageGeoms()
            const id = nextDocId++
            if (cacheKey) {
                const entry: LoadedPdf = {
                    id,
                    pdfjs: mod,
                    pages,
                    sizes: loadedSizes,
                    outline,
                    highlights,
                    annotationStorage: doc.annotationStorage,
                }
                cacheRelease = pdfCache.put(cacheKey, {
                    doc: entry,
                    destroy: () => void task.destroy(),
                    validator,
                })
                // Ownership of the task's lifecycle now belongs to the cache entry's `destroy`
                // (called on eviction/invalidate once nothing retains it) — this component's own
                // cleanup/reload paths must not also destroy it.
                loadingTask = undefined
            }
            readyToken = token
            setDocId(id)
            setStatus('ready')
            reportHighlights(token, highlights)
            if (props.initialPosition) setPendingJump({ restore: true })
        } catch (e) {
            if (token === loadToken) {
                setStatus('error')
                recordError(`preview: pdf ${props.cacheKey ?? props.url ?? ''}`.trim(), e)
            }
        }
    }
    onCleanup(() => {
        // Supersede any boot() still awaiting load()/getDocument(): without this it resumes after
        // unmount, `put`s a retained cache entry nobody will ever release (pinned forever, never
        // evicted or destroyed), and `report()`'s readyToken guard would still pass.
        loadToken++
        const task = loadingTask
        loadingTask = undefined
        if (task) void task.destroy()
        // Never destroy a cached task on cleanup — the cache decides that (LRU/invalidate), not
        // this component going away.
        const release = cacheRelease
        cacheRelease = undefined
        release?.()
    })

    // Runs once immediately (mirrors onMount) and again whenever PreviewView hands over a fresh
    // `load` closure (a different file was opened) OR a fresh `cacheKey`. In production the key
    // only changes together with `load`; this also re-runs for a caller (e.g. a story) that
    // changes `cacheKey` alone.
    createEffect(
        on([() => props.load, () => props.url, () => props.cacheKey], () => {
            void boot()
            // A range-loaded document reads unfetched pages from the file on disk: if the file is
            // rewritten under it, reload rather than parse new bytes at old offsets.
            const key = props.cacheKey
            if (props.url && key) onCleanup(onPdfReplaced(key, () => void boot()))
        }),
    )

    // ResizeObserver setup lives in the scroll div's REF CALLBACK, not a plain `onMount` — the
    // div itself only exists once `status()` is 'ready' (it's inside `<Show>` below), and
    // `onMount` fires once at component creation, while `status` still reads 'loading' (boot()
    // is async). A plain onMount there would silently observe nothing, forever, on every mount.
    // A ref callback runs exactly when THIS element is created, and `onCleanup` called from
    // inside it still attaches to the enclosing `<Show>` branch's owner, disposing the observer
    // when that branch tears down (an error, or a reload that briefly flips back to 'loading').
    const setScrollRef = (el: HTMLDivElement) => {
        scrollRef = el
        setScrollEl(el)
        // A microtask, not a synchronous read here: Solid calls a ref as soon as its element
        // exists, which can be before that element (and the ancestors `--sp-6` cascades from) is
        // actually connected to the document — `getComputedStyle` on a detached node resolves
        // custom properties against nothing. By the next microtask this `<Show>` branch has
        // finished mounting into the document, and `--sp-6` resolves for real.
        queueMicrotask(() => {
            if (scrollRef !== el) return // a reload swapped the element before this ran
            const raw = getComputedStyle(el).getPropertyValue('--sp-6').trim()
            const parsed = parseFloat(raw)
            setPad(Number.isFinite(parsed) ? parsed : 16)
        })
        const ro = new ResizeObserver(entries => {
            const e = entries[0]
            if (!e) return
            // ONE batch: `layout` tracks containerW but not containerH, so two separate writes
            // would run the reflow effect below on the new width against the OLD height and
            // re-anchor half the height delta off.
            batch(() => {
                setContainerW(e.contentRect.width)
                setContainerH(e.contentRect.height)
            })
        })
        ro.observe(el)
        onCleanup(() => {
            ro.disconnect()
            // A coalesced flush scheduled for this element's last scroll event must not fire once
            // it's torn down — belt-and-suspenders alongside `scheduleScrollFlush`'s own
            // `if (!scrollRef) return`, since the branch can dispose before the next animation
            // frame paints.
            if (scrollRafId !== undefined) {
                cancelAnimationFrame(scrollRafId)
                scrollRafId = undefined
            }
            // Forget the element as soon as its branch is torn down. Detaching a scrolled element
            // resets its offset to 0 and Chrome then fires one more `scroll` at it, AFTER this
            // cleanup — measured: `isConnected: false`, `clientHeight: 0`, `scrollTop: 0`, with
            // every page still laid out. Reported, that became `{ index: 0, yFraction: 0 }` and
            // overwrote the remembered position a moment before the next mount read it back.
            if (scrollRef === el) scrollRef = undefined
            if (untrack(scrollEl) === el) setScrollEl(undefined)
        })
        props.controller?.(controller)
    }

    const zoom = createMemo(() => props.zoom)
    const marginRatio = createMemo(() => props.marginRatio ?? 0)
    const layout = createMemo(() =>
        layoutPages(sizes(), containerW(), zoom(), GAP, marginRatio(), pad()),
    )
    // Overscan BY DISTANCE, not a fixed page count (task-5-brief.md lever 1): `visiblePageRange`'s
    // `overscan` param stays pages, as pageLayout.ts's signature must — this derives how many of
    // them cover at least one viewport height beyond each edge, from the stack's own average page
    // height, and keeps `pageLayout.ts` itself pure (no viewport concept in there). A pane whose
    // pages render SHORTER than its own viewport (a narrow, tall reading pane at fit-width — the
    // common case bench/pdfScroll.ts's `ManyPages` fixture is built to reproduce) needs more than
    // one page of overscan for a page to already be rendered before it's reached, not as it
    // arrives; a pane whose pages render taller than the viewport still gets at least `OVERSCAN`.
    const overscanPages = createMemo(() => {
        const { boxes, contentH } = layout()
        if (boxes.length === 0) return OVERSCAN
        const avgPageH = contentH / boxes.length
        if (avgPageH <= 0) return OVERSCAN
        return Math.max(OVERSCAN, Math.ceil(containerH() / avgPageH))
    })
    // Equal ranges do not notify: every page row's `<Show>` reads this, so a fresh `[first, last]`
    // tuple per scrolled frame re-ran one condition per PAGE per frame — on an 895-page book that
    // was the bulk of the scroll's main-thread work. Now the rows re-check only when a page
    // actually enters or leaves the window.
    const visible = createMemo(
        () => visiblePageRange(layout().boxes, scrollTop(), containerH(), overscanPages()),
        undefined,
        { equals: sameRange },
    )
    // The page indices that get a row at all. A row per PAGE re-wrote every row's box on every
    // pinch frame; on an 895-page book that was most of the frame. Keyed by index (`<For>` over
    // numbers), so a row and its canvas survive a re-layout and only the edges of the range mount
    // and unmount. The scroll content's height comes from `contentH`, not from the rows.
    const rows = createMemo(() => {
        const [first, last] = visible()
        const out: number[] = []
        for (let i = first; i <= last; i++) out.push(i)
        return out
    })
    createEffect(() => props.onVisibleRange?.(visible()))

    // -1 while nothing is loaded, so the first real value of every document is a change.
    const currentPage = createMemo(() =>
        status() === 'ready'
            ? currentPageIndex(layout().boxes, scrollTop(), containerH())
            : -1,
    )
    // Keyed on the document too: a cached A→B switch stays 'ready' (and may land on the same
    // page index), yet B must still report its own page count and current page once.
    createEffect(
        on([currentPage, docId], ([i]) => {
            if (i >= 0) props.onCurrentPage?.(i)
        }),
    )
    createEffect(
        on([status, docId], ([s]) => {
            if (s === 'ready') props.onPageCount?.(untrack(sizes).length)
        }),
    )

    // A jump requested before the scroll element has been measured (boxes still zero-height)
    // would land at 0 — hold it until the first real width arrives, then apply it. `restore` is
    // the initial-position seam: it carries no snapshot of `props.initialPosition` — the effect
    // below reads that prop LIVE at apply time, so a PDF→PDF switch that queues a fresh restore
    // (boot() calls this again on the new document) always restores the NEW document's position
    // even if the queue-to-apply gap crossed a boot().
    const [pendingJump, setPendingJump] = createSignal<
        { index: number; yFraction?: number } | { restore: true } | undefined
    >()
    // Captures `anchor` from the LIVE element + the current layout/containerH — called wherever
    // the offset just became one the reader actually asked for (a scroll, or the end of a jump).
    // `atTop` is remembered separately from `yFraction === 0` because page 0 can legitimately have
    // a nonzero top (page-frame `pad`) while the reader is still at the very top of the scroll.
    /** The horizontal scroll as a 0..1 fraction of the scrollable range; 0 when nothing overflows.
     *  One helper so the scroll handler's two callers force ONE layout flush, not two. */
    const xFractionOf = (el: HTMLElement) => {
        const sw = el.scrollWidth
        const cw = el.clientWidth
        return sw > cw ? el.scrollLeft / (sw - cw) : 0
    }
    const captureAnchor = () => {
        const el = scrollRef
        if (!el) return
        const boxes = layout().boxes
        const a = anchorAt(boxes, el.scrollTop, containerH())
        const xFraction = xFractionOf(el)
        anchor = { ...a, xFraction, atTop: el.scrollTop <= 0 }
    }
    const applyJump = (
        index: number,
        yFraction: number | undefined,
        opts?: { exact?: boolean; xFraction?: number; glide?: boolean },
    ) => {
        if (!scrollRef) return
        const topNow = () =>
            opts?.exact
                ? scrollTopForPosition(layout().boxes, index, yFraction ?? 0, pad())
                : scrollTopForPage(layout().boxes, index, yFraction, pad())
        // Going to a page the reader picked glides there (smoothScroll.ts); the scroll events
        // along the way keep the visible range and the page readout following it. The target is read
        // every frame: a side panel opening or closing mid-glide resizes every page.
        if (opts?.glide) {
            const el = scrollRef
            glideTo(el, () => (scrollRef === el ? { top: untrack(topNow) } : null), {
                onDone: () => {
                    if (scrollRef !== el) return
                    setScrollTop(el.scrollTop)
                    captureAnchor()
                    report()
                },
            })
            return
        }
        stopGlide(scrollRef)
        scrollRef.scrollTop = topNow()
        // Mirror the (browser-clamped) offset now rather than waiting for the async scroll event,
        // so the visible range and current page follow the jump immediately.
        setScrollTop(scrollRef.scrollTop)
        if (opts?.exact) {
            const sw = scrollRef.scrollWidth
            const cw = scrollRef.clientWidth
            scrollRef.scrollLeft = (opts.xFraction ?? 0) * Math.max(0, sw - cw)
        }
        captureAnchor()
        report()
    }
    const controller: PdfPagesController = {
        scrollToPage: (index, yFraction, instant) => {
            if (status() !== 'ready' || containerW() <= 0) {
                setPendingJump({ index, yFraction })
                return
            }
            applyJump(index, yFraction, { glide: !instant })
        },
        zoomAt: (apply, x, y) => {
            const el = scrollRef
            if (!el || status() !== 'ready' || containerW() <= 0) {
                apply()
                return
            }
            // No pointer (the − / + / fit glide): the viewport's centre, except that a reader at
            // the very top stays at the top rather than drifting into the page.
            const r = el.getBoundingClientRect()
            const atTop = el.scrollTop <= 0
            const vx =
                x === undefined ? el.clientWidth / 2 : x - r.left - el.clientLeft
            const vy =
                y === undefined
                    ? atTop
                        ? 0
                        : el.clientHeight / 2
                    : y - r.top - el.clientTop
            pointPinTop = y === undefined && atTop
            pointAnchor = pointAnchorAt(
                layout().boxes,
                el.scrollLeft + vx,
                el.scrollTop + vy,
                vx,
                vy,
            )
            try {
                apply()
            } finally {
                pointAnchor = undefined
            }
        },
    }
    createEffect(() => {
        const jump = pendingJump()
        if (!jump || status() !== 'ready' || containerW() <= 0) return
        setPendingJump(undefined)
        if ('restore' in jump) {
            const pos = props.initialPosition
            if (pos) {
                applyJump(pos.index, pos.yFraction, {
                    exact: true,
                    xFraction: pos.xFraction,
                })
            }
            return
        }
        applyJump(jump.index, jump.yFraction)
    })

    /** Reports the live scroll offset as a `PdfPosition` — but only one measured against a real,
     *  laid-out, still-mounted document. A document superseded by a newer boot() never reports
     *  (readyToken !== loadToken once a new boot() — or unmount — has bumped loadToken past it);
     *  neither does a detached or zero-sized scroll element, a layout with no pages or no
     *  measured width, or a document whose `initialPosition` restore has not applied yet (its
     *  offset is still the load's reset, not where the reader is). */
    function report() {
        const el = scrollRef
        if (!el || !el.isConnected) return
        if (status() !== 'ready' || readyToken !== loadToken) return
        if (el.clientWidth <= 0 || el.clientHeight <= 0 || containerW() <= 0) return
        const boxes = layout().boxes
        if (boxes.length === 0) return
        const jump = untrack(pendingJump)
        if (jump && 'restore' in jump) return
        const xFraction = xFractionOf(el)
        const pos = positionAt(boxes, el.scrollTop, pad())
        props.onPosition?.({ index: pos.index, yFraction: pos.yFraction, xFraction })
    }

    createEffect(() => {
        const el = scrollEl()
        if (status() !== 'ready' || !el) return
        props.onLayout?.({
            boxes: layout().boxes,
            sizes: sizes(),
            scrollEl: el,
        })
    })

    // Keeps the reader's PLACE across a reflow — bookmarks panel open/close, the scratch margin
    // toggle, zoom, or a plain pane resize all change `layout()` (page box tops/heights) while the
    // scroll element's raw `scrollTop` sits still, so the line under the middle of the viewport
    // drifts. `on(layout, …, { defer: true })` fires exactly when the boxes actually change, AFTER
    // `layout` has recomputed, and never on its own creation (so mount never "reflows"). Guarded to
    // a no-op whenever the current offset does NOT represent the reader's place: no `anchor` yet
    // (nothing has been read — covers a fresh/switched document, since `anchor` is cleared in
    // boot()), not `ready`, or a `{ restore: true }` initial-position jump still queued (that path
    // owns the very first offset and applies its own scrollLeft/scrollTop once `initialPosition`
    // resolves — re-anchoring here first would fight it). Applied SYNCHRONOUSLY (direct DOM writes,
    // not just a signal) so a browser-emitted `scroll` landing between the layout change and this
    // effect can't overwrite the anchor with a drifted read: `onScroll` recomputes against the
    // ALREADY-reflowed boxes, which round-trips instead of drifting further.
    createEffect(
        on(
            layout,
            curLayout => {
                if ((!anchor && !pointAnchor) || !scrollRef || status() !== 'ready') return
                // A ResizeObserver reporting a 0-width box (a split dragged fully closed, a pane
                // momentarily collapsed) makes `layout()` recompute every box to w:0/h:0 —
                // `scrollTopForAnchor` would then return 0, this effect would write scrollTop = 0,
                // and `captureAnchor()` below would overwrite the good anchor with the top. Bail
                // before any of that so the real anchor survives until the pane is measured again.
                if (containerW() <= 0 || curLayout.boxes.length === 0) return
                const jump = untrack(pendingJump)
                if (jump && 'restore' in jump) return
                if (pointAnchor) {
                    const at = scrollForPointAnchor(curLayout.boxes, pointAnchor)
                    scrollRef.scrollTop = pointPinTop ? 0 : at.top
                    scrollRef.scrollLeft = at.left
                    setScrollTop(scrollRef.scrollTop)
                    captureAnchor()
                    report()
                    return
                }
                if (!anchor) return
                const top = anchor.atTop
                    ? 0
                    : scrollTopForAnchor(curLayout.boxes, anchor, containerH())
                scrollRef.scrollTop = top
                setScrollTop(scrollRef.scrollTop)
                const sw = scrollRef.scrollWidth
                const cw = scrollRef.clientWidth
                scrollRef.scrollLeft = anchor.xFraction * Math.max(0, sw - cw)
                captureAnchor()
                report()
            },
            { defer: true },
        ),
    )

    // Batch the scroll-driven work to one frame (task-5-brief.md lever 3): the native `scroll`
    // handler used to run `setScrollTop` + `report()` synchronously for EVERY scroll event, which
    // on a real trackpad/wheel can fire many times inside one animation frame — each call
    // recomputing `layout()`'s dependents (`visible`, `currentPage`) and running `report()`'s own
    // work for a scrollTop value that's about to be superseded before the browser ever paints it.
    // Coalescing to a `requestAnimationFrame` means the visible-range memo and `onPosition` run at
    // most once per painted frame, always against the LATEST scrollTop at the time it fires (read
    // live off `scrollRef`, not captured from the triggering event). `captureAnchor()` still runs
    // at event time (below, in `onScroll`) — it's a cheap synchronous read, and the reflow-anchor
    // effect above needs the anchor current even between painted frames.
    // True from a scroll event until SCROLL_SETTLE_MS pass without one. The webview the app ships
    // in has no `requestIdleCallback`, so a page's "idle" text-layer build fell back to a plain
    // timer and ran mid-scroll on every page that entered view; pages wait on this instead.
    const [scrolling, setScrolling] = createSignal(false)
    let settleTimer: number | undefined
    function markScrolling() {
        if (!untrack(scrolling)) setScrolling(true)
        if (settleTimer !== undefined) window.clearTimeout(settleTimer)
        settleTimer = window.setTimeout(() => {
            settleTimer = undefined
            setScrolling(false)
        }, SCROLL_SETTLE_MS)
    }
    onCleanup(() => {
        if (settleTimer !== undefined) window.clearTimeout(settleTimer)
    })

    let scrollRafId: number | undefined
    function scheduleScrollFlush() {
        if (scrollRafId !== undefined) return
        scrollRafId = requestAnimationFrame(() => {
            scrollRafId = undefined
            if (!scrollRef) return
            setScrollTop(scrollRef.scrollTop)
            report()
        })
    }

    const getPage = (i: number): PDFPageProxy => {
        const p = pages[i]
        if (!p) throw new Error(`PdfPages: page ${i} not loaded`)
        return p
    }

    // Only wired up when this pane is cache-backed — an uncached PdfPages keeps today's
    // lifecycle exactly (no stash reads/writes to a key that isn't stable across remounts).
    // Bound to the document shown: a raster is only ever reused for the SAME loaded document
    // (never B's pages painting A's pixels, never a re-read file painting its old version).
    // PdfPageCanvas captures this binding once at mount, so a canvas torn down after the key or
    // document moved on still stashes under the document it actually rendered.
    const stash = createMemo(() => {
        const key = props.cacheKey
        const doc = docId()
        if (!key) return undefined
        return {
            get: (i: number, w: number) => rasterStash.get(key, doc, i, w),
            put: (i: number, w: number, c: HTMLCanvasElement) =>
                rasterStash.put(key, doc, i, w, c),
        }
    })

    return (
        <div class={`${styles['pdf-pages']} ${props.class ?? ''}`}>
            {/* Keyed on the document: a new document gets a new scroll element and new rows. */}
            <Show when={status() === 'ready' ? docId() : undefined} keyed>
                {_doc => (
                    <div
                        class={styles['pdf-scroll']}
                        ref={setScrollRef}
                        tabindex={-1}
                        data-tab-home=""
                        onScroll={e => {
                            // A detached element's late scroll (see setScrollRef's cleanup) is not
                            // this document's offset — not even for the visible-range signal. This
                            // check runs at EVENT time, before the coalesced flush below ever
                            // schedules — `scrollRef` is already cleared by then for a torn-down
                            // element, so a stale scroll never even queues a frame.
                            if (e.currentTarget !== scrollRef) return
                            captureAnchor()
                            markScrolling()
                            scheduleScrollFlush()
                        }}
                    >
                        <div
                            class={styles['pdf-content']}
                            style={{ height: `${layout().contentH}px` }}
                        >
                            {/* Only the rows in `rows()`, keyed by page index: a row survives a
                                zoom/margin/width re-layout and PdfPageCanvas re-renders in place
                                (see its header), and a page leaving the range unmounts with it. */}
                            <For each={rows()}>
                                {i => {
                                    const box = () => layout().boxes[i] ?? NO_BOX
                                    return (
                                        <div
                                            class={styles['pdf-page']}
                                            data-pdf-page={i}
                                            style={{
                                                top: `${box().top}px`,
                                                left: `${box().left}px`,
                                                width: `${box().w}px`,
                                                height: `${box().h}px`,
                                            }}
                                        >
                                            <PdfPageCanvas
                                                index={i}
                                                box={box()}
                                                getPage={getPage}
                                                hideHighlights={
                                                    props.onPdfHighlights
                                                        ? hidePageHighlights
                                                        : undefined
                                                }
                                                pdfjs={() => pdfjs}
                                                stash={stash()}
                                                scrolling={scrolling}
                                                dark={() => props.dark ?? false}
                                            />
                                            <Show when={box().marginW > 0}>
                                                <ScratchPaper
                                                    index={i}
                                                    class={styles['pdf-margin']}
                                                    style={{
                                                        width: `${box().marginW}px`,
                                                    }}
                                                />
                                            </Show>
                                        </div>
                                    )
                                }}
                            </For>
                            {/* AFTER every page, in DOM order — not before + z-index (see
                                PdfPages.module.css's `.pdf-overlay` comment): a highlight rect inside
                                `overlay()` uses `mix-blend-mode: multiply` against the page canvas
                                beneath it, which an explicit z-index stacking context would isolate
                                against. DOM order alone still paints this on top, since neither this
                                nor `.pdf-page` carries a z-index any more. */}
                            <Show when={overlay()}>
                                <div class={styles['pdf-overlay']}>{overlay()}</div>
                            </Show>
                            <Show when={props.scratchEdge}>
                                {edge => (
                                    <For each={rows()}>
                                        {i => {
                                            const box = () => layout().boxes[i] ?? NO_BOX
                                            return (
                                                <Show when={box().marginW > 0}>
                                                    <div
                                                        class={styles['pdf-scratch-edge']}
                                                        style={{
                                                            top: `${box().top}px`,
                                                            left: `${box().left + box().w}px`,
                                                            height: `${box().h}px`,
                                                        }}
                                                    >
                                                        {edge()(i)}
                                                    </div>
                                                </Show>
                                            )
                                        }}
                                    </For>
                                )}
                            </Show>
                        </div>
                    </div>
                )}
            </Show>
            <Show when={status() === 'loading'}>
                <Loading />
            </Show>
            <Show when={status() === 'error'}>
                {/* The action sits UNDER the message block, centred — a sibling of EmptyState in
                    this column, never inside its `<p>` (that set a button inline beside the
                    sentence). Same shape as PreviewView's own `.preview-external` fallback. */}
                <div class={styles['pdf-error']}>
                    <EmptyState title="Couldn't load PDF">
                        The document could not be opened.
                    </EmptyState>
                    <Show when={errorAction()}>{errorAction()}</Show>
                </div>
            </Show>
        </div>
    )
}

export default PdfPages
