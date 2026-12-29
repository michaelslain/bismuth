// The line chart's hit-testing and keyboard steps. Pure, so they are testable headlessly.
import { clamp } from '../math'

/** Index of the point whose `x` is closest to `at`; `null` for no points. */
export function nearestIndex(xs: number[], at: number): number | null {
    let best: number | null = null
    xs.forEach((x, i) => {
        if (best === null || Math.abs(x - at) < Math.abs(xs[best]! - at)) best = i
    })
    return best
}

export type ArrowDirection = 'prev' | 'next' | 'first' | 'last'

const ARROW_KEYS: Record<string, ArrowDirection> = {
    ArrowLeft: 'prev',
    ArrowRight: 'next',
    Home: 'first',
    End: 'last',
}

/** The plot's own keyboard vocabulary: the arrows step, Home/End jump. Local to the line chart,
 *  since ui/widgetKeys has no arrow helper; `null` for any other key. */
export function arrowDirection(e: { key: string }): ArrowDirection | null {
    return ARROW_KEYS[e.key] ?? null
}

/** Where the hovered point goes after a key: from no hover, `next` starts at the first point and
 *  `prev` at the last; otherwise one step, clamped at both ends. */
export function stepIndex(current: number | null, dir: ArrowDirection, n: number): number | null {
    if (n === 0) return null
    if (dir === 'first') return 0
    if (dir === 'last') return n - 1
    if (current === null) return dir === 'next' ? 0 : n - 1
    return clamp(current + (dir === 'next' ? 1 : -1), 0, n - 1)
}
