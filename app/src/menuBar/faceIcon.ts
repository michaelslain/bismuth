// The daemon's face as a menu bar icon: the bracketed eyes (`[00]`) of `.:[00]:.`, drawn once per
// mood. The arms are left out because a menu bar has no room for them.
import { faceFrame, moodLabel, type DaemonMood } from '../daemon/daemonFaceModel'
import type { MenuBarFace } from './shell'

/** The eyes and their brackets, at rest. */
export function iconText(mood: DaemonMood): string {
    return faceFrame(mood, 0, false).slice(2, 6).join('')
}

export type FaceIconStyle = {
    font: string
    color: string
    /** Windows and Linux squeeze an icon into a square cell; the Mac menu bar takes any width. */
    square: boolean
}

/** The height the system scales down to its own icon height. */
const HEIGHT = 44
const FONT_PX = 32

/** Null when the canvas gives no pixels. */
export async function drawFaceIcon(mood: DaemonMood, style: FaceIconStyle): Promise<MenuBarFace | null> {
    const text = iconText(mood)
    const font = `700 ${FONT_PX}px ${style.font}`
    await document.fonts.load(font, text).catch(() => [])
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.font = font
    // Placed by its ink, so the brackets sit centred whatever the font's line box is.
    const ink = ctx.measureText(text)
    const left = ink.actualBoundingBoxLeft
    const width = Math.ceil(left + ink.actualBoundingBoxRight)
    const rise = ink.actualBoundingBoxAscent
    const tall = rise + ink.actualBoundingBoxDescent
    canvas.width = width
    canvas.height = style.square ? Math.max(width, HEIGHT) : HEIGHT
    ctx.font = font // sizing a canvas resets its context
    ctx.fillStyle = style.color
    ctx.fillText(text, left, (canvas.height - tall) / 2 + rise)
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    return {
        rgba: Array.from(data),
        width: canvas.width,
        height: canvas.height,
        tooltip: `Bismuth daemon: ${moodLabel(mood)}`,
    }
}
