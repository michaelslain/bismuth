import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { signaturePayload } from '../../core/src/urlSignature'
import { api, eventsUrl, httpTransport, setTransport, socketUrl } from './api'

// Another test file in the same run may have loaded api.ts first; the token is read at each use.
const before = process.env.VITE_OWNER_TOKEN
beforeAll(() => {
    process.env.VITE_OWNER_TOKEN = 'window-token'
    setTransport(httpTransport('http://localhost:6799'))
})
afterAll(() => {
    if (before === undefined) delete process.env.VITE_OWNER_TOKEN
    else process.env.VITE_OWNER_TOKEN = before
})

const verify = (signed: string) => {
    const url = new URL(signed)
    const sig = url.searchParams.get('sig')
    const want = createHmac('sha256', 'window-token').update(signaturePayload(url)).digest('hex')
    expect(sig).toBe(want)
    expect(signed).not.toContain('window-token')
}

test('every url a browser requests without headers carries a valid signature', () => {
    verify(api.assetUrl('a b/c d.png'))
    verify(eventsUrl())
    verify(api.epubResourceUrl('b.epub', 'OEBPS/i m.png'))
})

test('a socket url is signed over its last param', () => {
    const url = socketUrl('/chat?chatId=c1&rebind=1')
    expect(url.startsWith('ws://localhost:6799/chat?chatId=c1&rebind=1&sig=')).toBe(true)
    verify(url)
    verify(socketUrl('/terminal?cols=80&rows=24&termId=t'))
    verify(socketUrl('/ui?w=w1'))
})
