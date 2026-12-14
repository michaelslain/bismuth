import { test, expect } from 'bun:test'
import { applyReviewToRow, scheduleFieldsFrom } from '../../src/srs/reviewRow'
import { DEFAULT_SRS } from '../../src/srs/scheduler'

test('applyReviewToRow advances a new card via SM-2 (good)', () => {
    const note = { front: '2+2', back: '4', due: null, ease: 250, interval: 0 }
    const next = applyReviewToRow(note, 'good', '2026-05-30')
    expect(next.interval).toBe(1)
    expect(next.ease).toBe(250)
    expect(next.due).toBe('2026-05-31')
    expect(next.front).toBe('2+2') // other fields preserved
})

test('applyReviewToRow advances a new card (easy => 4 days, ease bump)', () => {
    const next = applyReviewToRow(
        { front: 'q', back: 'a', due: null },
        'easy',
        '2026-05-30',
    )
    expect(next.interval).toBe(4)
    expect(next.ease).toBe(270)
    expect(next.due).toBe('2026-06-03')
})

test('applyReviewToRow treats an empty-string due as a new card', () => {
    const next = applyReviewToRow(
        { front: 'q', back: 'a', due: '' },
        'good',
        '2026-05-30',
    )
    expect(next.interval).toBe(1) // new-card schedule, not an existing-card advance
    expect(next.due).toBe('2026-05-31')
})

test('applyReviewToRow uses existing scheduling when due is set', () => {
    const note = {
        front: 'q',
        back: 'a',
        due: '2026-05-30',
        interval: 10,
        ease: 250,
    }
    const next = applyReviewToRow(note, 'good', '2026-05-30')
    expect(next.interval).toBeGreaterThan(10) // interval grows by ease/100
})

test('applyReviewToRow: EASY on an existing card bumps ease and outpaces GOOD', () => {
    // The Easy grade is a first-class SM-2 response, not an alias of Good: it must
    // raise the ease AND schedule further out (interval * ease/100 * easyBonus).
    const note = {
        front: 'q',
        back: 'a',
        due: '2026-05-30',
        interval: 10,
        ease: 250,
    }
    const easy = applyReviewToRow(note, 'easy', '2026-05-30')
    const good = applyReviewToRow(note, 'good', '2026-05-30')
    expect(easy.ease).toBe(270) // 250 + easeStep(20)
    expect(easy.interval as number).toBeGreaterThan(good.interval as number) // easy schedules further out
})

test('applyReviewToRow: EASY schedules the reverse (*Back) columns independently', () => {
    const note = {
        front: 'red',
        back: 'אדום',
        due: '2026-05-01',
        interval: 5,
        ease: 250, // forward untouched
        dueBack: '2026-05-30',
        intervalBack: 8,
        easeBack: 250,
    }
    const next = applyReviewToRow(note, 'easy', '2026-05-30', undefined, {
        due: 'dueBack',
        ease: 'easeBack',
        interval: 'intervalBack',
    })
    expect(next.easeBack).toBe(270)
    expect(next.intervalBack as number).toBeGreaterThan(8)
    expect(next.due).toBe('2026-05-01') // forward columns left alone
    expect(next.ease).toBe(250)
})

test('applyReviewToRow coerces string-typed interval/ease from frontmatter (no NaN)', () => {
    // Frontmatter values arrive as strings; the SM-2 math must still compute.
    const note = {
        front: 'q',
        back: 'a',
        due: '2026-05-30',
        interval: '10',
        ease: '250',
    }
    const next = applyReviewToRow(note, 'good', '2026-05-30')
    expect(Number.isNaN(next.interval as number)).toBe(false)
    expect(next.interval).toBeGreaterThan(10) // interval grows by ease/100
    expect(next.ease).toBe(250)
    expect(typeof next.due).toBe('string')
    expect(next.due).not.toContain('NaN')
})

test('applyReviewToRow falls back to defaults when interval/ease are non-numeric strings', () => {
    const note = {
        front: 'q',
        back: 'a',
        due: '2026-05-30',
        interval: 'oops',
        ease: 'bad',
    }
    const next = applyReviewToRow(note, 'good', '2026-05-30')
    expect(Number.isNaN(next.interval as number)).toBe(false)
    expect(Number.isNaN(next.ease as number)).toBe(false)
})

test('applyReviewToRow advances the reverse (*Back) columns independently when given reverse fields', () => {
    const note = {
        front: 'red',
        back: 'אדום',
        due: '2026-05-01',
        interval: 5,
        ease: 250, // forward: already scheduled
        dueBack: null,
        easeBack: 250,
        intervalBack: 0, // reverse: a new card
    }
    const next = applyReviewToRow(note, 'good', '2026-05-30', undefined, {
        due: 'dueBack',
        ease: 'easeBack',
        interval: 'intervalBack',
    })
    // reverse columns advance as a new card (good => 1 day)
    expect(next.dueBack).toBe('2026-05-31')
    expect(next.intervalBack).toBe(1)
    // forward columns are left untouched
    expect(next.due).toBe('2026-05-01')
    expect(next.interval).toBe(5)
    expect(next.ease).toBe(250)
})

const FSRS = { ...DEFAULT_SRS, scheduler: 'fsrs' as const }

test('fsrs row: a new card gets stability and difficulty columns', () => {
    const next = applyReviewToRow({ front: 'q', due: null }, 'good', '2026-05-30', FSRS)
    expect(next.dueStability).toBe(2.3065)
    expect(next.dueDifficulty).toBe(2.1181)
    expect(next.interval).toBe(2)
    expect('dueReviews' in next).toBe(false) // a row without a log never gains one
})

test('fsrs row: the reverse side reads and writes its own memory columns', () => {
    const next = applyReviewToRow(
        { dueStability: 99, dueDifficulty: 3, dueBack: null },
        'good',
        '2026-05-30',
        FSRS,
        { due: 'dueBack', ease: 'easeBack', interval: 'intervalBack' },
    )
    expect(next.dueBackStability).toBe(2.3065)
    expect(next.dueStability).toBe(99)
})

test('fsrs row: values arriving as strings are read', () => {
    const next = applyReviewToRow(
        {
            due: '2026-06-10',
            interval: '10',
            ease: '250',
            dueStability: '10',
            dueDifficulty: '5',
        },
        'good',
        '2026-06-10',
        FSRS,
    )
    expect(next.dueStability as number).toBeGreaterThan(10)
})

test('fsrs row: an unseeded card with a log is seeded by replaying it, and the log grows', () => {
    const note = {
        due: '2026-06-10',
        interval: 5,
        ease: 250,
        dueReviews: '2026-06-01:good 2026-06-05:good',
    }
    const next = applyReviewToRow(note, 'good', '2026-06-10', FSRS)
    expect(next.dueReviews).toBe(
        '2026-06-01:good 2026-06-05:good 2026-06-10:good',
    )
    const replayed = applyReviewToRow(
        { ...note, dueReviews: '2026-06-01:easy 2026-06-05:again' },
        'good',
        '2026-06-10',
        FSRS,
    )
    expect(replayed.dueStability).not.toBe(next.dueStability)
})

test('sm2 row: stability and difficulty keys are removed, the log still grows', () => {
    const next = applyReviewToRow(
        {
            due: '2026-06-10',
            interval: 5,
            ease: 250,
            dueStability: 5,
            dueDifficulty: 5,
            dueReviews: '2026-06-05:good',
        },
        'again',
        '2026-06-10',
    )
    expect('dueStability' in next).toBe(false)
    expect('dueDifficulty' in next).toBe(false)
    expect(next.dueReviews).toBe('2026-06-05:good 2026-06-10:again')
})

test('an unreadable due, NaN interval or garbage stability never produces NaN or throws', () => {
    for (const note of [
        { due: 'next week', interval: 3, ease: 250 },
        { due: '2026-02-30', interval: 3, ease: 250 },
        { due: '2026-06-10', interval: NaN, ease: 'x' },
        { due: '2026-06-10', interval: 3, ease: 250, dueStability: 'abc', dueDifficulty: -4 },
    ]) {
        for (const cfg of [FSRS, DEFAULT_SRS]) {
            const next = applyReviewToRow(note, 'good', '2026-06-10', cfg)
            expect(next.due).toMatch(/^\d{4}-\d{2}-\d{2}$/)
            expect(Number.isFinite(next.interval as number)).toBe(true)
            expect(Number.isFinite(next.ease as number)).toBe(true)
        }
    }
    // unreadable due = new card
    expect(applyReviewToRow({ due: 'next week' }, 'good', '2026-06-10').interval).toBe(1)
})

test('scheduleFieldsFrom needs all three names', () => {
    expect(scheduleFieldsFrom({ dueField: 'a', easeField: 'b' })).toBeUndefined()
    expect(
        scheduleFieldsFrom({ dueField: 'a', easeField: 'b', intervalField: 'c' }),
    ).toEqual({ due: 'a', ease: 'b', interval: 'c' })
})

test('a datetime due still counts as known: sm2 keeps its interval, fsrs keeps its memory pair', () => {
    const note = { due: '2026-06-10T09:00', interval: 30, ease: 250 }
    expect(applyReviewToRow(note, 'good', '2026-06-10').interval).toBe(75)
    expect(applyReviewToRow({ ...note, due: '2026-6-1' }, 'good', '2026-06-10').interval).toBe(75)
    const withPair = { ...note, dueStability: 30, dueDifficulty: 5 }
    const kept = applyReviewToRow(withPair, 'good', '2026-06-10', FSRS)
    const clean = applyReviewToRow({ ...withPair, due: '2026-06-10' }, 'good', '2026-06-10', FSRS)
    expect(kept.dueStability).toBe(clean.dueStability)
})

test('fsrs row: a stored pair that cannot have produced the interval is not trusted', () => {
    // lapsed to 2 days by an older app, stability left at 300: reseed from interval and ease
    const stale = { due: '2026-06-12', interval: 2, ease: 250, dueStability: 300, dueDifficulty: 5 }
    const next = applyReviewToRow(stale, 'good', '2026-06-12', FSRS)
    const reseeded = applyReviewToRow({ due: '2026-06-12', interval: 2, ease: 250 }, 'good', '2026-06-12', FSRS)
    expect(next.dueStability).toBe(reseeded.dueStability)
    // the same pair stands when the review log says it is current
    const logged = { ...stale, dueReviews: '2026-06-10:good' }
    const trusted = applyReviewToRow(logged, 'good', '2026-06-12', FSRS)
    expect(trusted.dueStability).not.toBe(reseeded.dueStability)
    // a log that is not current is ignored too
    const old = applyReviewToRow({ ...stale, dueReviews: '2026-01-01:good' }, 'good', '2026-06-12', FSRS)
    expect(old.dueStability).toBe(reseeded.dueStability)
})
