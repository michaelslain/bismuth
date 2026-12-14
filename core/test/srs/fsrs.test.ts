import { test, expect } from 'bun:test'
import {
    intervalFor,
    memoryFromSm2,
    nextMemory,
    type MemoryState,
} from '../../src/srs/fsrs'
import type { ReviewResponse } from '../../src/srs/types'

test('reference vector: again then good x5 reaches stability 53.3351, difficulty 6.3575', () => {
    const grades: ReviewResponse[] = ['again', 'good', 'good', 'good', 'good', 'good']
    const elapsed = [0, 0, 1, 3, 8, 21]
    let m: MemoryState | null = null
    grades.forEach((g, i) => {
        m = nextMemory(m, g, elapsed[i])
    })
    expect(m!.stability).toBeCloseTo(53.3351, 3)
    expect(m!.difficulty).toBeCloseTo(6.3575, 3)
})

test('first review values per grade', () => {
    const want: [ReviewResponse, number, number, number][] = [
        ['again', 0.212, 6.4133, 1],
        ['hard', 1.2931, 5.1122, 1],
        ['good', 2.3065, 2.1181, 2],
        ['easy', 8.2956, 1, 8],
    ]
    for (const [g, s, d, days] of want) {
        const m = nextMemory(null, g, 0)
        expect(m.stability).toBeCloseTo(s, 4)
        expect(m.difficulty).toBeCloseTo(d, 3)
        expect(intervalFor(m.stability, 0.9)).toBe(days)
    }
})

test('all-good chain gives intervals 2, 11, 46, 163, 497, 1346', () => {
    let m: MemoryState | null = null
    const got: number[] = []
    let last = 0
    for (let i = 0; i < 6; i++) {
        m = nextMemory(m, 'good', last)
        last = intervalFor(m.stability, 0.9)
        got.push(last)
    }
    expect(got).toEqual([2, 11, 46, 163, 497, 1346])
})

test('a mature card (D 5, S 20, 20 days since review) per grade', () => {
    const prev = { stability: 20, difficulty: 5 }
    const want: [ReviewResponse, number, number][] = [
        ['again', 1.94, 2],
        ['hard', 43.6, 44],
        ['good', 59.25, 59],
        ['easy', 93.51, 94],
    ]
    for (const [g, s, days] of want) {
        const m = nextMemory(prev, g, 20)
        expect(m.stability).toBeCloseTo(s, 1)
        expect(intervalFor(m.stability, 0.9)).toBe(days)
    }
})

test('a lapse never raises stability and a pass never lowers it', () => {
    const prev = { stability: 30, difficulty: 5 }
    expect(nextMemory(prev, 'again', 30).stability).toBeLessThan(30)
    expect(nextMemory(prev, 'hard', 30).stability).toBeGreaterThan(30)
})

test('intervalFor clamps to 1..36500 and tolerates a bad retention', () => {
    expect(intervalFor(0.001, 0.9)).toBe(1)
    expect(intervalFor(1e9, 0.9)).toBe(36500)
    expect(intervalFor(10, NaN)).toBe(intervalFor(10, 0.9))
    expect(intervalFor(100, 0.97)).toBeLessThan(intervalFor(100, 0.8))
})

test('memoryFromSm2 seed table', () => {
    const want: [number, number, number, number][] = [
        [100, 250, 100, 5.0036],
        [21, 250, 21, 6.3765],
        [10, 250, 10, 6.9141],
        [1, 250, 1, 8.2159],
        [30, 200, 30, 7.7289],
        [30, 300, 30, 4.4579],
        [100, 130, 100, 9.8007],
    ]
    for (const [interval, ease, s, d] of want) {
        const m = memoryFromSm2(interval, ease)!
        expect(m.stability).toBeCloseTo(s, 3)
        expect(m.difficulty).toBeCloseTo(d, 3)
    }
})

test('memoryFromSm2 is null for a card with no whole day behind it', () => {
    expect(memoryFromSm2(0, 250)).toBeNull()
    expect(memoryFromSm2(NaN, 250)).toBeNull()
})
