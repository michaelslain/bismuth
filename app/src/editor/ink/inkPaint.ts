// app/src/editor/ink/inkPaint.ts
// Canvas drawing for the ink overlay's lasso chrome. No framework imports.
import type { Ctx2D } from '../../../../core/src/drawing/render2d'
import type { InkBounds } from '../drawBlockGeometry'
import { HANDLE_PX, handlePoints } from './inkGeometry'

/** The typed grid's dash and pitch in CSS px, read where `canvas` is drawn
 *  (`--ascii-dash`, `--ascii-pitch`, installed by asciiGlyphTiles), so the lasso's marching ants
 *  are the same dash as a table's; the old fixed numbers are the fallback before they are installed. */
function gridDash(canvas: HTMLCanvasElement | undefined, fb: { dash: number; gap: number }): { dash: number; gap: number } {
    if (typeof document === 'undefined') return fb
    const cs = getComputedStyle(canvas?.isConnected ? canvas : document.documentElement)
    const dash = parseFloat(cs.getPropertyValue('--ascii-dash'))
    const pitch = parseFloat(cs.getPropertyValue('--ascii-pitch'))
    if (!(dash > 0) || !(pitch > dash)) return fb
    return { dash, gap: pitch - dash }
}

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
        const d = gridDash(lx.canvas, { dash: 4, gap: 4 })
        lx.setLineDash([d.dash / s, d.gap / s])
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
    const d = gridDash(lx.canvas, { dash: 5, gap: 4 })
    lx.setLineDash([d.dash / s, d.gap / s])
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
