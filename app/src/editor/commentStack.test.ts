import { describe, expect, test } from 'bun:test'
import {
    CARD_GAP,
    CARD_WIDTH,
    commentCardKey,
    MARGIN_RESERVE,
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

describe('marginFits', () => {
    test('needs the full column plus the card with a gap on both sides', () => {
        const need = 620 + CARD_WIDTH + 2 * CARD_GAP
        expect(marginFits(need, 620)).toBe(true)
        expect(marginFits(need - 1, 620)).toBe(false)
        expect(MARGIN_RESERVE).toBe(CARD_WIDTH + 2 * CARD_GAP)
    })
})

describe('commentCardKey', () => {
    const base: any = { from: 5, to: 40, n: 1, anchor: { from: 7, to: 12, text: 'word' }, entries: [{ text: 'hi' }] }
    test('survives a shift from edits above', () => {
        const shifted = { ...base, from: 15, to: 50, anchor: { from: 17, to: 22, text: 'word' } }
        expect(commentCardKey(shifted)).toBe(commentCardKey(base))
    })
    test('differs for a different comment', () => {
        expect(commentCardKey({ ...base, entries: [{ text: 'other' }] })).not.toBe(commentCardKey(base))
    })
})
