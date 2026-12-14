// core/test/pdfPageLikeness.test.ts — pageLikeness (an old page's writing found again on a newer page) and
// addedInk (what the newer page has that the old one lacks), on drawn pages of made-up handwriting.
import { describe, expect, test } from 'bun:test'
import { ADDED_MIN } from '../src/pdfMergePlan'
import { addedInk, DETAIL_H, DETAIL_W, INK_H, INK_W, newPage, oldPage, pageLikeness, type PageLook } from '../src/pdfPageLikeness'

/** Lines of writing at the given rows (of the detail map): words of strokes set by `hand`, so two hands
 *  with the same rows are two different notes in the same place. */
function page(lines: { row: number; hand: number }[], shift = 0): PageLook {
    const detail = new Float32Array(DETAIL_W * DETAIL_H)
    for (const { row, hand } of lines) {
        let seed = hand * 7919 + row
        const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), (seed >> 8) % n)
        for (let x = 12; x < DETAIL_W - 14; x += 3 + rand(5)) {
            const top = rand(5)
            const lean = rand(3) - 1
            for (let k = top; k < top + 3 + rand(6); k++) {
                const y = row + k + shift
                if (y >= 0 && y < DETAIL_H) for (const u of [0, 1]) detail[y * DETAIL_W + x + u + lean * (k >> 1)] = 0.4
            }
        }
    }
    const ink = new Float32Array(INK_W * INK_H)
    for (let y = 0; y < DETAIL_H; y++)
        for (let x = 0; x < DETAIL_W; x++) ink[Math.floor((y * INK_H) / DETAIL_H) * INK_W + Math.floor((x * INK_W) / DETAIL_W)] += detail[y * DETAIL_W + x]! / 25
    return { ink, detail, exact: JSON.stringify([lines, shift]), blank: false }
}
const lines = (hand: number, rows: number[]) => rows.map(row => ({ row, hand }))
const TOP = [15, 30, 45]
const like = (a: PageLook, b: PageLook) => pageLikeness(oldPage(a), newPage(b), 4)

describe('pageLikeness', () => {
    test('the same page framed lower is found, a different note in the same place is not', () => {
        const a = page(lines(1, TOP))
        expect(like(a, a)).toBeGreaterThan(0.99)
        expect(like(a, page(lines(1, TOP), 9))).toBeGreaterThan(0.9)
        expect(like(a, page(lines(2, TOP)))).toBeLessThan(0.6)
    })

    test('a page since filled with writing is still found', () => {
        const filled = page([...lines(1, TOP), ...lines(3, [70, 85, 100, 115, 130, 145, 160, 175, 190, 205, 220, 235, 250, 265])], 2)
        expect(like(page(lines(1, TOP)), filled)).toBeGreaterThan(0.9)
    })

    test('a blank page is found nowhere and nothing is found on one', () => {
        expect(like(page([]), page(lines(1, TOP)))).toBe(0)
        expect(like(page(lines(1, TOP)), page([]))).toBe(0)
    })
})

describe('addedInk', () => {
    test('the same page framed lower adds nothing, writing under it does', () => {
        const a = page(lines(1, TOP))
        expect(addedInk(a.ink, page(lines(1, TOP), 5).ink)).toBeLessThan(ADDED_MIN)
        expect(addedInk(a.ink, page([...lines(1, TOP), ...lines(4, [80, 86])]).ink)).toBeGreaterThanOrEqual(ADDED_MIN)
    })
})
