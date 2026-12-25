// app/src/editor/ink/inkGeometry.ts
// Pure geometry and state shapes for the note ink overlay: where a block's ink is painted, what
// a lasso preview does to it, hit tests and selection chrome positions. No framework imports, so
// every function here is unit-testable without a view.
import { INK_LOGICAL_W } from '../../../../core/src/drawing/model'
import type { Stroke } from '../../../../core/src/drawing/model'
import {
    scaleStrokes,
    selectionBounds,
    translateStrokes,
} from '../../drawing/lasso'
import { clamp } from '../../math'
import type { InkBounds } from '../drawBlockGeometry'
import type { StrokeRef } from '../inkCommit'

/** One drawing session's worth of uncommitted intent, in the order the user produced it. Undo
 *  pops the last entry; the log is turned into text once, at flush.
 *
 *  An erase carries a {@link StrokeRef} rather than a bare `(fromLine, index)` pair because the
 *  log outlives up to COMMIT_DELAY of other people's edits — see inkRemap.ts. `ref.fromLine` is
 *  rewritten in place by `remapSession` on every foreign change; `ref.stroke` never changes and
 *  is what resolves the index at flush. */
export type InkOp =
    | { kind: 'add'; stroke: Stroke }
    | { kind: 'erase'; ref: StrokeRef }

/** What `undo` pushed, so `redo` can put it back in the right order — an op-drop and a text
 *  restore interleave, so one LIFO stack is the only way to replay them faithfully. */
export type RedoEntry =
    | { kind: 'op'; op: InkOp }
    | { kind: 'text'; text: string }

/** A block's ink plus how to place it, as the affine map `paintedX = storedX * xScale + dx`,
 *  `paintedY = storedY * yScale + dy`, in the note's ink-logical units.
 *
 *  ATTACHED fences store their y in unscaled PIXELS against the TOP of the block they decorate,
 *  so `yScale` is `1 / contentScale` and `dy` is that block's top in logical units. STANDALONE
 *  fences are on the uniform logical scale against their own widget top, so `yScale` is 1. See
 *  inkCommit.ts's coordinate contract for why those two differ. x is stored in the units it paints
 *  in, except in a side by side column, whose own width is its whole ink-logical width: there
 *  `xScale` and `dx` place the column, and the pen's width scales with it. */
export interface PaintedBlock {
    /** The fence's line in the whole note. */
    fromLine: number
    dx: number
    xScale: number
    dy: number
    yScale: number
    strokes: Stroke[]
    /** Where a lasso MOVE of this block's ink is allowed to end up, in painted ink-logical
     *  coordinates: the reading column horizontally, and the block's own band vertically. A
     *  stroke belongs to exactly one block, so dragging a paragraph's annotation down onto the
     *  next paragraph has to stop at the seam. */
    limit: InkBounds
    /** True for a standalone drawing, whose box is sized from its own ink. A RESIZE therefore
     *  takes the box with it and is not capped below — where an attached fence's band is fixed
     *  by the text it decorates and caps both. */
    growsDown: boolean
}

/** Which strokes of which block are selected. Indices address the fence's stroke list as it
 *  stands in the document, so the session is flushed before a lasso runs — the same reason the
 *  eraser flushes first. */
export interface InkSelection {
    fromLine: number
    indices: number[]
}

/** A selection gesture in flight, in PAINTED ink-logical coordinates. Held in a signal because
 *  the committed-ink canvas repaints from it: the drag has to be visible before it is written.
 *
 *  A resize's origin y is always the selection's TOP edge, never the corner opposite the grabbed
 *  handle. Markdown flows downward, so a block's top is the edge that cannot move — it is the
 *  same reason an attached fence anchors to its block's top and a standalone widget reserves its
 *  height downward. Scaling about a bottom edge would need the content ABOVE the ink to shift,
 *  which the document has no way to do, so the two handles sit on the bottom corners. */
export type InkPreview =
    | { kind: 'move'; dx: number; dy: number }
    | { kind: 'scale'; ox: number; oy: number; factor: number }

/** Attached ink's y has to be divided by the live content scale before it can be drawn under the
 *  overlay's uniform transform — transforming the POINTS rather than the canvas is what keeps a
 *  pen nib round instead of stretching it into an ellipse. Cached by the stroke array, whose
 *  identity is stable per document version, so a scroll does not rebuild every point array sixty
 *  times a second. THE STROKES A FENCE DECODES TO ARE FROZEN: mutating one in place would leave
 *  this cache serving the old points under the same array identity, and nothing enforces that,
 *  so any future edit path must produce new arrays rather than writing through these. */
type Placed = Pick<PaintedBlock, 'dx' | 'xScale' | 'yScale'>
const placedCache = new WeakMap<Stroke[], Placed & { out: Stroke[] }>()
export function placeStrokes(strokes: Stroke[], { dx, xScale, yScale }: Placed): Stroke[] {
    if (yScale === 1 && xScale === 1 && dx === 0) return strokes
    const hit = placedCache.get(strokes)
    if (hit && hit.yScale === yScale && hit.xScale === xScale && hit.dx === dx) return hit.out
    const out = strokes.map(s => ({
        ...s,
        w: s.w * xScale,
        pts: s.pts.map((n, i) => (i % 3 === 0 ? n * xScale + dx : i % 3 === 1 ? n * yScale : n)),
    }))
    placedCache.set(strokes, { dx, xScale, yScale, out })
    return out
}

export const erasedKey = (fromLine: number, index: number) =>
    `${fromLine}:${index}`

/** A block's band as a clamp limit: the full reading column horizontally, the block's own rect
 *  vertically. */
export const bandLimit = (top: number, bottom: number): InkBounds => ({
    minX: 0,
    minY: top,
    maxX: INK_LOGICAL_W,
    maxY: bottom,
})

/** Screen-constant sizes for the selection chrome. Divided by the live content scale before use,
 *  so a handle stays the same size on screen whatever width the pane is. */
export const HANDLE_PX = 9
export const HANDLE_GRAB_PX = 14

/** The two resize handles' painted positions: the bottom corners of the selection box. */
export const handlePoints = (box: InkBounds) => [
    { id: 'sw' as const, x: box.minX, y: box.maxY, ox: box.maxX, oy: box.minY },
    { id: 'se' as const, x: box.maxX, y: box.maxY, ox: box.minX, oy: box.minY },
]

/** One block's strokes as the canvas paints them, BEFORE the `dy` translate: placed in
 *  the painted logical space, with any in-flight lasso transform folded into the selected
 *  ones. Single definition of "where this ink is right now" — the paint, the selection box,
 *  the eraser's hit test and the lasso all read it, so none of them can disagree with the
 *  others about where a stroke is. */
export function shownStrokes(
    pb: PaintedBlock,
    pv: InkPreview | null,
    sel: InkSelection | null,
): Stroke[] {
    const base = placeStrokes(pb.strokes, pb)
    if (!pv || !sel || sel.fromLine !== pb.fromLine) return base
    const out = base.slice()
    for (const i of sel.indices) {
        if (i < 0 || i >= out.length) continue
        out[i] =
            pv.kind === 'move'
                ? translateStrokes([base[i]], pv.dx, pv.dy)[0]
                : scaleStrokes([base[i]], pv.ox, pv.oy - pb.dy, pv.factor)[0]
    }
    return out
}

/** The selection's bounding box in ABSOLUTE painted coordinates (`dy` applied), or null when
 *  nothing is selected. */
export function selectionBoxOf(
    pb: PaintedBlock | undefined,
    sel: InkSelection | null,
    pv: InkPreview | null,
): InkBounds | null {
    if (!sel || !pb) return null
    const b = selectionBounds(shownStrokes(pb, pv, sel), sel.indices)
    if (!b) return null
    return { ...b, minY: b.minY + pb.dy, maxY: b.maxY + pb.dy }
}

/** Hit-test a stroke where it is PAINTED (`dy` shifted), not where its points are stored:
 *  a fence's ink has travelled with the block it decorates, and an eraser blind to that
 *  would miss exactly the ink the user is pointing at. The lines between the points count:
 *  a straightened stroke is its two ends. */
export function strokeHits(
    st: Stroke,
    dy: number,
    p: { x: number; y: number },
    tol: number,
): boolean {
    const { pts } = st
    const y = p.y - dy
    for (let j = 0; j + 1 < pts.length; j += 3) {
        const next = j + 4 < pts.length ? j + 3 : j
        const vx = pts[next] - pts[j],
            vy = pts[next + 1] - pts[j + 1]
        const len2 = vx * vx + vy * vy
        const t = len2 ? clamp(((p.x - pts[j]) * vx + (y - pts[j + 1]) * vy) / len2, 0, 1) : 0
        if (Math.hypot(pts[j] + t * vx - p.x, pts[j + 1] + t * vy - y) < tol) {
            return true
        }
    }
    return false
}
