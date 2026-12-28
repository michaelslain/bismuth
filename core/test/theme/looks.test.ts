import { describe, expect, it } from 'bun:test'
import { contrastRatio } from '../../src/theme/customTheme'
import { DESIGN_TOKENS } from '../../src/theme/designTokens'
import { fontsOf, HEADING_FONTS, MONO_FONTS, PROSE_FONTS, THEME_FONT } from '../../src/theme/fontFamilies'
import { THEME_LOOKS } from '../../src/theme/looks'
import { mixHex, PALETTE_KEYS } from '../../src/theme/palette'
import { PALETTES, THEME_NAMES, THEMES } from '../../src/theme/tokens'

const INKS = ['text', 'muted', 'faint', 'accent', 'red', 'gold', 'green', 'blue', 'violet', 'pink'] as const

describe('theme palettes', () => {
    for (const name of THEME_NAMES) {
        const p = PALETTES[name]
        it(`${name} is fourteen six-digit colours`, () => {
            expect(Object.keys(p).sort()).toEqual([...PALETTE_KEYS].sort())
            for (const k of PALETTE_KEYS) expect(p[k]).toMatch(/^#[0-9a-f]{6}$/)
        })
        it(`${name}: every ink reads at 4.5:1 on the page and on a panel, and the accent carries the page's colour`, () => {
            const low = (['page', 'panel'] as const).flatMap(g =>
                INKS.filter(i => contrastRatio(p[i], p[g])! < 4.5).map(i => `${i} on ${g}`))
            expect(low).toEqual([])
            expect(contrastRatio(p.page, p.accent)!).toBeGreaterThanOrEqual(4.5)
        })
        it(`${name}: a raised surface keeps text at 4.5:1 and the rest at 3.5:1`, () => {
            expect(contrastRatio(p.text, p.raised)!).toBeGreaterThanOrEqual(4.5)
            expect(INKS.filter(i => contrastRatio(p[i], p.raised)! < 3.5)).toEqual([])
        })
        it(`${name}: the rainbow ends where it starts`, () => {
            const r = THEMES[name].rainbow!
            expect(r.at(-1)).toBe(r[0]!)
        })
    }
    it('mixes as color-mix in srgb does', () => {
        expect(mixHex('#ffffff', 0.5, '#000000')).toBe('#808080')
        expect(mixHex('#3f4350', 0.6, '#141519')).toBe('#2e313a')
    })
})

describe('theme looks', () => {
    const tokens = new Set([...DESIGN_TOKENS.map(d => d.key), 'cell-w', 'h2-mark', 'h3-mark'])
    for (const name of THEME_NAMES) {
        const look = THEME_LOOKS[name]
        it(`${name} names fonts and sizes that exist`, () => {
            expect(MONO_FONTS).toContain(look.uiFont)
            expect(PROSE_FONTS).toContain(look.proseFont)
            expect(HEADING_FONTS).toContain(look.headingFont ?? look.proseFont)
            expect(Object.keys(look.sizes ?? {}).filter(k => !tokens.has(k))).toEqual([])
        })
    }
    it('a font of your own stays over the theme, and a prose font takes headings and equations along', () => {
        const look = THEME_LOOKS.blueprint
        expect(fontsOf({ uiFont: THEME_FONT, proseFont: THEME_FONT }, look)).toEqual({
            ui: 'Monaspace Krypton', prose: 'Monaspace Krypton', heading: 'Share Tech Mono', math: 'Monaspace Krypton',
        })
        expect(fontsOf({ uiFont: 'Chivo Mono', proseFont: 'Lora' }, look)).toEqual({
            ui: 'Chivo Mono', prose: 'Lora', heading: 'Lora', math: undefined,
        })
        expect(fontsOf({ uiFont: 'Nope' }, look).ui).toBe('Monaspace Krypton')
    })
})
