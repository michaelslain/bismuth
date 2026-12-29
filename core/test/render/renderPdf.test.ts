import { afterEach, describe, expect, test } from 'bun:test'
import { ASSET_BASE, decideRequest, PAGE_POLICY, renderHtmlToPdf, renderPdfDeps } from '../../src/render/renderPdf'
import { extractPdfPageTextsInProcess } from '../../src/pdfText'
import { shouldRunSlowTests } from '../slowGate'
import { hasChrome } from '../support/machine'

const real = { ...renderPdfDeps }
afterEach(() => Object.assign(renderPdfDeps, real))

const assets = new Map([['css/a.css', new TextEncoder().encode('h1{}')]])
const decide = (url: string, method = 'GET') => decideRequest(url, method, '<p>page</p>', assets)

describe('what a rendered page may load', () => {
    test('the page and the files the caller sent, and nothing else at the page origin', async () => {
        expect(await decide(ASSET_BASE)).toEqual({ asset: new TextEncoder().encode('<p>page</p>'), rel: '' })
        expect(await decide(`${ASSET_BASE}css/a.css?v=1`)).toEqual({ asset: assets.get('css/a.css')!, rel: 'css/a.css' })
        expect(await decide(`${ASSET_BASE}secret.md`)).toBe('refuse')
        expect(await decide(`${ASSET_BASE}100%.png`)).toBe('refuse')
        expect(await decide(`${ASSET_BASE}css/a.css`, 'POST')).toBe('refuse')
    })

    test('a public https address, fetched from the address it was checked at', async () => {
        renderPdfDeps.resolve = async host =>
            ({ 'cdn.example': ['93.184.216.34'], 'sneaky.example': ['93.184.216.34', '127.0.0.1'] })[host] ?? ['10.0.0.2']
        const d = await decide('https://cdn.example/katex.css')
        expect(d !== 'refuse' && 'remote' in d && d.address).toBe('93.184.216.34')
        expect(await decide('http://cdn.example/katex.css')).toBe('refuse')
        expect(await decide('https://sneaky.example/x')).toBe('refuse')
        expect(await decide('https://router.lan/')).toBe('refuse')
        renderPdfDeps.resolve = real.resolve
        expect(await decide('https://127.0.0.1:4321/vault-data')).toBe('refuse')
        expect(await decide('https://localhost:4321/')).toBe('refuse')
        expect(await decide('https://[::1]:4321/')).toBe('refuse')
        expect(await decide('file:///etc/hosts')).toBe('refuse')
        expect(await decide('wss://cdn.example/')).toBe('refuse')
    })

    test('the page may not open frames, workers or sockets', () => {
        expect(PAGE_POLICY).toContain("frame-src 'none'")
        expect(PAGE_POLICY).toContain("worker-src 'none'")
        expect(PAGE_POLICY).toContain("connect-src 'self'")
    })
})

// Launches a real headless Chrome (slowGate.ts).
const describeOrSkipSlow = shouldRunSlowTests(process.env) && hasChrome ? describe : describe.skip

describeOrSkipSlow('renderHtmlToPdf', () => {
    test('prints the page with the files it was sent, and reaches nothing local', async () => {
        let hits = 0
        const local = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => (hits++, new Response('x')) })
        // Bare connections and datagrams, which CDP Fetch never sees: preconnect, WebRTC.
        const tcp = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { open: () => void hits++, data: () => {} } })
        const udp = await Bun.udpSocket({ hostname: '127.0.0.1', socket: { data: () => void hits++ } })
        try {
            const html = `<html><head><link rel="stylesheet" href="a.css"></head><body><h1>Sheet</h1>
                <img src="http://127.0.0.1:${local.port}/leak"><img src="file:///etc/hosts">
                <iframe src="http://127.0.0.1:${local.port}/frame"></iframe>
                <link rel="preconnect" href="http://127.0.0.1:${tcp.port}">
                <link rel="preconnect" href="https://cdn.example">
                <script>fetch('http://localhost:${local.port}/js').catch(() => {})
                try { new WebSocket('ws://127.0.0.1:${local.port}/ws') } catch {}
                window.open('http://127.0.0.1:${local.port}/popup')
                try {
                    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'turn:127.0.0.1:${udp.port}', username: 'u', credential: 'c' }] })
                    pc.createDataChannel('x')
                    pc.createOffer().then(o => pc.setLocalDescription(o))
                } catch {}
                document.body.append('script ran')</script></body></html>`
            const pdf = await renderHtmlToPdf(html, { 'a.css': new TextEncoder().encode('@page{size:A5}') })
            const text = new TextDecoder('latin1').decode(pdf)
            expect(text.slice(0, 5)).toBe('%PDF-')
            // A5 is 420 x 595 points: the page's own @page rule set the size.
            expect(text).toMatch(/MediaBox \[0 0 4(19|20)(\.\d+)? 59[45](\.\d+)?\]/)
            await Bun.sleep(500)
            expect(hits).toBe(0)
            expect((await extractPdfPageTextsInProcess(pdf)).join(' ')).toContain('script ran')
        } finally {
            local.stop(true)
            tcp.stop(true)
            udp.close()
        }
    }, 60_000)
})
