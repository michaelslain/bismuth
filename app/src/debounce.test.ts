// app/src/debounce.test.ts
import { test, expect } from 'bun:test'
import { debounce, sleep, backoffDelay } from './debounce'

test('coalesces rapid successive calls into a single invocation', async () => {
    let calls = 0
    const d = debounce(() => {
        calls++
    }, 20)
    d()
    d()
    d()
    expect(calls).toBe(0) // nothing fires synchronously
    await sleep(40)
    expect(calls).toBe(1)
})

test('invokes with the arguments from the most recent call', async () => {
    const seen: number[] = []
    const d = debounce((n: number) => {
        seen.push(n)
    }, 20)
    d(1)
    d(2)
    d(3)
    await sleep(40)
    expect(seen).toEqual([3])
})

test('fires again for a fresh burst after the wait elapses', async () => {
    let calls = 0
    const d = debounce(() => {
        calls++
    }, 20)
    d()
    await sleep(40)
    d()
    await sleep(40)
    expect(calls).toBe(2)
})

test('cancel() prevents a pending invocation', async () => {
    let calls = 0
    const d = debounce(() => {
        calls++
    }, 20)
    d()
    d.cancel()
    await sleep(40)
    expect(calls).toBe(0)
})

test('without maxWait, repeated calls defer indefinitely', async () => {
    let calls = 0
    const d = debounce(() => calls++, 50)
    for (let i = 0; i < 6; i++) {
        d()
        await sleep(30)
    }
    expect(calls).toBe(0) // 6 x 30ms of re-arming, never a 50ms gap
    d.cancel()
})

test('maxWait forces a call even while re-arming continues', async () => {
    let calls = 0
    const d = debounce(() => calls++, 50, { maxWait: 120 })
    for (let i = 0; i < 6; i++) {
        d()
        await sleep(30)
    }
    expect(calls).toBeGreaterThanOrEqual(1)
    d.cancel()
})

test('cancel clears a pending maxWait timer too', async () => {
    let calls = 0
    const d = debounce(() => calls++, 50, { maxWait: 60 })
    d()
    d.cancel()
    await sleep(150)
    expect(calls).toBe(0)
})

test('sleep resolves after the wait', async () => {
    const t = Date.now()
    await sleep(30)
    expect(Date.now() - t).toBeGreaterThanOrEqual(25)
})

test('backoffDelay doubles from 500 and caps at 8000', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(a => backoffDelay(a))).toEqual([
        500, 1000, 2000, 4000, 8000, 8000, 8000, 8000,
    ])
    expect(backoffDelay(2, 100, 1000)).toBe(400)
    expect(backoffDelay(5, 100, 1000)).toBe(1000)
})
