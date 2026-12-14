import { describe, expect, test } from 'bun:test'
import { inlineSignedImages, type FetchAsset } from './inlineAssets'

const SIG = 'c'.repeat(64)
const addr = (name: string) => `http://localhost:4321/asset?path=${name}&sig=${SIG}`
const esc = (s: string) => s.replace(/&/g, '&amp;')
const img = (name: string) => `<img src="${esc(addr(name))}" alt="x">`

const png = new Uint8Array([1, 2, 3])
const okPng: FetchAsset = async () => ({ contentType: 'image/png', bytes: png })

describe('inlineSignedImages', () => {
    test('an image becomes a data address and the page holds no sig=', async () => {
        const out = await inlineSignedImages(img('a.png'), okPng)
        expect(out).toBe('<img src="data:image/png;base64,AQID" alt="x">')
        expect(out).not.toContain('sig=')
    })

    test('the same image twice is fetched once', async () => {
        const seen: string[] = []
        const out = await inlineSignedImages(img('a.png') + img('a.png') + img('b.png'), async u => {
            seen.push(u)
            return { contentType: 'image/png', bytes: png }
        })
        expect(seen).toEqual([addr('a.png'), addr('b.png')])
        expect(out.match(/data:image\/png/g)?.length).toBe(3)
    })

    test('a failed fetch leaves the address without its signature', async () => {
        for (const fail of [async () => null, async () => { throw new Error('down') }]) {
            const out = await inlineSignedImages(img('a.png'), fail)
            expect(out).toBe('<img src="http://localhost:4321/asset?path=a.png" alt="x">')
        }
    })

    test('one image that fails to fetch or convert leaves the others inlined', async () => {
        const mixed: FetchAsset = async url => {
            if (url.includes('bad.png')) throw new Error('down')
            if (url.includes('odd.png')) return { contentType: 'image/png', bytes: null as never }
            return { contentType: 'image/png', bytes: png }
        }
        const out = await inlineSignedImages(img('a.png') + img('bad.png') + img('odd.png'), mixed)
        expect(out.match(/data:image\/png/g)?.length).toBe(1)
        expect(out).toContain('<img src="http://localhost:4321/asset?path=bad.png" alt="x">')
        expect(out).toContain('<img src="http://localhost:4321/asset?path=odd.png" alt="x">')
        expect(out).not.toContain('sig=')
    })

    test('a response that is not an image is left alone', async () => {
        const html = img('page.html')
        const out = await inlineSignedImages(html, async () => ({
            contentType: 'text/html',
            bytes: png,
        }))
        expect(out).toBe(html)
    })

    test('an address that is not a signed asset is never fetched', async () => {
        let calls = 0
        const html = '<img src="https://example.com/a.png"><img src="/asset?path=a.png">'
        const out = await inlineSignedImages(html, async () => {
            calls++
            return null
        })
        expect(calls).toBe(0)
        expect(out).toBe(html)
    })
})
