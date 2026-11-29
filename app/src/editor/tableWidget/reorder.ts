// app/src/editor/tableWidget/reorder.ts
//
// Drag-to-reorder a column / row (#62) for one table widget: the grips, the drop line, the drag
// controller, and the hover/selection grip reveal (#69). The doc rewrite itself stays with the
// widget: `onMoved` is called once, after the drop line is hidden and the drag state restored.
import {
    reorderDropIndex,
    reorderFinalIndex,
    type MergeRegion,
} from '../tableModel'
import type { TableBoundaries } from './geometry'

// The standard 2×3-dot drag-grip glyph (Lucide `grip-horizontal` / `grip-vertical`), inlined as
// static SVG markup rather than imported from the icon registry (#69): the registry's icon element
// is a Solid `.tsx` module that bun's headless test transform can't compile, and this widget's own
// unit tests import this file directly — so an inline string keeps the module test-safe. `stroke:
// currentColor` lets the grip take its color from CSS. A COLUMN grip (a horizontal tab above the
// header) uses the horizontal glyph; a ROW grip (a vertical tab at the row's left) the vertical one.
const GRIP_SVG_ATTRS =
    'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
const GRIP_HORIZONTAL_SVG =
    `<svg ${GRIP_SVG_ATTRS}><circle cx="5" cy="9" r="1"/><circle cx="12" cy="9" r="1"/><circle cx="19" cy="9" r="1"/>` +
    `<circle cx="5" cy="15" r="1"/><circle cx="12" cy="15" r="1"/><circle cx="19" cy="15" r="1"/></svg>`
const GRIP_VERTICAL_SVG =
    `<svg ${GRIP_SVG_ATTRS}><circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/>` +
    `<circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/></svg>`

export type ReorderAxis = 'col' | 'row'

export type ReorderStart = (
    axis: ReorderAxis,
    from: number,
    e: PointerEvent | MouseEvent,
) => void

export type ReorderContext = TableBoundaries & {
    root: HTMLElement
    table: HTMLElement
    /** The single moving line that marks the insertion slot during a reorder drag. */
    dropLine: HTMLElement
    /** The widget's [r][c] cell grid, for the dragged-track tint. */
    cellEls: HTMLElement[][]
    /** The drop landed on a new slot: rewrite the markdown (`to !== from`). */
    onMoved: (axis: ReorderAxis, from: number, to: number) => void
}

/** The reorder drag controller. Each widget instance owns its own re-entrancy guard. */
export function createReorder(ctx: ReorderContext): ReorderStart {
    const { root, table, dropLine, cellEls, colBoundaries, rowBoundaries } = ctx
    // Grab a column grip (or body-row grip) and drop it into a new slot; the drop line tracks the
    // insertion point and the underlying markdown is rewritten via moveColumn / moveRow. Focus
    // follows the moved column/row so the reshape rebuild never leaves a big caret (see commit).
    // Add / remove the "this track is being dragged" tint on every cell of a column or body row, so
    // the drag reads as a real object picking up and moving into a slot (#69 smoothness) rather than
    // just a thin line appearing. Pure DOM class toggle, cheap.
    const markDragged = (axis: ReorderAxis, idx: number, on: boolean): void => {
        const cls = axis === 'col' ? 'cm-td-drag-col' : 'cm-td-drag-row'
        for (let r = 0; r < cellEls.length; r++) {
            for (let c = 0; c < (cellEls[r]?.length ?? 0); c++) {
                if ((axis === 'col' ? c : r) === idx)
                    cellEls[r]?.[c]?.classList.toggle(cls, on)
            }
        }
    }
    // Same re-entrancy guard as the resize drag's `resizeActive`: one physical grab can fire both
    // pointerdown and its compat mousedown — never start two reorder drags for it.
    let reorderActive = false
    return (axis, from, e) => {
        e.preventDefault()
        e.stopPropagation()
        if (reorderActive) return
        reorderActive = true
        root.classList.add('cm-table-reordering')
        document.body.style.cursor = 'grabbing'
        document.body.style.userSelect = 'none'
        markDragged(axis, from, true)
        // Capture the pointer on the grip so a release ANYWHERE (even outside the window — WKWebView
        // never delivers a window mouseup for that) still reaches onUp. Same guard rationale as the
        // column-resize drag (#92): a compat MouseEvent has no pointerId; capture may be unavailable.
        const grip = e.currentTarget as HTMLElement | null
        const pointerId =
            typeof (e as Partial<PointerEvent>).pointerId === 'number'
                ? (e as PointerEvent).pointerId
                : null
        if (
            grip &&
            pointerId != null &&
            typeof grip.setPointerCapture === 'function'
        ) {
            try {
                grip.setPointerCapture(pointerId)
            } catch {
                /* not capturable — window listeners cover it */
            }
        }
        let slot = from
        // Coalesce pointer moves into ONE per animation frame: the raw mousemove stream fires far
        // faster than the display refreshes, and each handler reads live layout (getBoundingClientRect)
        // + writes the drop-line style — doing that every event thrashed layout and made the drag feel
        // laggy/steppy. rAF-throttling gives one smooth reposition per painted frame (#69).
        let raf = 0
        let pending: MouseEvent | null = null
        const apply = (me: MouseEvent): void => {
            const wrapRect = root.getBoundingClientRect()
            if (axis === 'col') {
                const xs = colBoundaries()
                const pos = me.clientX - wrapRect.left // wrap-relative VISUAL x, same space as `xs`
                slot = reorderDropIndex(xs, pos)
                dropLine.style.display = 'block'
                dropLine.style.left = `${xs[slot] ?? xs[0] ?? 0}px`
                dropLine.style.top = `${rowBoundaries()[0] ?? 0}px`
                dropLine.style.width = '2px'
                dropLine.style.height = `${table.getBoundingClientRect().height}px`
            } else {
                const ys = rowBoundaries()
                const pos = me.clientY - wrapRect.top // wrap-relative VISUAL y
                slot = Math.max(reorderDropIndex(ys, pos), 1) // body rows only — never above the header
                const xs = colBoundaries()
                dropLine.style.display = 'block'
                dropLine.style.left = `${xs[0] ?? 0}px`
                dropLine.style.top = `${ys[slot] ?? ys[0] ?? 0}px`
                dropLine.style.height = '2px'
                dropLine.style.width = `${table.getBoundingClientRect().width}px`
            }
        }
        const onMove = (me: MouseEvent): void => {
            pending = me
            if (raf) return
            raf = requestAnimationFrame(() => {
                raf = 0
                if (pending) apply(pending)
            })
        }
        // IDEMPOTENT end, wired to EVERY plausible end event below (pointerup / pointercancel /
        // mouseup / window blur) — the same "always releases" hardening the column-resize drag got:
        // a button released outside the window, an alt-tab, or a cancelled pointer used to leave the
        // reorder stuck forever (grabbing cursor, dead text selection, leaked move listener).
        let ended = false
        const onUp = (): void => {
            if (ended) return
            ended = true
            reorderActive = false
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
            window.removeEventListener('blur', onUp)
            if (
                grip &&
                pointerId != null &&
                typeof grip.releasePointerCapture === 'function'
            ) {
                try {
                    grip.releasePointerCapture(pointerId)
                } catch {
                    /* already released */
                }
            }
            if (raf) {
                cancelAnimationFrame(raf)
                raf = 0
            }
            // Flush the final pointer position synchronously: a fast drag (or a background tab, where
            // rAF is throttled) can release the button before any throttled frame ran, which would leave
            // `slot` at its initial `from` and silently drop the reorder. Recompute from the last move.
            if (pending) apply(pending)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
            root.classList.remove('cm-table-reordering')
            markDragged(axis, from, false)
            dropLine.style.display = 'none'
            const to = reorderFinalIndex(from, slot)
            if (to !== from) ctx.onMoved(axis, from, to)
        }
        // Both streams + cancel + blur, mirroring the resize drag: whichever end event the engine
        // delivers first runs the one idempotent cleanup, the rest no-op (PointerEvent extends
        // MouseEvent, so onMove serves both move streams).
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
        window.addEventListener('blur', onUp)
    }
}

/** Build one grip per column and per BODY row into `overlay`, filling `colGrips` / `rowGrips`. */
export function buildReorderGrips(
    overlay: HTMLElement,
    cols: number,
    rowCount: number,
    startReorder: ReorderStart,
    colGrips: HTMLElement[],
    rowGrips: HTMLElement[],
): void {
    for (let c = 0; c < cols; c++) {
        const grip = document.createElement('div')
        grip.className = 'cm-col-drag'
        grip.title = 'Drag to reorder column'
        grip.innerHTML = GRIP_HORIZONTAL_SVG
        grip.addEventListener('mousedown', e =>
            startReorder('col', c, e as MouseEvent),
        )
        grip.addEventListener('pointerdown', e =>
            startReorder('col', c, e as PointerEvent),
        )
        overlay.appendChild(grip)
        colGrips.push(grip)
    }
    for (let r = 1; r < rowCount; r++) {
        const grip = document.createElement('div')
        grip.className = 'cm-row-drag'
        grip.title = 'Drag to reorder row'
        grip.innerHTML = GRIP_VERTICAL_SVG
        grip.addEventListener('mousedown', e =>
            startReorder('row', r, e as MouseEvent),
        )
        grip.addEventListener('pointerdown', e =>
            startReorder('row', r, e as PointerEvent),
        )
        overlay.appendChild(grip)
        rowGrips[r] = grip
    }
}

export type GripRevealContext = TableBoundaries & {
    root: HTMLElement
    colGrips: HTMLElement[]
    rowGrips: HTMLElement[]
    /** The current shift-selection rectangle, or null. */
    selectionRect: () => MergeRegion | null
}

/** ── Per-column / per-row grip reveal (#69) ──────────────────────────────────────────────────
 *  Grips are invisible by default and fade in ONLY for the column/row the pointer is over (or
 *  that a shift-selection covers), instead of every grip showing on any table hover. Returns
 *  `refreshGrips`, which recomputes which grips carry the `--show` class from the current hover +
 *  selection; a wrap-level pointermove tracks the hovered column/row from the same boundary
 *  geometry the handles use. */
export function installGripReveal(ctx: GripRevealContext): () => void {
    const { root, colGrips, rowGrips, colBoundaries, rowBoundaries } = ctx
    let hoverCol = -1
    let hoverRow = -1
    const refreshGrips = (): void => {
        const sel = ctx.selectionRect()
        for (let c = 0; c < colGrips.length; c++) {
            const selHit = !!sel && c >= sel.c && c < sel.c + sel.colSpan
            colGrips[c]?.classList.toggle(
                'cm-col-drag--show',
                c === hoverCol || selHit,
            )
        }
        for (let r = 1; r < rowGrips.length; r++) {
            const selHit = !!sel && r >= sel.r && r < sel.r + sel.rowSpan
            rowGrips[r]?.classList.toggle(
                'cm-row-drag--show',
                r === hoverRow || selHit,
            )
        }
    }
    root.addEventListener('pointermove', e => {
        const wr = root.getBoundingClientRect()
        const px = e.clientX - wr.left
        const py = e.clientY - wr.top
        const xs = colBoundaries()
        const ys = rowBoundaries()
        let hc = -1
        for (let c = 0; c < xs.length - 1; c++) {
            if (px >= xs[c] && px < xs[c + 1]) {
                hc = c
                break
            }
        }
        let hr = -1
        for (let r = 0; r < ys.length - 1; r++) {
            if (py >= ys[r] && py < ys[r + 1]) {
                hr = r
                break
            }
        }
        if (hr === 0) hr = -1 // the header row has no reorder grip
        if (hc !== hoverCol || hr !== hoverRow) {
            hoverCol = hc
            hoverRow = hr
            refreshGrips()
        }
    })
    root.addEventListener('pointerleave', () => {
        if (hoverCol !== -1 || hoverRow !== -1) {
            hoverCol = -1
            hoverRow = -1
            refreshGrips()
        }
    })
    return refreshGrips
}
