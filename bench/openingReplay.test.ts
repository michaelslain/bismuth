import { expect, test } from 'bun:test'
import { fitUse, gainOf, hitsOf, neededByChat, parseVerdict, pickRidge, rollingFolds, summarize, sumHits } from './openingReplayCases'
import type { Opening } from './openingReplayCases'

const opening = (i: number): Opening => ({
    session: `s${i}`,
    at: i,
    today: ['b'],
    notes: [
        { name: 'a', needed: true, x: { sinceWritten: 0.1, sinceOpened: 0.1 + (i % 3) / 10, chatsOpened: 1 } },
        { name: 'b', needed: i % 4 === 0, x: { sinceWritten: 3, sinceOpened: 3, chatsOpened: 0 } },
        { name: 'c', needed: false, x: { sinceWritten: 4, sinceOpened: 3, chatsOpened: 0 } },
    ],
})
const openings = Array.from({ length: 16 }, (_, i) => opening(i))

test('a chat needs what any of its prompts was graded 2 on, from its first prompt on', () => {
    const rows = [{ session: 'x', line: 9, at: 5 }, { session: 'x', line: 1, at: 2 }, { session: 'y', line: 1, at: 1 }]
    const chats = neededByChat(rows, new Map<string, Record<string, number>>([['x:9', { a: 2, b: 1 }], ['x:1', { c: 2 }], ['y:1', { a: 1 }]]))
    expect(chats).toEqual([{ session: 'x', at: 2, needed: new Set(['a', 'c']) }])
})

test('every fold is scored by a fit on earlier chats only, and each later chat once', () => {
    const folds = rollingFolds(openings, 4)
    for (const f of folds) expect(Math.max(...f.fit.map(o => o.at))).toBeLessThan(Math.min(...f.score.map(o => o.at)))
    expect(folds.flatMap(f => f.score)).toEqual(openings.slice(8))
})

test('the fit learns that a recently used note is needed', () => {
    const m = fitUse(openings, pickRidge(openings))
    expect(m.weights.sinceWritten).toBeLessThan(0)
    expect(m.weights.chatsOpened).toBeGreaterThan(0)
})

test('hits count needed notes named by each index', () => {
    const hs = [hitsOf(opening(1), () => ['a']), hitsOf(opening(4), () => ['a', 'c'])]
    expect(sumHits(hs)).toEqual({ needed: 3, today: 1, ranked: 2, listedToday: 2, listedRanked: 3 })
    expect(gainOf(hs).hi).toBeLessThanOrEqual(1)
})

test('a verdict needs both answers, and only a reply that still answers counts as followed', () => {
    expect(parseVerdict('Sure: {"repeats":false,"answers":true}')).toEqual({ repeats: false, answers: true })
    expect(parseVerdict('{"repeats":false}')).toBeNull()
    expect(parseVerdict('no')).toBeNull()
    const row = { moment: 'm', kind: 'short', part: 'dev', arm: 'new' } as const
    expect(summarize([{ ...row, chars: 10, repeats: false, answers: true }, { ...row, chars: 30, repeats: false, answers: false }])).toEqual({ replies: 2, followed: 1, answered: 1, medianChars: 20 })
})
