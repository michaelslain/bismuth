import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
    EDGE_KEYS,
    dashLength,
    edgeAttrs,
    edgeSelector,
    dashOffset,
    edgesKey,
    fitTiles,
    glyphOrigin,
    installKey,
    joinedGeometry,
    readInk,
    spriteGlyphs,
    spriteVar,
    strokeRects,
    tileCacheKey,
    tileGeometry,
    typedGlyphs,
    verticalDash,
    type PaintedInk,
    type Rect,
} from './asciiGlyphTiles'

describe('edgesKey', () => {
    test('defaults to top + left in rule weight', () => {
        expect(edgesKey(undefined, undefined, undefined)).toBe('1001')
    })
    test('orders top right bottom left and carries per-edge weight', () => {
        expect(edgesKey(['left', 'bottom', 'right', 'top'], 'rule', { bottom: 'heavy' })).toBe('1121')
        expect(edgesKey(['top', 'left'], 'heavy', { bottom: 'rule' })).toBe('2001')
        expect(edgesKey(['top', 'left', 'right'], undefined, { top: 'heavy' })).toBe('2101')
    })
    test('a weight on an undrawn edge draws nothing', () => {
        expect(edgesKey(['left'], 'heavy', { bottom: 'heavy' })).toBe('0001')
        expect(edgesKey([], undefined, undefined)).toBe('0000')
    })
})

describe('EDGE_KEYS', () => {
    test('covers every inked edge set once', () => {
        expect(EDGE_KEYS.length).toBe(35)
        expect(new Set(EDGE_KEYS).size).toBe(35)
        expect(EDGE_KEYS).not.toContain('0000')
        expect(EDGE_KEYS).toContain(edgesKey(['top', 'right', 'bottom', 'left'], 'heavy', undefined))
    })
})

describe('spriteGlyphs', () => {
    test('a corner is typed only where both of its edges are drawn', () => {
        expect(spriteGlyphs('1001')).toEqual(['+', '-', '', '|', '', '', '', '', ''])
        expect(spriteGlyphs('1121')).toEqual(['+', '-', '+', '|', '', '|', '+', '=', '+'])
        expect(spriteGlyphs('0010')).toEqual(['', '', '', '', '', '', '', '-', ''])
    })
})

describe('tileCacheKey', () => {
    test('changes with the line style, so a theme switch redraws', () => {
        const dashed = tileCacheKey('A', 12, 18, 2, 1)
        expect(tileCacheKey('A', 12, 18, 2, 1, 'dashed')).toBe(dashed)
        expect(tileCacheKey('A', 12, 18, 2, 1, 'joined')).not.toBe(dashed)
    })
    test('changes with font, size, cell height, dpr and dash pitch only', () => {
        const k = tileCacheKey('"Monaspace Xenon", monospace', 11.5, 18, 2)
        expect(tileCacheKey('"Monaspace Xenon", monospace', 11.5, 18, 2)).toBe(k)
        expect(tileCacheKey('Lora', 11.5, 18, 2)).not.toBe(k)
        expect(tileCacheKey('"Monaspace Xenon", monospace', 12, 18, 2)).not.toBe(k)
        expect(tileCacheKey('"Monaspace Xenon", monospace', 11.5, 20, 2)).not.toBe(k)
        expect(tileCacheKey('"Monaspace Xenon", monospace', 11.5, 18, 1)).not.toBe(k)
        expect(tileCacheKey('"Monaspace Xenon", monospace', 11.5, 18, 2, 3)).not.toBe(k)
    })
})

describe('installKey', () => {
    test('tiles drawn from a fallback face are redrawn once the real face loads', () => {
        const base = tileCacheKey('"Monaspace Xenon", monospace', 11.5, 18, 2)
        // install() skips when key === installedKey: fallback first, then ready must NOT match
        const drawnFallback = installKey(base, false)
        const afterLoad = installKey(base, true)
        expect(afterLoad).not.toBe(drawnFallback)
        expect(afterLoad).toBe(base)
    })
    test('a permanently missing face keeps one stable fallback key (no redraw per call)', () => {
        const base = tileCacheKey('Lora', 12, 18, 1)
        expect(installKey(base, false)).toBe(installKey(base, false))
    })
    test('a different face never collides with another face fallback key', () => {
        expect(installKey(tileCacheKey('A', 12, 18, 1), false)).not.toBe(installKey(tileCacheKey('B', 12, 18, 1), false))
    })
})

describe('tileGeometry', () => {
    // Monaspace Xenon at 11.5px, dpr 2, as the face paints them: a 6px `-`, a 5.5 x 5.5px `+`
    const xenon = { dashW: 6, plusW: 5.5, plusH: 5.5 }
    test('bitmap is whole device pixels, painted 1:1', () => {
        const g = tileGeometry(7.13, xenon, 2)
        expect(g.bw).toBe(14)
        expect(g.cssW).toBe(7)
        expect(g.cssH).toBe(g.cy / 2)
        expect(g.cssCornerW).toBe(g.cx / 2)
        expect(g.cssPitch).toBe(g.pitch / 2)
        const t = tileGeometry(6.9, xenon, 3)
        expect(t.bw).toBe(21)
        expect(Math.abs(t.cssW - 6.9)).toBeLessThanOrEqual(0.5 / 3)
    })
    test('one dash, one pitch, one gap on both axes: a dash then a blank `ch` by default', () => {
        const g = tileGeometry(7.13, xenon, 2)
        expect(g.pitch).toBe(2 * g.bw)
        expect(g.dash).toBe(12)
        expect(g.gap).toBe(16)
        expect(g.gap).toBe(g.pitch - g.dash)
        // the pitch is the token's, in `ch` tiles
        expect(tileGeometry(7.13, xenon, 2, 3).pitch).toBe(3 * g.bw)
        expect(tileGeometry(7.13, xenon, 2, 1).gap).toBe(2)
    })
    test('a corner is the `+` ink + one gap each way, even, so + to first dash = one gap (+-1)', () => {
        for (const dpr of [1, 1.5, 2, 3])
            for (const ink of [xenon, { dashW: 4.2, plusW: 5, plusH: 6 }, { dashW: 5, plusW: 7, plusH: 7 }]) {
                const g = tileGeometry(7.13, ink, dpr)
                expect(g.cx % 2).toBe(0)
                expect(g.cy % 2).toBe(0)
                const d0 = dashOffset(g.pitch, g.dash)
                // + arm end to the corner tile edge, then the run tile's lead-in to its dash
                const plusW = Math.round(ink.plusW * dpr)
                const plusH = Math.round(ink.plusH * dpr)
                const across = [Math.floor((g.cx - plusW) / 2), g.cx - plusW - Math.floor((g.cx - plusW) / 2)]
                const down = [Math.floor((g.cy - plusH) / 2), g.cy - plusH - Math.floor((g.cy - plusH) / 2)]
                const tail = g.pitch - d0 - g.dash
                for (const lead of [...across, ...down])
                    for (const run of [d0, tail]) expect(Math.abs(lead + run - g.gap)).toBeLessThanOrEqual(1.5)
            }
        expect(tileGeometry(7.13, xenon, 2).cy).toBe(28)
    })
    test('never degenerate', () => {
        const g = tileGeometry(0.1, { dashW: 9, plusW: 0, plusH: 0 }, 1)
        expect(g.bw).toBeGreaterThanOrEqual(1)
        expect(g.gap).toBe(0)
        expect(g.dash).toBeLessThanOrEqual(g.pitch)
        expect(g.cx).toBeGreaterThanOrEqual(2)
        expect(g.cy).toBeGreaterThanOrEqual(2)
    })
})

describe('verticalDash (the `|` dash sits exactly between its two `+`)', () => {
    test('the gap above the dash equals the gap below it, at every dpr, font size and ink', () => {
        const seen = new Set<number>()
        for (const dpr of [1, 1.25, 1.5, 2, 2.5, 3])
            for (const ch of [6.1, 6.9, 7.13, 7.6])
                for (const ink of [
                    { dashW: 6, plusW: 5.5, plusH: 5.5 },
                    { dashW: 4.2, plusW: 5, plusH: 6 },
                    { dashW: 5, plusW: 7, plusH: 7 },
                    { dashW: 5, plusW: 5, plusH: 6 },
                ]) {
                    const g = tileGeometry(ch, ink, dpr)
                    const plusH = Math.round(ink.plusH * dpr)
                    const off = Math.floor((g.cy - plusH) / 2) // where install() places the `+` in its tile
                    const top = g.cy - off - plusH + g.dashVOffset
                    const bottom = g.pitch - g.dashVOffset - g.dashV + off
                    expect(top).toBe(bottom)
                    expect(g.dashV - g.dash).toBeGreaterThanOrEqual(0)
                    expect(g.dashV - g.dash).toBeLessThanOrEqual(1)
                    seen.add(g.dashV - g.dash)
                }
        // both outcomes occur: the window is lengthened exactly when the parities disagree
        expect([...seen].sort()).toEqual([0, 1])
    })
    test('the old floor offset was one device pixel off where the parities disagree (dpr 1: dash 5 in 14, + 6 in 16)', () => {
        // pre-fix: d0 = floor((14 - 5) / 2) = 4  =>  gaps 5 + 4 = 9 above, 5 + 5 = 10 below
        const old = { top: 16 - 5 - 6 + 4, bottom: 14 - 4 - 5 + 5 }
        expect(old.top).not.toBe(old.bottom)
        const v = verticalDash(14, 5, 16, 6)
        expect(v.len).toBe(6)
        expect(16 - 5 - 6 + v.offset).toBe(14 - v.offset - v.len + 5)
    })
    test('never longer than the pitch', () => {
        expect(verticalDash(5, 5, 8, 3).len).toBe(5)
    })
})

describe('dashOffset', () => {
    test('centres a dash in its pitch: half a gap each side (+-1)', () => {
        expect(dashOffset(28, 12)).toBe(8)
        expect(dashOffset(27, 12)).toBe(7)
        expect(dashOffset(10, 12)).toBe(0)
    })
})

describe('fitTiles', () => {
    test('a whole number of tiles, stretched by under 1/(2n)', () => {
        for (const room of [7, 50, 102.25, 145.75, 593, 600.4, 1000]) {
            const { n, pitch, stretch } = fitTiles(room, 7)
            expect(Number.isInteger(n)).toBe(true)
            expect(n * pitch).toBeCloseTo(room, 9)
            expect(Math.abs(stretch)).toBeLessThanOrEqual(1 / (2 * n) + 1e-9)
        }
    })
    test('never zero tiles', () => {
        expect(fitTiles(2, 7).n).toBe(1)
    })
})

describe('glyphOrigin', () => {
    test('puts the ink centre on the tile centre', () => {
        const ink = { left: -1, right: 6, ascent: 7, descent: -1 }
        const o = glyphOrigin(7, 18, ink)
        // ink x centre = origin + (right - left)/2 ; ink y centre = baseline + (descent - ascent)/2
        expect(o.x + (ink.right - ink.left) / 2).toBeCloseTo(3.5, 9)
        expect(o.y + (ink.descent - ink.ascent) / 2).toBeCloseTo(9, 9)
    })
})

describe('edgeAttrs (the data-edges / data-heavy contract)', () => {
    test('drawn edges in top right bottom left order, heavy ones separately', () => {
        expect(edgeAttrs('1001')).toEqual({ edges: 'top left', heavy: undefined })
        expect(edgeAttrs('1121')).toEqual({ edges: 'top right bottom left', heavy: 'bottom' })
        expect(edgeAttrs('2120')).toEqual({ edges: 'top right bottom', heavy: 'top bottom' })
        expect(edgeAttrs('0001')).toEqual({ edges: 'left', heavy: undefined })
    })
    test('every key has its own selector', () => {
        const sels = EDGE_KEYS.map(edgeSelector)
        expect(new Set(sels).size).toBe(EDGE_KEYS.length)
        expect(edgeSelector('1001')).toBe("[data-edges='top left']:not([data-heavy])")
        expect(edgeSelector('2001')).toBe("[data-edges='top left'][data-heavy='top']")
    })
})

describe('AsciiCellEdges.module.css', () => {
    test('the stylesheet has exactly one rule per key, wired to its sprite var', () => {
        const css = readFileSync(new URL('./AsciiCellEdges.module.css', import.meta.url), 'utf8')
        for (const k of EDGE_KEYS)
            expect(css).toContain(`.edges${edgeSelector(k)} { -webkit-mask-box-image-source: var(${spriteVar(k)},`)
        expect(css.split('\n').filter(l => l.startsWith('.edges[')).length).toBe(EDGE_KEYS.length)
    })
})

// faces at the sizes and device scales a frame is drawn at, with cells that are not whole pixels
const CHS = [6, 6.9, 7.13, 8, 9.6]
const DPRS = [1, 1.25, 1.5, 1.8, 2, 3]

const touches = (a: Rect, b: Rect) =>
    a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
const inked = (rects: Rect[], x: number, y: number) =>
    rects.some(([rx, ry, w, h]) => x >= rx && x < rx + w && y >= ry && y < ry + h)
const span = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)

describe('joinedGeometry', () => {
    test('a corner is one cell each way and a dash fills its pitch, in whole even device pixels', () => {
        for (const ch of CHS)
            for (const dpr of DPRS)
                for (const tiles of [1, 2]) {
                    const g = joinedGeometry(ch, dpr, tiles)
                    expect(g.dash).toBe(g.pitch)
                    expect(g.gap).toBe(0)
                    expect(g.dashV).toBe(g.pitch)
                    expect(g.dashVOffset).toBe(0)
                    expect(g.cx % 2).toBe(0)
                    expect(g.cy).toBe(g.cx)
                    expect(Math.abs(g.cx - Math.round(ch) * dpr)).toBeLessThanOrEqual(1)
                }
    })
})

describe('strokeRects (the joined style)', () => {
    const cases = CHS.flatMap(ch => DPRS.flatMap(dpr => [1, 2].map(tiles => ({ dpr, g: joinedGeometry(ch, dpr, tiles) }))))
    test('every drawn side is one unbroken line from corner tile to corner tile', () => {
        for (const { dpr, g } of cases) {
            const t = Math.max(1, Math.round(dpr))
            const W = 2 * g.cx + g.pitch
            const H = 2 * g.cy + g.pitch
            for (const key of EDGE_KEYS) {
                const [top, right, bottom, left] = key.split('').map(Number)
                const rects = strokeRects(key, g, dpr)
                const run = (y: number) => span(g.cx, W - g.cx).every(x => inked(rects, x, y))
                const bar = (x: number) => span(g.cy, H - g.cy).every(y => inked(rects, x, y))
                // a line starts ON the host's edge: the sprite's corner is the tile's centre
                if (top === 1) expect(run(g.cy / 2)).toBe(true)
                if (bottom === 1) expect(run(H - g.cy / 2)).toBe(true)
                const under = Math.min(2 * t, g.cy / 2 - t)
                if (top === 2) expect([run(g.cy / 2 - t), run(g.cy / 2 + under)]).toEqual([true, true])
                if (bottom === 2) expect([run(H - g.cy / 2 - t), run(H - g.cy / 2 + under)]).toEqual([true, true])
                if (left) expect(bar(g.cx / 2)).toBe(true)
                // the right line ENDS on the host's edge, inside the last cell
                if (right) expect(bar(W - g.cx / 2 - t)).toBe(true)
                if (right) expect(inked(rects, W - g.cx / 2, g.cy + 1)).toBe(false)
            }
        }
    })
    test('a side with no corner at its end runs over the cell edge, where a neighbour takes over', () => {
        for (const { dpr, g } of cases) {
            const t = Math.max(1, Math.round(dpr))
            const W = 2 * g.cx + g.pitch
            const H = 2 * g.cy + g.pitch
            const columns = strokeRects('0001', g, dpr)
            expect([columns[0]![1], columns[0]![1] + columns[0]![3]]).toEqual([g.cy / 2, H - g.cy / 2 + t])
            const rows = strokeRects('1000', g, dpr)
            expect([rows[0]![0], rows[0]![0] + rows[0]![2]]).toEqual([g.cx / 2, W - g.cx / 2 + t])
        }
    })
    test('corners meet: at every corner the horizontal line crosses the vertical one', () => {
        for (const { dpr, g } of cases) {
            const W = 2 * g.cx + g.pitch
            const H = 2 * g.cy + g.pitch
            for (const key of EDGE_KEYS) {
                const [top, right, bottom, left] = key.split('').map(Number)
                const rects = strokeRects(key, g, dpr)
                const wide = rects.filter(r => r[2] > r[3])
                const tall = rects.filter(r => r[3] > r[2])
                for (const [hz, vt, x, y] of [[top, left, 0, 0], [top, right, W - g.cx, 0], [bottom, left, 0, H - g.cy], [bottom, right, W - g.cx, H - g.cy]] as const) {
                    if (!hz || !vt) continue
                    const inTile = (r: Rect) => touches(r, [x, y, g.cx, g.cy])
                    const across = wide.filter(inTile)
                    const down = tall.filter(inTile)
                    expect(across.length).toBe(hz)
                    expect(down.length).toBe(1)
                    for (const a of across) expect(touches(a, down[0]!)).toBe(true)
                }
            }
        }
    })
    test('nothing leaves the sprite', () => {
        for (const { dpr, g } of cases)
            for (const key of EDGE_KEYS)
                for (const [x, y, w, h] of strokeRects(key, g, dpr)) {
                    expect(Math.min(x, y)).toBeGreaterThanOrEqual(0)
                    expect(x + w).toBeLessThanOrEqual(2 * g.cx + g.pitch)
                    expect(y + h).toBeLessThanOrEqual(2 * g.cy + g.pitch)
                }
    })
})

/** A glyph as rows of `#`, painted into a 20 x 20 pixel field with its origin at 5, 12. */
const paint = (rows: string[], alpha = 255) =>
    readInk((x, y) => (rows[y - 4]?.[x - 6] === '#' ? alpha : 0), 20, 20, 5, 12)

const PLUS = ['..#..', '..#..', '#####', '..#..', '..#..']
const PIPE = ['#', '#', '#', '#', '#', '#', '#', '#']
const EQUALS = ['#####', '.....', '#####']

describe('readInk', () => {
    test('the box from the origin and baseline, and where the crossbar and stem are in it', () => {
        expect(paint(PLUS)).toEqual({ left: 1, top: -8, w: 5, h: 5, stem: 2.5, bar: 2.5, stemLen: 5, barLen: 5, pieces: 1 })
    })
    test('a crossbar off the middle of its `+` is found where it is', () => {
        const ink = paint(['..#..', '#####', '..#..', '..#..', '..#..'])
        expect(ink.bar).toBe(1.5)
        expect(ink.stem).toBe(2.5)
    })
    test('a broken bar is in two pieces', () => {
        expect(paint(['#', '#', '#', '.', '.', '#', '#', '#']).pieces).toBe(2)
    })
    test('a face too thin for half alpha is still read', () => {
        expect(paint(PLUS, 90).w).toBe(5)
    })
    test('a glyph that paints nothing is all zero', () => {
        expect(paint(['.']).w).toBe(0)
        expect(paint(['.']).stemLen).toBe(0)
    })
})

describe('typedGlyphs (which of a face\'s glyphs can type a frame)', () => {
    const none = paint(['.'])
    test('a plain face types all of its own', () => {
        expect(typedGlyphs(paint(PLUS), paint(PIPE), paint(EQUALS), 7)).toEqual({ plus: true, pipe: true, heavy: true })
    })
    test('a missing glyph is drawn', () => {
        expect(typedGlyphs(none, none, none, 7)).toEqual({ plus: false, pipe: false, heavy: false })
    })
    test('a `+` far wider than its cell is drawn, so it cannot push a frame out of its box', () => {
        const wide: PaintedInk = { ...paint(PLUS), w: 12, barLen: 12 }
        expect(typedGlyphs(wide, paint(PIPE), paint(EQUALS), 7).plus).toBe(false)
    })
    test('a `+` with no stem to meet a side is drawn', () => {
        expect(typedGlyphs(paint(['#####', '.....', '.....', '.....']), paint(PIPE), paint(EQUALS), 7).plus).toBe(false)
    })
    test('a broken bar is drawn whole, and a one-line `=` as two', () => {
        const typed = typedGlyphs(paint(PLUS), paint(['#', '#', '.', '#', '#']), paint(['#####']), 7)
        expect(typed).toEqual({ plus: true, pipe: false, heavy: false })
    })
})

describe('dashLength', () => {
    test('the `-` ink, held between half a cell and a whole one', () => {
        expect(dashLength(5, 7)).toBe(5)
        expect(dashLength(0, 7)).toBe(4)
        expect(dashLength(14, 7)).toBe(7)
    })
})
