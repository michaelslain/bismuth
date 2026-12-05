// app/src/bases/pageWindow.ts
// Which part of a page picture is worth painting sharp. A page zoomed to 800% is thousands of px
// wide, but only the part inside its scroller is seen: that part (plus a margin, so a small scroll
// repaints nothing) is the WINDOW a page rasterises at full density. Plain TS: the DOM half is
// PageSharp's job.

export type Rect = { x: number; y: number; w: number; h: number }

/** Snap the window's edges outward to this grid, so a one-pixel scroll never asks for a new one. */
const GRID = 32
/** The least margin kept around what is seen. */
const MIN_PAD = 128

/** The part of `box` inside `clip` (both in one coordinate space), in `box`'s own coordinates;
 *  undefined when none of the page is in view. */
export function visibleOf(box: Rect, clip: Rect): Rect | undefined {
    const x0 = Math.max(box.x, clip.x)
    const y0 = Math.max(box.y, clip.y)
    const x1 = Math.min(box.x + box.w, clip.x + clip.w)
    const y1 = Math.min(box.y + box.h, clip.y + clip.h)
    if (x1 <= x0 || y1 <= y0) return undefined
    return { x: x0 - box.x, y: y0 - box.y, w: x1 - x0, h: y1 - y0 }
}

const contains = (outer: Rect, inner: Rect): boolean =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.w >= inner.x + inner.w &&
    outer.y + outer.h >= inner.y + inner.h

/** Trim one axis of a window [lo, hi) to `max` px around the seen span [vlo, vhi), keeping all of
 *  what is seen and as much margin on each side as fits; inside [0, limit]. */
function trimAxis(lo: number, hi: number, vlo: number, vhi: number, max: number, limit: number): [number, number] {
    if (hi - lo <= max) return [lo, hi]
    const span = Math.max(max, vhi - vlo)
    const a = Math.max(0, Math.min(vlo - (span - (vhi - vlo)) / 2, limit - span))
    return [a, Math.min(limit, a + span)]
}

/** The window to paint for what is `visible` of a page `box` (w x h): the one already painted
 *  while it still covers what is seen, else the seen part grown by a margin, snapped, and clamped
 *  to the page. With `maxSide` (CSS px; WINDOW_MAX_PX over the display density) the margin is
 *  trimmed first, so a window never paints below density just to hold its margin. */
export function windowFor(visible: Rect, box: { w: number; h: number }, current?: Rect, maxSide?: number): Rect {
    if (current && contains(current, visible)) return current
    const pad = Math.max(MIN_PAD, Math.min(visible.w, visible.h) * 0.1)
    let x0 = Math.max(0, Math.floor((visible.x - pad) / GRID) * GRID)
    let y0 = Math.max(0, Math.floor((visible.y - pad) / GRID) * GRID)
    let x1 = Math.min(box.w, Math.ceil((visible.x + visible.w + pad) / GRID) * GRID)
    let y1 = Math.min(box.h, Math.ceil((visible.y + visible.h + pad) / GRID) * GRID)
    if (maxSide !== undefined) {
        ;[x0, x1] = trimAxis(x0, x1, visible.x, visible.x + visible.w, maxSide, box.w)
        ;[y0, y1] = trimAxis(y0, y1, visible.y, visible.y + visible.h, maxSide, box.h)
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** The largest side a painted window may have in device px: past it the canvas keeps its CSS size
 *  and loses density (a window that large is a viewport bigger than the screens in use). */
export const WINDOW_MAX_PX = 4096

/** The device-pixel scale a window of `w` x `h` CSS px paints at: `dpr`, lowered so no side passes
 *  WINDOW_MAX_PX. */
export function windowScale(w: number, h: number, dpr: number): number {
    const longest = Math.max(w, h, 1)
    return Math.min(dpr, WINDOW_MAX_PX / longest)
}
