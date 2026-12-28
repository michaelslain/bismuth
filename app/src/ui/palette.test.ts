import { test, expect } from 'bun:test'
import { PALETTE_TOKENS, isPaletteToken, resolvePaletteColor, swatchKey } from './palette'
import { PALETTE_NAMES } from '../bases/kanbanPalette'
import { AUTO_CATEGORY_TOKENS } from '../calendar/categoryColor'
import { CATEGORY_SWATCHES, THEMES, THEME_NAMES } from '../../../core/src/theme/tokens'

test('isPaletteToken: a token is one, a raw var or undefined is not', () => {
    expect(isPaletteToken('teal')).toBe(true)
    expect(isPaletteToken('var(--graph-2)')).toBe(false)
    expect(isPaletteToken(undefined)).toBe(false)
})

test('resolvePaletteColor: token to var, raw passthrough, undefined empty', () => {
    expect(resolvePaletteColor('blue')).toBe('var(--blue)')
    expect(resolvePaletteColor('var(--graph-2)')).toBe('var(--graph-2)')
    expect(resolvePaletteColor('#ff0000')).toBe('#ff0000')
    expect(resolvePaletteColor(undefined)).toBe('')
})

test('a stored teal paints the green token', () => {
    expect(resolvePaletteColor('teal')).toBe('var(--green)')
})

test('no picker lists teal, and each lists a hue once', () => {
    for (const list of [PALETTE_TOKENS, AUTO_CATEGORY_TOKENS, PALETTE_NAMES, Object.keys(CATEGORY_SWATCHES)]) {
        expect(list).not.toContain('teal')
        expect(new Set(list).size).toBe(list.length)
    }
    expect(new Set(Object.values(CATEGORY_SWATCHES)).size).toBe(Object.keys(CATEGORY_SWATCHES).length)
})

test('swatchKey: teal, green and the ramp slots saved for either select the same swatch', () => {
    expect(swatchKey('teal')).toBe(swatchKey('green'))
    expect(swatchKey('var(--teal)')).toBe(swatchKey('green'))
    expect(swatchKey('teal')).toBe(swatchKey('var(--graph-3)'))
    expect(swatchKey('var(--graph-4)')).toBe(swatchKey('green'))
    expect(swatchKey('#ff0000')).toBe('#ff0000')
})

test('a board colour saved as a ramp slot keeps its hue: green stays green, teal reads as green', () => {
    expect(resolvePaletteColor('var(--graph-3)')).toBe('var(--green)')
    for (const name of THEME_NAMES) {
        expect(THEMES[name].accentPalette[4]).toBe(THEMES[name].categoryGreen!)
        expect(THEMES[name].accentPalette[0]).toBe(THEMES[name].categoryRose!)
    }
})
