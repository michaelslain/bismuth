// The daemon's crystal as a menu bar icon, drawn once per state. The Mac menu bar shows it in one
// colour, so the states tell apart by their lines alone.
import { crystalLines, moodLabel, type DaemonMood } from '../daemon/daemonCrystalModel'
import type { MenuBarImage } from './shell'

export type CrystalIconStyle = {
    color: string
    /** Windows and Linux scale an icon to fill a square cell; the Mac menu bar scales it by height,
     *  so there it carries its own room above and below. */
    square: boolean
}

/** The crystal's own size in px, and the scale it is drawn at for a dense display. */
const PX = 16
const SCALE = 2
/** Drawn height of a Mac icon: tray-icon always sets it 18pt high, here at 2x, so no line is resampled. */
const MAC_HEIGHT = 36

export function iconBox(square: boolean): { width: number; height: number } {
    const side = PX * SCALE
    return { width: side, height: square ? side : MAC_HEIGHT }
}

/** Null when the canvas gives no pixels. */
export function drawCrystalIcon(mood: DaemonMood, style: CrystalIconStyle): MenuBarImage | null {
    const canvas = document.createElement('canvas')
    const { width, height } = iconBox(style.square)
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.translate(0, (height - PX * SCALE) / 2)
    ctx.scale(SCALE, SCALE)
    ctx.strokeStyle = style.color
    ctx.fillStyle = style.color
    for (const line of crystalLines(mood, PX, 0)) {
        ctx.globalAlpha = line.alpha
        const path = new Path2D(line.d)
        ctx.stroke(path)
        if (line.solid) ctx.fill(path, 'evenodd')
    }
    const { data } = ctx.getImageData(0, 0, width, height)
    return { rgba: Array.from(data), width, height, tooltip: `Bismuth daemon: ${moodLabel(mood)}` }
}
