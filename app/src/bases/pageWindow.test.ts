import { describe, expect, test } from 'bun:test'
import { visibleOf, windowFor, windowScale } from './pageWindow'

describe('visibleOf', () => {
    test('a page wholly inside the clip is wholly visible', () => {
        expect(visibleOf({ x: 10, y: 10, w: 100, h: 200 }, { x: 0, y: 0, w: 500, h: 500 })).toEqual({ x: 0, y: 0, w: 100, h: 200 })
    })
    test('a zoomed page shows the part inside the clip, in page coordinates', () => {
        expect(visibleOf({ x: -300, y: -50, w: 2000, h: 3000 }, { x: 0, y: 0, w: 800, h: 600 })).toEqual({ x: 300, y: 50, w: 800, h: 600 })
    })
    test('a page outside the clip has no visible part', () => {
        expect(visibleOf({ x: 0, y: 900, w: 100, h: 100 }, { x: 0, y: 0, w: 800, h: 600 })).toBeUndefined()
    })
})

describe('windowFor', () => {
    const box = { w: 4000, h: 6000 }
    test('grows the seen part by a margin, on a grid, inside the page', () => {
        const w = windowFor({ x: 1000, y: 2000, w: 800, h: 600 }, box)
        expect(w.x % 32).toBe(0)
        expect(w.x).toBeLessThan(1000)
        expect(w.x + w.w).toBeGreaterThan(1800)
        expect(w.y + w.h).toBeLessThanOrEqual(6000)
    })
    test('keeps the painted window while it still covers the seen part', () => {
        const first = windowFor({ x: 1000, y: 2000, w: 800, h: 600 }, box)
        expect(windowFor({ x: 1010, y: 2020, w: 800, h: 600 }, box, first)).toBe(first)
    })
    test('asks for a new window once the seen part leaves it', () => {
        const first = windowFor({ x: 1000, y: 2000, w: 800, h: 600 }, box)
        expect(windowFor({ x: 1000, y: 2600, w: 800, h: 600 }, box, first)).not.toBe(first)
    })
    test('trims its margin so a 1000x664 pane at 2x keeps full density', () => {
        const w = windowFor({ x: 1200, y: 900, w: 1000, h: 664 }, { w: 8000, h: 10000 }, undefined, 4096 / 2)
        expect(w.w).toBeLessThanOrEqual(2048)
        expect(w.h).toBeLessThanOrEqual(2048)
        expect(w.x).toBeLessThanOrEqual(1200)
        expect(w.x + w.w).toBeGreaterThanOrEqual(2200)
        expect(windowScale(w.w, w.h, 2)).toBeGreaterThanOrEqual(1.95)
    })
    test('a seen part wider than the cap is kept whole; the density gives instead', () => {
        const w = windowFor({ x: 100, y: 0, w: 3000, h: 500 }, { w: 8000, h: 10000 }, undefined, 2048)
        expect(w.x).toBeLessThanOrEqual(100)
        expect(w.x + w.w).toBeGreaterThanOrEqual(3100)
    })
    test('a whole page small enough to be seen is one window', () => {
        expect(windowFor({ x: 0, y: 0, w: 500, h: 700 }, { w: 500, h: 700 })).toEqual({ x: 0, y: 0, w: 500, h: 700 })
    })
})

describe('windowScale', () => {
    test('keeps the display density while the window is small', () => {
        expect(windowScale(1000, 1000, 2)).toBe(2)
    })
    test('lowers it so no side passes 4096 device px', () => {
        expect(windowScale(3000, 1000, 2)).toBeCloseTo(4096 / 3000)
    })
})
