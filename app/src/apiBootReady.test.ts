// app/src/apiBootReady.test.ts
import { test, expect, afterEach } from 'bun:test'
import { httpTransport, bootRetry } from './api'

const realFetch = globalThis.fetch
const saved = { ...bootRetry }
afterEach(() => {
    globalThis.fetch = realFetch
    Object.assign(bootRetry, saved)
})

const fakeFetch = (upAt: number, urls: string[]) => {
    globalThis.fetch = (async (url: string) => {
        urls.push(url)
        if (Date.now() < upAt) throw new TypeError('connection refused')
        return new Response('{"ok":1}')
    }) as unknown as typeof fetch
}

test('N concurrent boot GETs share one probe loop, then each runs once more', async () => {
    bootRetry.stepMs = 20
    const urls: string[] = []
    fakeFetch(Date.now() + 200, urls)
    const t = httpTransport('http://x:1')
    const N = 8
    const out = await Promise.all(
        Array.from({ length: N }, (_, i) => t.getJson<{ ok: number }>(`/p${i}`)),
    )
    expect(out.every(o => o.ok === 1)).toBe(true)
    const probes = urls.filter(u => u.endsWith('/config')).length
    const reads = urls.filter(u => /\/p\d$/.test(u))
    expect(reads.length).toBe(2 * N) // one failed attempt + one retry each
    expect(probes).toBeLessThanOrEqual(Math.ceil(200 / 20) + 2) // one loop, not N
})

test('never-up core rejects with the connect error after the deadline', async () => {
    bootRetry.stepMs = 10
    bootRetry.budgetMs = 100
    const urls: string[] = []
    fakeFetch(Infinity, urls)
    const t = httpTransport('http://x:1')
    const started = Date.now()
    await expect(t.getJson('/a')).rejects.toThrow('connection refused')
    expect(Date.now() - started).toBeGreaterThanOrEqual(95)
})
