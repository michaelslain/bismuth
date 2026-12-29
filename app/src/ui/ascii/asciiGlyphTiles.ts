// app/src/ui/ascii/asciiGlyphTiles.ts — the UI font's own `+ - = |` glyphs, rasterised ONCE into
// mask sprites that AsciiCellEdges paints a cell's edges with.
//
// Why: a typed grid of thousands of cells cannot afford a line of text per edge (a 2000x8 table
// took ~17s to lay out as glyph runs). So each glyph is drawn once, with canvas `fillText` in the
// COMPUTED `--ui-font-stack` at `--fs-ui`, into one-`ch`-wide tiles at devicePixelRatio, and a cell
// becomes ONE element whose edges are a nine-slice mask over its ink colour.
//
// A sprite is 3x3 tiles — the nine-slice of one cell's edges:
//
//     + - +        corners `+` (only where both of its edges are drawn),
//     |   |        top/bottom `-` or `=`, left/right `|`,
//     + - +        and an empty tile wherever the cell does not own that part.
//
// One sprite per edge set (top none/rule/heavy x right x bottom none/rule/heavy x left = 36 keys,
// 35 with ink), installed on :root (and on a pane whose file has a theme of its own) as `--ascii-edges-<key>: url(data:…)` plus the `ch` tile
// (`--ascii-tile-w`), the corner tile's CSS size (`--ascii-corner-w`, `--ascii-tile-h`), the dash
// pitch both axes repeat at (`--ascii-pitch`), the shortest typed row (`--ascii-row-h` = tile-h +
// pitch: corner halves + one dash) and the corner tile's bitmap size (`--ascii-slice-x`/`-y`).
//
// ONE dash on both axes (tileGeometry): every dash is the `-` ink's length — a `|` is the font's own
// stem CROPPED to that length, an `=` held to it — and dashes repeat at the `--ascii-dash-pitch`
// token (global.css, in `ch` tiles; 2 = a dash then a blank tile, `- - - -`) along both axes. The
// tiles are NOT equal: run tiles are one pitch long, corner tiles the `+` ink + one gap each way,
// so the gap from a `+` to its first dash is the gap between two dashes.
// Colour is NOT in the sprite: it is a mask, and the ink comes from the element's
// background-color, so a theme switch needs no regeneration. Only the font stack, font size, cell
// height, dpr or pitch changing does (the cache key).
//
// The `+` ink is centred in its corner tile — the tile centre is the cell corner, so the `+` sits
// centred on its corner; the `-`/`=` strokes share its baseline (its crossbar) and the `|` ink is
// centred on its stem x. Every glyph draws at a whole device-pixel origin.
//
// A custom theme may bring any mono face, so nothing here trusts where a face puts its ink: the `+` is
// placed by its own crossbar and stem, the runs and sides sit on those, and a glyph that cannot be a
// frame's part (no ink, a broken bar, a `+` wider than its cell) is drawn as strokes (typedGlyphs).
//
// `--ascii-line: joined` types no glyph at all: every line is a stroke on the cell (strokeRects), a
// corner is one cell each way and a run fills its pitch (joinedGeometry), so lines meet in any face.

import { clamp } from '../../math'

/** 0 = edge not drawn, 1 = rule (`-`), 2 = heavy (`=`); vertical edges are 0 or 1 (`|`). */
export type HorizontalEdge = 0 | 1 | 2
export type VerticalEdge = 0 | 1

type Edge = 'top' | 'right' | 'bottom' | 'left'
type Weight = 'rule' | 'heavy'

/** The sprite key for an edge set: four digits, top right bottom left (clockwise, like CSS).
 *  Pure — AsciiCellEdges derives its data-edges / data-heavy attributes from this (edgeAttrs). */
export function edgesKey(
    edges: readonly Edge[] | undefined,
    weight: Weight | undefined,
    edgeWeight: Partial<Record<'top' | 'bottom', Weight>> | undefined,
): string {
    const on = edges ?? ['top', 'left']
    const h = (edge: 'top' | 'bottom'): HorizontalEdge =>
        !on.includes(edge) ? 0 : (edgeWeight?.[edge] ?? weight ?? 'rule') === 'heavy' ? 2 : 1
    const v = (edge: 'left' | 'right'): VerticalEdge => (on.includes(edge) ? 1 : 0)
    return `${h('top')}${v('right')}${h('bottom')}${v('left')}`
}

/** The overlay's runtime `data-*` hooks for an edge set (the contract other code reads):
 *  `edges` = the drawn edges, space-separated, in the fixed order `top right bottom left`;
 *  `heavy` = the horizontal edges drawn as `=`, same format, `undefined` (attribute absent) when
 *  none. Corners are implied: one exists where both of its edges are drawn. */
export function edgeAttrs(key: string): { edges: string; heavy: string | undefined } {
    const [t, r, b, l] = key.split('').map(Number) as [number, number, number, number]
    const edges = [t && 'top', r && 'right', b && 'bottom', l && 'left'].filter(Boolean).join(' ')
    const heavy = [t === 2 && 'top', b === 2 && 'bottom'].filter(Boolean).join(' ')
    return { edges, heavy: heavy || undefined }
}

/** The CSS selector (on the overlay's own class) that matches exactly `key`'s attributes. */
export function edgeSelector(key: string): string {
    const a = edgeAttrs(key)
    return `[data-edges='${a.edges}']` + (a.heavy ? `[data-heavy='${a.heavy}']` : ':not([data-heavy])')
}

/** Every key that paints something (the all-zero key paints nothing and gets no sprite). */
export const EDGE_KEYS: readonly string[] = (() => {
    const keys: string[] = []
    for (const t of [0, 1, 2])
        for (const r of [0, 1])
            for (const b of [0, 1, 2])
                for (const l of [0, 1]) keys.push(`${t}${r}${b}${l}`)
    return keys.filter(k => k !== '0000')
})()

/** The glyph each of the nine tiles holds for `key` ('' = empty), row-major, top row first. */
export function spriteGlyphs(key: string): string[] {
    const [t, r, b, l] = key.split('').map(Number) as [number, number, number, number]
    const run = (w: number) => (w === 2 ? '=' : w === 1 ? '-' : '')
    const corner = (hz: number, vt: number) => (hz && vt ? '+' : '')
    return [
        corner(t, l), run(t), corner(t, r),
        l ? '|' : '', '', r ? '|' : '',
        corner(b, l), run(b), corner(b, r),
    ]
}

/** How typed lines are drawn (`--ascii-line`): the face's own dashed glyphs, or unbroken strokes. */
export type LineStyle = 'dashed' | 'joined'

/** The cache key: regenerate only when one of these changes. Colour is deliberately absent. */
export function tileCacheKey(
    fontFamily: string,
    fontSizePx: number,
    cellHPx: number,
    dpr: number,
    pitchTiles: number = DEFAULT_DASH_PITCH,
    line: LineStyle = 'dashed',
): string {
    return `${fontFamily}|${fontSizePx}|${cellHPx}|${dpr}|${pitchTiles}|${line}`
}

/** The key an install is recorded under: the cache key, plus `|fallback` when the tiles were drawn
 *  before the face passed `document.fonts.check`. A face that loads later therefore re-keys and is
 *  redrawn; one that never loads keeps `|fallback` and is drawn once. */
export function installKey(cacheKey: string, ready: boolean): string {
    return ready ? cacheKey : `${cacheKey}|fallback`
}

/** The dash pitch, in `ch` tiles, when the `--ascii-dash-pitch` token (global.css — the ONE place
 *  the rhythm is tuned) is absent: a dash, then one blank tile, so a run reads `- - - -`. */
const DEFAULT_DASH_PITCH = 2

/** The ink extents the geometry is derived from, in CSS px, measured from the face's painted
 *  pixels: `dashW` = the `-` ink length (the ONE dash length both axes use), `plusW`/`plusH` = the
 *  `+` ink's width and height. */
export type GlyphInk = { dashW: number; plusW: number; plusH: number }

/** The nine-slice's geometry in device pixels, and the CSS sizes it is painted at (bitmap / dpr, so
 *  every glyph paints 1:1 and is never resampled).
 *
 *  ONE dash on both axes: a dash is `dash` long (the `-` ink; a `|` is its own stem CROPPED to that
 *  length), and dashes repeat at `pitch` = `pitchTiles` x the `ch` tile along BOTH axes, so the gap
 *  between two dashes is `gap` = pitch - dash on both. The sprite is 3x3 tiles of unequal size:
 *  columns [cx, pitch, cx], rows [cy, pitch, cy]. A run tile holds one dash centred in its pitch
 *  (half a gap each side, dashOffset); a corner tile is the `+` ink + one gap on each axis, the `+`
 *  centred in it — so from a `+` arm or stem to the first dash is half a gap + half a gap = one gap,
 *  and the rhythm runs straight through a crossing. `cx`/`cy` are rounded to EVEN device pixels:
 *  the overlay overhangs the host by half a corner, and a half-device-pixel overhang would
 *  resample every glyph. */
export function tileGeometry(chPx: number, ink: GlyphInk, dpr: number, pitchTiles: number = DEFAULT_DASH_PITCH) {
    const bw = Math.max(1, Math.round(chPx * dpr))
    const pitch = Math.max(1, Math.round(pitchTiles * bw))
    const dash = clamp(Math.round(ink.dashW * dpr), 1, pitch)
    const gap = pitch - dash
    const even = (v: number) => Math.max(2, 2 * Math.round(v / 2))
    const cx = even(ink.plusW * dpr + gap)
    const cy = even(ink.plusH * dpr + gap)
    const v = verticalDash(pitch, dash, cy, Math.round(ink.plusH * dpr))
    return {
        bw,
        pitch,
        dash,
        gap,
        /** The `|` dash's length and its start inside the side tile — see verticalDash. */
        dashV: v.len,
        dashVOffset: v.offset,
        cx,
        cy,
        cssW: bw / dpr,
        cssCornerW: cx / dpr,
        cssH: cy / dpr,
        cssPitch: pitch / dpr,
    }
}

/** The joined style's geometry, in which nothing of the face but its advance counts: a corner is one
 *  cell each way and a dash is as long as its pitch, so a run has no gap. */
export function joinedGeometry(chPx: number, dpr: number, pitchTiles: number = DEFAULT_DASH_PITCH) {
    const cell = Math.max(1, Math.round(chPx))
    // tileGeometry holds a dash to its pitch, so an endless one fills it
    return tileGeometry(cell, { dashW: Infinity, plusW: cell, plusH: cell }, dpr, pitchTiles)
}

/** A rectangle of the sprite in device px: x, y, width, height. */
export type Rect = [number, number, number, number]

/** The joined style's sprite for `key`: the same nine tiles as strokes. A line is one css pixel and
 *  starts ON the cell's edge (the right one ends on it, inside the last cell, which may clip), a heavy
 *  line is two of them around the edge, and a corner carries whatever runs through it. */
export function strokeRects(key: string, g: { cx: number; cy: number; pitch: number }, dpr: number): Rect[] {
    const [top, right, bottom, left] = key.split('').map(Number) as [number, number, number, number]
    const t = Math.max(1, Math.round(dpr))
    const W = 2 * g.cx + g.pitch
    const H = 2 * g.cy + g.pitch
    const rects: Rect[] = []
    // a side with no corner at its end runs to the cell's edge and over the neighbour's line there:
    // that neighbour may draw no stub back (a group's band has no column lines), and stopping short
    // of the edge or dead on it leaves a gap at a fractional scale
    const from = left ? 0 : g.cx / 2
    const to = right ? W : W - g.cx / 2 + t
    // a heavy line's lower half sits closer on a cell too small to hold two pixels of air
    const under = Math.min(2 * t, g.cy / 2 - t)
    const across = (y: number, weight: number) => {
        for (const at of weight === 2 ? [y - t, y + under] : [y]) rects.push([from, at, to - from, t])
    }
    if (top) across(g.cy / 2, top)
    if (bottom) across(H - g.cy / 2, bottom)
    const y0 = top ? 0 : g.cy / 2
    const y1 = bottom ? H : H - g.cy / 2 + t
    if (left) rects.push([g.cx / 2, y0, t, y1 - y0])
    if (right) rects.push([W - g.cx / 2 - t, y0, t, y1 - y0])
    return rects
}

/** What a glyph paints, in device px. `left`/`top`: its ink box's first column / row from the draw
 *  origin / baseline, `w`/`h` its size. `stem`/`bar`: the middle of its heaviest column / row, from the
 *  box's left / top. `stemLen`/`barLen`: how many pixels of that column / row are inked, and `pieces`
 *  how many separate parts that column is in. All zero when the glyph paints nothing. */
export type PaintedInk = {
    left: number
    top: number
    w: number
    h: number
    stem: number
    bar: number
    stemLen: number
    barLen: number
    pieces: number
}

/** Reads a painted glyph off its pixels' alpha (`width` x `height`, drawn at `ox`, `baseline`), at half
 *  alpha and above; a face too thin to reach that anywhere is read at a sixth. */
export function readInk(
    alpha: (x: number, y: number) => number,
    width: number,
    height: number,
    ox: number,
    baseline: number,
    threshold = 128,
): PaintedInk {
    const cols = new Array<number>(width).fill(0)
    const rows = new Array<number>(height).fill(0)
    let x0 = width, x1 = -1, y0 = height, y1 = -1
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const a = alpha(x, y)
            if (a < threshold) continue
            cols[x]! += a
            rows[y]! += a
            x0 = Math.min(x0, x); x1 = Math.max(x1, x)
            y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
    if (x1 < 0)
        return threshold > 40
            ? readInk(alpha, width, height, ox, baseline, 40)
            : { left: 0, top: 0, w: 0, h: 0, stem: 0, bar: 0, stemLen: 0, barLen: 0, pieces: 0 }
    // the middle of the lines holding at least half the heaviest one's ink, weighted by it
    const middle = (sums: number[]) => {
        const max = Math.max(...sums)
        let weight = 0, at = 0
        sums.forEach((v, i) => {
            if (v >= max / 2) (weight += v), (at += v * (i + 0.5))
        })
        return at / weight
    }
    const stemX = cols.indexOf(Math.max(...cols))
    const barY = rows.indexOf(Math.max(...rows))
    let stemLen = 0, barLen = 0, pieces = 0, inked = false
    for (let y = 0; y < height; y++) {
        const on = alpha(stemX, y) >= threshold
        if (on) stemLen++
        if (on && !inked) pieces++
        inked = on
    }
    for (let x = 0; x < width; x++) if (alpha(x, barY) >= threshold) barLen++
    return {
        left: x0 - ox,
        top: y0 - baseline,
        w: x1 - x0 + 1,
        h: y1 - y0 + 1,
        stem: middle(cols) - x0,
        bar: middle(rows) - y0,
        stemLen,
        barLen,
        pieces,
    }
}

/** Which of a face's glyphs can type a frame on a `bw`-wide cell; the others are drawn as strokes. A
 *  `+` is a crossbar and a stem no wider than the cell and a half, a `|` one unbroken bar no wider
 *  than the cell, an `=` two lines. */
export function typedGlyphs(plus: PaintedInk, pipe: PaintedInk, heavy: PaintedInk, bw: number) {
    return {
        plus:
            plus.w >= 3 && plus.h >= 3 && plus.w <= bw * 1.5 && plus.h <= bw * 2 &&
            plus.barLen >= plus.w * 0.75 && plus.stemLen >= plus.h * 0.75,
        pipe: pipe.w > 0 && pipe.w <= bw && pipe.pieces === 1,
        heavy: heavy.w > 0 && heavy.h <= bw * 1.5 && heavy.pieces === 2,
    }
}

/** The `-` ink's length as a dash: at least half its cell and at most all of it, so a face with a
 *  speck or a full-width rule for a `-` still types a dashed line. */
export const dashLength = (inkW: number, bw: number): number => clamp(inkW, Math.ceil(bw / 2), bw)

/** The `|` dash's length and offset inside its pitch-long side tile, chosen so the dash sits
 *  EXACTLY between its two `+`: the gap from the top `+` to the dash equals the gap from the dash
 *  to the bottom `+`.
 *
 *  The two gaps differ by (e mod 2) - (g mod 2), where e = the corner tile's spare height around
 *  the `+` ink (cy - plusH, split floor / ceil) and g = pitch - dash. When the parities disagree no
 *  integer offset can balance them, and a dash one device pixel off-centre is visible between two
 *  glyphs. A `|` is the font's stem cropped to a window, so — unlike a `-` — its length is ours to
 *  set: lengthen the window by ONE device pixel (never shorten: the stem is always taller) and the
 *  parities agree. The other axis keeps the `-` ink's own length, so the two dashes differ by one
 *  device pixel at most, only where that is the price of being centred. */
export function verticalDash(pitch: number, dash: number, cy: number, plusH: number): { len: number; offset: number } {
    const e = cy - plusH
    const len = (pitch - dash) % 2 === ((e % 2) + 2) % 2 || dash + 1 > pitch ? dash : dash + 1
    return { len, offset: Math.max(0, Math.floor((pitch - len - (((e % 2) + 2) % 2)) / 2)) }
}

/** Where a dash starts inside its pitch-long run tile: centred, half a gap each side. */
export function dashOffset(pitch: number, dash: number): number {
    return Math.max(0, Math.floor((pitch - dash) / 2))
}

/** What `mask-repeat: round` does to a run: a whole number of tiles fills `room`, each stretched
 *  (or squeezed) to `pitch`. The stretch is under 1/(2n) of a tile, so no glyph is ever cut. */
export function fitTiles(room: number, tile: number) {
    const n = Math.max(1, Math.round(room / tile))
    return { n, pitch: room / n, stretch: room / n / tile - 1 }
}

/** Where to draw a glyph inside a tile (alphabetic baseline) so the `+` ink centre is the tile
 *  centre. `ink` is the `+`'s TextMetrics bounding box. */
export function glyphOrigin(
    bw: number,
    bh: number,
    ink: { left: number; right: number; ascent: number; descent: number },
) {
    // ink spans x in [-left, right] and y in [-ascent, descent] around the origin/baseline
    return { x: bw / 2 - (ink.right - ink.left) / 2, y: bh / 2 - (ink.descent - ink.ascent) / 2 }
}

export const spriteVar = (key: string) => `--ascii-edges-${key}`

// ---------------------------------------------------------------------------------------------
// the DOM half: measure, rasterise, install
// ---------------------------------------------------------------------------------------------

/** A drawn tile set: the custom properties to set, null for one to take off. */
type Tiles = Map<string, string | null>
/** The set each element holds now: `:root`, and each pane whose file has a theme of its own
 *  (themeScope.ts). The last few drawn are kept, since panes share them. */
const installedOn = new WeakMap<HTMLElement, { key: string; tiles: Tiles }>()
const drawn = new Map<string, Tiles>()
const MAX_DRAWN = 12
const scopes = new Set<HTMLElement>()
let markInstalled: () => void = () => {}
const installed: Promise<void> | undefined =
    typeof Promise === 'undefined' ? undefined : new Promise(res => (markInstalled = res))

/** Resolves once the sprites have been installed at least once — the deterministic seam a story
 *  or probe waits on instead of a timeout. */
export const whenAsciiGlyphTilesInstalled = (): Promise<void> => installed ?? Promise.resolve()

let scheduled = false
let listening = false

function readMetrics(root: HTMLElement) {
    const probe = document.createElement('div')
    probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;left:0;top:0;' +
        'height:var(--cell-h);font-family:var(--ui-font-stack);font-size:var(--fs-ui)'
    root.append(probe)
    const cs = getComputedStyle(probe)
    const pitch = parseFloat(getComputedStyle(root).getPropertyValue('--ascii-dash-pitch'))
    const out = {
        family: cs.fontFamily,
        size: parseFloat(cs.fontSize),
        cellH: parseFloat(cs.height),
        pitch: pitch > 0 ? pitch : DEFAULT_DASH_PITCH,
        line: (getComputedStyle(root).getPropertyValue('--ascii-line').trim() === 'joined' ? 'joined' : 'dashed') as LineStyle,
    }
    probe.remove()
    return out
}

function setTiles(el: HTMLElement, key: string, tiles: Tiles): void {
    for (const [name, value] of tiles) value === null ? el.style.removeProperty(name) : el.style.setProperty(name, value)
    installedOn.set(el, { key, tiles })
}

function install(el: HTMLElement, retried = false): void {
    // back on the app's theme while its font was loading
    if (el !== document.documentElement && !scopes.has(el)) return
    const m = readMetrics(el)
    if (!m.family || !(m.size > 0) || !(m.cellH > 0)) return
    const dpr = window.devicePixelRatio || 1
    const font = `400 ${m.size}px ${m.family}`
    // never rasterise from a fallback face: wait for the real one and come back ONCE. If the load
    // rejects (a face that 404s) or the check is still false after it, draw with whatever face
    // resolved rather than leave the mask transparent and the whole grid invisible.
    const ready = document.fonts.check(font, '+-=|')
    if (!retried && !ready) {
        document.fonts.load(font, '+-=|').then(() => install(el, true), () => install(el, true))
        return
    }
    // the key records whether the face was loaded: fallback tiles are redrawn once the real face
    // arrives (its key differs), yet a permanently missing face is not redrawn on every call
    const key = installKey(tileCacheKey(m.family, m.size, m.cellH, dpr, m.pitch, m.line), ready)
    if (key === installedOn.get(el)?.key) return
    const known = drawn.get(key)
    if (known) return setTiles(el, key, known)
    const joined = m.line === 'joined'

    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.font = `400 ${m.size * dpr}px ${m.family}`
    const ch = ctx.measureText('-').width / dpr
    // the ink of each glyph read the way the eye (and the story probe) reads it: the pixels it
    // paints at half alpha or more, drawn at a WHOLE-pixel origin and baseline. TextMetrics' box is
    // fractional and lands a device pixel off the painted ink, which is how a `|` once touched the
    // `+` at one end of a run and not the other. The sprite draws at whole origins too, so every
    // glyph paints exactly as it was measured.
    const scratch = document.createElement('canvas')
    const sctx = scratch.getContext('2d', { willReadFrequently: true })
    if (!sctx) return
    const bw = Math.max(1, Math.round(ch * dpr))
    const baseline = Math.ceil(m.size * dpr * 2)
    const ox = bw
    scratch.width = bw * 3
    scratch.height = baseline * 2
    const setup = (c: CanvasRenderingContext2D) => {
        // (re)sizing a canvas resets its state
        c.font = `400 ${m.size * dpr}px ${m.family}`
        c.textBaseline = 'alphabetic'
        c.textAlign = 'left'
        ;(c as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none'
        c.fillStyle = '#000'
    }
    setup(sctx)
    const inkOf = (g: string) => {
        sctx.clearRect(0, 0, scratch.width, scratch.height)
        sctx.fillText(g, ox, baseline)
        const { data, width, height } = sctx.getImageData(0, 0, scratch.width, scratch.height)
        return readInk((x, y) => data[(y * width + x) * 4 + 3]!, width, height, ox, baseline)
    }
    const plus = inkOf('+')
    const pipe = inkOf('|')
    const dash = inkOf('-')
    const heavy = inkOf('=')
    const typed = typedGlyphs(plus, pipe, heavy, bw)
    /** One css pixel, on device pixels: every stroke drawn here is this thick. */
    const t = Math.max(1, Math.round(dpr))
    // a `+` that cannot be typed is two strokes as long as most of a cell, crossing in their middle
    const arm = 2 * Math.round(bw * 0.35) + t
    const cross = typed.plus ? plus : { ...plus, w: arm, h: arm, stem: arm / 2, bar: arm / 2 }
    const g = joined
        ? joinedGeometry(ch, dpr, m.pitch)
        : tileGeometry(ch, { dashW: dashLength(dash.w, bw) / dpr, plusW: cross.w / dpr, plusH: cross.h / dpr }, dpr, m.pitch)
    const { pitch, cx, cy } = g
    const colX = [0, cx, cx + pitch]
    const rowY = [0, cy, cy + pitch]
    canvas.width = cx * 2 + pitch
    canvas.height = cy * 2 + pitch
    setup(ctx)
    // the `+`'s stem and crossbar on its corner tile's centre; `-`/`=`/`|` sit on those, not on where
    // the face would set them
    const plusL = Math.floor(cx / 2 - cross.stem)
    const plusT = Math.floor(cy / 2 - cross.bar)
    const stemX = plusL + cross.stem
    const barY = plusT + cross.bar
    // the `|` ink centred on the `+` stem, and on the side tile's centre y — then cropped to ONE dash
    const pipeL = Math.round(stemX - pipe.w / 2)
    const pipeY = Math.floor((pitch - pipe.h) / 2) - pipe.top
    const d0 = dashOffset(pitch, g.dash)
    const draw = (glyph: string, col: number, row: number) => {
        const x = colX[col]!
        const y = rowY[row]!
        if (glyph === '+') {
            if (typed.plus) return ctx.fillText('+', x + plusL - plus.left, y + plusT - plus.top)
            ctx.fillRect(x + plusL, y + Math.round(barY - t / 2), arm, t)
            return ctx.fillRect(x + Math.round(stemX - t / 2), y + plusT, t, arm)
        }
        // the `-` as one solid CSS pixel: the glyph's own antialiased stroke smears across extra
        // half-lit rows, and every lone dashed line (ui/DashRule) is a crisp 1px
        if (glyph === '-') return ctx.fillRect(x + d0, y + Math.round(barY - t / 2), g.dash, t)
        ctx.save()
        ctx.beginPath()
        if (glyph === '|') {
            // the font's own stem, just a dash-long piece of it: same thickness, same ink
            ctx.rect(x, y + g.dashVOffset, cx, g.dashV)
            ctx.clip()
            if (typed.pipe && pipe.h >= g.dashV) ctx.fillText('|', x + pipeL - pipe.left, y + pipeY)
            else ctx.fillRect(x + Math.round(stemX - t / 2), y + g.dashVOffset, t, g.dashV)
        } else {
            // an `=` is held to the dash's length (both strokes)
            ctx.rect(x + d0, y, g.dash, cy)
            ctx.clip()
            if (typed.heavy)
                ctx.fillText(glyph, x + Math.floor((pitch - heavy.w) / 2) - heavy.left, y + Math.round(barY - heavy.h / 2) - heavy.top)
            else
                for (const at of [barY - t * 1.5, barY + t * 1.5]) ctx.fillRect(x + d0, y + Math.round(at - t / 2), g.dash, t)
        }
        ctx.restore()
    }

    const out: Tiles = new Map()
    const needsTiles = typeof CSS !== 'undefined' && !CSS.supports('-webkit-mask-box-image-source', 'none')
    for (const k of EDGE_KEYS) {
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        if (joined) for (const rect of strokeRects(k, g, dpr)) ctx.fillRect(...rect)
        else
            spriteGlyphs(k).forEach((glyph, i) => {
                if (glyph) draw(glyph, i % 3, Math.floor(i / 3))
            })
        out.set(spriteVar(k), `url(${canvas.toDataURL('image/png')})`)
        // Engines without `-webkit-mask-box-image` (Firefox) build the nine-slice from separate mask
        // layers instead (AsciiCellEdges.module.css), so they need each glyph as its own tile: the
        // `+` corner, the `-` and `=` runs and the `|` side, cut from the sprites that hold them.
        if (needsTiles && (k === '1111' || k === '2020' || (joined && k === '2121'))) {
            const cut = (name: string, x: number, y: number, w: number, h: number) => {
                const t = document.createElement('canvas')
                t.width = w
                t.height = h
                t.getContext('2d')?.putImageData(ctx.getImageData(x, y, w, h), 0, 0)
                out.set(`--ascii-tile-${name}`, `url(${t.toDataURL('image/png')})`)
            }
            if (k === '1111') {
                cut('plus', 0, 0, cx, cy)
                cut('dash', cx, 0, pitch, cy)
                cut('pipe', 0, cy, cx, pitch)
            } else if (k === '2020') cut('heavy', cx, 0, pitch, cy)
            // a stroke's right side and heavy corners are their own tiles; a glyph's are the same `+`
            if (joined && k === '1111') {
                cut('plus-r', cx + pitch, 0, cx, cy)
                cut('pipe-r', cx + pitch, cy, cx, pitch)
            } else if (joined && k === '2121') {
                cut('heavy-l', 0, 0, cx, cy)
                cut('heavy-r', cx + pitch, 0, cx, cy)
            }
        }
    }
    // a glyph's right side and heavy corners are its left ones: a joined theme's must not stay behind
    if (!joined) for (const name of ['plus-r', 'pipe-r', 'heavy-l', 'heavy-r']) out.set(`--ascii-tile-${name}`, null)
    // Firefox's side layers stop at the corner tiles; joined, a side with no corner runs on to the edge
    if (joined) out.set('--ascii-side-end', `${g.cssH / 2 - 1}px`)
    else out.set('--ascii-side-end', null)
    out.set('--ascii-tile-w', `${g.cssW}px`)
    out.set('--ascii-corner-w', `${g.cssCornerW}px`)
    out.set('--ascii-tile-h', `${g.cssH}px`)
    out.set('--ascii-pitch', `${g.cssPitch}px`)
    // the `-` ink's length: ui/DashRule (menu dividers and every lone dashed line) repeats it at
    // --ascii-pitch so it reads exactly like a table's dashes
    out.set('--ascii-dash', `${g.dash / dpr}px`)
    // the shortest typed row: two corner halves + one dash pitch — a row this tall gets exactly one
    out.set('--ascii-row-h', `${g.cssH + g.cssPitch}px`)
    out.set('--ascii-slice-x', String(cx))
    out.set('--ascii-slice-y', String(cy))
    drawn.set(key, out)
    if (drawn.size > MAX_DRAWN) drawn.delete(drawn.keys().next().value!)
    setTiles(el, key, out)
    if (el === document.documentElement) markInstalled()
}

/** Draw the tiles of `el`'s own theme on it, and keep them in step until the returned release. */
export function wearAsciiTiles(el: HTMLElement): () => void {
    scopes.add(el)
    return () => {
        scopes.delete(el)
        for (const name of installedOn.get(el)?.tiles.keys() ?? []) el.style.removeProperty(name)
        installedOn.delete(el)
    }
}

/** Resolves once `el`'s own tiles are drawn in the font it has now. */
export async function whenTilesOf(el: Element): Promise<void> {
    await whenAsciiGlyphTilesInstalled()
    if (!(el instanceof HTMLElement) || !scopes.has(el)) return
    const m = readMetrics(el)
    await document.fonts.load(`400 ${m.size}px ${m.family}`, '+-=|').catch(() => {})
    install(el, true)
}

/** Rasterise and install the sprites for the current font / size / cell height / dpr, once the
 *  UI font has loaded. Idempotent and cheap when nothing in the key changed; a no-op outside the
 *  DOM. Re-runs from settingsCssVars.ts's setCssVars (which every surface routes through), from
 *  the fonts `loadingdone` event, and from a resolution watcher — a devicePixelRatio change (the
 *  window moved between a 2x and a 1x display, or the app zoom in zoom.ts) fires no event of its
 *  own, but a `(resolution: <dpr>dppx)` media query stops matching, and `install()` re-keys on dpr. */
export function refreshAsciiGlyphTiles(): void {
    if (typeof document === 'undefined' || typeof window === 'undefined' || !document.fonts) return
    if (!listening) {
        listening = true
        document.fonts.addEventListener('loadingdone', () => refreshAsciiGlyphTiles())
        const watchDpr = () => {
            window
                .matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
                .addEventListener('change', () => { refreshAsciiGlyphTiles(); watchDpr() }, { once: true })
        }
        watchDpr()
    }
    if (scheduled) return
    scheduled = true
    document.fonts.ready.then(() => {
        scheduled = false
        install(document.documentElement)
        for (const el of scopes) install(el)
    })
}
