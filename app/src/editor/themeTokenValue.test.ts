import { describe, expect, it } from 'bun:test'
import { checkTokenValue, DESIGN_TOKENS } from '../../../core/src/theme/designTokens'
import { THEME_NAMES, THEMES } from '../../../core/src/theme/tokens'
import { plainMix } from '../color/plainMix'
import { settingsToCssVars } from '../settingsCssVars'
import { DEFAULTS } from '../settings'
import { themeTokenValue } from './themeTokenValue'

const onTheme = (theme: string, tokens = '') => `appearance:\n  theme: ${theme}\n${tokens}`

describe('themeTokenValue', () => {
    it('gives a color of the theme the file names, not of ink', () => {
        expect(themeTokenValue(onTheme('paper'), 'bg')).toBe(THEMES.paper.background)
        expect(themeTokenValue(onTheme('riso'), 'graph-2')).toBe(THEMES.riso.accentPalette[2]!)
        expect(themeTokenValue(onTheme('paper'), 'color-scheme')).toBe('light')
        expect(themeTokenValue('', 'bg')).toBe(THEMES.ink.background)
    })
    it('leaves the token’s own line out, and keeps the others', () => {
        const file = onTheme('paper', "  tokens:\n    bg: '#123456'\n    surface-2: '#abcdef'\n")
        expect(themeTokenValue(file, 'bg')).toBe(THEMES.paper.background)
        expect(themeTokenValue(file, 'map-land').toLowerCase()).toBe('#abcdef')
    })
    it('gives the font in use by its name', () => {
        const file = 'appearance:\n  uiFont: Monaspace Neon\n  proseFont: Lora\n'
        expect(themeTokenValue(file, 'ui-font-stack')).toBe('Monaspace Neon')
        expect(themeTokenValue(file, 'prose-font')).toBe('Lora')
        expect(themeTokenValue(`${file}  tokens:\n    prose-font: Libron\n`, 'prose-font')).toBe('Lora')
        expect(themeTokenValue('', 'prose-font')).toBe('Libron')
        expect(themeTokenValue('appearance:\n  proseFont: Papyrus\n', 'prose-font')).toBe('Libron')
    })
    it('reads a number outside its range as the default, as the app does', () => {
        const file = 'appearance:\n  iconSize: 99\n  cursorWidth: 50\neditor:\n  lineHeight: 9\n'
        for (const key of ['icon', 'cursor-width', 'prose-line-height'])
            expect(themeTokenValue(file, key)).toBe(themeTokenValue('', key))
    })
    it('takes the app’s own settings while the file does not parse', () => {
        expect(themeTokenValue('a: [', 'bg')).toBe(THEMES[DEFAULTS.appearance.theme as 'ink'].background)
    })
    it('gives what every theme paints, in a form the token takes', () => {
        for (const theme of THEME_NAMES) {
            const vars = settingsToCssVars({ ...DEFAULTS, appearance: { ...DEFAULTS.appearance, theme } })
            for (const def of DESIGN_TOKENS) {
                const value = themeTokenValue(onTheme(theme), def.key)
                expect(checkTokenValue(def, value).ok || `${theme} ${def.key} ${value}`).toBe(true)
                const painted = vars[`--${def.key}`]?.replace(/^var\((--[\w-]+)\)$/, (_, name: string) => vars[name]!)
                if (painted === undefined || def.kind.startsWith('font')) continue
                const plain = (def.field && plainMix(painted)) || painted.replace(/\s+/g, ' ').trim()
                expect(`${theme} ${def.key} ${value}`).toBe(`${theme} ${def.key} ${plain}`)
            }
        }
    })
})

it('two tokens that name each other are read without hanging', () => {
    const text = "appearance:\n  tokens:\n    fs-ui: 'var(--fs-body)'\n    fs-body: 'var(--fs-ui)'\n"
    expect(typeof themeTokenValue(text, 'popover-font-size')).toBe('string')
})
