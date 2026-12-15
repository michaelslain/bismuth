// The test lock replay (scripts/testLockReplay.ts): waits under one or more sharing runs.
import { expect, test } from 'bun:test'
import { replay } from './testLockReplay'

const run = (askedAt: number, sharedMs: number, wholeMs = 0) => ({ askedAt, sharedMs, wholeMs })

test('one slot makes each run wait for the one before it', () => {
    const r = replay([run(0, 10_000), run(0, 10_000), run(0, 10_000)], 1, [1])
    expect(r.waitedMs).toEqual([0, 10_000, 20_000])
})

test('sharing runs go together, each slowed by the measured factor', () => {
    const r = replay([run(0, 10_000), run(0, 10_000)], 2, [1, 2])
    expect(r.waitedMs).toEqual([0, 0])
    expect(r.endMs).toBe(20_000)
})

test('a run that needs the lock whole waits for the sharers and holds back those after it', () => {
    const r = replay([run(0, 10_000), run(1000, 0, 5000), run(2000, 1000)], 3, [1])
    expect(r.waitedMs).toEqual([0, 9000, 13_000])
})

test('a run whose whole part comes after its shared part waits again for the other sharers', () => {
    const r = replay([run(0, 2000, 1000), run(0, 6000)], 2, [1])
    expect(r.waitedMs).toEqual([4000, 0])
})
