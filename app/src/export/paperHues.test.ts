import { describe, expect, test } from 'bun:test'
import { contrastRatio, parseColor } from '../terminalAnsi'
import { THEMES, type ThemeName } from '../themes'
import { DEFAULT_PALETTE, themePalette } from './exportTheme'
import { MIN_TEXT_CONTRAST, paperTokens } from './paperHues'

const paper = DEFAULT_PALETTE.light
const onPaper = (color: string) => contrastRatio(parseColor(color)!, parseColor(paper.bg)!)

describe('the hues of a light export', () => {
    test.each(Object.keys(THEMES) as ThemeName[])('%s: every hue can be read as text on the page', name => {
        for (const color of Object.values(paperTokens(themePalette(name).tokens, paper)))
            expect(onPaper(color)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST)
    })
    test('a hue that reads on paper stays as the theme has it', () => {
        const live = { ...themePalette('ink').tokens, accent: 'rgb(20, 60, 120)' }
        const out = paperTokens(live, paper)
        expect(out.accent).toBe('rgb(20, 60, 120)')
        expect(out.gold).toBe(paper.tokens.gold)
    })
})
