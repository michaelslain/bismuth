import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { noteSave, SLOW_SAVE_MS, slowSaves } from './savesUnderWay'

beforeEach(() => void jest.useFakeTimers())
afterEach(() => void jest.useRealTimers())
const settled = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
}

test('a quick save is never listed', async () => {
    await noteSave('a.md', Promise.resolve())
    await settled()
    jest.advanceTimersByTime(SLOW_SAVE_MS * 2)
    expect(slowSaves()).toEqual([])
})

test('a slow save is listed until it lands, one entry a save', async () => {
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    void noteSave('a.md', first.promise)
    void noteSave('a.md', second.promise)
    jest.advanceTimersByTime(SLOW_SAVE_MS)
    expect(slowSaves()).toEqual(['a.md', 'a.md'])
    first.resolve()
    await settled()
    expect(slowSaves()).toEqual(['a.md'])
    second.resolve()
    await settled()
    expect(slowSaves()).toEqual([])
})

test('a slow save that fails leaves the list and still rejects for its caller', async () => {
    const w = Promise.withResolvers<void>()
    const seen = noteSave('a.md', w.promise).catch(e => (e as Error).message)
    jest.advanceTimersByTime(SLOW_SAVE_MS)
    w.reject(new Error('disk full'))
    expect(await seen).toBe('disk full')
    await settled()
    expect(slowSaves()).toEqual([])
})
