import { describe, expect, test } from 'bun:test'
import {
    GLIDE_TAU_MS,
    LINE_PX,
    STREAM_GAP_MS,
    classifyWheel,
    glideStart,
    glideStep,
    wheelPixels,
} from './smoothScrollModel'

const ev = (o: Partial<Parameters<typeof classifyWheel>[0]>) => ({
    deltaMode: 0,
    deltaX: 0,
    deltaY: 0,
    timeStamp: 1000,
    ...o,
})

describe('classifyWheel', () => {
    test('a line-mode event is a notch', () => {
        expect(classifyWheel(ev({ deltaMode: 1, deltaY: 3 }), null)).toBe('notch')
    })
    test('a WebKit notch carries a multiple of 120 in wheelDelta', () => {
        expect(classifyWheel(ev({ deltaY: 40, wheelDeltaY: -120 }), null)).toBe('notch')
        expect(classifyWheel(ev({ deltaY: 120, wheelDeltaY: -360 }), null)).toBe('notch')
    })
    test('a trackpad pixel delta is precise', () => {
        expect(classifyWheel(ev({ deltaY: 7, wheelDeltaY: -21 }), null)).toBe('precise')
        expect(classifyWheel(ev({ deltaY: 2 }), null)).toBe('precise')
    })
    test('a gesture keeps the kind it started with', () => {
        const prev = { kind: 'precise' as const, at: 1000 }
        const hit = ev({ deltaY: 40, wheelDeltaY: -120, timeStamp: 1000 + STREAM_GAP_MS - 1 })
        expect(classifyWheel(hit, prev)).toBe('precise')
        const later = { ...hit, timeStamp: 1000 + STREAM_GAP_MS + 1 }
        expect(classifyWheel(later, prev)).toBe('notch')
    })
})

describe('wheelPixels', () => {
    const page = { width: 800, height: 600 }
    test('pixel mode passes through', () => {
        expect(wheelPixels({ deltaMode: 0, deltaX: 0, deltaY: 40 }, page)).toEqual({ dx: 0, dy: 40 })
    })
    test('line mode uses the engine line step', () => {
        expect(wheelPixels({ deltaMode: 1, deltaX: 0, deltaY: 3 }, page).dy).toBe(3 * LINE_PX)
    })
    test('page mode uses the page size', () => {
        expect(wheelPixels({ deltaMode: 2, deltaX: 1, deltaY: 1 }, page)).toEqual({ dx: 800, dy: 600 })
    })
})

describe('glideStep', () => {
    test('one time constant closes 1 - 1/e of the distance', () => {
        const { pos, done } = glideStep(0, 100, GLIDE_TAU_MS)
        expect(done).toBe(false)
        expect(pos).toBeCloseTo(100 * (1 - Math.exp(-1)), 6)
    })
    test('a 360px page glide is 90% there by 146ms, within 4px by 300ms, done by 450ms at 60fps', () => {
        let pos = 0
        let t = 0
        let done = false
        let at146 = 0
        let at300 = 0
        while (!done && t < 1000) {
            ;({ pos, done } = glideStep(pos, 360, 1000 / 60))
            t += 1000 / 60
            if (t <= 150) at146 = pos
            if (t <= 300) at300 = pos
        }
        expect(at146 / 360).toBeGreaterThan(0.88)
        expect(done).toBe(true)
        expect(360 - at300).toBeLessThan(4)
        expect(t).toBeLessThan(450)
    })
    test('snaps when close and never overshoots', () => {
        expect(glideStep(99.8, 100, 16)).toEqual({ pos: 100, done: true })
        expect(glideStep(0, -50, 16).pos).toBeGreaterThan(-50)
    })
})

describe('motion scale', () => {
    test('a larger time constant covers less of the way per frame', () => {
        const normal = glideStep(0, 100, 16).pos
        const slow = glideStep(0, 100, 16, GLIDE_TAU_MS * 2).pos
        expect(slow).toBeLessThan(normal)
        expect(slow).toBeGreaterThan(0)
    })
})

describe('glideStart', () => {
    test('a short jump glides all the way', () => {
        expect(glideStart(0, 1000, 1600)).toBe(0)
    })
    test('a long jump leaps to half a span short of its target, either way', () => {
        expect(glideStart(0, 50_000, 1600)).toBe(49_200)
        expect(glideStart(50_000, 0, 1600)).toBe(800)
    })
})
