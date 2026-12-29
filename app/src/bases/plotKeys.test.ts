import { describe, expect, test } from 'bun:test'
import { arrowDirection, nearestIndex, stepIndex } from './plotKeys'

test('nearestIndex picks the closest point, wherever the pointer is', () => {
    const xs = [10, 20, 80]
    expect([-5, 14, 16, 49, 51, 500].map(x => nearestIndex(xs, x))).toEqual([0, 0, 1, 1, 2, 2])
    expect(nearestIndex([], 5)).toBeNull()
})

test('arrowDirection reads the arrows, Home and End, and no other key', () => {
    expect(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'ArrowUp', 'a'].map(key => arrowDirection({ key }))).toEqual(
        ['prev', 'next', 'first', 'last', null, null],
    )
})

describe('stepIndex', () => {
    test('from nothing, next starts at the first point and prev at the last', () => {
        expect(stepIndex(null, 'next', 5)).toBe(0)
        expect(stepIndex(null, 'prev', 5)).toBe(4)
    })
    test('steps by one, stops at the ends, and jumps', () => {
        expect(stepIndex(2, 'next', 5)).toBe(3)
        expect(stepIndex(4, 'next', 5)).toBe(4)
        expect(stepIndex(0, 'prev', 5)).toBe(0)
        expect(stepIndex(2, 'first', 5)).toBe(0)
        expect(stepIndex(2, 'last', 5)).toBe(4)
        expect(stepIndex(2, 'next', 0)).toBeNull()
    })
})
