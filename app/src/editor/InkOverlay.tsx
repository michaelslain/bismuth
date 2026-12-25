// app/src/editor/InkOverlay.tsx
// Note ink: a transparent stroke layer over the CodeMirror editor. Rendered by Editor.tsx inside
// its `wrapper` (position:relative), covering the editor viewport with two canvases (committed
// base + live draft — the DrawingCanvas dual-canvas model). Strokes are CAPTURED in a LOGICAL
// content space: the editor's 680px reading column (INK_LOGICAL_W) with a uniform display scale
// s = contentDOM.width / 680, so pane-width changes rescale ink + stroke width proportionally.
// (What a fence STORES is a different question with a different answer for attached ink — see
// below.) Scrolling never moves the canvases — each repaint reads contentDOM's live rect, so the
// paint offset tracks the scroll for free. Every repaint is coalesced into the EDITOR'S measure
// phase rather than a bare animation frame — see `repaint`, which carries the measurement that
// forced it.
//
// ── Where the ink LIVES (this is the part that changed) ─────────────────────────────────────
// The strokes are in the note. Each inked block carries a ```draw fence holding its own ink,
// base64 + deflate (core/src/drawing/inkCodec.ts), hidden and height-reserved by drawBlock.ts.
// There is no `.ink/<note>.ink` sidecar any more and no per-stroke `a: {p, y}` anchor: a fence
// is anchored by its own position in the document, which the document already tracks, so an
// insertion above it needs no remapping of anything.
//
// "Follows the text" is not free, though, and saying so was wrong. A document SHIFT is free; a
// REFLOW and a RESCALE are not, and both had to be paid for explicitly — an attached fence
// anchors to the TOP of the block it decorates (not its bottom, which a typed line moves) and
// stores its y in unscaled PIXELS (not the logical column, which a pane resize rescales while
// line heights stay put). Measured drift before those two: 18px on one typed line, 37px at 55%
// pane width. After: 0.00px and 0.50px — and that half pixel is the PROBE's quantization (it
// reads whole device rows at DPR 1), not any residual movement. The contract lives in
// inkCommit.ts.
// (INK_LOGICAL_W now lives in core/src/drawing/model.ts alongside the rest of the block model.)
//
// ── What that costs, and how it is paid ─────────────────────────────────────────────────────
// Drawing now EDITS the note, where before it never touched it. Three consequences, all handled
// here and all of them user-visible if they are not:
//
//  1. A stroke must not be a document transaction. Strokes accumulate in a session op log and
//     land as ONE transaction, debounced (COMMIT_DELAY) and flushed on draw-mode exit, note
//     switch, window blur and unmount.
//  2. Text undo must not swallow drawings. Every ink transaction carries
//     `Transaction.addToHistory.of(false)`, so cmd+Z in the editor restores the user's typing
//     and never their ink — the same invariant reconcileDispatch.ts holds for disk reloads.
//  3. Drawing undo must not swallow typing. The drawing tool keeps its OWN stack, and that stack
//     is session-scoped: it is cleared on draw-mode exit and on any document change this overlay
//     did not make, so a drawing undo can never restore a text snapshot from before the user
//     typed.
import {
    createEffect,
    createMemo,
    createSignal,
    onCleanup,
    Show,
    untrack,
} from 'solid-js'
import { EditorView } from '@codemirror/view'
import {
    Annotation,
    Compartment,
    StateEffect,
    Transaction,
    type ChangeDesc,
    type Text,
} from '@codemirror/state'
import type { DrawBlock } from '../../../core/src/drawing/drawBlocks'
import { INK_LOGICAL_W } from '../../../core/src/drawing/model'
import type { Stroke } from '../../../core/src/drawing/model'
import { drawStroke, type Ctx2D } from '../../../core/src/drawing/render2d'
import { themeColors } from '../../../core/src/drawing/theme'
import { smoothStrokePoints } from '../../../core/src/drawing/smooth'
import { widthFor, isRealPressure } from '../drawing/input'
import { Toolbar } from '../drawing/Toolbar'
import type { ToolState } from '../drawing/DrawingCanvas'
import {
    clampDelta,
    clampScale,
    pickOwningBlock,
    scaleStrokes,
    translateStrokes,
} from '../drawing/lasso'
import type { InkBounds } from './drawBlockGeometry'
import { STANDALONE_PAD } from './drawBlock'
import {
    planStrokeEdit,
    resolveStrokeIndex,
    type Plan,
    type Seam,
} from './inkCommit'
import { remapSeams } from './inkRemap'
import { measured, watchColumns } from './columnHost'
import { minimalChange } from './normalizeFrontmatter'
import {
    computePaintedBlocks,
    computeSeams,
    contentGeomOf,
    noteInk,
} from './ink/inkBlocks'
import {
    erasedKey,
    HANDLE_GRAB_PX,
    handlePoints,
    selectionBoxOf,
    shownStrokes as shownStrokesOf,
    strokeHits,
    type InkOp,
    type InkPreview,
    type InkSelection,
    type PaintedBlock,
    type RedoEntry,
} from './ink/inkGeometry'
import { paintSelectionChrome } from './ink/inkPaint'
import {
    dropped,
    pendingStrokesOf,
    planSessionText,
    remapOps,
} from './ink/inkSession'
import { settings } from '../settings'
import { matchesKeybinding } from '../keybindings'
import { createContactGate } from '../drawing/contactGate'
import styles from './InkOverlay.module.css'
import { clamp01 } from '../math'
import { handleWheelFor } from '../smoothScroll'

// Tool state is module-level so the pen/color/size choice follows the user across notes for
// the session (same defaults as DrawingPage's DEFAULT_TOOLS).
const [tools, setToolsSig] = createSignal<ToolState>({
    tool: 'pen',
    color: 'fg',
    size: 5,
    smoothMode: 'smooth',
    holdToStraighten: true,
    holdDelayMs: 900,
})
const setTools = (patch: Partial<ToolState>) =>
    setToolsSig(t => ({ ...t, ...patch }))

/** Marks a transaction as this overlay's own ink commit. Two readers: the update listener (a
 *  document change WITHOUT this annotation came from somewhere else, so the drawing session's
 *  text snapshots are no longer safe to restore), and nothing else. Deliberately NOT
 *  reconcileDispatch's `ExternalReload` — that one makes Editor.tsx's autosave skip the
 *  transaction, and an ink commit is exactly a change that must reach the disk. */
const InkEdit = Annotation.define<boolean>()

/** One debounced write per drawing session, per Decision 9 of the design. Short enough that a
 *  note switch mid-sketch rarely races it, long enough that a burst of quick strokes is one
 *  transaction rather than ten. */
const COMMIT_DELAY = 500

export function InkOverlay(props: {
    view: () => EditorView | undefined
    path: () => string | null
    active: () => boolean
    onExit: () => void
}) {
    let base!: HTMLCanvasElement
    let live!: HTMLCanvasElement
    // A SIGNAL, not a plain ref: `mounted()` and the <Show> that assigns this ref both react to
    // the same sources, and the effect below can run first — leaving `ro.observe(undefined)` to
    // throw and take the whole overlay down. Depending on the element itself removes the race
    // instead of papering over it with a microtask.
    const [host, setHost] = createSignal<HTMLDivElement | undefined>()
    const DPR = Math.min(window.devicePixelRatio || 1, 2)
    const theme = () => themeColors('dark') // the app is dark-only (mirrors DrawingPage)

    // ── Session state ───────────────────────────────────────────────────────────────────────
    // `ops` is reactive because the canvases paint it; the undo/redo bookkeeping around it is
    // not, because nothing renders from it.
    const [ops, setOps] = createSignal<InkOp[]>([])
    // Lasso state. `selection` outlives a gesture (the box stays up so it can be dragged again);
    // `preview` lives only while the pointer is down and is what the committed-ink canvas paints
    // through, so the drag is visible before it is written.
    const [selection, setSelection] = createSignal<InkSelection | null>(null)
    const [preview, setPreview] = createSignal<InkPreview | null>(null)
    // Marching ants. Advanced by an interval that exists ONLY while something is selected, so an
    // ordinary note pays nothing — a permanent rAF loop for a dashed rectangle would be the
    // costliest thing in this file.
    const [dashPhase, setDashPhase] = createSignal(0)
    // The polygon being drawn, in painted ink-logical coordinates, as flat (x, y) pairs. Not a
    // signal: only the live canvas draws it, and that repaints per pointermove anyway.
    let lassoPath: number[] | null = null
    let redoLog: RedoEntry[] = []
    let textUndo: string[] = []
    let commitTimer: ReturnType<typeof setTimeout> | undefined
    // The seam table is captured at pen-DOWN (the document is non-editable in draw mode, so it
    // cannot move mid-gesture) and reused for the whole flush, because nothing is dispatched
    // between the strokes of one session either. It MUST come from that moment: a stroke's
    // absolute coordinates only mean anything in the layout they were captured in. The one
    // reflow that is not a document edit is a late web-font load, which changes every line
    // height — draw during it and the commit is offset by the difference. Not defended against,
    // because it needs the user to be drawing inside the first paint of a cold load.
    let sessionSeams: Seam[] = []
    // The view the current session's strokes were drawn on, held so a flush can still reach it
    // after `props.view()` has been nulled by a teardown that has not destroyed it yet.
    let sessionView: EditorView | undefined

    // Bumped by the CodeMirror update listener. Split in two on purpose: the fence SCAN only has
    // to re-run when the text changes, while a scroll or a widget re-measure only moves where
    // the same ink paints.
    const [docTick, setDocTick] = createSignal(0)
    const [geomTick, setGeomTick] = createSignal(0)

    const blocks = createMemo<DrawBlock[]>(() => {
        docTick()
        const v = props.view()
        return v ? noteInk(v.state.doc) : []
    })

    const pendingStrokes = (): Stroke[] => pendingStrokesOf(ops())
    /** The `fromLine:index` keys the canvas must NOT paint, resolved against the document as it
     *  stands rather than against the indices the ops were recorded with.
     *
     *  It has to resolve by the same rule the flush does, or screen and file disagree about
     *  which stroke is going: a foreign rewrite of a fence's payload would otherwise leave the
     *  canvas hiding whatever stroke happened to inherit that index while the flush removed the
     *  right one. An op whose stroke is no longer in its fence suppresses NOTHING — there is
     *  nothing left to hide, and the flush will drop it for the same reason. */
    const erased = (): Set<string> => {
        const s = new Set<string>()
        const bs = blocks()
        for (const o of ops()) {
            if (o.kind !== 'erase') continue
            const b = bs.find(x => x.fromLine === o.ref.fromLine)
            const i = b ? resolveStrokeIndex(b.strokes, o.ref) : null
            if (i !== null) s.add(erasedKey(o.ref.fromLine, i))
        }
        return s
    }
    const hasInk = () => {
        if (pendingStrokes().length) return true
        const gone = erased()
        return blocks().some(b =>
            b.strokes.some((_, i) => !gone.has(erasedKey(b.fromLine, i))),
        )
    }
    // The overlay renders its canvases only when there's something to show or the user is
    // drawing — an ink-free note in normal mode pays nothing beyond the fence scan.
    const mounted = () => props.active() || hasInk()

    // ── Geometry ────────────────────────────────────────────────────────────────────────────
    // `padTop` converts CodeMirror's height-map coordinates (measured from `documentTop`, the
    // top of the FIRST LINE) into the ink-logical space the pointer handlers capture in (measured
    // from contentDOM's border box). Reading both live per paint makes scrolling correct with
    // zero bookkeeping.
    const contentGeom = () => contentGeomOf(props.view())
    const geom = () => {
        const cg = contentGeom()
        const el = host()
        if (!cg || !el) return null
        const hr = el.getBoundingClientRect()
        return {
            ...cg,
            offX: cg.cr.left - hr.left,
            offY: cg.cr.top - hr.top,
        }
    }


    const paintedBlocks = (): PaintedBlock[] =>
        computePaintedBlocks(contentGeom())

    // -- Lasso selection --
    /** The block the current selection lives in, as it is painted right now. */
    const selectedBlock = (): PaintedBlock | undefined => {
        const sel = selection()
        if (!sel) return undefined
        return paintedBlocks().find(pb => pb.fromLine === sel.fromLine)
    }

    /** One block's strokes as the canvas paints them (see inkGeometry's shownStrokes), with the
     *  live preview and selection folded in. */
    const shownStrokes = (pb: PaintedBlock): Stroke[] =>
        shownStrokesOf(pb, preview(), selection())

    /** The selection's bounding box in ABSOLUTE painted coordinates, or null. */
    const selectionBox = (): InkBounds | null =>
        selectionBoxOf(selectedBlock(), selection(), preview())


    /** What the pointer is doing to a selection, captured at pen-down so every frame's transform
     *  is absolute rather than accumulated — an incremental delta drifts by a rounding error per
     *  frame and cannot be clamped honestly. */
    type LassoGesture =
        | { kind: 'lasso' }
        | { kind: 'move'; fromX: number; fromY: number; box: InkBounds }
        | {
              kind: 'scale'
              ox: number
              oy: number
              box: InkBounds
              start: number
          }
    let lassoGesture: LassoGesture | null = null

    const beginLasso = (p: { x: number; y: number }) => {
        // Like the eraser: the lasso addresses committed strokes BY INDEX inside their fence, so
        // the session has to land first or the indices name strokes that are not there yet.
        flushNow()
        const box = selectionBox()
        const pb = selectedBlock()
        const cg = contentGeom()
        if (box && pb && cg) {
            const grab = HANDLE_GRAB_PX / cg.s
            const handle = handlePoints(box).find(
                h =>
                    Math.abs(h.x - p.x) <= grab && Math.abs(h.y - p.y) <= grab,
            )
            const start = handle
                ? Math.hypot(p.x - handle.ox, p.y - handle.oy)
                : 0
            if (handle && start > 1e-6) {
                lassoGesture = {
                    kind: 'scale',
                    ox: handle.ox,
                    oy: handle.oy,
                    box,
                    start,
                }
                return
            }
            if (
                p.x >= box.minX &&
                p.x <= box.maxX &&
                p.y >= box.minY &&
                p.y <= box.maxY
            ) {
                lassoGesture = { kind: 'move', fromX: p.x, fromY: p.y, box }
                return
            }
        }
        setSelection(null)
        setPreview(null)
        lassoGesture = { kind: 'lasso' }
        lassoPath = [p.x, p.y]
    }

    const moveLasso = (p: { x: number; y: number }) => {
        const g = lassoGesture
        if (!g) return
        if (g.kind === 'lasso') {
            lassoPath?.push(p.x, p.y)
            paintLive()
            return
        }
        const pb = selectedBlock()
        if (!pb) return
        if (g.kind === 'move') {
            const d = clampDelta(g.box, p.x - g.fromX, p.y - g.fromY, pb.limit)
            setPreview({ kind: 'move', dx: d.dx, dy: d.dy })
            return
        }
        // A standalone drawing's box is sized from its own ink, so growing it grows the box and
        // there is nothing below to bump into; an attached fence's band is fixed by the text it
        // decorates, so both edges cap.
        const limit = pb.growsDown ? { ...pb.limit, maxY: Infinity } : pb.limit
        const reach = Math.hypot(p.x - g.ox, p.y - g.oy)
        setPreview({
            kind: 'scale',
            ox: g.ox,
            oy: g.oy,
            factor: clampScale(g.box, g.ox, g.oy, reach / g.start, limit),
        })
    }

    /** Turn the in-flight transform into a document edit. This is where PAINTED coordinates
     *  become STORED ones, and the conversion is not uniform: a delta divides by the block's
     *  `xScale` and `yScale` (an attached fence stores its y in pixels, a column both in its own
     *  units) and a scale ORIGIN has to shed the block's paint offset before it does. The FACTOR needs no conversion at all —
     *  scaling is linear, so it is the same number in both spaces. */
    const commitSelectionEdit = () => {
        const pv = untrack(preview)
        const sel = untrack(selection)
        setPreview(null)
        if (!pv || !sel) return
        const pb = paintedBlocks().find(b => b.fromLine === sel.fromLine)
        const v = untrack(props.view) ?? sessionView
        if (!pb || !v || !v.dom.isConnected) return
        const before = v.state.doc.toString()
        const plan: Plan = planStrokeEdit(
            before,
            sel.fromLine,
            sel.indices,
            strokes =>
                pv.kind === 'move'
                    ? translateStrokes(strokes, pv.dx / pb.xScale, pv.dy / pb.yScale)
                    : scaleStrokes(
                          strokes,
                          (pv.ox - pb.dx) / pb.xScale,
                          (pv.oy - pb.dy) / pb.yScale,
                          pv.factor,
                      ),
        )
        if (!plan.ok) {
            // A drag that writes nothing looks to the user exactly like ink snapping back, so
            // this says why rather than comparing against `before` and returning.
            dropped('lasso edit', plan.reason, sel)
            return
        }
        if (plan.text === before) return
        textUndo.push(before)
        applyText(v, plan.text)
    }

    const endLasso = () => {
        const g = lassoGesture
        lassoGesture = null
        if (!g) return
        if (g.kind !== 'lasso') {
            commitSelectionEdit()
            paintLive()
            return
        }
        const poly = lassoPath
        lassoPath = null
        // Three points is the least that can enclose anything; a tap produces one.
        if (poly && poly.length >= 6) {
            setSelection(
                pickOwningBlock(
                    paintedBlocks().map(pb => ({
                        fromLine: pb.fromLine,
                        strokes: translateStrokes(shownStrokes(pb), 0, pb.dy),
                    })),
                    poly,
                ),
            )
        }
        paintLive()
    }

    /** One entry per markdown block, ascending by `y` (see inkBlocks.ts's computeSeams). */
    const buildSeams = (): Seam[] => {
        const v = props.view()
        if (v) measured(v)
        return computeSeams(contentGeom())
    }

    // ── Painting ────────────────────────────────────────────────────────────────────────────
    const ctxOf = (c: HTMLCanvasElement): Ctx2D & CanvasRenderingContext2D =>
        c.getContext('2d')! as Ctx2D & CanvasRenderingContext2D

    /** Paint the committed-ink canvas. Called only by `repaint`, which owns the WHEN; the guard
     *  makes it idempotent per scheduling, so the two schedulers below can both point at it and
     *  only the one that gets there first does any work. */
    let paintPending = false
    const paintNow = () => {
        if (!paintPending) return
        paintPending = false
        if (!base) return
        const g = geom()
        const bx = ctxOf(base)
        bx.setTransform(1, 0, 0, 1, 0, 0)
        bx.clearRect(0, 0, base.width, base.height)
        if (!g) return
        bx.setTransform(DPR * g.s, 0, 0, DPR * g.s, DPR * g.offX, DPR * g.offY)
        const t = theme()
        const gone = erased()
        for (const pb of paintedBlocks()) {
            const shown = shownStrokes(pb)
            for (let i = 0; i < shown.length; i++) {
                if (gone.has(erasedKey(pb.fromLine, i))) continue
                bx.save()
                bx.translate(0, pb.dy)
                drawStroke(bx, shown[i], t)
                bx.restore()
            }
        }
        // Strokes drawn since the last flush are still in absolute capture coordinates —
        // the same space `dy + storedY` resolves to — so they need no shift and do not jump
        // when the flush finally lands.
        for (const st of pendingStrokes()) drawStroke(bx, st, t)
        paintLive()
    }

    /** One outstanding measure request per overlay. `EditorView.requestMeasure` dedupes on this,
     *  and giving each overlay its own object keeps two split panes from replacing each other's. */
    const paintKey = {}

    /** Schedule one paint, IN THE EDITOR'S MEASURE PHASE.
     *
     *  THE RULE: the overlay never paints against geometry the editor has not finished measuring.
     *  `paintedBlocks()` gets every block top from `view.lineBlockAt`, which reads CodeMirror's
     *  HEIGHT MAP, and that map is only true after a measure. A bare `requestAnimationFrame` gave
     *  no such guarantee and reliably lost the race, which is the whole of the user's *"the
     *  position for a sec goes off, and then reutrns to the correctr posiition"*:
     *
     *   - A document change rebuilds `drawBlockField`, so EVERY ```draw widget in the note is
     *     destroyed and re-created — `DrawBlockWidget.eq()` compares the strokes array by
     *     reference and `scanDrawBlocks` returns a fresh one each scan, so it is never equal.
     *     Until the next measure each of those widgets occupies a DEFAULT LINE HEIGHT rather
     *     than the zero (attached) or reserved (standalone) height it is about to have.
     *   - `flushNow` clears the op log — a signal this component's paint effect reads — BEFORE it
     *     dispatches that change, so the overlay's frame callback was registered ahead of
     *     CodeMirror's, and ran ahead of it too.
     *
     *  Measured in the running app: four annotations, sampled every animation frame across each
     *  commit, sat at 135/216/270/383 and on three single frames read 135/243/324/464 — every
     *  drawing below a fence one 27px line lower per fence above it, for exactly one frame.
     *
     *  `requestMeasure`'s `read` runs inside `EditorView.measure()` AFTER `viewState.measure()`
     *  has re-measured the DOM and settled the height map, and before the browser paints — so the
     *  geometry read and the pixels written describe the same layout. The canvas work happens in
     *  `read` rather than `write` on purpose: it is neither a DOM read nor a DOM write, so it
     *  cannot dirty layout and start a measure loop, and keeping it in `read` means no other
     *  extension's write phase can move the editor between the measurement and the paint.
     *
     *  THIS COVERS SCROLL TOO, deliberately. A scroll repaint had the same hazard for the same
     *  reason (scrolling renders lines whose heights were estimates), and one scheduler that is
     *  right for both beats two that can disagree. It costs nothing: `requestMeasure` rides the
     *  animation frame CodeMirror was already going to schedule.
     *
     *  The bare frame stays as a FALLBACK, never as the primary. A view destroyed between here
     *  and the frame would never run its measure requests, and `paintPending` would latch on
     *  forever — the same permanent-stall shape the stories' header describes for a hidden tab.
     *  It cannot double-paint: `paintNow` consumes the flag. And it cannot beat the measure phase
     *  to it, because `requestMeasure` either finds CodeMirror's frame callback already
     *  registered or registers it one line before this one. */
    const repaint = () => {
        if (paintPending || !base) return
        paintPending = true
        const v = props.view()
        if (v && v.dom.isConnected) {
            v.requestMeasure({ key: paintKey, read: paintNow })
        }
        requestAnimationFrame(paintNow)
    }
    const paintLive = () => {
        if (!live) return
        const lx = ctxOf(live)
        lx.setTransform(1, 0, 0, 1, 0, 0)
        lx.clearRect(0, 0, live.width, live.height)
        const g = geom()
        if (!g) return
        lx.setTransform(DPR * g.s, 0, 0, DPR * g.s, DPR * g.offX, DPR * g.offY)
        if (current) drawStroke(lx, current, theme())
        paintSelection(lx, g.s)
    }

    const paintSelection = (
        lx: Ctx2D & CanvasRenderingContext2D,
        s: number,
    ) => {
        paintSelectionChrome(
            lx,
            s,
            theme(),
            lassoPath,
            selectionBox(),
            dashPhase(),
        )
    }


    const resize = () => {
        const el = host()
        if (!base || !el) return
        const w = el.clientWidth,
            h = el.clientHeight
        for (const c of [base, live]) {
            if (c.width !== w * DPR || c.height !== h * DPR) {
                c.width = w * DPR
                c.height = h * DPR
            }
        }
        repaint()
    }

    // Once the host exists: observe it + the editor scroller so scroll/resize/reflow repaint.
    createEffect(() => {
        const el = host()
        if (!el) return
        const v = props.view()
        queueMicrotask(resize)
        const ro = new ResizeObserver(resize)
        ro.observe(el)
        const scroller = v?.scrollDOM
        const onScroll = () => repaint()
        scroller?.addEventListener('scroll', onScroll, { passive: true })
        onCleanup(() => {
            ro.disconnect()
            scroller?.removeEventListener('scroll', onScroll)
        })
    })
    // Repaint when the ink, its geometry, the uncommitted session, or an in-flight lasso drag
    // changes. `preview()` is in here rather than only on the live canvas because a lasso move
    // shifts COMMITTED ink, which lives on the base canvas.
    createEffect(() => {
        blocks()
        geomTick()
        ops()
        preview()
        selection()
        repaint()
    })

    // The ants crawl only while there is a box to crawl around.
    createEffect(() => {
        if (!selection()) return
        const id = setInterval(() => {
            setDashPhase(p => (p + 2) % 18)
            paintLive()
        }, 90)
        onCleanup(() => clearInterval(id))
    })

    // Switching away from the lasso drops the selection: the box would otherwise sit there
    // catching pointer events that the pen tool is meant to receive.
    createEffect(() => {
        if (tools().tool === 'lasso') return
        setSelection(null)
        setPreview(null)
    })

    // ── Committing ──────────────────────────────────────────────────────────────────────────
    const applyText = (v: EditorView, next: string): void => {
        const cur = v.state.doc.toString()
        if (cur === next) return
        v.dispatch({
            // A minimal patch rather than a whole-document replace: still ONE transaction, but
            // it keeps the selection and does not remount every block widget in the note.
            changes: minimalChange(cur, next),
            annotations: [InkEdit.of(true), Transaction.addToHistory.of(false)],
        })
    }

    /** Turn the session's op log into one document edit (see inkSession.ts's planSessionText).
     *
     *  **Nothing is discarded until the plan is known.** An erase that cannot apply is reported
     *  and dropped only after the document has been consulted, never silently. */
    const flushNow = (): void => underPen(commitOps)
    const commitOps = (): void => {
        clearTimeout(commitTimer)
        const pending = untrack(ops)
        if (!pending.length) return
        // `sessionView` is the fallback, and it is the whole answer to a class of silent data
        // loss. On a NOTE SWITCH Solid runs the parent's cleanup first: Editor.tsx destroys the
        // view and nulls the signal BEFORE this component's own cleanup runs, so `props.view()`
        // is already undefined by the time a path-change flush is attempted, and everything drawn
        // in the last COMMIT_DELAY milliseconds went in the bin. Holding the view we drew ON lets
        // that flush still land whenever the view is merely un-referenced rather than destroyed.
        // The real defence is flushing EARLIER — see the focusout handler, which fires on the
        // very click that goes on to change the note, while everything is still alive.
        const v = untrack(props.view) ?? sessionView
        if (!v || !v.dom.isConnected) return

        const before = v.state.doc.toString()
        const text = planSessionText(
            before,
            pending,
            sessionSeams,
            STANDALONE_PAD,
        )


        // Only now — the ops have been spent against a real document, and whatever could not be
        // spent has been reported. Clearing them earlier is what made the failure silent.
        setOps([])
        redoLog = []
        if (text === before) return
        textUndo.push(before)
        applyText(v, text)
    }
    /** Run `change`, which writes the note or follows a write to it, under a stroke that may still
     *  be on its way. The stroke stays where it is on the screen and is committed against the words
     *  that are there now: the points it has move with the scroll that kept the view still, and the
     *  seam table is read again. */
    function underPen(change: () => void): void {
        const v = untrack(props.view)
        if (!current || !v?.dom.isConnected) return change()
        const was = v.contentDOM.getBoundingClientRect().top
        change()
        sessionSeams = buildSeams()
        const cr = v.contentDOM.getBoundingClientRect()
        const dy = cr.width > 0 ? ((was - cr.top) * INK_LOGICAL_W) / cr.width : 0
        current.pts = current.pts.map((n, i) => (i % 3 === 1 ? n + dy : n))
        lastRaw.y += dy
    }
    const scheduleCommit = () => {
        clearTimeout(commitTimer)
        commitTimer = setTimeout(flushNow, COMMIT_DELAY)
    }
    const pushOp = (op: InkOp) => {
        redoLog = []
        setOps(o => [...o, op])
        scheduleCommit()
    }

    /** Carry the whole pending session across a document change this overlay did not make.
     *
     *  Called from the update listener and nowhere else, because `changes` is the only thing
     *  that knows where a line went and it exists only there. It runs BEFORE the deferred flush,
     *  so by the time a plan is made every reference in the log describes the document the plan
     *  will be made against.
     *
     *  The rules — which reference is dropped and which is merely moved, and why `origin` is
     *  deliberately left alone — are in inkRemap.ts. This function is the wiring.
     *
     *  A note switch is NOT one of these: it does not change the document, it replaces it, and
     *  `props.path()`'s cleanup flushes against the old buffer instead. */
    const remapSession = (
        changes: ChangeDesc,
        beforeDoc: Text,
        afterDoc: Text,
    ): void => {
        // For the strokes already logged. One still under the pen gets a table of its own once
        // they are committed (`underPen`).
        sessionSeams = remapSeams(changes, beforeDoc, afterDoc, sessionSeams)
        setOps(prev => remapOps(prev, changes, beforeDoc, afterDoc))
    }

    /** End the drawing session: drop everything the drawing tool could still undo, and anything
     *  it never managed to commit. Called on draw-mode exit, on a note switch, and on any
     *  document change this overlay did not make. Two guarantees come from it — a drawing undo
     *  can never restore a text snapshot taken before the user typed, and an uncommittable
     *  stroke can never follow the user into a different note. */
    const resetSession = () => {
        setOps([])
        redoLog = []
        textUndo = []
        // A selection names stroke INDICES inside a fence, so it means nothing once the document
        // has moved under it — and a stale box would move the wrong ink on the next drag.
        setSelection(null)
        setPreview(null)
        lassoPath = null
        lassoGesture = null
    }

    const undo = () => {
        const cur = untrack(ops)
        if (cur.length) {
            redoLog.push({ kind: 'op', op: cur[cur.length - 1] })
            setOps(cur.slice(0, -1))
            return
        }
        const v = untrack(props.view)
        const prev = textUndo.pop()
        if (!v || prev === undefined) return
        redoLog.push({ kind: 'text', text: v.state.doc.toString() })
        applyText(v, prev)
    }
    const redo = () => {
        const entry = redoLog.pop()
        if (!entry) return
        if (entry.kind === 'op') {
            setOps(o => [...o, entry.op])
            scheduleCommit()
            return
        }
        const v = untrack(props.view)
        if (!v) return
        textUndo.push(v.state.doc.toString())
        applyText(v, entry.text)
    }

    // ── CodeMirror wiring ───────────────────────────────────────────────────────────────────
    // CodeMirror has no subscribe-to-updates API outside its extension system, and this component
    // is HANDED a view it does not own (Editor.tsx builds it, and rebuilds it whenever an editor
    // setting changes). So the listener goes into the live config through a COMPARTMENT:
    // appendConfig on its own can never be taken back, and an overlay that outlived its listener
    // would leave a dead closure driving a view it no longer owns.
    const listenerSlot = new Compartment()
    createEffect(() => {
        const v = props.view()
        if (!v) return
        v.dispatch({
            effects: StateEffect.appendConfig.of(
                listenerSlot.of(
                    EditorView.updateListener.of(u => {
                        if (u.docChanged) {
                            setDocTick(n => n + 1)
                            if (
                                !u.transactions.some(tr =>
                                    tr.annotation(InkEdit),
                                )
                            ) {
                                // Somebody else moved the text under us. THE MAPPING IS ONLY
                                // KNOWABLE HERE — `u.changes` exists nowhere else — so the
                                // pending references are rewritten synchronously, before
                                // anything else gets a chance to run.
                                remapSession(
                                    u.changes,
                                    u.startState.doc,
                                    u.state.doc,
                                )
                                // Then commit what the user has drawn (deferred: dispatching
                                // from inside an update is forbidden) and drop the snapshots,
                                // which no longer describe this document.
                                queueMicrotask(() => {
                                    underPen(() => {
                                        commitOps()
                                        resetSession()
                                    })
                                })
                            }
                        }
                        if (u.geometryChanged || u.viewportChanged) {
                            setGeomTick(n => n + 1)
                        }
                    }),
                ),
            ),
        })
        // A side by side column measures itself, and can move its ink with no change to the note's
        // own height: a fold, a picture, a line in the shorter column.
        const unwatch = watchColumns(v, () => setGeomTick(n => n + 1))
        onCleanup(() => {
            unwatch()
            // The view may already be gone (Editor destroys it on a buffer/settings switch);
            // dispatching into a detached view throws, and there is nothing left to clean up.
            if (v.dom.isConnected) {
                flushNow()
                v.dispatch({ effects: listenerSlot.reconfigure([]) })
            }
        })
    })

    // A note switch rebinds everything: land whatever is pending against the buffer it was drawn
    // on, then start a fresh drawing-undo session.
    createEffect(() => {
        props.path()
        onCleanup(() => {
            flushNow()
            resetSession()
        })
    })

    // Leaving draw mode ends the drawing session: commit, then forget — the drawing tool's undo
    // is deliberately not reachable across a trip through the text editor.
    createEffect(() => {
        if (props.active()) {
            queueMicrotask(() => host()?.focus())
            return
        }
        // A stroke still under the pen is abandoned, not committed: leaving draw mode is a
        // cancel for the gesture in flight. Done before the flush so it never reaches the doc.
        cancelGesture()
        flushNow()
        resetSession()
    })

    // Every other way a debounce window can end badly.
    //
    // `focusout` is the important one. While drawing, the host holds focus, so ANY navigation —
    // clicking the file tree, a tab, a wikilink, opening the palette — takes focus away from it
    // first, synchronously, on the very event that will go on to switch the note. Flushing there
    // means the commit lands while the view is unquestionably alive, which is what makes the
    // note-switch case safe rather than merely less likely.
    //
    // `beforeunload` + `pagehide` cover quitting or reloading, where no Solid cleanup runs at
    // all. HONEST LIMIT: Editor.tsx registers its OWN `beforeunload` disk flush when it mounts,
    // which is strictly before this effect can run, and same-target listeners fire in
    // registration order — so on a reload the note is written out before this commit lands and
    // the last debounce window is still lost. These two listeners buy the cases where the page
    // is hidden without Editor tearing down; they do not make a reload safe, and saying they did
    // would be worse than the gap.
    createEffect(() => {
        if (!props.active()) return
        const el = host()
        const onBlur = () => flushNow()
        const onFocusOut = (e: FocusEvent) => {
            // Moving between the overlay's own controls (the drawing toolbar lives inside the
            // host) is not leaving.
            const to = e.relatedTarget
            if (el && to instanceof Node && el.contains(to)) return
            flushNow()
        }
        window.addEventListener('blur', onBlur)
        window.addEventListener('beforeunload', onBlur)
        window.addEventListener('pagehide', onBlur)
        el?.addEventListener('focusout', onFocusOut)
        onCleanup(() => {
            window.removeEventListener('blur', onBlur)
            window.removeEventListener('beforeunload', onBlur)
            window.removeEventListener('pagehide', onBlur)
            el?.removeEventListener('focusout', onFocusOut)
        })
    })

    // ── Stroke capture (mirrors DrawingCanvas's proven state machine, in logical coords) ────
    let drawing = false,
        hasReal = false,
        holdTimer: ReturnType<typeof setTimeout> | undefined
    let lastRaw = { x: 0, y: 0, t: 0 }
    let current: Stroke | null = null
    const contact = createContactGate()

    /** Drop the gesture in flight — a half-drawn stroke, a lasso, a move or scale preview —
     *  without committing any of it. The pointerup that eventually arrives finds `drawing`
     *  false and does nothing. Eraser hits already landed stay (each is its own op). */
    function cancelGesture() {
        clearTimeout(holdTimer)
        if (!drawing) return
        drawing = false
        current = null
        lassoGesture = null
        lassoPath = null
        setPreview(null)
        const held = contact.current()
        if (held !== null) {
            try {
                live.releasePointerCapture(held)
            } catch {
                /* already released */
            }
            contact.release()
        }
        paintLive()
    }

    const toLogical = (e: PointerEvent) => {
        const v = props.view()!
        const cr = v.contentDOM.getBoundingClientRect()
        const s = cr.width > 0 ? cr.width / INK_LOGICAL_W : 1
        return { x: (e.clientX - cr.left) / s, y: (e.clientY - cr.top) / s }
    }

    const pressureByte = (pressure: number, speed: number): number => {
        const b = tools().size
        const w = widthFor({
            base: b,
            pressure,
            speed,
            hasRealPressure: hasReal,
        })
        return Math.round(clamp01(w / (b * 1.75)) * 255)
    }
    const armHold = () => {
        clearTimeout(holdTimer)
        const ts = tools()
        if (!ts.holdToStraighten || ts.tool !== 'pen') return
        holdTimer = setTimeout(() => {
            if (current && current.pts.length > 9) {
                current.straight = true
                const x0 = current.pts[0],
                    y0 = current.pts[1]
                current.pts = [x0, y0, 255, lastRaw.x, lastRaw.y, 255]
                paintLive()
            }
        }, ts.holdDelayMs)
    }

    const eraseAt = (p: { x: number; y: number }) => {
        const tol = tools().size + 8
        const gone = erased()
        const painted = paintedBlocks()
        for (let bi = painted.length - 1; bi >= 0; bi--) {
            const pb = painted[bi]
            // The SAME geometry the paint used, or the eraser misses exactly the ink the user
            // is pointing at on any attached fence.
            const shown = shownStrokes(pb)
            for (let i = shown.length - 1; i >= 0; i--) {
                if (gone.has(erasedKey(pb.fromLine, i))) continue
                if (strokeHits(shown[i], pb.dy, p, tol)) {
                    // `shown` is the PAINTED geometry (y-scaled, lasso preview folded in) and
                    // exists only to hit-test; the reference has to carry the STORED stroke,
                    // which is what a fence's payload will decode back to when the flush looks
                    // for it. Same index, same order — `shownStrokes` maps `pb.strokes` 1:1.
                    pushOp({
                        kind: 'erase',
                        ref: {
                            fromLine: pb.fromLine,
                            index: i,
                            stroke: pb.strokes[i],
                        },
                    })
                    return
                }
            }
        }
    }

    const onDown = (e: PointerEvent) => {
        const v = props.view()
        if (!v || !contact.claim(e.pointerId, live)) return
        const ts = tools()
        drawing = true
        sessionView = v
        // A synthetic PointerEvent (a story, a test harness) carries no live pointer, so the
        // capture throws NotFoundError. Losing capture only costs tracking outside the canvas.
        try {
            live.setPointerCapture(e.pointerId)
        } catch {
            /* no live pointer to capture */
        }
        hasReal = isRealPressure(e.pressure)
        const p = toLogical(e)
        lastRaw = { x: p.x, y: p.y, t: e.timeStamp }
        if (ts.tool === 'eraser') {
            // The eraser addresses committed strokes BY INDEX inside their fence, so it works
            // against the document as it is now — flush first and the indices are real.
            flushNow()
            eraseAt(p)
            current = null
            return
        }
        if (ts.tool === 'lasso') {
            beginLasso(p)
            current = null
            return
        }
        // The document is non-editable in draw mode, so the seam table cannot move mid-gesture,
        // and nothing is dispatched between the strokes of one session either — so one table
        // serves the whole flush. The strokes before this one wait for it: their fences would add
        // lines under a table already read, and this stroke would land on the wrong words.
        clearTimeout(commitTimer)
        sessionSeams = buildSeams()
        current = {
            t: ts.tool,
            c: ts.color,
            w: ts.size,
            pts: [p.x, p.y, pressureByte(e.pressure, 0)],
        }
        armHold()
    }
    const onMove = (e: PointerEvent) => {
        if (!drawing || !contact.owns(e.pointerId)) return
        const ts = tools()
        if (ts.tool === 'eraser') {
            eraseAt(toLogical(e))
            return
        }
        if (ts.tool === 'lasso') {
            moveLasso(toLogical(e))
            return
        }
        // A synthetic PointerEvent returns an EMPTY coalesced list rather than omitting the
        // method, so `?? [e]` alone would silently drop every move point.
        const coalesced = e.getCoalescedEvents?.()
        for (const ev of coalesced && coalesced.length ? coalesced : [e]) {
            const raw = toLogical(ev)
            const dt = Math.max(ev.timeStamp - lastRaw.t, 1)
            const dist = Math.hypot(raw.x - lastRaw.x, raw.y - lastRaw.y)
            const speed = (dist / dt) * 16
            if (isRealPressure(ev.pressure)) hasReal = true
            if (current && !current.straight) {
                current.pts.push(raw.x, raw.y, pressureByte(ev.pressure, speed))
                if (dist > 3) armHold()
            }
            lastRaw = { x: raw.x, y: raw.y, t: ev.timeStamp }
        }
        if (current?.straight) {
            const raw = toLogical(e)
            current.pts[3] = raw.x
            current.pts[4] = raw.y
        }
        paintLive()
    }
    const onUp = (e: PointerEvent) => {
        if (!drawing || !contact.owns(e.pointerId)) return
        drawing = false
        contact.release()
        clearTimeout(holdTimer)
        if (lassoGesture) {
            endLasso()
            return
        }
        if (current && current.pts.length >= 6) {
            if (!current.straight && tools().smoothMode === 'smooth') {
                current.pts = smoothStrokePoints(current.pts)
            }
            pushOp({ kind: 'add', stroke: current })
        } else if (current && untrack(ops).length) scheduleCommit()
        current = null
        paintLive()
    }
    // The canvas sits over the scroller, so wheel events would otherwise dead-end in draw mode —
    // forward them so the note still scrolls under the pen. A mouse-wheel notch glides, as it
    // does everywhere else (smoothScroll.ts).
    const onWheel = (e: WheelEvent) => {
        const scroller = props.view()?.scrollDOM
        if (!scroller) return
        if (handleWheelFor(scroller, e)) return
        scroller.scrollTop += e.deltaY
        scroller.scrollLeft += e.deltaX
        e.preventDefault()
    }

    // Draw-mode key handling: while active, the HOST (tabindex=-1) takes focus, so exit-draw-mode
    // and ink-undo / ink-redo are handled right here — scoped to this pane by focus itself, never
    // a window-level capture that could hijack a sibling pane's keys. This is the DRAWING undo;
    // the editor's own history never sees an ink transaction (see InkEdit above).
    const onHostKey = (e: KeyboardEvent) => {
        if (!props.active()) return
        if (matchesKeybinding(e, settings.keybindings['exit-draw-mode'])) {
            e.preventDefault()
            e.stopPropagation()
            props.onExit()
            return
        }
        if (matchesKeybinding(e, settings.keybindings['ink-undo'])) {
            e.preventDefault()
            e.stopPropagation()
            undo()
            return
        }
        if (matchesKeybinding(e, settings.keybindings['ink-redo'])) {
            e.preventDefault()
            e.stopPropagation()
            redo()
            return
        }
    }

    onCleanup(() => {
        clearTimeout(holdTimer)
        flushNow()
    })

    return (
        <Show when={mounted()}>
            <div
                ref={setHost}
                class={styles['ink-host']}
                classList={{ [styles.active]: props.active() }}
                tabindex={-1}
                onKeyDown={onHostKey}
                onPointerDown={() => {
                    if (props.active()) host()?.focus()
                }}
            >
                <canvas ref={base} class={styles['ink-canvas']} />
                <canvas
                    ref={live}
                    class={`${styles['ink-canvas']} ${styles['ink-live']}`}
                    onPointerDown={onDown}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                    onLostPointerCapture={onUp}
                    onWheel={onWheel}
                />
                <Show when={props.active()}>
                    <Toolbar
                        tools={tools}
                        setTools={setTools}
                        lasso
                        inkKeys
                        onUndo={undo}
                        onRedo={redo}
                    />
                </Show>
            </div>
        </Show>
    )
}