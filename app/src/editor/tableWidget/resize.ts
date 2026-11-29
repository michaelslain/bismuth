// app/src/editor/tableWidget/resize.ts
//
// Column resize for one table widget: the handles on each column's right border, their layout (and
// the layout of the reorder grips that share the overlay), and the drag controller. Row height is
// not resizable (#52): a row's height is always automatic from its content.
import { clamp } from '../../math'
import {
    createResizeDrag,
    autoScrollDelta,
    type ResizeDrag,
} from '../tableResizeDrag'
import type { TableBoundaries } from './geometry'

const MIN_COL = 40

export type ColumnResizeContext = TableBoundaries & {
    root: HTMLElement
    table: HTMLElement
    scroll: HTMLElement
    overlay: HTMLElement
    rowEls: HTMLElement[]
    colEls: HTMLTableColElement[]
    colHandles: HTMLElement[]
    colGrips: HTMLElement[]
    rowGrips: HTMLElement[]
    /** Whether ∞ mode (horizontal scroll) is on, read live. */
    isInfinity: () => boolean
    syncInfinityTableWidth: () => void
    /** Persist the column widths (called when a drag ends). */
    persist: () => void
}

export type ColumnResize = {
    /** Re-place every column resize handle and drag grip. */
    layout: () => void
    /** Create one resize handle per column into the overlay. */
    buildHandles: () => void
}

export function createColumnResize(ctx: ColumnResizeContext): ColumnResize {
    const {
        root,
        table,
        scroll,
        overlay,
        rowEls,
        colEls,
        colHandles,
        colGrips,
        rowGrips,
        colBoundaries,
        rowBoundaries,
        syncInfinityTableWidth,
    } = ctx

    // The handle whose column-resize drag is LIVE right now (null when idle). layout() must never
    // hide or un-clamp THIS handle mid-drag (#92): in ∞ mode an auto-scrolling drag can widen the
    // column past the whole viewport (its left border scrolls off-screen), which used to fail the
    // straddle test and `display:none` the very handle being dragged — losing the visual affordance
    // AND (WebKit) risking an implicit pointer-capture cancel on the hidden element, which ended
    // the drag while the button was still held.
    let activeResizeHandle: HTMLElement | null = null

    // Re-place every COLUMN resize handle on its border + the drag grips. Called after attach, on
    // table resize, on horizontal SCROLL (∞ mode), and live mid-drag. Handles/grips whose border
    // has scrolled OUT of the visible scroller are hidden so a scrolled ∞ table never leaves a
    // resize strip floating over the wrong column (#70a).
    const layout = (): void => {
        const wrapRect = root.getBoundingClientRect()
        const tableRect = table.getBoundingClientRect()
        const scrollRect = scroll.getBoundingClientRect()
        const th = tableRect.height
        const oy = tableRect.top - wrapRect.top
        const xs = colBoundaries()
        const ys = rowBoundaries()
        // Visible x-window of the scroller (wrap-relative VISUAL coords); a column border scrolled
        // past either edge in ∞ mode is hidden so a resize strip never floats over the wrong column.
        const viewL = scrollRect.left - wrapRect.left
        const viewR = viewL + scroll.clientWidth
        const inView = (px: number): boolean =>
            px >= viewL - 0.5 && px <= viewR + 0.5
        const base = xs[0] ?? 0
        // Resize handles sit on the RIGHT border of each column. In ∞ mode the table can be wider than
        // the scroller, so a column that STRADDLES the right edge (its left border is left of the
        // visible right edge but its right border scrolled past) would have its handle hidden — you
        // couldn't resize the widest / last visible column without first scrolling (#92). Keep such a
        // handle GRABBABLE by clamping it just inside the visible right edge; dragging it auto-scrolls
        // the table to follow (startColDrag). The straddle deliberately does NOT require the column's
        // left border to be in view: a column wider than the whole viewport (easy to create while
        // auto-scroll-widening) must keep its handle reachable too. Handles for fully off-screen
        // columns stay hidden — except the one being DRAGGED, which is always kept visible and clamped
        // into the viewport (see activeResizeHandle above).
        for (let c = 0; c < colHandles.length; c++) {
            const h = colHandles[c]
            if (!h) continue
            const edge = xs[c + 1] ?? base
            const leftEdge = xs[c] ?? base
            const straddlesRight = edge > viewR && leftEdge < viewR
            const dragged = h === activeResizeHandle
            const left = straddlesRight ? viewR - 1 : edge
            // Not `clamp`: a zero-width scroller (headless geometry) has viewR - 1 < viewL, and the
            // hand-written order then yields viewR - 1 where clamp would yield viewL.
            h.style.left = `${dragged ? Math.min(Math.max(left, viewL), viewR - 1) : left}px`
            h.style.top = `${oy}px`
            h.style.height = `${th}px`
            h.style.display =
                inView(edge) || straddlesRight || dragged ? '' : 'none'
        }
        // Column drag grips: a tab centered over each column's header, just above the table.
        for (let c = 0; c < colGrips.length; c++) {
            const g = colGrips[c]
            if (!g || xs[c + 1] == null) continue
            const mid = (xs[c] + xs[c + 1]) / 2
            g.style.left = `${mid}px`
            g.style.top = `${oy}px`
            g.style.display = inView(mid) ? '' : 'none'
        }
        // Row drag grips: a tab at each BODY row's left edge, pinned to the visible left so a scrolled
        // ∞ table keeps its row grips reachable instead of scrolling them off-screen.
        for (let r = 1; r < rowEls.length; r++) {
            const g = rowGrips[r]
            if (!g || ys[r + 1] == null) continue
            g.style.left = `${Math.max(base, viewL)}px`
            g.style.top = `${(ys[r] + ys[r + 1]) / 2}px`
        }
    }

    // Column-drag plumbing: freeze the start width, follow the pointer along X, then persist +
    // restore the cursor on release. Row-height drag was removed for #52 (height is auto).
    //
    // "Resize always releases" (the stuck-cursor fix): the drag is ended by a pure, IDEMPOTENT
    // controller (tableResizeDrag.ts) wired to EVERY plausible end — pointerup / pointercancel /
    // mouseup / window blur — plus POINTER CAPTURE on the handle, so a button released OUTSIDE the
    // window (WebKit drops that window `mouseup`), an alt-tab / OS focus-steal, or a cancelled
    // pointer still runs the one cleanup that resets `document.body.style.cursor`, drops the
    // `cm-col-resize--dragging` class, removes the listeners, and persists. `resizeActive` blocks a
    // re-entrant start: one physical grab fires BOTH pointerdown and its compat mousedown, and we
    // must not begin two drags for it.
    let resizeActive = false
    const startColDrag = (
        getStart: () => number,
        applyWidth: (width: number) => void,
        e: PointerEvent | MouseEvent,
    ): void => {
        e.preventDefault()
        e.stopPropagation()
        if (resizeActive) return // ignore the trailing compat event (pointerdown → mousedown, or vice-versa)
        resizeActive = true
        const start = getStart()
        // Freezing may have just switched the table to fixed layout — give an ∞ table its definite
        // inline width immediately so the very first move already lays out unambiguously (#92).
        syncInfinityTableWidth()
        const origin = e.clientX
        const handle = e.currentTarget as HTMLElement | null
        activeResizeHandle = handle
        handle?.classList.add('cm-col-resize--dragging')
        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none'
        // Capture the pointer so a release ANYWHERE (even outside the window) still delivers
        // pointerup/pointercancel to the handle — the primary guarantee the drag ends. Guarded: a
        // compat MouseEvent has no pointerId, and setPointerCapture may be unavailable (headless).
        const pointerId =
            typeof (e as Partial<PointerEvent>).pointerId === 'number'
                ? (e as PointerEvent).pointerId
                : null
        if (
            handle &&
            pointerId != null &&
            typeof handle.setPointerCapture === 'function'
        ) {
            try {
                handle.setPointerCapture(pointerId)
            } catch {
                /* not capturable — window listeners cover it */
            }
        }
        let drag: ResizeDrag
        // Follow-scroll an ∞ table while resizing so the dragged border never sails off-screen and the
        // handle stays under the cursor (#92). When the cursor nears a scroller edge, nudge scrollLeft;
        // each nudge that ACTUALLY scrolled is accumulated into `scrollAdj`, and the width tracks
        // screen x + scrollAdj — so the column keeps growing while the pointer sits pinned at the
        // edge. Deliberately NOT raw `clientX + scroll.scrollLeft`: while SHRINKING, the narrowing
        // table lowers the max scroll and the browser clamps scrollLeft on its own — feeding that
        // clamped value back into the width math shrank the column by the clamp on every move, a
        // runaway feedback loop that collapsed the column to MIN long before the pointer got there.
        // Only OUR realized auto-scroll enters the math, so browser-imposed clamps are inert.
        // No-op in normal mode (autoScrollDelta is only consulted when ∞ is on).
        const EDGE = 28
        let scrollAdj = 0
        const autoScroll = (clientX: number): void => {
            if (!ctx.isInfinity()) return
            // Nothing to scroll (table fits the scroller; zero-size headless geometry) → no nudge.
            const maxScroll = scroll.scrollWidth - scroll.clientWidth
            if (maxScroll <= 0) return
            const s = scroll.getBoundingClientRect()
            // A scroller narrower than its two edge zones has no stable interior — EVERY pointer x
            // would trigger a scroll (degenerate tiny pane). Skip.
            if (s.right - s.left <= EDGE * 2) return
            const d = autoScrollDelta(clientX, s.left, s.right, EDGE)
            if (d === 0) return
            const before = scroll.scrollLeft
            // Clamp the target OURSELVES rather than trusting the element to (headless DOMs store
            // scrollLeft unclamped) — the realized-delta measurement below must never bank a phantom
            // scroll that didn't visually happen.
            scroll.scrollLeft = clamp(before + d, 0, maxScroll)
            scrollAdj += scroll.scrollLeft - before // realized part only
        }
        // One handler for BOTH the mouse and pointer streams (PointerEvent extends MouseEvent) so the
        // drag tracks regardless of which the engine delivers; real engines cancel the compat mouse
        // stream when pointerdown is preventDefault'ed, so this never double-applies.
        const onDragMove = (me: MouseEvent): void => {
            autoScroll(me.clientX)
            drag.move(me.clientX + scrollAdj)
        }
        const onEnd = (): void => drag.end()
        drag = createResizeDrag({
            originX: origin,
            startWidth: start,
            min: MIN_COL,
            onWidth: w => {
                applyWidth(w)
                syncInfinityTableWidth()
                layout()
            },
            onEnd: () => {
                window.removeEventListener('mousemove', onDragMove)
                window.removeEventListener('mouseup', onEnd)
                window.removeEventListener('pointermove', onDragMove)
                window.removeEventListener('pointerup', onEnd)
                window.removeEventListener('pointercancel', onEnd)
                window.removeEventListener('blur', onEnd)
                if (
                    handle &&
                    pointerId != null &&
                    typeof handle.releasePointerCapture === 'function'
                ) {
                    try {
                        handle.releasePointerCapture(pointerId)
                    } catch {
                        /* already released */
                    }
                }
                document.body.style.cursor = ''
                document.body.style.userSelect = ''
                handle?.classList.remove('cm-col-resize--dragging')
                activeResizeHandle = null
                resizeActive = false
                ctx.persist()
                layout()
            },
        })
        // Listen on BOTH the mouse and pointer streams so the drag tracks + releases regardless of
        // which the engine delivers; `blur` releases if the pointer comes up while the window is
        // inactive (alt-tab / OS focus steal), where no up event arrives at all. `end()` is
        // idempotent, so whichever fires first wins and the rest no-op.
        window.addEventListener('mousemove', onDragMove)
        window.addEventListener('mouseup', onEnd)
        window.addEventListener('pointermove', onDragMove)
        window.addEventListener('pointerup', onEnd)
        window.addEventListener('pointercancel', onEnd)
        window.addEventListener('blur', onEnd)
    }

    const buildHandles = (): void => {
        const cols = colEls.length
        for (let c = 0; c < cols; c++) {
            const handle = document.createElement('div')
            handle.className = 'cm-col-resize'
            handle.setAttribute('role', 'separator')
            handle.setAttribute('aria-label', 'Resize column')
            handle.setAttribute('aria-orientation', 'vertical')
            // Visible grip inside the wide hit strip — the strip itself is transparent, the grip is the
            // discoverable affordance. A separate child lets us widen the hit target without making the
            // visual line overly heavy, and it gives WebKit a concrete box to hit-test.
            const grip = document.createElement('div')
            grip.className = 'cm-col-resize-grip'
            handle.appendChild(grip)
            const startDrag = (e: PointerEvent | MouseEvent): void => {
                startColDrag(
                    () => {
                        // First drag freezes the content-derived widths and switches to fixed layout
                        // so every later drag stays stable.
                        const headerCells = rowEls[0]
                            ? (Array.from(rowEls[0].children) as HTMLElement[])
                            : []
                        if (table.style.tableLayout !== 'fixed') {
                            headerCells.forEach((cell, i) => {
                                if (colEls[i])
                                    colEls[i].style.width =
                                        `${cell.offsetWidth}px`
                            })
                            table.style.tableLayout = 'fixed'
                            table.dataset.fixedColumns = ''
                        }
                        return (
                            parseFloat(colEls[c].style.width) ||
                            headerCells[c]?.offsetWidth ||
                            MIN_COL
                        )
                    },
                    width => {
                        colEls[c].style.width = `${width}px`
                    },
                    e,
                )
            }
            handle.addEventListener('mousedown', startDrag)
            handle.addEventListener('pointerdown', startDrag)
            overlay.appendChild(handle)
            colHandles.push(handle)
        }
    }

    return { layout, buildHandles }
}
