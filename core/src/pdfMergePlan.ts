// core/src/pdfMergePlan.ts
// Plan merging a newer version of a PDF into the one in the vault: which old page each newer page is
// (the same page scanned again, edited or not), which newer pages are new, and which old pages the
// newer version lacks. Pure: it takes each page's ink map (pdfMerge.ts draws them) and returns the
// merged order.

/** One page of the merged PDF, in order. Page numbers are 0-based. Every page the newer version has
 *  takes its picture from the newer version; `page` names the old page whose marks (and, when kept,
 *  text) it takes. */
export type MergeStep =
    | { kind: 'keep'; page: number; from: number } // the same page, nothing written since: the newer picture, keeping the old page's text and marks
    | { kind: 'update'; page: number; from: number } // the same page written on, or the page in its place: the newer picture and the old page's marks, its text read again
    | { kind: 'add'; from: number } // only the newer version has it
    | { kind: 'only'; page: number } // only the vault's copy has it: kept where it was

/** What matches the pages: the ink comparison in this module, or an agent backend reading both PDFs
 *  (pdfMergeAi.ts). */
export const MERGE_METHODS = ['algorithm', 'ai'] as const
export type MergeMethod = (typeof MERGE_METHODS)[number]

/** `v` as a method; anything else reads as the default, the algorithm. */
export const asMergeMethod = (v: unknown): MergeMethod => ((MERGE_METHODS as readonly unknown[]).includes(v) ? (v as MergeMethod) : 'algorithm')

/** Side of a page's ink map: INK_W x INK_H cells, each the mean ink of its area, the page stretched
 *  to fill it. */
export const INK_W = 40
export const INK_H = 60

/** How two pages compare: `same`, how alike their ink is once the newer page is moved and scaled onto
 *  the old one (a correlation, -1..1); `added`, the largest patch of ink the newer page has where the
 *  old one has none, after that move (mean ink of a 3 x 3 cell patch, 0..1). */
export type PageMatch = { same: number; added: number }

/** The cut above which two pages can be the same page scanned again, and the added ink at which the
 *  same page counts as written on. Fit by `bench/pdfMergeFit.ts` on a 59-page scanned notebook, each
 *  page scanned again by simulation (cropped, turned, greyer or cleaner, re-encoded), the 17 pages
 *  with room left under their writing scanned again with one more line written there, and a real
 *  pair of versions of a pocket book whose pages are known (8 pages, 15 newer, half-empty pages on
 *  both sides). SAME_MIN is the lowest likeness any page showed against itself (0.623, a pocket book
 *  page whose newer export frames it differently; it scores the same with the shadow across its foot
 *  taken out of its ink); 1 of the pocket book's 114 pairs of different pages reaches it. ADDED_MIN is
 *  the cut with the fewest pages on the wrong side (0.091): one rescan reads as written on (the edge
 *  of the page beneath showing as a dark band across the foot, 0.20) and one one-line page reads as
 *  untouched (0.05). Held out, a newer export of the same pocket book (17 pages, one page written on)
 *  plans right: its 7 untouched pages show 0.020 to 0.067 added ink, the written one 0.225. */
export const SAME_MIN = 0.623
export const ADDED_MIN = 0.091
/** The likeness at which one page alike, with no second page alike in order beside it, is still the same
 *  page scanned again: a newer copy holding the pages written since plus one page rescanned after it
 *  changed. Fit by `bench/pdfMergeFit.ts` over every pair of different pages it measures: each page of
 *  the scanned notebook against every other page's rescan (up to 0.721, a page with a dark band across
 *  its foot), and the pocket book pair's different pages; halfway to the lowest same-page likeness
 *  above that. 1 of the 64 same pages falls under it. Held out, a newer pocket book export of four new
 *  pages plus one page rescanned with its lines crossed out (likeness 0.768) plans that page as
 *  updated in place, with a pair of different pages at 0.675 left apart. */
export const LONE_MIN = 0.731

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
 *  likeness two pages are judged by. Paper blank on either page is left out: two half-empty pages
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

/** How newer page `b` compares with old page `a` (ink maps from pdfMerge.ts's `pageInk`). */
export function pageMatch(a: ArrayLike<number>, b: ArrayLike<number>): PageMatch {
    if (a.length !== N || b.length !== N) return { same: 0, added: 1 }
    const sa = soften(a)
    const sb = soften(b)
    const buf = new Float32Array(N)
    let best: Move = { sx: 1, sy: 1, dx: 0, dy: 0 }
    let bestR = -2
    // the coarse pass places the page by the whole page, where ink against paper counts against a
    // move; the finer passes settle it by the ink alone, the likeness it is then judged by
    let score = correlation
    const tryMove = (m: Move) => {
        const r = score(sa, moved(sb, m, buf))
        if (r > bestR) {
            bestR = r
            best = m
        }
    }
    for (const sx of COARSE_SCALE)
        for (const sy of COARSE_SCALE) for (const dx of COARSE_SHIFT) for (const dy of COARSE_SHIFT) tryMove({ sx, sy, dx, dy })
    const c = best
    score = inkCorrelation
    bestR = -2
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
    return { same: bestR, added }
}

/** Old pages the newer version has no counterpart for (not in `used`) stay after the page they followed:
 *  each becomes an `only` step spliced in after the step holding the old page before it. */
function placeOnly(steps: MergeStep[], used: ReadonlySet<number>, oldCount: number): void {
    const holds = (s: MergeStep, i: number) => s.kind !== 'add' && s.page === i
    for (let i = 0; i < oldCount; i++) {
        if (used.has(i)) continue
        const after = i === 0 ? -1 : steps.findIndex(s => holds(s, i - 1))
        steps.splice(after + 1, 0, { kind: 'only', page: i })
    }
}

/** What a matcher says of one newer page: the old page it is (0-based), or none, and whether it has
 *  anything the old page does not. */
export type PageAnswer = { old: number | null; changed: boolean }

/** The merged order from a matcher's answers, `answers[j]` being newer page j (pdfMergeAi.ts). The steps
 *  follow the newer version: a match unchanged is kept, changed is updated, none is added; every old page
 *  nobody matched stays after the page it followed. Nothing pairs by position. An answer that names an
 *  old page twice or one that does not exist throws: a page would be lost. */
export function planFromMatches(answers: PageAnswer[], oldCount: number): MergeStep[] {
    const used = new Set<number>()
    const steps: MergeStep[] = answers.map((a, j) => {
        if (a.old === null) return { kind: 'add', from: j }
        if (!Number.isInteger(a.old) || a.old < 0 || a.old >= oldCount) throw new Error(`no old page ${a.old} (there are ${oldCount})`)
        if (used.has(a.old)) throw new Error(`old page ${a.old} is matched twice`)
        used.add(a.old)
        return { kind: a.changed ? 'update' : 'keep', page: a.old, from: j }
    })
    placeOnly(steps, used, oldCount)
    return steps
}

/** The merged order, given `match[i][j]`, how new page j compares with old page i. The pages that are
 *  the same page scanned again (`same` at least `sameMin`) are lined up in order, the best-matching
 *  order winning; each is kept, or updated when it has `addedMin` or more new ink. Between two of
 *  them the remaining old and new pages pair up by position as updates, extra new pages are added
 *  there, and extra old pages stay after the page they followed. A page left over on both sides that
 *  is the same page moved elsewhere takes its old page at its new place. Fewer than two pages alike
 *  in order is no run of pages in common: only a page alike past `loneMin` takes its old page's
 *  place, nothing pairs by position, every other old page stays and the other newer pages are added
 *  after them. The order follows the newer version. */
export function planMerge(
    match: PageMatch[][],
    newCount: number,
    cuts: { sameMin?: number; addedMin?: number; loneMin?: number } = {},
): MergeStep[] {
    const sameMin = cuts.sameMin ?? SAME_MIN
    const addedMin = cuts.addedMin ?? ADDED_MIN
    const loneMin = cuts.loneMin ?? LONE_MIN
    const oldCount = match.length
    const at = (i: number, j: number) => match[i]?.[j] ?? { same: -1, added: 1 }
    const gain = (i: number, j: number) => {
        const s = at(i, j).same
        return s >= sameMin ? s - sameMin + 1e-3 : -1
    }

    // The order of matches with the most total likeness (a weighted longest common subsequence).
    const best: number[][] = Array.from({ length: oldCount + 1 }, () => new Array<number>(newCount + 1).fill(0))
    for (let i = oldCount - 1; i >= 0; i--)
        for (let j = newCount - 1; j >= 0; j--) {
            const g = gain(i, j)
            best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, g > 0 ? best[i + 1]![j + 1]! + g : -Infinity)
        }
    let anchors: [number, number][] = []
    for (let i = 0, j = 0; i < oldCount && j < newCount;) {
        const g = gain(i, j)
        if (g > 0 && best[i]![j] === best[i + 1]![j + 1]! + g) anchors.push([i++, j++])
        else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++
        else j++
    }
    // One page alike is not a run of pages in common: two half-empty pages with a few lines at the top
    // can look alike page to page, and a lone match would pull every page around it into place as an
    // update. Two copies of one notebook share a run of pages. A page alike past `loneMin`, beyond any
    // two different pages, is still that page: a newer copy of the pages written since that carries
    // one page rescanned after it changed. It takes its old page's place and pulls nothing with it.
    const lone: [number, number][] = []
    if (anchors.length < 2) {
        anchors = []
        const strong: [number, number, number][] = []
        for (let i = 0; i < oldCount; i++)
            for (let j = 0; j < newCount; j++) if (at(i, j).same >= loneMin) strong.push([at(i, j).same, i, j])
        strong.sort((a, b) => b[0] - a[0])
        const takenOld = new Set<number>()
        const takenNew = new Set<number>()
        for (const [, i, j] of strong) {
            if (takenOld.has(i) || takenNew.has(j)) continue
            takenOld.add(i)
            takenNew.add(j)
            lone.push([i, j])
        }
    }

    const oldOf = new Array<number | null>(newCount).fill(null) // the old page a new page is, matched
    const pairOf = new Array<number | null>(newCount).fill(null) // the old page a new page takes the place of
    const usedOld = new Set<number>()
    for (const [i, j] of [...anchors, ...lone]) {
        oldOf[j] = i
        usedOld.add(i)
    }
    // Between consecutive matches, pair the leftovers by position, counted from the match they follow.
    // Before the first match there is only the match after them, so they count back from it: a newer
    // copy that starts a few pages later pairs its first page with the old page just before the match,
    // not with the old first page. With no match at all nothing pairs.
    const bounds: [number, number][] = [[-1, -1], ...anchors, [oldCount, newCount]]
    for (let k = 0; k + 1 < bounds.length; k++) {
        const [i0, j0] = bounds[k]!
        const [i1, j1] = bounds[k + 1]!
        const olds: number[] = []
        for (let i = i0 + 1; i < i1; i++) olds.push(i)
        const news: number[] = []
        for (let j = j0 + 1; j < j1; j++) news.push(j)
        // with no page in common nothing pairs: the newer pages are added after the old ones
        if (anchors.length === 0) break
        const fromEnd = k === 0
        const pairs = Math.min(olds.length, news.length)
        for (let n = 0; n < pairs; n++) {
            const o = fromEnd ? olds[olds.length - pairs + n]! : olds[n]!
            const j = fromEnd ? news[news.length - pairs + n]! : news[n]!
            pairOf[j] = o
            usedOld.add(o)
        }
    }
    // Pages left over on both sides that are the same page moved: matched one to one, closest first.
    const loose: [number, number, number][] = []
    for (let i = 0; i < oldCount && anchors.length > 0; i++)
        if (!usedOld.has(i))
            for (let j = 0; j < newCount; j++)
                if (oldOf[j] === null && pairOf[j] === null && gain(i, j) > 0) loose.push([at(i, j).same, i, j])
    loose.sort((a, b) => b[0] - a[0])
    for (const [, i, j] of loose) {
        if (usedOld.has(i) || oldOf[j] !== null) continue
        oldOf[j] = i
        usedOld.add(i)
    }

    const steps: MergeStep[] = []
    for (let j = 0; j < newCount; j++) {
        const same = oldOf[j]
        const pair = pairOf[j]
        if (same !== null && same !== undefined)
            steps.push({
                kind: at(same, j).added < addedMin ? 'keep' : 'update',
                page: same,
                from: j,
            })
        else if (pair !== null && pair !== undefined) steps.push({ kind: 'update', page: pair, from: j })
        else steps.push({ kind: 'add', from: j })
    }
    placeOnly(steps, usedOld, oldCount)
    return steps
}
