import { expect, test } from 'bun:test'
import { resolveColor, themePalette } from './exportTheme'
import { FONT_STACKS } from '../settings'
import { THEMES, THEME_NAMES } from '../../../core/src/theme/tokens'
import { THEME_LOOKS } from '../../../core/src/theme/looks'
import { fontsOf } from '../../../core/src/theme/fontFamilies'

test('each theme gives an export its own colours and fonts', () => {
    for (const name of THEME_NAMES) {
        const p = themePalette(name)
        const fonts = fontsOf({}, THEME_LOOKS[name])
        expect(p.bg).toBe(THEMES[name].background)
        expect(p.tokens.green).toBe(THEMES[name].categoryGreen!)
        expect([p.font, p.proseFont, p.headingFont]).toEqual(
            [fonts.ui, fonts.prose, fonts.heading].map(f => FONT_STACKS[f]!),
        )
    }
})

test('a stored teal paints the green token in an export', () => {
    const p = themePalette('ink')
    expect(resolveColor('teal', p)).toBe(p.tokens.green)
    expect(resolveColor('var(--teal)', p)).toBe(p.tokens.green)
    expect(resolveColor('var(--graph-3)', p)).toBe(p.tokens.green)
    expect(resolveColor('var(--graph-4)', p)).toBe(p.tokens.green)
})
