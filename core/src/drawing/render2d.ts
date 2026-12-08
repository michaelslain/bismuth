import type { DrawingDoc, Page, Paper, Stroke, ThemeColors } from './model'
import { strokeOutline } from './geometry'
import { paperLines, paperDots } from './paper'
import { makeColorResolver, paperLineColor, paperDotColor } from './theme'

/** The subset of CanvasRenderingContext2D we use — real canvases satisfy it. */
export interface Ctx2D {
    fillStyle: string
    strokeStyle: string
    lineWidth: number
    lineCap: string
    lineJoin: string
    globalAlpha: number
    globalCompositeOperation: string
    save(): void
    restore(): void
    beginPath(): void
    moveTo(x: number, y: number): void
    lineTo(x: number, y: number): void
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void
    closePath(): void
    fill(): void
    stroke(): void
    arc(x: number, y: number, r: number, a0: number, a1: number): void
    fillRect(x: number, y: number, w: number, h: number): void
    clearRect(x: number, y: number, w: number, h: number): void
    // `image` is a pre-decoded handle (a browser HTMLImageElement or a @napi-rs/canvas
    // Image) — render2d stays synchronous, so callers pre-decode and hand it back via
    // the `resolveImage` resolver below.
    drawImage(
        image: unknown,
        dx: number,
        dy: number,
        dw: number,
        dh: number,
    ): void
}

/** Maps a stored `ImageEl.src` (data URL) to a pre-decoded image handle, or undefined
 *  when it isn't decoded yet. Frontend: a closure-cached HTMLImageElement; headless
 *  export: a Map populated by `await loadImage(src)`. */
export type ResolveImage = (src: string) => unknown

function drawBackground(
    ctx: Ctx2D,
    paper: Paper,
    t: ThemeColors,
    w: number,
    h: number,
) {
    ctx.save()
    ctx.fillStyle = t.bg
    ctx.fillRect(0, 0, w, h)
    ctx.lineWidth = 1
    ctx.strokeStyle = paperLineColor(t)
    for (const l of paperLines(paper.bg, w, h)) {
        ctx.beginPath()
        // a 1px stroke on a whole coordinate straddles two pixels; offset across the line's axis
        const ox = l.x1 === l.x2 ? 0.5 : 0
        const oy = l.y1 === l.y2 ? 0.5 : 0
        ctx.moveTo(l.x1 + ox, l.y1 + oy)
        ctx.lineTo(l.x2 + ox, l.y2 + oy)
        ctx.stroke()
    }
    ctx.fillStyle = paperDotColor(t)
    for (const d of paperDots(paper.bg, w, h)) {
        ctx.beginPath()
        ctx.arc(d.x, d.y, 1.3, 0, Math.PI * 2)
        ctx.fill()
    }
    ctx.restore()
}

// perfect-freehand returns the stroke as an OUTLINE polygon (a ring of vertices). Connecting
// those with straight lineTo's renders a faceted/"geometric" edge. Instead connect them with
// quadratic curves through the midpoints of consecutive vertices (perfect-freehand's own
// getSvgPathFromStroke trick) so the filled edge reads as a smooth, flowing contour.
function fillPolygon(ctx: Ctx2D, fill: number[][]) {
    const n = fill.length
    if (n < 2) return
    ctx.beginPath()
    if (n < 3) {
        ctx.moveTo(fill[0][0], fill[0][1])
        for (let i = 1; i < n; i++) ctx.lineTo(fill[i][0], fill[i][1])
        ctx.closePath()
        ctx.fill()
        return
    }
    // Start at the midpoint of the last→first edge so the ring closes smoothly.
    const sx = (fill[n - 1][0] + fill[0][0]) / 2,
        sy = (fill[n - 1][1] + fill[0][1]) / 2
    ctx.moveTo(sx, sy)
    for (let i = 0; i < n; i++) {
        const a = fill[i],
            b = fill[(i + 1) % n]
        ctx.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    }
    ctx.closePath()
    ctx.fill()
}

/** The highlighter's wash strength. One number for both blends, so a highlighter is the same
 *  weight of mark whatever it is drawn on. */
const HL_ALPHA = 0.32

/** sRGB relative luminance (0..1) of a `#rgb` / `#rrggbb` paper colour. Anything this cannot
 *  parse reads as light, which keeps `multiply` — the historical behaviour — as the fallback.
 *  Local to this module rather than imported: render2d runs headless (the PNG/PDF exporter) with
 *  no DOM and no theme plumbing, and this is the only place a paper's lightness is asked about. */
function paperLuminance(hex: string): number {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
    if (!m) return 1
    const h =
        m[1].length === 3
            ? m[1]
                  .split('')
                  .map(c => c + c)
                  .join('')
            : m[1]
    const lin = [0, 2, 4].map(i => {
        const v = parseInt(h.slice(i, i + 2), 16) / 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

export function drawStroke(ctx: Ctx2D, s: Stroke, t: ThemeColors) {
    const { color, fill } = strokeOutline(s, makeColorResolver(t))
    ctx.save()
    if (s.t === 'hl') {
        // THE BLEND IS CHOSEN BY THE PAPER'S LUMINANCE, not fixed to `multiply`.
        // `multiply` is what a real highlighter does on white paper: it can only darken, so the
        // ink under it survives. On an OPAQUE DARK page it can only darken something already
        // near-black, and the mark disappears — measured on the ink theme's #15161A page, a gold
        // stroke composites to rgb(20,20,22), 1.02:1 against the paper it sits on: a near-black
        // pill where the same stroke reads amber over the (transparent) note-ink layer, which
        // has no backdrop to multiply with. `screen` is multiply's mirror — it can only lighten —
        // so it does on a dark page exactly what multiply does on a light one, and the same
        // stroke composites to rgb(81,74,62), 2.07:1.
        // 0.18 is the perceptual midpoint of the sRGB luminance scale (mid-grey #808080 sits at
        // 0.216), not 0.5 — a page has to be genuinely dark before the mark flips.
        const dark = paperLuminance(t.bg) < 0.18
        ctx.globalAlpha = HL_ALPHA
        ctx.globalCompositeOperation = dark ? 'screen' : 'multiply'
    } else {
        ctx.globalAlpha = 1
    }
    ctx.fillStyle = color
    fillPolygon(ctx, fill)
    ctx.restore()
}

/** Paint a bare stroke list with NO paper ground — the note-ink path, where the "paper" is
 *  whatever the ink is composited over: the exported page's own text for an attached
 *  annotation, or a transparent PNG dropped into the document flow for a standalone drawing.
 *  `renderPage` always fills its background first, which would hide the very words an
 *  annotation is drawn on, so the two are separate entry points rather than one flag. */
export function renderInkLayer(ctx: Ctx2D, strokes: Stroke[], t: ThemeColors) {
    for (const s of strokes) drawStroke(ctx, s, t)
}

export function renderPage(
    ctx: Ctx2D,
    page: Page,
    paper: Paper,
    t: ThemeColors,
    w: number,
    h: number,
    resolveImage?: ResolveImage,
) {
    drawBackground(ctx, paper, t, w, h)
    // Images sit between the paper and the ink: ON TOP of the background (so the theme wash
    // never tints them) but UNDER the strokes (so annotations land on top). A src that hasn't
    // decoded yet resolves to undefined and is skipped — the caller repaints once it loads.
    for (const im of page.images ?? []) {
        const h2 = resolveImage?.(im.src)
        if (h2) ctx.drawImage(h2, im.x, im.y, im.w, im.h)
    }
    for (const s of page.strokes) drawStroke(ctx, s, t)
}

/** Render all pages stacked vertically (used by the stacked-PNG export). */
export function renderDocStacked(
    ctx: Ctx2D,
    doc: DrawingDoc,
    t: ThemeColors,
    w: number,
    h: number,
    translate: (ctx: Ctx2D, dx: number, dy: number, body: () => void) => void,
    resolveImage?: ResolveImage,
) {
    doc.pages.forEach((pg, i) =>
        translate(ctx, 0, i * h, () =>
            renderPage(ctx, pg, doc.paper, t, w, h, resolveImage),
        ),
    )
}
