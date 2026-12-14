// app/src/calendar/gridFit.test.ts — the `auto` default view's grid pick from a calendar's width.
import { describe, expect, it } from 'bun:test'
import { EVENT_NEEDS, fitGrid, readableShare, TASK_NEEDS, type ChipNeeds } from './gridFit'

const registers: [string, ChipNeeds][] = [
    ['events', EVENT_NEEDS],
    ['tasks', TASK_NEEDS],
]

for (const [name, needs] of registers) {
    const widest = Math.max(...needs.map(([w]) => w))
    const narrowest = Math.min(...needs.map(([w]) => w))

    describe(`readableShare, ${name}`, () => {
        it('is 0 below the narrowest chip and 1 from the widest', () => {
            expect(readableShare(narrowest - 1, needs)).toBe(0)
            expect(readableShare(widest, needs)).toBe(1)
        })

        it('never falls as the column widens', () => {
            for (let w = narrowest; w < widest; w++)
                expect(readableShare(w + 1, needs)).toBeGreaterThanOrEqual(readableShare(w, needs))
        })
    })

    describe(`fitGrid, ${name}`, () => {
        it('picks day, then 3 day, then week as the width grows, never going back', () => {
            const order = ['day', '3day', 'week']
            let last = 0
            const seen = new Set<string>()
            for (let w = 50; w <= 2000; w++) {
                const at = order.indexOf(fitGrid(w, needs))
                expect(at).toBeGreaterThanOrEqual(last)
                last = at
                seen.add(fitGrid(w, needs))
            }
            expect([...seen]).toEqual(order)
        })

        it('opens 3 day, not week, in a pane about 900px wide', () => {
            for (let w = 800; w <= 950; w++) expect(fitGrid(w, needs)).toBe('3day')
        })

        it('shows week once every chip reads whole in a seventh of the width', () => {
            expect(fitGrid(widest * 7, needs)).toBe('week')
        })

        it('never shows a week most of whose chips cannot be read', () => {
            for (let w = 50; w <= 2000; w++)
                if (fitGrid(w, needs) === 'week') expect(readableShare(w / 7, needs)).toBeGreaterThan(0.5)
        })

        it('shows one day when even a third of the width fits no chip', () => {
            expect(fitGrid((narrowest - 1) * 3, needs)).toBe('day')
            expect(fitGrid(0, needs)).toBe('day')
        })

        it('never picks month', () => {
            for (let w = 0; w <= 3000; w += 10) expect(fitGrid(w, needs)).not.toBe('month')
        })
    })
}

it('tasks need a wider pane than events before they open on a week', () => {
    const week = (needs: ChipNeeds) => {
        for (let w = 0; ; w++) if (fitGrid(w, needs) === 'week') return w
    }
    expect(week(TASK_NEEDS)).toBeGreaterThan(week(EVENT_NEEDS))
})
