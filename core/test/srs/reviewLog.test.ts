import { test, expect } from 'bun:test'
import { nextMemory } from '../../src/srs/fsrs'
import {
    formatReviewLog,
    parseReviewLog,
    replayReviews,
} from '../../src/srs/reviewLog'

test('format and parse round-trip', () => {
    const log = [
        { day: '2025-01-03', grade: 'good' as const },
        { day: '2025-01-10', grade: 'again' as const },
    ]
    expect(formatReviewLog(log)).toBe('2025-01-03:good 2025-01-10:again')
    expect(parseReviewLog(formatReviewLog(log))).toEqual(log)
})

test('parse drops entries it cannot read', () => {
    expect(
        parseReviewLog('2025-01-03:good junk 2025-02-30:good 2025-01-04:maybe 2025-01-05:reset'),
    ).toEqual([
        { day: '2025-01-03', grade: 'good' },
        { day: '2025-01-05', grade: 'reset' },
    ])
    expect(parseReviewLog(42)).toEqual([])
    expect(parseReviewLog(null)).toEqual([])
})

test('replay steps the model by whole days between entries', () => {
    const got = replayReviews([
        { day: '2025-01-01', grade: 'good' },
        { day: '2025-01-04', grade: 'good' },
    ])
    const want = nextMemory(nextMemory(null, 'good', 0), 'good', 3)
    expect(got).toEqual(want)
})

test('a reset restarts from new; nothing graded after it is null', () => {
    const after = replayReviews([
        { day: '2025-01-01', grade: 'easy' },
        { day: '2025-01-02', grade: 'reset' },
        { day: '2025-02-01', grade: 'good' },
    ])
    expect(after).toEqual(nextMemory(null, 'good', 0))
    expect(
        replayReviews([
            { day: '2025-01-01', grade: 'easy' },
            { day: '2025-01-02', grade: 'reset' },
        ]),
    ).toBeNull()
    expect(replayReviews([])).toBeNull()
})
