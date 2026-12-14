import { describe, expect, test } from 'bun:test'
import { aiReadout, compareEtaMs, compareReadout } from './mergeProgress'

describe('compareReadout', () => {
    test('names the newer pdf before its pages are counted', () => {
        expect(compareReadout('v2.pdf', undefined)).toBe('comparing pages with v2.pdf')
        expect(compareReadout('v2.pdf', { done: 0, total: 0 })).toBe('comparing pages with v2.pdf')
    })

    test('says how far the comparison is, then the time left', () => {
        expect(compareReadout('v2.pdf', { done: 46, total: 123 })).toBe('comparing pages with v2.pdf // 37%')
        expect(compareReadout('v2.pdf', { done: 46, total: 123 }, 14_000)).toBe('comparing pages with v2.pdf // 37% // about 15 s left')
        expect(compareReadout('v2.pdf', { done: 120, total: 123 }, 700)).toBe('comparing pages with v2.pdf // 97% // about 5 s left')
        expect(compareReadout('v2.pdf', { done: 2, total: 400 }, 150_000)).toBe('comparing pages with v2.pdf // 0% // about 3 min left')
        expect(compareReadout('v2.pdf', { done: 123, total: 123 })).toBe('comparing pages with v2.pdf // 100%')
    })
})

describe('compareEtaMs', () => {
    test('waits for a few pages, then extends the pace since the first count', () => {
        const first = { at: 1000, done: 0 }
        expect(compareEtaMs(undefined, 5000, { done: 10, total: 20 })).toBeUndefined()
        expect(compareEtaMs(first, 2000, { done: 2, total: 20 })).toBeUndefined()
        // 10 pages in 4 s: 10 left take another 4 s
        expect(compareEtaMs(first, 5000, { done: 10, total: 20 })).toBe(4000)
        expect(compareEtaMs(first, 9000, { done: 20, total: 20 })).toBeUndefined()
    })
})

describe('aiReadout', () => {
    test('names the pdf, then counts the seconds from the first one', () => {
        expect(aiReadout('v2.pdf', 0)).toBe('ai is matching pages with v2.pdf')
        expect(aiReadout('v2.pdf', 999)).toBe('ai is matching pages with v2.pdf')
        expect(aiReadout('v2.pdf', 1000)).toBe('ai is matching pages with v2.pdf // 1 s')
        expect(aiReadout('v2.pdf', 24_400)).toBe('ai is matching pages with v2.pdf // 24 s')
    })

    test('reads minutes and seconds past a minute', () => {
        expect(aiReadout('v2.pdf', 59_999)).toBe('ai is matching pages with v2.pdf // 59 s')
        expect(aiReadout('v2.pdf', 60_000)).toBe('ai is matching pages with v2.pdf // 1 min')
        expect(aiReadout('v2.pdf', 65_000)).toBe('ai is matching pages with v2.pdf // 1 min 5 s')
    })
})
