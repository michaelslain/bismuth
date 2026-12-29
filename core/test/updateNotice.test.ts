import { expect, test } from 'bun:test'
import { relaunchNotice } from '../src/updateNotice'
import { noteWindowSeen, windowSeen } from '../src/updateSeen'
import { instantWait } from './support/instantWait'

test('the countdown waits while work is busy and starts over once it is done', async () => {
    const busyFor = [false, true, true, false, false, false]
    let call = 0
    const ticks: number[] = []
    const done = await relaunchNotice(
        3,
        undefined,
        left => ticks.push(left),
        async () => {},
        () => busyFor[call++] ?? false,
        () => true,
    )
    expect(done).toBe(true)
    expect(ticks).toEqual([3, 0, 0, 3, 2, 1])
})

test('a cancel while waiting for busy work stops the countdown', async () => {
    const abort = new AbortController()
    const ticks: number[] = []
    const done = await relaunchNotice(
        3,
        abort.signal,
        left => ticks.push(left),
        async () => abort.abort(),
        () => true,
    )
    expect(done).toBe(false)
    expect(ticks).toEqual([0])
})

test('the default busy check reads idle with nothing running', async () => {
    noteWindowSeen()
    const ticks: number[] = []
    expect(await relaunchNotice(2, undefined, l => ticks.push(l), instantWait())).toBe(true)
    expect(ticks).toEqual([2, 1])
})

test('the countdown never runs out while no window is in view, and starts over when one is again', async () => {
    const inView = [true, true, false, false, true, true, true]
    let call = 0
    const ticks: number[] = []
    const done = await relaunchNotice(
        3,
        undefined,
        left => ticks.push(left),
        async () => {},
        () => false,
        () => inView[call++]!,
    )
    expect(done).toBe(true)
    expect(ticks).toEqual([3, 2, 3, 3, 3, 2, 1])
})

test('a window counts as in view until its polls stop', () => {
    noteWindowSeen(10_000)
    expect(windowSeen(12_000)).toBe(true)
    expect(windowSeen(16_000)).toBe(false)
})
