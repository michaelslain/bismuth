// FSRS-6 memory model, whole days, short-term scheduling off. Pure: no framework, no fs.
// Formulas and weights follow ts-fsrs 6 `FSRS6Algorithm` (see the flashcard-scheduling research).
import type { ReviewResponse } from './types'

export type MemoryState = { stability: number; difficulty: number }

const W = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722,
    0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425,
    0.0912, 0.0658, 0.1542,
]

const S_MIN = 0.001
const S_MAX = 36500
const D_MIN = 1
const D_MAX = 10
export const MAX_FSRS_INTERVAL = 36500

/** The range of `srs.desiredRetention` (core/src/schema/settingsSchema.ts), which the schema does
 *  not export. */
export const MIN_RETENTION = 0.7
export const MAX_RETENTION = 0.97

/** Anki's widest review fuzz: an interval may sit this far (plus a day) off the one stability gives. */
export const FUZZ = 0.15

const DECAY = -W[20]
const FACTOR = Math.pow(0.9, 1 / DECAY) - 1

const GRADE: Record<ReviewResponse, number> = {
    again: 1,
    hard: 2,
    good: 3,
    easy: 4,
}

const clamp = (x: number, lo: number, hi: number) =>
    Math.min(Math.max(x, lo), hi)

/** Whole days from `from` to `to` (both YYYY-MM-DD); NaN when either is not a date. */
export function daysBetween(from: string, to: string): number {
    const parse = (s: string) => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
        return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN
    }
    return Math.round((parse(to) - parse(from)) / 86_400_000)
}

function initialDifficulty(g: number): number {
    return W[4] - Math.exp((g - 1) * W[5]) + 1
}

function retrievability(elapsed: number, stability: number): number {
    return Math.pow(1 + (FACTOR * elapsed) / stability, DECAY)
}

/** The memory state after a review. `prev` null means the card has never been reviewed. */
export function nextMemory(
    prev: MemoryState | null,
    grade: ReviewResponse,
    elapsedDays: number,
): MemoryState {
    const g = GRADE[grade]
    if (prev === null) {
        return {
            stability: clamp(W[g - 1], S_MIN, S_MAX),
            difficulty: clamp(initialDifficulty(g), D_MIN, D_MAX),
        }
    }
    const t = Number.isFinite(elapsedDays) ? Math.max(0, elapsedDays) : 0
    const { stability: s, difficulty: d } = prev
    const r = retrievability(t, s)

    let stability: number
    if (g === 1) {
        const fail = clamp(
            W[11] *
                Math.pow(d, -W[12]) *
                (Math.pow(s + 1, W[13]) - 1) *
                Math.exp((1 - r) * W[14]),
            S_MIN,
            S_MAX,
        )
        stability = Math.min(Math.max(s, S_MIN), fail)
    } else {
        const hard = g === 2 ? W[15] : 1
        const easy = g === 4 ? W[16] : 1
        stability = clamp(
            s *
                (1 +
                    Math.exp(W[8]) *
                        (11 - d) *
                        Math.pow(s, -W[9]) *
                        (Math.exp((1 - r) * W[10]) - 1) *
                        hard *
                        easy),
            S_MIN,
            S_MAX,
        )
    }

    const delta = -W[6] * (g - 3)
    const damped = d + (delta * (10 - d)) / 9
    const difficulty = clamp(
        W[7] * initialDifficulty(4) + (1 - W[7]) * damped,
        D_MIN,
        D_MAX,
    )
    return { stability, difficulty }
}

/** Whole days until recall falls to `desiredRetention`, 1 to 36500. */
export function intervalFor(
    stability: number,
    desiredRetention: number,
): number {
    const r =
        desiredRetention > 0 && desiredRetention < 1 ? desiredRetention : 0.9
    const days = Math.round(
        (stability / FACTOR) * (Math.pow(r, 1 / DECAY) - 1),
    )
    if (!Number.isFinite(days)) return 1
    return clamp(days, 1, MAX_FSRS_INTERVAL)
}

/** Seed a memory state from an SM-2 card (`ease` on Bismuth's 250 scale). Null below 1 day. */
export function memoryFromSm2(
    interval: number,
    ease: number,
): MemoryState | null {
    if (!Number.isFinite(interval) || interval < 1) return null
    const ef = Number.isFinite(ease) ? ease / 100 : 2.5
    const stability = clamp(interval, S_MIN, S_MAX)
    const difficulty = clamp(
        11 -
            (ef - 1) /
                (Math.exp(W[8]) *
                    Math.pow(stability, -W[9]) *
                    Math.expm1(0.1 * W[10])),
        D_MIN,
        D_MAX,
    )
    if (!Number.isFinite(difficulty)) return null
    return { stability, difficulty }
}
