import { describe, expect, test } from 'bun:test'
import { PAGE_PIXEL_BUDGET, rasterPlan, tileEdge, visibleTiles } from './pageRaster'

describe('rasterPlan', () => {
    test('a page under the budget keeps dpr and needs no tiles', () => {
        const p = rasterPlan(1248, 936, 2, PAGE_PIXEL_BUDGET)
        expect(p.scale).toBe(2)
        expect(p.tiles).toEqual([])
    })

    test('a page over the budget scales its base to the budget', () => {
        // slide at zoom 8: 9984 x 7488 css px
        const p = rasterPlan(9984, 7488, 2, PAGE_PIXEL_BUDGET)
        expect(p.scale).toBeLessThan(2)
        expect(9984 * p.scale * 7488 * p.scale).toBeLessThanOrEqual(PAGE_PIXEL_BUDGET * 1.0001)
    })

    test('tiles cover the page exactly once and each stays under a quarter budget at dpr', () => {
        const w = 5000
        const h = 3300
        const p = rasterPlan(w, h, 2, PAGE_PIXEL_BUDGET)
        let area = 0
        for (const t of p.tiles) {
            area += t.w * t.h
            expect(t.w * 2 * t.h * 2).toBeLessThanOrEqual(PAGE_PIXEL_BUDGET / 4)
            expect(t.x + t.w).toBeLessThanOrEqual(w)
            expect(t.y + t.h).toBeLessThanOrEqual(h)
        }
        expect(area).toBe(w * h)
    })

    test('degenerate sizes and dpr never throw', () => {
        expect(rasterPlan(0, 0, 2, PAGE_PIXEL_BUDGET)).toEqual({ scale: 2, tiles: [] })
        expect(rasterPlan(100, 100, 0, PAGE_PIXEL_BUDGET).scale).toBe(1)
    })
})

describe('visibleTiles', () => {
    const p = rasterPlan(9984, 7488, 2, PAGE_PIXEL_BUDGET)
    const edge = tileEdge(2, PAGE_PIXEL_BUDGET)

    test('only tiles touching the region, nearest the centre first', () => {
        const region = { x: edge * 3 + 10, y: edge * 2 + 10, w: 200, h: 200 }
        const got = visibleTiles(p, region)
        expect(got.length).toBe(1)
        expect(got[0]).toMatchObject({ x: edge * 3, y: edge * 2 })
    })

    test('a region straddling a corner touches four tiles', () => {
        const got = visibleTiles(p, { x: edge - 50, y: edge - 50, w: 100, h: 100 })
        expect(got.length).toBe(4)
    })

    test('no region, no tiles', () => {
        expect(visibleTiles(p, null)).toEqual([])
        expect(visibleTiles(p, { x: 0, y: 0, w: 0, h: 10 })).toEqual([])
    })
})
