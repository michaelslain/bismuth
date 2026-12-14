import { describe, expect, test } from 'bun:test'
import { SIGNATURE_PARAM, signaturePayload } from '../src/urlSignature'

describe('signaturePayload', () => {
    test('the param is named sig', () => {
        expect(SIGNATURE_PARAM).toBe('sig')
    })

    test('covers the path and the decoded pairs in order', () => {
        const url = new URL('http://localhost:4321/asset?path=a%20b%2Fc.png&x=1')
        expect(signaturePayload(url)).toBe(
            JSON.stringify(['/asset', [['path', 'a b/c.png'], ['x', '1']]]),
        )
    })

    test('leaves sig out, wherever it sits', () => {
        const a = new URL('http://localhost/asset?path=a&sig=ff')
        const b = new URL('http://localhost/asset?sig=00&path=a')
        expect(signaturePayload(a)).toBe(signaturePayload(b))
    })

    test('keeps repeated params and their order', () => {
        const url = new URL('http://localhost/events?k=2&k=1')
        expect(signaturePayload(url)).toBe(
            JSON.stringify(['/events', [['k', '2'], ['k', '1']]]),
        )
    })

    test('a different path or value gives a different payload', () => {
        const base = signaturePayload(new URL('http://localhost/asset?path=a'))
        expect(signaturePayload(new URL('http://localhost/asset?path=b'))).not.toBe(base)
        expect(signaturePayload(new URL('http://localhost/file?path=a'))).not.toBe(base)
    })
})
