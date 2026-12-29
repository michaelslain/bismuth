// Lines that stop at what lies over them. In a see-through window no ground covers a line, so it is cut.
import type { Rect } from './nestedMap'

export type Point = { x: number; y: number }

/** The line from `a` to `b` without what runs through a rect, as the `d` of an SVG path. */
export function cutLine(a: Point, b: Point, over: readonly Rect[]): string {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const left = Math.min(a.x, b.x)
    const right = Math.max(a.x, b.x)
    const top = Math.min(a.y, b.y)
    const bottom = Math.max(a.y, b.y)
    const gaps: [number, number][] = []
    // Every line against every rect on every frame: no allocation until one is hit.
    for (const r of over) {
        if (r.x > right || r.x + r.w < left || r.y > bottom || r.y + r.h < top) continue
        let from = 0
        let to = 1
        // An axis it does not move along has it inside, by the test above.
        if (dx !== 0) {
            const t0 = (r.x - a.x) / dx
            const t1 = (r.x + r.w - a.x) / dx
            from = Math.max(from, Math.min(t0, t1))
            to = Math.min(to, Math.max(t0, t1))
        }
        if (dy !== 0) {
            const t0 = (r.y - a.y) / dy
            const t1 = (r.y + r.h - a.y) / dy
            from = Math.max(from, Math.min(t0, t1))
            to = Math.min(to, Math.max(t0, t1))
        }
        if (from < to) gaps.push([from, to])
    }
    const at = (t: number) => `${Math.round((a.x + dx * t) * 10) / 10} ${Math.round((a.y + dy * t) * 10) / 10}`
    let d = ''
    let t = 0
    for (const [from, to] of gaps.sort((x, y) => x[0] - y[0])) {
        if (from > t) d += `M${at(t)}L${at(from)}`
        t = Math.max(t, to)
    }
    return t < 1 ? `${d}M${at(t)}L${at(1)}` : d
}
