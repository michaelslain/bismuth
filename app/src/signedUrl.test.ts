import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { signUrl, withoutSignatures } from './signedUrl'
import { signaturePayload } from '../../core/src/urlSignature'

const TOKEN = 'owner-token-for-tests'

/** What a server computes: re-parse the url it received, then HMAC the payload with node's crypto. */
const serverSig = (received: string): string => {
    const url = new URL(received)
    return createHmac('sha256', TOKEN).update(signaturePayload(url)).digest('hex')
}

/** The `sig` of a signed url, and the url the server sees with it split off. */
const split = (signed: string) => {
    const url = new URL(signed)
    return { sig: url.searchParams.get('sig'), url }
}

const CASES: [string, string][] = [
    [
        'a U+202F filename',
        `http://localhost:4321/asset?path=${encodeURIComponent('attachments/Screenshot 2026-07-07 at 12.49.07 AM.png')}`,
    ],
    [
        "a name with ' & # + and %",
        `http://localhost:4321/asset?path=${encodeURIComponent("it's Q&A #1 + 100%.png")}`,
    ],
    ['repeated params', 'http://localhost:4321/events?k=2&k=1&k=2'],
    ['a websocket url', 'ws://localhost:4321/terminal?cols=80&rows=24&termId=t%201'],
    ['a secure websocket url', 'wss://localhost:4321/chat?chatId=abc&rebind=1'],
    ['no query', 'http://localhost:4321/events'],
    ['an epub entry', `http://localhost:4321/epub/resource?path=${encodeURIComponent('b.epub')}&entry=${encodeURIComponent('OEBPS/im age.png')}`],
]

describe('signUrl', () => {
    for (const [name, url] of CASES) {
        test(`signs ${name} like node's HMAC over the url the server re-parses`, () => {
            const signed = signUrl(url, TOKEN)
            const { sig, url: received } = split(signed)
            expect(sig).toMatch(/^[0-9a-f]{64}$/)
            expect(sig).toBe(serverSig(signed))
            // The unsigned part is untouched, byte for byte.
            expect(signed.startsWith(url)).toBe(true)
            expect(received.pathname).toBe(new URL(url).pathname)
        })
    }

    test('the same url always signs the same, and another url signs differently', () => {
        const a = 'http://localhost:4321/asset?path=a.png'
        expect(signUrl(a, TOKEN)).toBe(signUrl(a, TOKEN))
        expect(split(signUrl(a, TOKEN)).sig).not.toBe(
            split(signUrl('http://localhost:4321/asset?path=b.png', TOKEN)).sig,
        )
    })

    test('a signature does not open another address', () => {
        const a = split(signUrl('http://localhost:4321/asset?path=a.png', TOKEN))
        const other = new URL('http://localhost:4321/asset?path=b.png')
        expect(a.sig).not.toBe(
            createHmac('sha256', TOKEN).update(signaturePayload(other)).digest('hex'),
        )
    })

    test('a different token gives a different signature', () => {
        const u = 'http://localhost:4321/events'
        expect(split(signUrl(u, TOKEN)).sig).not.toBe(split(signUrl(u, 'other')).sig)
    })

    test('with no token the url is unchanged', () => {
        const u = 'http://localhost:4321/events'
        expect(signUrl(u, undefined)).toBe(u)
        expect(signUrl(u, '')).toBe(u)
    })

    test('a url that is not http, https, ws or wss is unchanged', () => {
        for (const u of ['blob:http://localhost/abc', 'data:text/plain,hi', 'file:///a.png', 'tauri://localhost/x', 'asset://localhost/a'])
            expect(signUrl(u, TOKEN)).toBe(u)
    })

    test('a fragment stays last', () => {
        const signed = signUrl('http://localhost:4321/asset?path=a.html#region=form', TOKEN)
        expect(signed.endsWith('#region=form')).toBe(true)
        expect(split(signed).sig).toBe(serverSig(signed))
    })

    test('a same-origin relative url is signed over its own path', () => {
        const signed = signUrl('/asset?path=a%20b.png', TOKEN)
        expect(signed).toMatch(/^\/asset\?path=a%20b\.png&sig=[0-9a-f]{64}$/)
        expect(split(`http://localhost${signed}`).sig).toBe(serverSig(`http://localhost${signed}`))
    })
})

describe('withoutSignatures', () => {
    test('takes the sig out of a url, plain or HTML-escaped, and nothing else', () => {
        const signed = signUrl('http://localhost:4321/asset?path=a.png', TOKEN)
        expect(withoutSignatures(signed)).toBe('http://localhost:4321/asset?path=a.png')
        const html = `<img src="${signed.replace(/&/g, '&amp;')}" alt="a&amp;b">`
        expect(withoutSignatures(html)).toBe(
            '<img src="http://localhost:4321/asset?path=a.png" alt="a&amp;b">',
        )
        expect(withoutSignatures('a=1&sig=short')).toBe('a=1&sig=short')
    })

    test('keeps a url valid when the sig leads its query', () => {
        const sig = 'b'.repeat(64)
        expect(withoutSignatures(`/a?sig=${sig}&x=1`)).toBe('/a?x=1')
        expect(withoutSignatures(`/a?sig=${sig}&amp;x=1`)).toBe('/a?x=1')
        expect(withoutSignatures(`/a?sig=${sig}`)).toBe('/a')
        expect(withoutSignatures(`/a?x=1&sig=${sig}&y=2`)).toBe('/a?x=1&y=2')
    })

    test('takes out signatures that follow one another', () => {
        const sig = 'b'.repeat(64)
        expect(withoutSignatures(`/a?x=1&sig=${sig}&sig=${sig}`)).toBe('/a?x=1')
        expect(withoutSignatures(`/a?sig=${sig}&sig=${sig}&y=2`)).toBe('/a?y=2')
        expect(withoutSignatures(`/a?x=1&amp;sig=${sig}&amp;sig=${sig}`)).toBe('/a?x=1')
    })

    test('leaves a hex value longer than a signature alone', () => {
        const long = 'b'.repeat(128)
        expect(withoutSignatures(`/a?x=1&sig=${long}`)).toBe(`/a?x=1&sig=${long}`)
        expect(withoutSignatures(`/a?sig=${long}`)).toBe(`/a?sig=${long}`)
    })
})
