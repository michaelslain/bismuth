import { describe, expect, test } from 'bun:test'
import type { Stroke } from '../../../../core/src/drawing/model'
import {
    bandLimit,
    handlePoints,
    placeStrokes,
    selectionBoxOf,
    shownStrokes,
    strokeHits,
    type PaintedBlock,
} from './inkGeometry'

const stroke = (pts: number[]): Stroke => ({ t: 'pen', c: 'fg', w: 5, pts })
const block = (over: Partial<PaintedBlock> = {}): PaintedBlock => ({
    fromLine: 3,
    dx: 0,
    xScale: 1,
    dy: 10,
    yScale: 1,
    strokes: [stroke([0, 0, 255, 10, 20, 255])],
    limit: bandLimit(0, 100),
    growsDown: false,
    ...over,
})

describe('inkGeometry', () => {
    test('placeStrokes scales only y outside a column and caches by array identity', () => {
        const strokes = [stroke([1, 2, 255, 3, 4, 255])]
        const note = { dx: 0, xScale: 1, yScale: 2 }
        const a = placeStrokes(strokes, note)
        expect(a[0].pts).toEqual([1, 4, 255, 3, 8, 255])
        expect(a[0].w).toBe(5)
        expect(placeStrokes(strokes, note)).toBe(a)
        expect(placeStrokes(strokes, { ...note, yScale: 1 })).toBe(strokes)
    })

    test('placeStrokes puts a column stroke at the column, as wide as it was drawn', () => {
        const strokes = [stroke([10, 2, 255])]
        const [s] = placeStrokes(strokes, { dx: 100, xScale: 0.5, yScale: 0.5 })
        expect(s.pts).toEqual([105, 1, 255])
        expect(s.w).toBe(2.5)
    })

    test('shownStrokes folds a move preview into the selected stroke only', () => {
        const pb = block({
            strokes: [stroke([0, 0, 255]), stroke([5, 5, 255])],
        })
        const out = shownStrokes(
            pb,
            { kind: 'move', dx: 1, dy: 2 },
            { fromLine: 3, indices: [1] },
        )
        expect(out[0].pts).toEqual([0, 0, 255])
        expect(out[1].pts).toEqual([6, 7, 255])
    })

    test('selectionBoxOf applies the block dy and returns null without a selection', () => {
        const pb = block()
        expect(selectionBoxOf(pb, null, null)).toBeNull()
        const box = selectionBoxOf(pb, { fromLine: 3, indices: [0] }, null)
        expect(box).not.toBeNull()
        expect(box!.minY).toBeGreaterThanOrEqual(10)
    })

    test('handlePoints sits on the bottom corners', () => {
        const hs = handlePoints({ minX: 1, minY: 2, maxX: 3, maxY: 4 })
        expect(hs.map(h => [h.id, h.x, h.y])).toEqual([
            ['sw', 1, 4],
            ['se', 3, 4],
        ])
    })

    test('strokeHits hits a straightened line between its two ends', () => {
        const line = { t: 'pen' as const, c: 'fg', w: 4, pts: [100, 100, 255, 600, 100, 255] }
        expect(strokeHits(line, 0, { x: 350, y: 103 }, 8)).toBe(true)
        expect(strokeHits(line, 0, { x: 350, y: 120 }, 8)).toBe(false)
        expect(strokeHits(line, 0, { x: 620, y: 100 }, 8)).toBe(false)
    })

    test('strokeHits tests where the stroke is painted', () => {
        const st = stroke([0, 0, 255])
        expect(strokeHits(st, 10, { x: 0, y: 10 }, 1)).toBe(true)
        expect(strokeHits(st, 10, { x: 0, y: 0 }, 1)).toBe(false)
    })
})
