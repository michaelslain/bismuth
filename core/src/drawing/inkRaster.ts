// Handwriting as pictures a text reader can take: black on white, cropped to the ink, large enough for
// small writing, and cut between lines where one picture would have to shrink.
import { createCanvas } from '@napi-rs/canvas'
import { penStrokes } from './inkPages'
import type { Stroke } from './model'
import { renderInkLayer, type Ctx2D } from './render2d'
import { eachPoint } from './smooth'
import { themeColors } from './theme'

const SCALE = 2
const PAD = 24
/** Ink taller than this is cut at the next clear gap. */
const BAND_H = 1200
/** Longest side of one picture, px. */
const MAX_EDGE = 4000

type Box = { x0: number; y0: number; x1: number; y1: number }

function boxOf(s: Stroke): Box | null {
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
    eachPoint(s.pts, (x, y) => {
        b.x0 = Math.min(b.x0, x - s.w)
        b.y0 = Math.min(b.y0, y - s.w)
        b.x1 = Math.max(b.x1, x + s.w)
        b.y1 = Math.max(b.y1, y + s.w)
    })
    return Object.values(b).every(Number.isFinite) ? b : null
}

/** The strokes in groups top to bottom, no group taller than `BAND_H` unless no gap allows a cut. */
export function inkBands(strokes: readonly Stroke[]): { strokes: Stroke[]; box: Box }[] {
    const boxed = penStrokes(strokes)
        .flatMap(s => {
            const box = boxOf(s)
            return box ? [{ s, box }] : []
        })
        .sort((a, b) => a.box.y0 - b.box.y0)
    const out: { strokes: Stroke[]; box: Box }[] = []
    for (const { s, box } of boxed) {
        const cur = out.at(-1)
        if (!cur || (box.y1 - cur.box.y0 > BAND_H && box.y0 > cur.box.y1)) {
            out.push({ strokes: [s], box: { ...box } })
            continue
        }
        cur.strokes.push(s)
        cur.box.x0 = Math.min(cur.box.x0, box.x0)
        cur.box.x1 = Math.max(cur.box.x1, box.x1)
        cur.box.y1 = Math.max(cur.box.y1, box.y1)
    }
    return out
}

export function inkToPngs(strokes: readonly Stroke[]): Buffer[] {
    return inkBands(strokes).map(({ strokes: band, box }) => {
        const w = box.x1 - box.x0 + PAD * 2
        const h = box.y1 - box.y0 + PAD * 2
        const scale = Math.min(SCALE, MAX_EDGE / Math.max(w, h))
        const canvas = createCanvas(Math.max(1, Math.ceil(w * scale)), Math.max(1, Math.ceil(h * scale)))
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.scale(scale, scale)
        ctx.translate(PAD - box.x0, PAD - box.y0)
        renderInkLayer(
            ctx as unknown as Ctx2D,
            band.map(s => ({ ...s, c: '#000000' })),
            themeColors('light'),
        )
        return canvas.toBuffer('image/png')
    })
}
