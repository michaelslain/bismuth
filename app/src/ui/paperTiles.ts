// app/src/ui/paperTiles.ts — the paper under the page: blueprint's grid or a board's grain.
//
// One small tile per kind, painted once and repeated by CSS with `background-attachment: fixed`, so it
// is fixed to the window (lines run on across panes, content scrolls over it) and costs nothing at
// rest or in a scroll: it is painted again only for another kind, ink or device scale.
// The tile reaches the page two ways, both from `--paper-layer` on :root: one sheet behind everything
// (every surface that paints no ground of its own shows it), and each surface that paints the page's
// colour lists the layer in its own `background`. It is a background, never an overlay, so letters,
// images and canvases are drawn over it and never through it.
import type { ThemeLook } from '../../../core/src/theme/looks'

export type PaperKind = ThemeLook['paper']

/** A grid cell's side, css px. */
export const GRID_CELL = 16
/** The grain's tile side in device px, and the most ink one of its pixels carries, of 255. */
export const GRAIN_SIDE = 256
export const GRAIN_ALPHA = 8

/** How many cells a grid tile holds: the fewest that span a whole number of device pixels at `dpr`,
 *  so the tile repeats without a line ever being resampled. */
export function gridPeriod(dpr: number): number {
    let best = 1, off = Infinity
    for (let cells = 1; cells <= 64; cells++) {
        const side = cells * GRID_CELL * dpr
        const miss = Math.abs(side - Math.round(side))
        if (miss < 0.01) return cells
        if (miss < off) (best = cells), (off = miss)
    }
    return best
}

/** The grid tile at `dpr`: its side in device and css px, the line's width (whole device px) and where
 *  each line starts, on the last device pixel of its cell. */
export function gridTile(dpr: number) {
    const cells = gridPeriod(dpr)
    const width = Math.max(1, Math.floor(dpr))
    return {
        side: Math.round(cells * GRID_CELL * dpr),
        css: cells * GRID_CELL,
        width,
        lines: Array.from({ length: cells }, (_, i) => Math.round((i + 1) * GRID_CELL * dpr) - width),
    }
}

/** The grain's alpha per pixel: seeded noise, the same board every time. */
export function grainAlphas(count = GRAIN_SIDE * GRAIN_SIDE): Uint8ClampedArray {
    let s = 7
    const out = new Uint8ClampedArray(count)
    for (let i = 0; i < count; i++) out[i] = ((s = (s * 16807) % 2147483647) / 2147483647) * GRAIN_ALPHA
    return out
}

type Rgb = [number, number, number]

/** The grain's pixels as rgba: noise above the middle puts `ink` on, noise below takes the same
 *  amount of light away again, so grained `ground` averages the plain colour and a surface without
 *  the grain (a sticky header) shows no box on it. */
export function grainPixels(ink: Rgb, ground: Rgb, alphas = grainAlphas()): Uint8ClampedArray {
    const sum = (c: Rgb) => c[0] + c[1] + c[2]
    const lifts = sum(ink) >= sum(ground)
    const counter: Rgb = lifts ? [0, 0, 0] : [255, 255, 255]
    const scale = Math.abs(sum(ink) - sum(ground)) / Math.max(1, Math.abs(sum(counter) - sum(ground)))
    const out = new Uint8ClampedArray(alphas.length * 4)
    alphas.forEach((a, i) => {
        const off = a - GRAIN_ALPHA / 2
        out.set(off >= 0 ? [...ink, off] : [...counter, -off * scale], i * 4)
    })
    return out
}

/** One `background` layer of the tile at `url`, `css` px a side. */
export const paperLayer = (url: string, css: number): string => `url(${url}) 0 0 / ${css}px ${css}px repeat fixed`

// ---------------------------------------------------------------------------------------------
// the DOM half: who wants paper, its ink, its tile, the one sheet
// ---------------------------------------------------------------------------------------------

type Claim = { kind: Exclude<PaperKind, 'none'>; sheetClass: string }

/** The papers mounted now, newest last: the newest is the one worn. */
const claims: Claim[] = []
let sheet: HTMLElement | null = null
/** Panes whose file has a theme of its own (themeScope.ts), each with its theme's paper. */
const scopes = new Map<HTMLElement, PaperKind>()
/** The last few layers drawn, by what they were drawn from. */
const layers = new Map<string, string>()
const MAX_LAYERS = 12
let listening = false

/** `token` as the browser resolves it (a color-mix comes back as a colour a canvas can fill with). */
function inkOf(token: string, at: HTMLElement): string {
    const probe = at.appendChild(document.createElement('i'))
    probe.style.color = `var(${token})`
    const ink = getComputedStyle(probe).color
    probe.remove()
    return ink
}

function drawTile(kind: Claim['kind'], ink: string, ground: string, dpr: number): string {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return 'none'
    if (kind === 'grid') {
        const tile = gridTile(dpr)
        canvas.width = canvas.height = tile.side
        ctx.fillStyle = ink
        for (const at of tile.lines) {
            ctx.fillRect(at, 0, tile.width, tile.side)
            ctx.fillRect(0, at, tile.side, tile.width)
        }
        return paperLayer(canvas.toDataURL('image/png'), tile.css)
    }
    canvas.width = canvas.height = GRAIN_SIDE
    // each colour's channels as the canvas paints them
    const rgbOf = (colour: string): Rgb => {
        ctx.fillStyle = colour
        ctx.fillRect(0, 0, 1, 1)
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
        return [r!, g!, b!]
    }
    const image = ctx.createImageData(GRAIN_SIDE, GRAIN_SIDE)
    image.data.set(grainPixels(rgbOf(ink), rgbOf(ground)))
    ctx.putImageData(image, 0, 0)
    return paperLayer(canvas.toDataURL('image/png'), GRAIN_SIDE / dpr)
}

/** The layer of `kind` in the inks `at` has. */
function layerOf(kind: PaperKind, at: HTMLElement): string {
    if (kind === 'none') return 'none'
    const dpr = window.devicePixelRatio || 1
    const ink = inkOf(kind === 'grid' ? '--paper-line' : '--paper-grain', at)
    const ground = inkOf('--bg', at)
    const key = `${kind}|${dpr}|${ink}|${ground}`
    const layer = layers.get(key) ?? drawTile(kind, ink, ground, dpr)
    layers.set(key, layer)
    if (layers.size > MAX_LAYERS) layers.delete(layers.keys().next().value!)
    return layer
}

function paint(): void {
    for (const [el, kind] of scopes) el.style.setProperty('--paper-layer', layerOf(kind, el))
    const root = document.documentElement
    const worn = claims[claims.length - 1]
    if (!worn) {
        root.style.removeProperty('--paper-layer')
        delete root.dataset.paper
        sheet?.remove()
        sheet = null
        return
    }
    root.style.setProperty('--paper-layer', layerOf(worn.kind, document.body))
    root.dataset.paper = worn.kind
    if (!sheet) {
        sheet = document.body.appendChild(document.createElement('div'))
        sheet.setAttribute('aria-hidden', 'true')
        sheet.dataset.paperSheet = ''
    }
    sheet.className = worn.sheetClass
}

/** A device-scale change (another display, the app's zoom) fires no event of its own. */
function watchScale(): void {
    window
        .matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
        .addEventListener('change', () => (paint(), watchScale()), { once: true })
}

function listen(): void {
    if (listening) return
    listening = true
    watchScale()
}

/** The paper of `el`'s own theme on `el`, `'none'` too, since the app's would show through. Call it
 *  again when its theme changes. */
export function wearPaperOn(el: HTMLElement, kind: PaperKind): void {
    listen()
    scopes.set(el, kind)
    el.style.setProperty('--paper-layer', layerOf(kind, el))
}

export function dropPaperOn(el: HTMLElement): void {
    scopes.delete(el)
    el.style.removeProperty('--paper-layer')
}

/** Lays `kind` under the page until the returned release is called. `'none'` asks for nothing, so it
 *  never takes another mount's paper away. */
export function wearPaper(kind: PaperKind, sheetClass: string): () => void {
    if (kind === 'none' || typeof document === 'undefined') return () => {}
    listen()
    const claim = { kind, sheetClass }
    claims.push(claim)
    paint()
    return () => {
        claims.splice(claims.indexOf(claim), 1)
        paint()
    }
}
