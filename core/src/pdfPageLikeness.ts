// core/src/pdfPageLikeness.ts
// How alike two drawn PDF pages are, for lining up two versions of a PDF (pdfMergePlan.ts): whether the
// old page's writing is found again on the newer one, stroke for stroke, and what the newer page has
// that the old one does not. Pure: pdfMerge.ts draws the pages.

/** Side of a page's ink map: INK_W x INK_H cells, each the mean ink of its area, the page stretched
 *  to fill it. */
export const INK_W = 40
export const INK_H = 60
/** Dots of the detail map to one cell of the ink map, each way. */
const DOTS = 5
export const DETAIL_W = INK_W * DOTS
export const DETAIL_H = INK_H * DOTS

/** One drawn page: `ink`, the coarse map that lines two pages up, and `detail`, the same drawing at
 *  DETAIL_W x DETAIL_H, fine enough to tell one line of handwriting from another, both 0 for paper.
 *  `exact` is the same for two pages drawn the same to the pixel; `blank` is a page of one colour, with
 *  not one mark on it however pale. */
export type PageLook = { ink: Float32Array; detail: Float32Array; exact: string; blank: boolean }

const N = INK_W * INK_H

/** `a` softened by a 3 x 3 box: a stroke a cell away still overlaps. */
function soften(a: ArrayLike<number>): Float32Array {
    const o = new Float32Array(N)
    for (let y = 0; y < INK_H; y++)
        for (let x = 0; x < INK_W; x++) {
            let s = 0
            let c = 0
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx
                    const yy = y + dy
                    if (xx >= 0 && xx < INK_W && yy >= 0 && yy < INK_H) {
                        s += a[yy * INK_W + xx]!
                        c++
                    }
                }
            o[y * INK_W + x] = s / c
        }
    return o
}

/** `a` grown by one cell: ink a cell away from a stroke still counts as the stroke. */
function grow(a: ArrayLike<number>): Float32Array {
    const o = new Float32Array(N)
    for (let y = 0; y < INK_H; y++)
        for (let x = 0; x < INK_W; x++) {
            let m = 0
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx
                    const yy = y + dy
                    if (xx >= 0 && xx < INK_W && yy >= 0 && yy < INK_H) m = Math.max(m, a[yy * INK_W + xx]!)
                }
            o[y * INK_W + x] = m
        }
    return o
}

type Move = { sx: number; sy: number; dx: number; dy: number }

/** `b` sampled as if scaled by (sx, sy) about its centre and shifted by (dx, dy) cells, read
 *  between cells by bilinear interpolation so a half-cell shift lines strokes up too. */
function moved(b: ArrayLike<number>, m: Move, out: Float32Array): Float32Array {
    const cell = (x: number, y: number) => (x >= 0 && x < INK_W && y >= 0 && y < INK_H ? b[y * INK_W + x]! : 0)
    for (let y = 0; y < INK_H; y++) {
        const fy = (y - INK_H / 2) * m.sy + INK_H / 2 + m.dy
        const y0 = Math.floor(fy)
        const ty = fy - y0
        for (let x = 0; x < INK_W; x++) {
            const fx = (x - INK_W / 2) * m.sx + INK_W / 2 + m.dx
            const x0 = Math.floor(fx)
            const tx = fx - x0
            out[y * INK_W + x] =
                (cell(x0, y0) * (1 - tx) + cell(x0 + 1, y0) * tx) * (1 - ty) +
                (cell(x0, y0 + 1) * (1 - tx) + cell(x0 + 1, y0 + 1) * tx) * ty
        }
    }
    return out
}

/** How alike `a` and `b` are over the whole page (a correlation, -1..1): ink on one page where the
 *  other has paper counts against them, so it is what lines a newer page up with an old one. */
function correlation(a: Float32Array, b: Float32Array): number {
    let ma = 0
    let mb = 0
    for (let i = 0; i < N; i++) {
        ma += a[i]!
        mb += b[i]!
    }
    ma /= N
    mb /= N
    let ab = 0
    let aa = 0
    let bb = 0
    for (let i = 0; i < N; i++) {
        const da = a[i]! - ma
        const db = b[i]! - mb
        ab += da * db
        aa += da * da
        bb += db * db
    }
    if (aa < 1e-9 && bb < 1e-9) return 1 // two blank pages
    if (aa < 1e-9 || bb < 1e-9) return 0
    return ab / Math.sqrt(aa * bb)
}

/** How alike `a` and `b` are where both pages have ink, once lined up (a correlation, -1..1): the
 *  fine fit of one page on the other. Paper blank on either page is left out: two half-empty pages
 *  agree on most of their paper whatever is written on them, which made any two of them look like
 *  the same page. With no cell inked on both, two blank pages are alike and a blank page is unlike a
 *  written one. */
function inkCorrelation(a: Float32Array, b: Float32Array): number {
    let n = 0
    let ma = 0
    let mb = 0
    let blankA = true
    let blankB = true
    for (let i = 0; i < N; i++) {
        if (a[i]! > 0) blankA = false
        if (b[i]! > 0) blankB = false
        if (a[i]! > 0 && b[i]! > 0) {
            n++
            ma += a[i]!
            mb += b[i]!
        }
    }
    if (n === 0) return blankA && blankB ? 1 : 0
    ma /= n
    mb /= n
    let ab = 0
    let aa = 0
    let bb = 0
    for (let i = 0; i < N; i++) {
        if (!(a[i]! > 0 && b[i]! > 0)) continue
        const da = a[i]! - ma
        const db = b[i]! - mb
        ab += da * db
        aa += da * da
        bb += db * db
    }
    if (aa < 1e-12 || bb < 1e-12) return aa < 1e-12 && bb < 1e-12 ? 1 : 0
    return ab / Math.sqrt(aa * bb)
}

/** A page scanned again comes out cropped and framed a little differently: these are the scales
 *  and shifts tried, a coarse pass, a finer one around its best, and a half-cell one around that. */
const COARSE_SCALE = [0.92, 1, 1.08]
const COARSE_SHIFT = [-4, -2, 0, 2, 4]
const COARSE: Move[] = COARSE_SCALE.flatMap(sx =>
    COARSE_SCALE.flatMap(sy => COARSE_SHIFT.flatMap(dx => COARSE_SHIFT.map(dy => ({ sx, sy, dx, dy })))),
)
const STILL: Move = { sx: 1, sy: 1, dx: 0, dy: 0 }

/** Side of a block of the old page looked up on the newer one, in dots: a word or two of handwriting. */
const BLOCK = 25
const BLOCK_N = BLOCK * BLOCK
/** How far from its expected place a block is looked for, in dots, and the step of the first pass. */
const REACH = 8
const STEP = 2
/** Share of a block that must be inked for it to say anything; a page with no block that full (a single
 *  word) is judged by the blocks it has over the second share. */
const FULL = 0.1
const SPARSE = 0.02

/** A block of a page: its corner, its dots less their mean, and the length of that. */
type Block = { x: number; y: number; dots: Float32Array; size: number }

function blocksOver(detail: Float32Array, share: number): Block[] {
    const out: Block[] = []
    for (let y = 0; y + BLOCK <= DETAIL_H; y += BLOCK)
        for (let x = 0; x + BLOCK <= DETAIL_W; x += BLOCK) {
            const dots = new Float32Array(BLOCK_N)
            let sum = 0
            let inked = 0
            for (let v = 0; v < BLOCK; v++)
                for (let u = 0; u < BLOCK; u++) {
                    const d = detail[(y + v) * DETAIL_W + x + u]!
                    dots[v * BLOCK + u] = d
                    sum += d
                    if (d > 0.05) inked++
                }
            if (inked < BLOCK_N * share) continue
            let square = 0
            for (let i = 0; i < BLOCK_N; i++) {
                dots[i] = dots[i]! - sum / BLOCK_N
                square += dots[i]! * dots[i]!
            }
            if (square > 1e-6) out.push({ x, y, dots, size: Math.sqrt(square) })
        }
    return out
}

/** How closely `block` matches the newer page's dots with its corner at (ox, oy) (a correlation);
 *  dots past the page's edge are paper. */
function blockAt(block: Block, detail: Float32Array, ox: number, oy: number): number {
    let sum = 0
    let square = 0
    let both = 0
    const u0 = Math.max(0, -ox)
    const u1 = Math.min(BLOCK, DETAIL_W - ox)
    for (let v = Math.max(0, -oy); v < Math.min(BLOCK, DETAIL_H - oy); v++) {
        const row = (oy + v) * DETAIL_W + ox
        for (let u = u0; u < u1; u++) {
            const d = detail[row + u]!
            sum += d
            square += d * d
            both += d * block.dots[v * BLOCK + u]!
        }
    }
    const spread = square - (sum * sum) / BLOCK_N
    return spread < 1e-3 ? 0 : both / (block.size * Math.sqrt(spread))
}

/** The mean, over the old page's blocks, of the closest match each has on the newer page near where
 *  `m` puts it. */
function found(blocks: Block[], detail: Float32Array, m: Move): number {
    const half = BLOCK / 2
    let total = 0
    for (const b of blocks) {
        const x = Math.round((((b.x + half) / DOTS - INK_W / 2) * m.sx + INK_W / 2 + m.dx) * DOTS - half)
        const y = Math.round((((b.y + half) / DOTS - INK_H / 2) * m.sy + INK_H / 2 + m.dy) * DOTS - half)
        let best = 0
        let bx = x
        let by = y
        for (let dy = -REACH; dy <= REACH; dy += STEP)
            for (let dx = -REACH; dx <= REACH; dx += STEP) {
                const r = blockAt(b, detail, x + dx, y + dy)
                if (r > best) [best, bx, by] = [r, x + dx, y + dy]
            }
        let near = best
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) if (dx || dy) near = Math.max(near, blockAt(b, detail, bx + dx, by + dy))
        total += near
    }
    return total / blocks.length
}

/** A page readied as the old side of a comparison, and as the newer one: what each is compared by,
 *  worked out once however many pages it meets. */
export type OldPage = { soft: Float32Array; blocks: Block[] }
export type NewPage = { detail: Float32Array; moves: Float32Array[] }
export const oldPage = (p: PageLook): OldPage => {
    const full = blocksOver(p.detail, FULL)
    return { soft: soften(p.ink), blocks: full.length ? full : blocksOver(p.detail, SPARSE) }
}
export const newPage = (p: PageLook): NewPage => {
    const soft = soften(p.ink)
    return { detail: p.detail, moves: COARSE.map(m => moved(soft, m, new Float32Array(N))) }
}

/** How much of old page `a` is found again on newer page `b` (0..1): each block of its writing looked
 *  up near where the newer page, lined up with the old one, should hold it. Writing added since leaves
 *  it as it is, and two pages that only have their lines in the same places score low, because the
 *  strokes differ. The page is looked up as it stands and lined up by its ink, in the `tries` ways that
 *  line it up best: a page since filled with writing, or scanned with a shadow across its foot, lines
 *  up wrongly by its ink alone. A page with nothing on it is found nowhere (0). */
export function pageLikeness(a: OldPage, b: NewPage, tries = 1): number {
    if (a.blocks.length === 0) return 0
    const best = COARSE.map((m, k) => ({ m, r: correlation(a.soft, b.moves[k]!) }))
        .sort((x, y) => y.r - x.r)
        .slice(0, tries)
    return best.reduce((most, { m }) => Math.max(most, found(a.blocks, b.detail, m)), found(a.blocks, b.detail, STILL))
}

/** The largest patch of ink newer page `b` has where old page `a` has none, once `b` is moved and scaled
 *  onto `a` (mean ink of a 3 x 3 cell patch, 0..1). Takes the two pages' ink maps. */
export function addedInk(a: ArrayLike<number>, b: ArrayLike<number>): number {
    if (a.length !== N || b.length !== N) return 1
    const sa = soften(a)
    const sb = soften(b)
    const buf = new Float32Array(N)
    let best = STILL
    let bestR = -2
    // the coarse pass places the page by the whole page, where ink against paper counts against a
    // move; the finer passes settle it by the ink alone
    let score = correlation
    const tryMove = (m: Move) => {
        const r = score(sa, moved(sb, m, buf))
        if (r > bestR) {
            bestR = r
            best = m
        }
    }
    // first, so a page with nothing to line up by stays where it is
    tryMove(STILL)
    for (const m of COARSE) tryMove(m)
    const c = best
    score = inkCorrelation
    bestR = -2
    tryMove(c)
    for (const ex of [-0.04, 0, 0.04])
        for (const ey of [-0.04, 0, 0.04])
            for (const ox of [-1, 0, 1])
                for (const oy of [-1, 0, 1])
                    tryMove({
                        sx: c.sx + ex,
                        sy: c.sy + ey,
                        dx: c.dx + ox,
                        dy: c.dy + oy,
                    })
    const f = best
    for (const ex of [-0.02, 0, 0.02])
        for (const ey of [-0.02, 0, 0.02])
            for (const ox of [-0.5, 0, 0.5])
                for (const oy of [-0.5, 0, 0.5])
                    tryMove({
                        sx: f.sx + ex,
                        sy: f.sy + ey,
                        dx: f.dx + ox,
                        dy: f.dy + oy,
                    })

    // ink the newer page has where the old one (grown a cell) has none, in its densest 3 x 3 patch
    const nb = moved(b, best, new Float32Array(N))
    const ga = grow(a)
    let added = 0
    for (let y = 1; y < INK_H - 1; y++)
        for (let x = 1; x < INK_W - 1; x++) {
            let s = 0
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const k = (y + dy) * INK_W + x + dx
                    s += Math.max(0, nb[k]! - ga[k]!)
                }
            added = Math.max(added, s / 9)
        }
    return added
}
