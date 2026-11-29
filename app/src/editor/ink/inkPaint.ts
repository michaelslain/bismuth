// app/src/editor/ink/inkPaint.ts
// Canvas drawing for the ink overlay's lasso chrome. No framework imports.
import type { Ctx2D } from '../../../../core/src/drawing/render2d'
import type { InkBounds } from '../drawBlockGeometry'
import { HANDLE_PX, handlePoints } from './inkGeometry'

/** The lasso's own chrome: the polygon while it is being drawn, then a marching-ants box
 *  around what it caught with a resize handle on each bottom corner.
 *
 *  Every size here is divided by the live content scale `s` before use, because the canvas
 *  transform multiplies by it — without that, the selection outline and its handles would
 *  grow and shrink with the pane while the pointer tolerance stayed a screen constant, and
 *  the two would stop agreeing about what "on the handle" means. */
export function paintSelectionChrome(
    lx: Ctx2D & CanvasRenderingContext2D,
    s: number,
    colors: { fg: string; bg: string },
    lassoPath: number[] | null,
    box: InkBounds | null,
    dashPhase: number,
): void {
    if (lassoPath && lassoPath.length >= 4) {
        lx.save()
        lx.strokeStyle = colors.fg
        lx.globalAlpha = 0.7
        lx.lineWidth = 1 / s
        lx.setLineDash([4 / s, 4 / s])
        lx.beginPath()
        lx.moveTo(lassoPath[0], lassoPath[1])
        for (let i = 2; i + 1 < lassoPath.length; i += 2) {
            lx.lineTo(lassoPath[i], lassoPath[i + 1])
        }
        lx.closePath()
        lx.stroke()
        lx.restore()
    }
    if (!box) return
    lx.save()
    lx.strokeStyle = colors.fg
    lx.lineWidth = 1 / s
    lx.setLineDash([5 / s, 4 / s])
    lx.lineDashOffset = -dashPhase / s
    lx.strokeRect(box.minX, box.minY, box.maxX - box.minX, box.maxY - box.minY)
    lx.setLineDash([])
    lx.fillStyle = colors.bg
    const half = HANDLE_PX / (2 * s)
    for (const h of handlePoints(box)) {
        lx.fillRect(h.x - half, h.y - half, half * 2, half * 2)
        lx.strokeRect(h.x - half, h.y - half, half * 2, half * 2)
    }
    lx.restore()
}
