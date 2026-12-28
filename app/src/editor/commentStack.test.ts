import { describe, expect, test } from 'bun:test'
import {
    CARD_GAP,
    CARD_WIDTH,
    MARGIN_RESERVE,
    likelyHeight,
    marginFits,
    stackCards,
} from './commentStack'

describe('stackCards', () => {
    test('cards far apart sit level with their lines', () => {
        const tops = stackCards(
            [
                { key: 'a', top: 0, height: 40 },
                { key: 'b', top: 200, height: 40 },
            ],
            8,
        )
        expect(tops.get('a')).toBe(0)
        expect(tops.get('b')).toBe(200)
    })

    test('a card whose line is covered by the card above is pushed below it', () => {
        const tops = stackCards(
            [
                { key: 'a', top: 10, height: 60 },
                { key: 'b', top: 30, height: 50 },
                { key: 'c', top: 40, height: 20 },
            ],
            8,
        )
        expect(tops.get('a')).toBe(10)
        expect(tops.get('b')).toBe(78)
        expect(tops.get('c')).toBe(136)
    })

    test('input order does not matter; two cards on one line keep input order', () => {
        const tops = stackCards(
            [
                { key: 'late', top: 100, height: 20 },
                { key: 'first', top: 50, height: 20 },
                { key: 'second', top: 50, height: 20 },
            ],
            4,
        )
        expect(tops.get('first')).toBe(50)
        expect(tops.get('second')).toBe(74)
        expect(tops.get('late')).toBe(100)
    })

    test('no card overlaps another', () => {
        const items = Array.from({ length: 12 }, (_, i) => ({
            key: String(i),
            top: (i * 37) % 90,
            height: 30 + (i % 3) * 10,
        }))
        const tops = stackCards(items, 8)
        const boxes = items
            .map(it => ({ top: tops.get(it.key)!, bottom: tops.get(it.key)! + it.height }))
            .sort((a, b) => a.top - b.top)
        for (let i = 1; i < boxes.length; i++)
            expect(boxes[i].top).toBeGreaterThanOrEqual(boxes[i - 1].bottom + 8)
    })
})

describe('likelyHeight', () => {
    test('is a row for each line, and more for a long one', () => {
        expect(likelyHeight('why?', 24)).toBe(24)
        expect(likelyHeight('', 22.5)).toBe(22.5)
        expect(likelyHeight('one\ntwo', 24)).toBe(48)
        expect(likelyHeight('a remark that goes on for more than one row of its card', 24)).toBe(48)
    })

    test('counts the words a link shows, not its address', () => {
        expect(likelyHeight('see [the paper](https://example.org/a/very/long/address/indeed)', 24)).toBe(24)
        expect(likelyHeight('see [the paper](https://example.org/wiki/Paper_(a_long_title))', 24)).toBe(24)
        expect(likelyHeight('see [[some folder/and another/a note|the note]]', 24)).toBe(24)
    })

    test('is quick on a run of brackets', () => {
        const start = performance.now()
        for (const odd of ['[', '[[|', '[](']) likelyHeight(odd.repeat(40_000), 24)
        expect(performance.now() - start).toBeLessThan(500)
    })
})

describe('marginFits', () => {
    test('needs the full column plus the card with a gap on both sides', () => {
        const need = 620 + CARD_WIDTH + 2 * CARD_GAP
        expect(marginFits(need, 620)).toBe(true)
        expect(marginFits(need - 1, 620)).toBe(false)
        expect(MARGIN_RESERVE).toBe(CARD_WIDTH + 2 * CARD_GAP)
    })
})
