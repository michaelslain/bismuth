import { describe, expect, test } from 'bun:test'
import { srOnly, zeroWidthOnly, type HiddenStyle } from './hiddenOnPurpose'

const style = (over: Partial<HiddenStyle> = {}): HiddenStyle => ({
    position: 'static',
    overflowX: 'visible',
    overflowY: 'visible',
    clip: 'auto',
    clipPath: 'none',
    ...over,
})

describe('srOnly', () => {
    test("KaTeX's hidden MathML box is left out", () => {
        // computed style of `.katex .katex-mathml` in Chrome
        const cs = style({ position: 'absolute', overflowX: 'hidden', overflowY: 'hidden', clip: 'rect(1px, 1px, 1px, 1px)' })
        expect(srOnly(cs, { width: 1, height: 1 })).toBe(true)
    })

    test('a clip-path sr-only box with visible overflow is left out', () => {
        expect(srOnly(style({ position: 'absolute', clipPath: 'inset(50%)' }), { width: 1, height: 1 })).toBe(true)
    })

    test('a real clipped label is still audited', () => {
        expect(srOnly(style({ overflowX: 'hidden' }), { width: 120, height: 18 })).toBe(false)
        expect(srOnly(style({ position: 'absolute', overflowX: 'hidden' }), { width: 40, height: 18 })).toBe(false)
    })

    test('a 1px box that is not positioned out of flow is still audited', () => {
        expect(srOnly(style({ overflowX: 'hidden' }), { width: 1, height: 1 })).toBe(false)
    })

    test('a 1px absolute box that hides nothing is still audited', () => {
        expect(srOnly(style({ position: 'absolute' }), { width: 1, height: 1 })).toBe(false)
    })
})

describe('zeroWidthOnly', () => {
    test("KaTeX's zero-width vlist spacer paints nothing", () => {
        expect(zeroWidthOnly('​')).toBe(true)
        expect(zeroWidthOnly('​﻿')).toBe(true)
    })

    test('any visible character is real text', () => {
        expect(zeroWidthOnly('a​')).toBe(false)
        expect(zeroWidthOnly('')).toBe(false)
    })
})
