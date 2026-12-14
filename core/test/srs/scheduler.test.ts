import { test, expect } from 'bun:test'
import {
    schedule,
    formatScheduling,
    parseScheduling,
    memoryFits,
    trustedScheduling,
    DEFAULT_SRS,
} from '../../src/srs/scheduler'
import { addDaysISO } from '../../src/dates'
import type { SchedulingInfo } from '../../src/srs/types'

const TODAY = '2026-05-27'

test('a custom SrsConfig overrides the SM-2 constants', () => {
    const cfg = {
        ...DEFAULT_SRS,
        baseEase: 300,
        easyGraduatingInterval: 7,
        goodGraduatingInterval: 2,
    }
    expect(schedule(null, 'good', TODAY, cfg).interval).toBe(2) // goodGraduatingInterval
    const easy = schedule(null, 'easy', TODAY, cfg)
    expect(easy.interval).toBe(7) // easyGraduatingInterval
    expect(easy.ease).toBe(320) // baseEase + easeStep(20)
})

test('new card: good -> interval 1, ease 250', () => {
    const r = schedule(null, 'good', TODAY)
    expect(r.interval).toBe(1)
    expect(r.ease).toBe(250)
    expect(r.due).toBe('2026-05-28')
})

test('new card: easy -> interval 4, ease 270', () => {
    const r = schedule(null, 'easy', TODAY)
    expect(r.interval).toBe(4)
    expect(r.ease).toBe(270)
    expect(r.due).toBe('2026-05-31')
})

test('new card: hard -> interval 1, ease 250', () => {
    const r = schedule(null, 'hard', TODAY)
    expect(r.interval).toBe(1)
    expect(r.ease).toBe(250)
})

test('reviewing good multiplies interval by ease/100', () => {
    const prev: SchedulingInfo = { due: TODAY, interval: 10, ease: 250 }
    const r = schedule(prev, 'good', TODAY)
    expect(r.interval).toBe(25)
    expect(r.ease).toBe(250)
})

test('reviewing easy bumps ease and applies easyBonus', () => {
    const prev: SchedulingInfo = { due: TODAY, interval: 10, ease: 250 }
    const r = schedule(prev, 'easy', TODAY)
    expect(r.ease).toBe(270)
    expect(r.interval).toBe(35)
})

test('reviewing hard halves interval and drops ease, floor 130', () => {
    const prev: SchedulingInfo = { due: TODAY, interval: 10, ease: 140 }
    const r = schedule(prev, 'hard', TODAY)
    expect(r.ease).toBe(130)
    expect(r.interval).toBe(5)
})

test('hard never produces interval below 1', () => {
    const prev: SchedulingInfo = { due: TODAY, interval: 1, ease: 250 }
    const r = schedule(prev, 'hard', TODAY)
    expect(r.interval).toBe(1)
})

test('formatScheduling renders one entry', () => {
    const s: SchedulingInfo[] = [{ due: '2026-06-01', interval: 4, ease: 270 }]
    expect(formatScheduling(s)).toBe('<!--SR:!2026-06-01,4,270-->')
})

test('formatScheduling renders multiple entries concatenated', () => {
    const s: SchedulingInfo[] = [
        { due: '2026-06-01', interval: 4, ease: 270 },
        { due: '2026-06-02', interval: 1, ease: 250 },
    ]
    expect(formatScheduling(s)).toBe(
        '<!--SR:!2026-06-01,4,270!2026-06-02,1,250-->',
    )
})

test('parseScheduling reads entries back', () => {
    const parsed = parseScheduling(
        '<!--SR:!2026-06-01,4,270!2026-06-02,1,250-->',
    )
    expect(parsed).toEqual([
        { due: '2026-06-01', interval: 4, ease: 270 },
        { due: '2026-06-02', interval: 1, ease: 250 },
    ])
})

test('parseScheduling returns [] when no comment present', () => {
    expect(parseScheduling('just text')).toEqual([])
})

test('addDays handles month rollover', () => {
    expect(addDaysISO('2026-05-31', 1)).toBe('2026-06-01')
    expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01')
})

test('interval is clamped to MAX_INTERVAL', () => {
    const prev = { due: '2026-05-27', interval: 1_000_000, ease: 250 }
    const r = schedule(prev, 'good', '2026-05-27')
    expect(r.interval).toBe(36525)
})

const FSRS = { ...DEFAULT_SRS, scheduler: 'fsrs' as const }

test('sm2: again schedules exactly like hard and carries no memory keys', () => {
    const prev: SchedulingInfo = { due: '2026-06-01', interval: 10, ease: 250 }
    const again = schedule(prev, 'again', TODAY)
    expect(again).toEqual(schedule(prev, 'hard', TODAY))
    expect('stability' in again).toBe(false)
    expect('difficulty' in again).toBe(false)
})

test('fsrs: a new card gets the first-review state and keeps baseEase', () => {
    const r = schedule(null, 'good', TODAY, { ...FSRS, baseEase: 280 })
    expect(r).toEqual({
        due: '2026-05-29',
        interval: 2,
        ease: 280,
        stability: 2.3065,
        difficulty: 2.1181,
    })
})

test('fsrs: elapsed days run from the last review, never negative', () => {
    const prev: SchedulingInfo = {
        due: '2026-06-10',
        interval: 10,
        ease: 250,
        stability: 10,
        difficulty: 5,
    }
    // reviewed on its due date: 10 days elapsed
    const onTime = schedule(prev, 'good', '2026-06-10', FSRS)
    // reviewed the day it was last seen: 0 elapsed
    const early = schedule(prev, 'good', '2026-05-31', FSRS)
    const before = schedule(prev, 'good', '2026-05-01', FSRS) // negative: clamps to 0
    expect(onTime.stability!).toBeGreaterThan(early.stability!)
    expect(early.stability).toBe(before.stability)
    expect(onTime.ease).toBe(250)
})

test('fsrs: a card with no memory state is seeded from its sm2 interval and ease', () => {
    const prev: SchedulingInfo = { due: '2026-06-10', interval: 21, ease: 250 }
    const r = schedule(prev, 'good', '2026-06-10', FSRS)
    const seeded = schedule(
        { ...prev, stability: 21, difficulty: 6.3765 },
        'good',
        '2026-06-10',
        FSRS,
    )
    expect(r.stability).toBeCloseTo(seeded.stability!, 2)
})

test('fsrs: garbage in the previous state never yields NaN', () => {
    const r = schedule(
        { due: 'nope', interval: NaN, ease: NaN, stability: NaN, difficulty: 99 },
        'good',
        TODAY,
        FSRS,
    )
    expect(r.due).toBe('2026-05-29')
    for (const v of [r.interval, r.ease, r.stability, r.difficulty])
        expect(Number.isFinite(v)).toBe(true)
})

test('memory pair round-trips through the SR + FSRS comments, mixed with plain entries', () => {
    const text = '<!--SR:!2026-06-01,4,270!2026-06-02,1,250--><!--FSRS:12.5,6.1;x-->'
    const entries = parseScheduling(text)
    expect(entries[0]).toEqual({
        due: '2026-06-01',
        interval: 4,
        ease: 270,
        stability: 12.5,
        difficulty: 6.1,
    })
    expect('stability' in entries[1]).toBe(false)
    expect(formatScheduling(entries)).toBe(text)
    const plain = '<!--SR:!2026-06-01,4,270!2026-06-02,1,250-->'
    expect(formatScheduling(parseScheduling(plain))).toBe(plain)
})

test('memoryFits accepts the interval a stability gives and rejects a stale pair', () => {
    expect(memoryFits(20, 20)).toBe(true)
    expect(memoryFits(2, 300)).toBe(false)
    expect(memoryFits(208, 2.3)).toBe(false)
    expect(trustedScheduling({ due: '2026-06-01', interval: 2, ease: 250, stability: 300, difficulty: 5 })).toEqual({
        due: '2026-06-01',
        interval: 2,
        ease: 250,
    })
})
