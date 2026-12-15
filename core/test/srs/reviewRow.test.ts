import { test, expect } from 'bun:test'
import { applyReviewToRow, scheduleFieldsFrom } from '../../src/srs/reviewRow'
import { BASE_EASE, DEFAULT_SRS } from '../../src/srs/scheduler'

test('applyReviewToRow advances a new card (good)', () => {
    const note = { front: '2+2', back: '4', due: null, ease: 250, interval: 0 }
    const next = applyReviewToRow(note, 'good', '2026-05-30')
    expect(next.interval).toBe(2)
    expect(next.ease).toBe(250)
    expect(next.due).toBe('2026-06-01')
    expect(next.front).toBe('2+2') // other fields preserved
})

test('applyReviewToRow advances a new card (easy lands further out than good)', () => {
    const easy = applyReviewToRow({ front: 'q', back: 'a', due: null }, 'easy', '2026-05-30')
    const good = applyReviewToRow({ front: 'q', back: 'a', due: null }, 'good', '2026-05-30')
    expect(easy.interval as number).toBeGreaterThan(good.interval as number)
    expect(easy.ease).toBe(BASE_EASE) // ease is carried, never grown
})

test('applyReviewToRow treats an empty-string due as a new card', () => {
    const next = applyReviewToRow(
        { front: 'q', back: 'a', due: '' },
        'good',
        '2026-05-30',
    )
    expect(next.interval).toBe(2) // new-card schedule, not an existing-card advance
    expect(next.due).toBe('2026-06-01')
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
    expect(next.interval).toBeGreaterThan(10) // a card remembered on its due date grows
})

test('applyReviewToRow: easy on an existing card schedules further out than good', () => {
    const note = {
        front: 'q',
        back: 'a',
        due: '2026-05-30',
        interval: 10,
        ease: 250,
    }
    const easy = applyReviewToRow(note, 'easy', '2026-05-30')
    const good = applyReviewToRow(note, 'good', '2026-05-30')
    expect(easy.ease).toBe(250) // the ease column is carried as written
    expect(easy.interval as number).toBeGreaterThan(good.interval as number)
})

test('applyReviewToRow: easy schedules the reverse (*Back) columns independently', () => {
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
    expect(next.intervalBack as number).toBeGreaterThan(8)
    expect(next.dueBackStability as number).toBeGreaterThan(8)
    expect(next.due).toBe('2026-05-01') // forward columns left alone
    expect(next.ease).toBe(250)
    expect('dueStability' in next).toBe(false)
})

test('applyReviewToRow coerces string-typed interval/ease from frontmatter (no NaN)', () => {
    // Frontmatter values arrive as strings; the math must still compute.
    const note = {
        front: 'q',
        back: 'a',
        due: '2026-05-30',
        interval: '10',
        ease: '250',
    }
    const next = applyReviewToRow(note, 'good', '2026-05-30')
    expect(Number.isNaN(next.interval as number)).toBe(false)
    expect(next.interval).toBeGreaterThan(10)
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
    expect(next.ease).toBe(BASE_EASE)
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
    // reverse columns advance as a new card
    expect(next.dueBack).toBe('2026-06-01')
    expect(next.intervalBack).toBe(2)
    // forward columns are left untouched
    expect(next.due).toBe('2026-05-01')
    expect(next.interval).toBe(5)
    expect(next.ease).toBe(250)
})

test('a card with only interval and ease keeps its due date until reviewed, then is seeded from its interval', () => {
    const note = { front: 'q', back: 'a', due: '2026-07-01', interval: 20, ease: 250 }
    const before = structuredClone(note)
    const next = applyReviewToRow(note, 'good', '2026-07-01')
    expect(note).toEqual(before) // the review returns a new row; the stored one is untouched
    // Seeded from the 20-day interval: a new card's first-review stability would be 2.3065.
    expect(next.dueStability as number).toBeGreaterThan(20)
    expect(next.interval as number).toBeGreaterThan(20)
    // Reviewed early, the same card still reads its interval rather than starting over.
    const early = applyReviewToRow(note, 'hard', '2026-06-20')
    expect(early.dueStability as number).toBeGreaterThan(5)
    expect(early.interval as number).toBeGreaterThan(5)
})

test('a new card gets stability and difficulty columns', () => {
    const next = applyReviewToRow({ front: 'q', due: null }, 'good', '2026-05-30')
    expect(next.dueStability).toBe(2.3065)
    expect(next.dueDifficulty).toBe(2.1181)
    expect(next.interval).toBe(2)
    expect('dueReviews' in next).toBe(false) // a row without a log never gains one
})

test('the reverse side reads and writes its own memory columns', () => {
    const next = applyReviewToRow(
        { dueStability: 99, dueDifficulty: 3, dueBack: null },
        'good',
        '2026-05-30',
        undefined,
        { due: 'dueBack', ease: 'easeBack', interval: 'intervalBack' },
    )
    expect(next.dueBackStability).toBe(2.3065)
    expect(next.dueStability).toBe(99)
})

test('values arriving as strings are read', () => {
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
    )
    expect(next.dueStability as number).toBeGreaterThan(10)
})

test('an unseeded card with a log is seeded by replaying it, and the log grows', () => {
    const note = {
        due: '2026-06-10',
        interval: 5,
        ease: 250,
        dueReviews: '2026-06-01:good 2026-06-05:good',
    }
    const next = applyReviewToRow(note, 'good', '2026-06-10')
    expect(next.dueReviews).toBe(
        '2026-06-01:good 2026-06-05:good 2026-06-10:good',
    )
    const replayed = applyReviewToRow(
        { ...note, dueReviews: '2026-06-01:easy 2026-06-05:again' },
        'good',
        '2026-06-10',
    )
    expect(replayed.dueStability).not.toBe(next.dueStability)
})

test('a row whose stability or difficulty is out of range is reseeded, and the log still grows', () => {
    const next = applyReviewToRow(
        {
            due: '2026-06-10',
            interval: 5,
            ease: 250,
            dueStability: 5,
            dueDifficulty: 99,
            dueReviews: '2026-06-05:good',
        },
        'again',
        '2026-06-10',
    )
    expect(Number.isFinite(next.dueStability as number)).toBe(true)
    expect(next.dueDifficulty as number).toBeLessThanOrEqual(10)
    expect(next.dueReviews).toBe('2026-06-05:good 2026-06-10:again')
})

test('an unreadable due, NaN interval or garbage stability never produces NaN or throws', () => {
    for (const note of [
        { due: 'next week', interval: 3, ease: 250 },
        { due: '2026-02-30', interval: 3, ease: 250 },
        { due: '2026-06-10', interval: NaN, ease: 'x' },
        { due: '2026-06-10', interval: 3, ease: 250, dueStability: 'abc', dueDifficulty: -4 },
    ]) {
        for (const cfg of [DEFAULT_SRS, { desiredRetention: 0.8 }]) {
            const next = applyReviewToRow(note, 'good', '2026-06-10', cfg)
            expect(next.due).toMatch(/^\d{4}-\d{2}-\d{2}$/)
            expect(Number.isFinite(next.interval as number)).toBe(true)
            expect(Number.isFinite(next.ease as number)).toBe(true)
        }
    }
    // unreadable due and no interval = new card
    expect(applyReviewToRow({ due: 'next week' }, 'good', '2026-06-10').interval).toBe(2)
})

test('an unreadable due beside a real interval keeps the card\'s history', () => {
    // SM-2 never read the date, so rows like this exist; one review must not reset them to new
    const garbled = applyReviewToRow({ due: 'next week', interval: 40, ease: 250 }, 'good', '2026-06-10')
    const dueToday = applyReviewToRow({ due: '2026-06-10', interval: 40, ease: 250 }, 'good', '2026-06-10')
    expect(garbled.interval).toBe(dueToday.interval)
    expect(garbled.interval as number).toBeGreaterThan(40)
})

test('scheduleFieldsFrom needs all three names', () => {
    expect(scheduleFieldsFrom({ dueField: 'a', easeField: 'b' })).toBeUndefined()
    expect(
        scheduleFieldsFrom({ dueField: 'a', easeField: 'b', intervalField: 'c' }),
    ).toEqual({ due: 'a', ease: 'b', interval: 'c' })
})

test('a datetime due still counts as known and keeps its memory pair', () => {
    const note = { due: '2026-06-10T09:00', interval: 30, ease: 250 }
    expect(applyReviewToRow(note, 'good', '2026-06-10').interval).toBeGreaterThan(30)
    const withPair = { ...note, dueStability: 30, dueDifficulty: 5 }
    const kept = applyReviewToRow(withPair, 'good', '2026-06-10')
    const clean = applyReviewToRow({ ...withPair, due: '2026-06-10' }, 'good', '2026-06-10')
    expect(kept.dueStability).toBe(clean.dueStability)
})

test('a stored pair that cannot have produced the interval is not trusted', () => {
    // lapsed to 2 days by an older app, stability left at 300: reseed from interval and ease
    const stale = { due: '2026-06-12', interval: 2, ease: 250, dueStability: 300, dueDifficulty: 5 }
    const next = applyReviewToRow(stale, 'good', '2026-06-12')
    const reseeded = applyReviewToRow({ due: '2026-06-12', interval: 2, ease: 250 }, 'good', '2026-06-12')
    expect(next.dueStability).toBe(reseeded.dueStability)
    // the same pair stands when the review log says it is current
    const logged = { ...stale, dueReviews: '2026-06-10:good' }
    const trusted = applyReviewToRow(logged, 'good', '2026-06-12')
    expect(trusted.dueStability).not.toBe(reseeded.dueStability)
    // a log that is not current is ignored too
    const old = applyReviewToRow({ ...stale, dueReviews: '2026-01-01:good' }, 'good', '2026-06-12')
    expect(old.dueStability).toBe(reseeded.dueStability)
})
