import { afterEach, describe, expect, test } from 'bun:test'
import { DESIGN_TOKENS } from '../../../core/src/theme/designTokens'
import { faceDescriptors, themeVars } from './frameTheme'

const real = (globalThis as { getComputedStyle?: unknown }).getComputedStyle

afterEach(() => {
    ;(globalThis as { getComputedStyle?: unknown }).getComputedStyle = real
})

describe('themeVars', () => {
    test('has every design token and the ui font stack', () => {
        ;(globalThis as { getComputedStyle?: unknown }).getComputedStyle = () => ({
            getPropertyValue: (name: string) => ` value-of${name} `,
        })
        const vars = themeVars({} as Element)
        for (const d of DESIGN_TOKENS) expect(vars[`--${d.key}`]).toBe(`value-of--${d.key}`)
        expect(vars['--ui-font-stack']).toBe('value-of--ui-font-stack')
    })
})

test('a face keeps its range and its size, so a borrowed sign never draws the letters', () => {
    const css: Record<string, string> = { 'font-weight': '400', 'unicode-range': 'U+23', 'size-adjust': '88%' }
    const style = { getPropertyValue: (name: string) => css[name] ?? '' }
    expect(faceDescriptors(style)).toEqual({ weight: '400', unicodeRange: 'U+23', sizeAdjust: '88%' })
})
