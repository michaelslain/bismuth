// app/src/preview/PdfPageCanvas.tsx
// One stacked PDF page: a raster canvas (at devicePixelRatio) plus pdf.js's text layer for
// selection. Extracted from PdfPages.tsx (chunk-1 review: one component per PascalCase file,
// with a colocated module imported only by that component) — PdfPages.tsx is its only importer.
// Mounted/unmounted with its PdfPages row as the page enters/leaves `visiblePageRange`, which is
// what makes an in-flight render/text-layer task get cancelled on scroll.
//
// NO BLANK FLASH ON RE-LAYOUT: a zoom, margin or pane-width change resizes the page's box but does
// NOT remount this component (PdfPages keys its rows by page index). Instead the box's size is
// watched here: the canvas's CSS size follows its row at once (`.pdf-canvas` is 100% of the row
// PdfPages sizes to the box, so the raster already on it just stretches), the page is re-rendered into an OFFSCREEN canvas at the new scale, and only when that
// render lands is it blitted onto the visible canvas — resizing the canvas bitmap and drawing into
// it in the same task, so no frame ever paints it empty. A newer size change cancels the older
// in-flight render, and its result is dropped.
//
// SETTLE BEFORE RE-RENDERING: a pinch changes the box every frame. Re-rasterizing per frame kept
// pdf.js busy on renders that were cancelled before they landed, and the zoom stuttered behind
// them. Once a page has a raster, a size change only stretches it (CSS, free) and the sharp
// re-render runs `RESIZE_SETTLE_MS` after the size stops moving.
//
// PIXEL BUDGET (pageRaster.ts): the whole-page raster never exceeds `PAGE_PIXEL_BUDGET` device
// pixels. A page that would (high zoom, big pages) is painted at a lower scale as a base, and the
// region the reader is looking at is repainted sharp in tiles laid over it (`updateTiles`), only
// after scrolling settles. The base is always there, so a page is never blank while tiles load.
import { createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js'
import { recordError } from '../recordError'
import type { PageBox } from './pageLayout'
import { paintPhotos } from './pdfDarkImages'
import {
    PAGE_PIXEL_BUDGET,
    rasterPlan,
    tileKey,
    visibleTiles,
    type RasterPlan,
    type RasterTile,
} from './pageRaster'
import styles from './PdfPageCanvas.module.css'

/** pdf.js rejects a render or text layer it cancelled with this; it is not a failure. */
const cancelled = (e: unknown) =>
    (e as { name?: string } | null)?.name === 'RenderingCancelledException' ||
    (e as { name?: string } | null)?.name === 'AbortException'

type PdfjsModule = typeof import('pdfjs-dist')
type PDFPageProxy = import('pdfjs-dist').PDFPageProxy

// How long a deferred text-layer build may wait. Used TWICE, for two reasons: as
// `requestIdleCallback`'s `timeout` (an unbounded idle callback was measured starved past 5s under
// a 30-page automated scroll — "defer until idle" silently became "defer forever"), and as the
// plain `setTimeout` delay where `requestIdleCallback` is absent (Safari/WebKit). Short enough that
// a reader who stops scrolling gets selectable text quickly.
const TEXT_LAYER_IDLE_DEADLINE_MS = 120
// How long a page's box must hold still before it is re-rendered at its new size.
const RESIZE_SETTLE_MS = 140

export type PdfPageCanvasProps = {
    index: number
    box: PageBox
    getPage: (i: number) => PDFPageProxy
    /** Awaited before every raster render: marks the page's `/Highlight` annotations as not
     *  viewable so pdf.js leaves them off the canvas (HighlightLayer draws them). Absent = pdf.js
     *  paints every annotation from the PDF itself, ignoring the shared annotation storage. */
    hideHighlights?: (page: PDFPageProxy) => Promise<void>
    pdfjs: () => PdfjsModule | undefined
    /** Last-frame rasters that outlive this component. On mount, a stashed canvas for this page
     *  at this width is painted at once and the pdf.js raster render is skipped; on cleanup the
     *  visible canvas is stashed if it holds a completed render at the current width. */
    stash?: {
        get: (index: number, w: number) => HTMLCanvasElement | undefined
        put: (index: number, w: number, canvas: HTMLCanvasElement) => void
    }
    /** True while the page stack is being scrolled. A text layer is built only once it is false,
     *  so a scroll never pays for one. Absent = never scrolling. */
    scrolling?: () => boolean
    /** PDF dark mode: the raster is shown inverted and hue-rotated 180deg, a CSS filter on the
     *  canvas alone, so the stashed raster and the text layer's selection colour are untouched.
     *  The page's photos are repainted above it unfiltered (pdfDarkImages.ts). */
    dark?: () => boolean
}

function PdfPageCanvas(props: PdfPageCanvasProps) {
    let canvasRef: HTMLCanvasElement | undefined
    let photosRef: HTMLCanvasElement | undefined
    let textRef: HTMLDivElement | undefined
    let disposed = false
    // Bumped per run: a run whose number is no longer current lost to a newer size and must not
    // touch the visible canvas or the text layer.
    let generation = 0
    let renderTask: ReturnType<PDFPageProxy['render']> | undefined
    let textLayer: InstanceType<PdfjsModule['TextLayer']> | undefined
    // Handle for a text layer build queued via `scheduleTextLayer` but not yet started — cancelled
    // (never left to fire) by a newer `run()` or by unmount, same as `textLayer?.cancel()` covers
    // one that's already under way.
    let textLayerIdleId: number | undefined
    // Which API actually produced `textLayerIdleId` — `cancelScheduledTextLayer` cancels through
    // THIS, not by re-probing `typeof cancelIdleCallback` at cancel time. The two can disagree
    // (this app ships in a WebKit/Tauri webview, exactly where the `setTimeout` fallback below is
    // taken), and re-probing would then call the wrong cancel function, which fails silently
    // instead of throwing and leaks the scheduled build into a page that's moved on.
    let textLayerIdleKind: 'idle' | 'timeout' | undefined
    // A text-layer build waiting for the scroll to settle (`props.scrolling`), not yet handed to
    // the idle/timeout scheduler. Cleared by a newer run, by unmount, and when it is handed on.
    const [pendingText, setPendingText] = createSignal<(() => void) | undefined>()
    let firstRun = true
    // The CSS width the visible canvas's CURRENT bitmap was actually rendered at — read on
    // cleanup to decide whether it's worth stashing (a bitmap mid-render at a stale width is not).
    let renderedW = 0
    // The page proxy the last run drew from — released on cleanup (see onCleanup).
    let lastPage: PDFPageProxy | undefined
    // Read ONCE, deliberately: the binding names the document this canvas renders. A live read
    // at cleanup could already resolve to the NEXT document's binding (a cached A→B switch) and
    // stash A's pixels as B's.
    const stash = props.stash

    /** Best-effort text layer for selection/copy — a failure here must never blank the raster
     *  that already rendered above it (from either path below). Rebuilt from empty at the new
     *  scale. */
    async function renderTextLayer(
        mod: PdfjsModule,
        page: PDFPageProxy,
        w: number,
        h: number,
        cssScale: number,
    ) {
        if (!textRef) return
        try {
            textRef.replaceChildren()
            const textViewport = page.getViewport({ scale: cssScale })
            // Built in a detached div and moved in whole. pdf.js measures every span with a canvas
            // that sits in the document, and WebKit restyles and recomposites the whole document
            // before each measure when a span was just added to it: a dense page took minutes of
            // a full core in the app. Off the document, nothing is dirty when it measures.
            const scratch = document.createElement('div')
            const layer = new mod.TextLayer({
                textContentSource: page.streamTextContent(),
                container: scratch,
                viewport: textViewport,
            })
            textLayer = layer
            await layer.render()
            // a newer build or unmount took over while this one rendered
            if (textLayer !== layer) return
            textRef.style.cssText = scratch.style.cssText
            // pdf.js's own layer sizes itself via CSS custom properties (`--total-scale-factor`
            // + a `round()` expression tied to viewer-only vars we don't set up here); override
            // with the page's real CSS box directly so glyph positioning still tracks it.
            textRef.style.setProperty('--total-scale-factor', String(cssScale))
            textRef.style.setProperty('--scale-factor', String(cssScale))
            textRef.style.width = `${w}px`
            textRef.style.height = `${h}px`
            textRef.replaceChildren(...scratch.childNodes)
        } catch (e) {
            // selection is a nice-to-have; the rendered page stands on its own without it
            if (!cancelled(e)) recordError(`preview: pdf page ${props.index + 1} text layer`, e)
        }
    }

    /** Do the text layer off the critical path (task-5-brief.md lever 4): `renderTextLayer` builds
     *  one span per glyph run, which is what a SELECTION needs, not what a SCROLL needs — building
     *  it synchronously in the middle of a fast scroll spends main-thread budget a raster paint
     *  needed more, for a layer nobody can read yet anyway (its spans are invisible, positioned
     *  under the canvas). Deferred to the browser's idle time (a short `setTimeout` where
     *  `requestIdleCallback` isn't available, e.g. Safari/WebKit) — NEVER dropped: `mine` is
     *  re-checked when it actually runs, so a page whose scroll has already moved on by then
     *  simply never builds a text layer nobody will read, but a page that's still current gets one
     *  exactly once: after the scroll settles (`props.scrolling`), then at the next idle moment. */
    function scheduleTextLayer(
        mine: number,
        mod: PdfjsModule,
        page: PDFPageProxy,
        w: number,
        h: number,
        cssScale: number,
    ) {
        const fire = () => {
            textLayerIdleId = undefined
            textLayerIdleKind = undefined
            if (disposed || mine !== generation) return
            void renderTextLayer(mod, page, w, h, cssScale)
        }
        // Mid-scroll, park the build: the effect below hands it on once the scroll settles.
        if (props.scrolling?.()) {
            setPendingText(() => fire)
            return
        }
        idleSchedule(fire)
    }

    function idleSchedule(fire: () => void) {
        // `timeout` matters here, not just as a nicety: an UNBOUNDED requestIdleCallback can be
        // starved indefinitely on a busy page (measured — a 30-page automated scroll test never
        // went idle within a 5s assertion timeout without this), which would silently turn "defer
        // until idle" into "defer forever" on exactly the machines under the most load.
        if (typeof requestIdleCallback === 'function') {
            textLayerIdleId = requestIdleCallback(fire, {
                timeout: TEXT_LAYER_IDLE_DEADLINE_MS,
            })
            textLayerIdleKind = 'idle'
        } else {
            textLayerIdleId = window.setTimeout(fire, TEXT_LAYER_IDLE_DEADLINE_MS)
            textLayerIdleKind = 'timeout'
        }
    }

    createEffect(() => {
        const fire = pendingText()
        if (!fire || props.scrolling?.()) return
        setPendingText(undefined)
        idleSchedule(fire)
    })

    function cancelScheduledTextLayer() {
        setPendingText(undefined)
        if (textLayerIdleId === undefined) return
        if (textLayerIdleKind === 'idle') cancelIdleCallback(textLayerIdleId)
        else window.clearTimeout(textLayerIdleId)
        textLayerIdleId = undefined
        textLayerIdleKind = undefined
    }

    /** Dark mode's photo layer: the raster's photos, unfiltered, over the darkened page. Empty
     *  in light mode, or until pdf.js has reported where the page's images are. */
    function repaintPhotos() {
        if (!photosRef) return
        const dark = props.dark?.() ?? false
        if (!dark || !canvasRef || !lastPage || renderedW === 0) {
            photosRef.width = 0
            photosRef.height = 0
            return
        }
        paintPhotos(photosRef, canvasRef, lastPage)
    }

    // --- sharp tiles over a budget-capped base (pageRaster.ts) ---
    let tilesRef: HTMLDivElement | undefined
    let plan: RasterPlan | undefined
    let planCssScale = 1
    let planDpr = 1
    let planW = 0
    let planH = 0
    let tileGen = 0
    let tileTask: ReturnType<PDFPageProxy['render']> | undefined
    let tileTimer: number | undefined
    let scroller: HTMLElement | undefined
    const tileCanvases = new Map<string, HTMLCanvasElement>()

    function stopTileRender() {
        tileGen++
        if (tileTimer !== undefined) window.clearTimeout(tileTimer)
        tileTimer = undefined
        tileTask?.cancel()
        tileTask = undefined
    }

    function clearTiles() {
        stopTileRender()
        tilesRef?.replaceChildren()
        tileCanvases.clear()
    }

    /** The part of this page inside its scroll container, in the page's CSS pixels. */
    function visibleRegion() {
        if (!canvasRef || !scroller) return null
        const c = canvasRef.getBoundingClientRect()
        const s = scroller.getBoundingClientRect()
        if (c.width <= 0 || c.height <= 0) return null
        const x0 = Math.max(c.left, s.left)
        const y0 = Math.max(c.top, s.top)
        const x1 = Math.min(c.right, s.right)
        const y1 = Math.min(c.bottom, s.bottom)
        if (x1 <= x0 || y1 <= y0) return null
        const kx = planW / c.width
        const ky = planH / c.height
        return { x: (x0 - c.left) * kx, y: (y0 - c.top) * ky, w: (x1 - x0) * kx, h: (y1 - y0) * ky }
    }

    function startTiles(next: RasterPlan, w: number, h: number, cssScale: number, dpr: number) {
        clearTiles()
        plan = next
        planW = w
        planH = h
        planCssScale = cssScale
        planDpr = dpr
        if (next.tiles.length > 0) scheduleTiles(0)
    }

    function scheduleTiles(delay: number) {
        if (tileTimer !== undefined) window.clearTimeout(tileTimer)
        tileTimer = window.setTimeout(() => {
            tileTimer = undefined
            void updateTiles()
        }, delay)
    }

    async function updateTiles() {
        const mod = props.pdfjs()
        const current = plan
        if (!mod || !current || current.tiles.length === 0 || !tilesRef || renderedW === 0) return
        const page = lastPage
        if (!page) return
        const gen = ++tileGen
        tileTask?.cancel()
        tileTask = undefined
        const want = visibleTiles(current, visibleRegion())
        const wantKeys = new Set(want.map(tileKey))
        for (const [k, c] of tileCanvases) {
            if (wantKeys.has(k)) continue
            c.remove()
            tileCanvases.delete(k)
        }
        for (const t of want) {
            if (tileCanvases.has(tileKey(t))) continue
            const done = await renderTile(mod, page, t, gen)
            if (!done || disposed || gen !== tileGen) return
        }
    }

    async function renderTile(mod: PdfjsModule, page: PDFPageProxy, t: RasterTile, gen: number) {
        const cv = document.createElement('canvas')
        cv.width = Math.max(1, Math.round(t.w * planDpr))
        cv.height = Math.max(1, Math.round(t.h * planDpr))
        const task = page.render({
            canvas: cv,
            viewport: page.getViewport({ scale: planCssScale * planDpr }),
            transform: [1, 0, 0, 1, -t.x * planDpr, -t.y * planDpr],
            annotationMode: props.hideHighlights
                ? mod.AnnotationMode.ENABLE_STORAGE
                : mod.AnnotationMode.ENABLE,
        })
        tileTask = task
        try {
            await task.promise
        } catch (e) {
            if (!cancelled(e)) recordError(`preview: pdf page ${props.index + 1} tile`, e)
            return false
        } finally {
            if (tileTask === task) tileTask = undefined
        }
        if (disposed || gen !== tileGen || !tilesRef) return false
        cv.className = styles['pdf-tile'] ?? ''
        cv.style.left = `${(t.x / planW) * 100}%`
        cv.style.top = `${(t.y / planH) * 100}%`
        cv.style.width = `${(t.w / planW) * 100}%`
        cv.style.height = `${(t.h / planH) * 100}%`
        tilesRef.appendChild(cv)
        tileCanvases.set(tileKey(t), cv)
        return true
    }

    /** The nearest ancestor that scrolls (PdfPages' scroll element), found by computed overflow,
     *  never by class name. Its scroll and size changes re-aim the sharp tiles. */
    function watchScroller() {
        let el = canvasRef?.parentElement ?? null
        while (el) {
            const oy = getComputedStyle(el).overflowY
            if (oy === 'auto' || oy === 'scroll') break
            el = el.parentElement
        }
        if (!el) return
        scroller = el
        const onScroll = () => {
            if (plan && plan.tiles.length > 0) scheduleTiles(RESIZE_SETTLE_MS)
        }
        el.addEventListener('scroll', onScroll, { passive: true })
        onCleanup(() => el.removeEventListener('scroll', onScroll))
    }
    onMount(watchScroller)

    async function run(w: number, h: number) {
        const mine = ++generation
        renderTask?.cancel()
        renderTask = undefined
        textLayer?.cancel()
        textLayer = undefined
        cancelScheduledTextLayer()
        stopTileRender()

        const mod = props.pdfjs()
        if (!mod || !canvasRef || w <= 0) return
        // Consumed only once we know this run will actually proceed — a bailout above (width
        // not measured yet, e.g. right after a cache-hit remount whose ResizeObserver hasn't
        // reported yet) must NOT spend the one "first run" attempt at a stash hit; the real
        // first attempt is the first run that gets this far.
        const isFirstRun = firstRun
        firstRun = false
        const page = props.getPage(props.index)
        lastPage = page
        const natural = page.getViewport({ scale: 1 })
        const cssScale = natural.width > 0 ? w / natural.width : 1

        // A stashed last-frame raster for this exact page+width paints AT ONCE — no waiting on
        // pdf.js's render task at all — and only the (still worthwhile, still selectable) text
        // layer is rebuilt underneath it. Only tried on the FIRST run: a later size change (zoom,
        // margin, pane resize) always goes through a real render, since the stash is keyed on
        // ONE width and would otherwise paint a stretched/stale frame under the new size.
        if (isFirstRun) {
            const stashed = stash?.get(props.index, w)
            if (stashed) {
                canvasRef.width = stashed.width
                canvasRef.height = stashed.height
                canvasRef.getContext('2d')?.drawImage(stashed, 0, 0)
                renderedW = w
                const sdpr = window.devicePixelRatio || 1
                startTiles(rasterPlan(w, h, sdpr, PAGE_PIXEL_BUDGET), w, h, cssScale, sdpr)
                repaintPhotos()
                scheduleTextLayer(mine, mod, page, w, h, cssScale)
                return
            }
        }

        const dpr = window.devicePixelRatio || 1
        const nextPlan = rasterPlan(w, h, dpr, PAGE_PIXEL_BUDGET)
        const renderViewport = page.getViewport({ scale: cssScale * nextPlan.scale })
        const offscreen = document.createElement('canvas')
        offscreen.width = Math.max(1, Math.round(renderViewport.width))
        offscreen.height = Math.max(1, Math.round(renderViewport.height))

        try {
            await props.hideHighlights?.(page)
        } catch (e) {
            // unreadable annotations: render without hiding rather than not at all
            recordError(`preview: pdf page ${props.index + 1} highlights`, e)
        }
        if (disposed || mine !== generation) return
        // ENABLE_STORAGE: every annotation kind still paints, minus those `noView` in the
        // document's annotation storage (the highlights). ENABLE when nothing hides them: the
        // storage may hold another viewer's `noView` marks for the same document.
        const task = page.render({
            canvas: offscreen,
            viewport: renderViewport,
            annotationMode: props.hideHighlights
                ? mod.AnnotationMode.ENABLE_STORAGE
                : mod.AnnotationMode.ENABLE,
            // where each raster image lands, for dark mode's photo layer (`page.imageCoordinates`;
            // pdf.js records it once per page, as fractions of the canvas, so any size reuses it)
            recordImages: true,
        })
        renderTask = task
        try {
            await task.promise
        } catch (e) {
            // A cancelled render (page scrolled away mid-paint, or superseded by a newer size) is
            // expected, not a failure. Any other per-page render error is recorded and skipped —
            // leave this one page's canvas as it was rather than taking down the whole stack.
            if (!cancelled(e)) recordError(`preview: pdf page ${props.index + 1}`, e)
            return
        } finally {
            if (renderTask === task) renderTask = undefined
        }
        if (disposed || mine !== generation || !canvasRef) return

        // Swap the new raster in within ONE task: assigning width/height clears the bitmap, and
        // the drawImage right after refills it before the browser can paint the cleared state.
        canvasRef.width = offscreen.width
        canvasRef.height = offscreen.height
        canvasRef.getContext('2d')?.drawImage(offscreen, 0, 0)
        renderedW = w
        startTiles(nextPlan, w, h, cssScale, dpr)
        repaintPhotos()
        scheduleTextLayer(mine, mod, page, w, h, cssScale)
    }

    // `props.box` reads the row's box from PdfPages' layout memo, which hands back a BRAND NEW box
    // object on every recompute even when a page's own width/height haven't moved (e.g. only an
    // EARLIER page's height shifted this one's `top`). `on()` has no equality check of its own
    // (chunk-1 review) — it re-runs whenever the tracked accessor is notified, not when the
    // value it returns actually changes. Memoized here so a `top`-only layout change is filtered
    // out by plain number equality before it ever reaches `on`, instead of cancelling an
    // in-flight render and rebuilding the text layer (wiping any live selection) for nothing.
    createEffect(on(() => props.dark?.() ?? false, repaintPhotos, { defer: true }))

    const boxW = createMemo(() => props.box.w)
    const boxH = createMemo(() => props.box.h)

    // Runs once after mount (refs are assigned by then) and again whenever the box's SIZE changes;
    // a box that only moved (a `top` shift) keeps its raster as-is.
    // The first paint is immediate; later size changes wait for the size to settle (header).
    let settleTimer: number | undefined
    createEffect(
        on([boxW, boxH], ([w, h]) => {
            if (settleTimer !== undefined) window.clearTimeout(settleTimer)
            settleTimer = undefined
            if (renderedW === 0) {
                void run(w, h)
                return
            }
            settleTimer = window.setTimeout(() => {
                settleTimer = undefined
                void run(w, h)
            }, RESIZE_SETTLE_MS)
        }),
    )
    onCleanup(() => {
        disposed = true
        if (settleTimer !== undefined) window.clearTimeout(settleTimer)
        renderTask?.cancel()
        textLayer?.cancel()
        cancelScheduledTextLayer()
        stopTileRender()
        // Stash the visible canvas itself (not a copy) so the next mount at the same width can
        // blit it instantly — but only when it actually holds a completed render at the CURRENT
        // box width; a page that scrolled away mid-render, or whose box resized after the last
        // completed paint, would stash a stale or wrong-sized frame.
        if (stash && canvasRef && renderedW === boxW()) {
            stash.put(props.index, renderedW, canvasRef)
        }
        // Parsed documents now outlive their panes (pdfDocCache), and pdf.js keeps a page's
        // display operator list + decoded images until `cleanup()` — without this, memory grows
        // with every page ever rendered. Safe with a second pane on the same page: pdf.js refuses
        // (and defers) while any render of that page is still in flight.
        try {
            lastPage?.cleanup()
        } catch {
            /* best-effort memory release */
        }
    })

    return (
        <>
            <canvas
                class={styles['pdf-canvas']}
                classList={{ [styles['pdf-canvas-dark']]: props.dark?.() ?? false }}
                ref={canvasRef}
            />
            <div
                class={styles['pdf-tiles']}
                classList={{ [styles['pdf-tiles-dark']]: props.dark?.() ?? false }}
                data-pdf-tiles
                ref={tilesRef}
            />
            <canvas class={styles['pdf-photos']} data-testid="pdf-photos" ref={photosRef} />
            {/* data-testid, not a class: bench/invariants.ts's FOREIGN exemption list (the same
                one that already skips CodeMirror/ProseMirror/xterm's own DOM) needs a selector
                that survives CSS-module hashing to know this subtree is pdf.js's own text-layer
                spans — legitimately sized off the app's type scale, at whatever font-size the
                PDF's own glyph metrics × the page's zoom demand (see PdfPageCanvas.module.css's
                `.pdf-text-layer` comment for the calc() that produces it). */}
            <div
                class={styles['pdf-text-layer']}
                data-testid="pdf-text-layer"
                ref={textRef}
            />
        </>
    )
}

export default PdfPageCanvas
