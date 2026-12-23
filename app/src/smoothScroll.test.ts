import { afterAll, beforeAll, expect, test } from 'bun:test'
import { glideTo, handleWheelFor } from './smoothScroll'

// A page jump reads its place every frame. A wheel notch on the way moves that place, and the glide
// still follows it.
const g = globalThis as Record<string, unknown>
const had = ['requestAnimationFrame', 'cancelAnimationFrame', 'innerWidth', 'innerHeight'].map(k => [k, g[k]] as const)
let queue: ((t: number) => void)[] = []
let now = 0
beforeAll(() => {
    g.requestAnimationFrame = (f: (t: number) => void) => queue.push(f)
    g.cancelAnimationFrame = () => {}
    g.innerWidth = 1000
    g.innerHeight = 800
})
afterAll(() => {
    for (const [k, v] of had) if (v === undefined) delete g[k]
    else g[k] = v
})

const frames = (n: number) => {
    now = Math.max(now, performance.now())
    for (let i = 0; i < n && queue.length; i++) {
        const run = queue
        queue = []
        now += 16
        for (const f of run) f(now)
    }
}
const scroller = () =>
    ({ scrollTop: 0, scrollLeft: 0, scrollHeight: 100_000, clientHeight: 800, scrollWidth: 500, clientWidth: 500 }) as unknown as Element
const notch = (deltaY: number) =>
    ({ deltaY, deltaX: 0, deltaMode: 0, wheelDeltaY: -deltaY * 1.2, wheelDelta: -deltaY * 1.2, wheelDeltaX: 0, timeStamp: now, cancelable: true, preventDefault() {} }) as unknown as WheelEvent

test('a wheel notch during a jump lands one notch past the place, which may still move', () => {
    const el = scroller()
    let place = 50_000
    glideTo(el, () => ({ top: place }))
    frames(2)
    expect(handleWheelFor(el, notch(100))).toBe(true)
    place = 50_300
    frames(400)
    expect(Math.round(el.scrollTop)).toBe(50_400)
})

test('a notch past the end leaves nothing to undo', () => {
    const el = scroller()
    glideTo(el, () => ({ top: 99_150 }))
    frames(2)
    handleWheelFor(el, notch(100))
    handleWheelFor(el, notch(100))
    handleWheelFor(el, notch(-100))
    frames(400)
    expect(Math.round(el.scrollTop)).toBe(99_100)
})
