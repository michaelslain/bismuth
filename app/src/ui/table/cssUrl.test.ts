import { describe, expect, test } from 'bun:test'
import { cssUnescape, cssUrl } from './cssUrl'

describe('cssUrl', () => {
    test("WebKit's escaped data url comes back as a loadable address", () => {
        // the shape WKWebView's getComputedStyle returns for a custom property set to url(data:…)
        const webkit = 'url(data\\:image\\/png\;base64\\,iVBORw0KGgo\\+AAA\\/x\\=)'
        expect(cssUrl(webkit)).toBe('data:image/png;base64,iVBORw0KGgo+AAA/x=')
    })

    test("Chrome's unescaped value is unchanged", () => {
        expect(cssUrl(' url(data:image/png;base64,iVBO+/=)')).toBe('data:image/png;base64,iVBO+/=')
    })

    test('quoted urls and hex escapes', () => {
        expect(cssUrl('url("a b.png")')).toBe('a b.png')
        expect(cssUrl("url('x\\29 y')")).toBe('x)y')
        expect(cssUrl('url(a\\)b)')).toBe('a)b')
    })

    test('no url is undefined', () => {
        expect(cssUrl('none')).toBeUndefined()
        expect(cssUrl('')).toBeUndefined()
    })

    test('cssUnescape leaves plain text alone', () => {
        expect(cssUnescape('plain')).toBe('plain')
    })
})
