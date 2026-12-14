// Pure column bookkeeping behind FlashcardsView's grading/reset and EditCardsModal's reset — one
// definition of "which columns does this direction schedule" and "which columns does a reset
// strip", instead of the two hand-copies the view and the modal each carried. No framework
// imports, so it is unit-testable headlessly (flashcardsActions.test.ts).
import { backField, type CardDir } from './flashcardsQueue'
import { memoryColumns } from '../../../core/src/srs/memoryColumns'
import type { ReviewResponse } from '../../../core/src/srs/types'

export type ScheduleColumns = { due: string; ease: string; interval: string }

/** Which scheduling columns a direction advances: forward uses the base triple, reverse uses the
 *  `*Back` companions so each direction is scheduled independently. */
export function scheduleColumns(
    dir: CardDir,
    base: ScheduleColumns,
): ScheduleColumns {
    if (dir === 'fwd') return { ...base }
    return {
        due: backField(base.due),
        ease: backField(base.ease),
        interval: backField(base.interval),
    }
}

/** The grades a scheduler offers, in the order the review row draws them: `again` only exists under
 *  FSRS, where it means the answer was forgotten. */
export function gradesFor(scheduler: 'sm2' | 'fsrs'): ReviewResponse[] {
    return scheduler === 'fsrs'
        ? ['again', 'hard', 'good', 'easy']
        : ['hard', 'good', 'easy']
}

/** Every column a "reset progress" strips: a direction's SM-2 triple and the three columns FSRS keeps
 *  beside it (stability, difficulty, the review log), and the same for the `*Back` companions on a
 *  bidirectional deck. */
export function resetKeys(
    base: ScheduleColumns,
    bidirectional: boolean,
): string[] {
    const direction = (c: ScheduleColumns) => {
        const m = memoryColumns(c.due)
        return [c.due, c.ease, c.interval, m.stability, m.difficulty, m.reviews]
    }
    return bidirectional
        ? [...direction(base), ...direction(scheduleColumns('rev', base))]
        : direction(base)
}

/** A copy of `note` without the named columns; front/back and every other field survive. */
export function stripSchedule(
    note: Record<string, unknown>,
    keys: string[],
): Record<string, unknown> {
    const next = { ...note }
    for (const k of keys) delete next[k]
    return next
}

/** The side being asked. For a reverse card the back column is the prompt. */
export function promptColumn(dir: CardDir, front: string, back: string): string {
    return dir === 'fwd' ? front : back
}

/** The side revealed. For a reverse card the front column is the answer. */
export function answerColumn(dir: CardDir, front: string, back: string): string {
    return dir === 'fwd' ? back : front
}
