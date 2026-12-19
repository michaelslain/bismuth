import { test, expect } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { makeSampleVault } from './helpers'
import { ownerFetch } from './support/ownerFetch'

// pdf.js reads a PDF through GET /asset in fixed-size ranges. WebKit's cache keys an entry by URL
// alone: a stored piece, handed back after a 304 for a different range, gives pdf.js a chunk of the
// wrong length ("Bad end offset"). A ranged answer is therefore never stored and never a 304.
test('GET /asset answers every range with its own bytes, never a cacheable piece or a 304', async () => {
    const { vault, memory } = await makeSampleVault()
    const bytes = new Uint8Array(600_000).map((_, i) => i % 251)
    writeFileSync(join(vault, 'book.pdf'), bytes)
    const server = createServer({ vault, memory, port: 0 })
    const url = `http://localhost:${server.port}/asset?path=book.pdf`
    try {
        const whole = await ownerFetch(url)
        expect(whole.status).toBe(200)
        const etag = whole.headers.get('etag')!
        expect(whole.headers.get('cache-control')).toBe('private, no-cache')
        expect(etag).toStartWith('W/"r2-')
        await whole.arrayBuffer()

        // A plain revalidation of the whole file still costs a 304.
        const again = await ownerFetch(url, { headers: { 'If-None-Match': etag } })
        expect(again.status).toBe(304)

        for (const [begin, end] of [[0, 0], [262144, 524287], [524288, 599999]]) {
            const r = await ownerFetch(url, {
                headers: { Range: `bytes=${begin}-${end}`, 'If-None-Match': etag },
            })
            expect(r.status).toBe(206)
            expect(r.headers.get('cache-control')).toBe('no-store')
            expect(r.headers.get('content-range')).toBe(`bytes ${begin}-${end}/600000`)
            expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes.slice(begin, end + 1))
        }
    } finally {
        server.stop(true)
    }
})
