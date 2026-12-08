// app/src/calendar/gridFit.test.ts — the `auto` default view's grid pick from a calendar's width.
import { describe, expect, it } from 'bun:test'
import { CHIP_NEEDS, fitGrid, readableShare } from './gridFit'

const widest = Math.max(...CHIP_NEEDS.map(([w]) => w))
const narrowest = Math.min(...CHIP_NEEDS.map(([w]) => w))

describe('readableShare', () => {
    it('is 0 below the narrowest chip and 1 from the widest', () => {
        expect(readableShare(narrowest - 1)).toBe(0)
        expect(readableShare(widest)).toBe(1)
    })

    it('never falls as the column widens', () => {
        for (let w = narrowest; w < widest; w++)
            expect(readableShare(w + 1)).toBeGreaterThanOrEqual(readableShare(w))
    })
})

describe('fitGrid', () => {
    it('picks day, then 3 day, then week as the width grows, never going back', () => {
        const order = ['day', '3day', 'week']
        let last = 0
        const seen = new Set<string>()
        for (let w = 50; w <= 2000; w++) {
            const at = order.indexOf(fitGrid(w))
            expect(at).toBeGreaterThanOrEqual(last)
            last = at
            seen.add(fitGrid(w))
        }
        expect([...seen]).toEqual(order)
    })

    it('shows week once every chip reads whole in a seventh of the width', () => {
        expect(fitGrid(widest * 7)).toBe('week')
    })

    it('shows one day when even a third of the width fits no chip', () => {
        expect(fitGrid((narrowest - 1) * 3)).toBe('day')
    })

    it('never picks month', () => {
        for (let w = 0; w <= 3000; w += 10) expect(fitGrid(w)).not.toBe('month')
    })
})
