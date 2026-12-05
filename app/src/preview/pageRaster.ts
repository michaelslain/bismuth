// app/src/preview/pageRaster.ts
// Pure raster planning for one PDF page: how many device pixels a page may paint, and how a page
// too big for that is split into sharp tiles over a coarse whole-page base. No DOM, no pdf.js.
//
// Why: PdfPageCanvas used to paint `cssW * dpr` by `cssH * dpr` pixels per page with no ceiling.
// Measured (dpr 2): a 4:3 slide at zoom 4 is 74.8M px per canvas, a pocket-book page 171.6M px, and
// at zoom 8 a single slide canvas is 299M px, past Chrome's 268M-pixel canvas area, so it never
// paints at all. The plan keeps every canvas under a budget and keeps only the region the reader
// is looking at sharp.

/** Largest canvas, in device pixels, one page raster (the whole-page base) may be: 4096 x 4096.
 *  Fit on the zoom sweep in the T84 verdict: up to 18.7M px (slide, zoom 2, dpr 2) a page paints
 *  in ~0.7 s with no long task past 51 ms; from 75M px (zoom 4) first paint is 1.2 to 1.7 s and the
 *  three live pages hold ~900 MB of canvas memory. 16.7M px is the largest power-of-two square at
 *  or under the measured knee, and the area WebKit on iPad caps a canvas at, so one budget serves
 *  desktop and iPad. */
export const PAGE_PIXEL_BUDGET = 4096 * 4096

export type RasterTile = {
    /** CSS pixels from the page's top-left. */
    x: number
    y: number
    w: number
    h: number
}

export type RasterPlan = {
    /** Device pixels per CSS pixel for the whole-page base raster: `dpr`, or less when the page
     *  would exceed the budget at `dpr`. */
    scale: number
    /** The sharp tiles that cover the page at full `dpr`; empty when the base is already sharp.
     *  Row-major; render only `visibleTiles(...)`. */
    tiles: RasterTile[]
}

/** CSS size of one tile edge: each tile is at most a quarter budget at `dpr`. */
export function tileEdge(dpr: number, budget: number): number {
    return Math.max(64, Math.floor(Math.sqrt(budget / 4) / Math.max(dpr, 1)))
}

export function rasterPlan(cssW: number, cssH: number, dpr: number, budget: number): RasterPlan {
    const d = dpr > 0 ? dpr : 1
    if (!(cssW > 0) || !(cssH > 0)) return { scale: d, tiles: [] }
    const full = cssW * cssH * d * d
    if (full <= budget) return { scale: d, tiles: [] }
    const scale = Math.sqrt(budget / (cssW * cssH))
    const edge = tileEdge(d, budget)
    const tiles: RasterTile[] = []
    for (let y = 0; y < cssH; y += edge) {
        for (let x = 0; x < cssW; x += edge) {
            tiles.push({ x, y, w: Math.min(edge, cssW - x), h: Math.min(edge, cssH - y) })
        }
    }
    return { scale, tiles }
}

export const tileKey = (t: RasterTile) => `${t.x},${t.y}`

/** The plan's tiles that touch `region` (CSS px from the page's top-left), nearest to the
 *  region's centre first, so the tile under the reader's eye sharpens before its neighbours. */
export function visibleTiles(
    plan: RasterPlan,
    region: { x: number; y: number; w: number; h: number } | null,
): RasterTile[] {
    if (!region || region.w <= 0 || region.h <= 0) return []
    const cx = region.x + region.w / 2
    const cy = region.y + region.h / 2
    const dist = (t: RasterTile) => Math.hypot(t.x + t.w / 2 - cx, t.y + t.h / 2 - cy)
    return plan.tiles
        .filter(
            t =>
                t.x < region.x + region.w &&
                t.x + t.w > region.x &&
                t.y < region.y + region.h &&
                t.y + t.h > region.y,
        )
        .sort((a, b) => dist(a) - dist(b))
}
