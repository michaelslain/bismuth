import { expect, test } from 'bun:test'
import { GRID_GAP } from './paper'
import { themeColors, paperLineColor, paperDotColor } from './theme'

test('GRID_GAP is 14, the twin of the --grid-pitch css token', () => {
    expect(GRID_GAP).toBe(14)
})

test('paper lines and dots draw the same ink, the theme borderSoft', () => {
    for (const theme of ['dark', 'light'] as const) {
        const t = themeColors(theme)
        expect(paperLineColor(t)).toBe(t.borderSoft)
        expect(paperDotColor(t)).toBe(paperLineColor(t))
    }
})
