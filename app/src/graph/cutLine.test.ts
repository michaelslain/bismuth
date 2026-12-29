import { expect, test } from 'bun:test'
import { cutLine } from './cutLine'

const box = (x: number, y: number, w = 10, h = 10) => ({ x, y, w, h })

test('a line stops at the boxes it joins and at one it runs under', () => {
    expect(cutLine({ x: 5, y: 5 }, { x: 105, y: 5 }, [box(0, 0), box(100, 0), box(50, 0)])).toBe('M10 5L50 5M60 5L100 5')
})

test('nothing over it leaves it whole, and boxes that meet leave no line', () => {
    expect(cutLine({ x: 0, y: 0 }, { x: 10, y: 20 }, [box(50, 50)])).toBe('M0 0L10 20')
    expect(cutLine({ x: 5, y: 5 }, { x: 15, y: 5 }, [box(0, 0), box(10, 0)])).toBe('')
})

test('a slanting line is cut where it crosses an edge, and overlapping boxes cut once', () => {
    expect(cutLine({ x: 0, y: 0 }, { x: 40, y: 40 }, [box(10, 10), box(15, 15)])).toBe('M0 0L10 10M25 25L40 40')
    expect(cutLine({ x: 0, y: 0 }, { x: 40, y: 40 }, [box(20, 0)])).toBe('M0 0L40 40')
})
