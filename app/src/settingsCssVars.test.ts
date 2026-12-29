// app/src/settingsCssVars.test.ts
import { afterEach, describe, expect, it } from 'bun:test'
import { linkedSize, textScale } from '../../core/src/theme/textSize'
import { settingsToCssVars } from './settingsCssVars'
import { DEFAULTS, FONT_STACKS, DEFAULT_PROSE_SCALE } from './settings'
import { THEMES } from './themes'
import { readSolid, setCssVars, setCssVarsClear, resetAppliedCssVars, rootSwitches } from './settingsCssVars'
import snapshot from './settingsCssVars.defaults.snapshot.json'
import { setCustomThemesFeed } from './customThemes'
import { buildThemesFeed, parseCustomTheme } from '../../core/src/theme/customTheme'

function withTheme(theme: string) {
    return {
        ...DEFAULTS,
        appearance: { ...DEFAULTS.appearance, theme },
    } as typeof DEFAULTS
}

describe('settingsToCssVars', () => {
    it('maps non-color appearance settings to CSS custom properties with units', () => {
        const vars = settingsToCssVars(DEFAULTS)
        // Derived from DEFAULTS, not a literal: what this asserts is that the mapping appends the UNIT.
        // Pinning "11.5px" made a legitimate change to the default prose size (11.5 -> 13.5, the design's
        // own --fs-body-lg) look like a regression here.
        expect(vars['--editor-font-size']).toBe(
            `${DEFAULTS.appearance.editorFontSize}px`,
        )
        expect(vars['--editor-font-size']).toMatch(/^\d+(\.\d+)?px$/)
        expect(vars['--ui-font-stack']).toBe(
            "'Chivo Mono', ui-monospace, monospace",
        ) // resolved through FONT_STACKS, from the theme's look
        // The --editor-font alias is gone (deleted by Task 4): the emitted map must not carry
        // the key at all, not just an empty/undefined value.
        expect('--editor-font' in vars).toBe(false)
        expect(vars['--prose-font']).toBe("'Libron', Georgia, serif") // resolved through FONT_STACKS, from the theme's look
        expect(vars['--prose-scale']).toBe('0.97') // PROSE_SCALES, the default face's x-height parity
    })

    it('derives the color tokens from the default theme (ink)', () => {
        const t = THEMES.ink
        const vars = settingsToCssVars(DEFAULTS)
        expect(vars['--bg']).toBe(t.background)
        expect(vars['--fg']).toBe(t.foreground)
        expect(vars['--accent']).toBe(t.accent)
        // Base UI colors come straight from the theme (explicit, not color-mix).
        expect(vars['--border']).toBe(t.border)
        expect(vars['--text-muted']).toBe(t.neutral)
        expect(vars['--panel']).toBe(t.surface)
        expect(vars['--surface-1']).toBe(t.surface)
        expect(vars['--surface-2']).toBe(t.surface2)
        // --accent-purple tracks accentPalette[1].
        expect(vars['--accent-purple']).toBe(t.accentPalette[1])
    })

    it('falls back to the default mono stack when uiFont is not a known key', () => {
        const s = structuredClone(DEFAULTS)
        s.appearance.uiFont = 'Comic Sans'
        const vars = settingsToCssVars(s)
        expect(vars['--ui-font-stack']).toBe(FONT_STACKS['Chivo Mono'])
        expect('--editor-font' in vars).toBe(false)
    })

    it('falls back to the default prose stack when proseFont is not a known key', () => {
        const s = structuredClone(DEFAULTS)
        s.appearance.proseFont = 'Comic Sans'
        expect(settingsToCssVars(s)['--prose-font']).toBe(
            FONT_STACKS['Libron'],
        )
    })

    it('projects each prose face with its own --prose-scale', () => {
        const s = structuredClone(DEFAULTS)
        s.appearance.proseFont = 'Lora'
        const vars = settingsToCssVars(s)
        expect(vars['--prose-font']).toBe(FONT_STACKS['Lora'])
        expect(vars['--prose-scale']).toBe('1.04')
        // A face with no measured entry (an all-mono prose choice) keeps the shared fallback.
        s.appearance.proseFont = 'Monaspace Neon'
        expect(settingsToCssVars(s)['--prose-scale']).toBe(String(DEFAULT_PROSE_SCALE))
    })

    it('maps appearance/ui sizing to px vars', () => {
        const vars = settingsToCssVars(DEFAULTS)
        expect(vars['--sidebar-width']).toBe('266px') // the ASCII design's 266px vault rail
        expect(vars['--fs-ui']).toBe('11.5px') // appearance.uiFontSize drives the chrome size
        expect('--ui-font-size' in vars).toBe(false) // retired: --fs-ui is the one chrome size var
        expect('--tab-font-size' in vars).toBe(false) // retired with appearance.tabFontSize
        expect(vars['--pane-divider-width']).toBe('5px')
        expect(vars['--palette-top-offset']).toBe('auto') // the middle of the window
    })

    it('holds the palette a length from the top, and centres it for anything else', () => {
        const top = (value: string) => {
            const s = structuredClone(DEFAULTS)
            s.ui.paletteTopOffset = value
            return settingsToCssVars(s)['--palette-top-offset']
        }
        expect(top('12vh')).toBe('min(12vh, 40vh)')
        expect(top(' 80px ')).toBe('min(80px, 40vh)')
        expect(top('20%')).toBe('min(20vh, 40vh)') // of the window's height, not its width
        expect(top('0px')).toBe('min(0px, 40vh)')
        for (const bad of ['', 'auto', '3rem', 'middle', '-5vh', '12', '12vh; color: red'])
            expect(top(bad)).toBe('auto')
    })
})

describe('settingsToCssVars + themes', () => {
    it('selecting a theme recolors all base + accent vars from that theme', () => {
        const t = THEMES.cathode
        const vars = settingsToCssVars(withTheme('cathode'))
        expect(vars['--bg']).toBe(t.background)
        expect(vars['--accent']).toBe(t.accent)
        expect(vars['--surface-1']).toBe(t.surface)
        expect(vars['--border']).toBe(t.border)
    })

    it("an unknown theme falls back to the default theme's colors", () => {
        const vars = settingsToCssVars(withTheme('does-not-exist'))
        expect(vars['--bg']).toBe(THEMES.ink.background)
    })
})

/** WCAG 2.x relative-luminance contrast ratio, so a colour assertion can state the REASON a token
 *  holds its value rather than only pinning the literal. Kept local: this is the only file that
 *  needs it, and importing a shared helper would couple the test to the code it checks. */
const contrast = (a: string, b: string) => {
    const lum = (h: string) => {
        const n = parseInt(h.slice(1), 16)
        const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
            const x = v / 255
            return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
        })
        return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
    }
    const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]
    return (hi + 0.05) / (lo + 0.05)
}

describe('light themes read their own explicit ASCII scope values, not a derived dark', () => {
    const lightVars = settingsToCssVars(withTheme('paper'))
    const darkVars = settingsToCssVars(DEFAULTS) // ink (dark)
    const t = THEMES.paper

    it('pins the accent to the design value, not a guess', () => {
        // the contrast is why the literal has the value it has
        expect(t.accent).toBe('#375d54')
        expect(lightVars['--accent']).toBe('#375d54')
        expect(contrast(t.accent, t.onAccent!)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(t.accent, t.background)).toBeGreaterThanOrEqual(4.5)
        // --accent-purple still tracks ramp[1].
        expect(lightVars['--accent-purple']).toBe(t.accentPalette[1])
    })

    it("text on a solid accent fill uses each theme's own explicit on-accent token", () => {
        expect(lightVars['--on-accent']).toBe(t.onAccent!)
        expect(darkVars['--on-accent']).toBe(THEMES.ink.onAccent!)
    })

    it("the rail is the theme's explicit --rail value, not a derived mix", () => {
        expect(lightVars['--rail']).toBe(t.rail!)
    })

    it("the modal scrim uses the theme's explicit scrimBg token", () => {
        expect(lightVars['--scrim-bg']).toBe(t.scrimBg!)
        expect(darkVars['--scrim-bg']).toBe(THEMES.ink.scrimBg!)
    })

    it("category swatches use the theme's own explicit category tokens on both light and dark", () => {
        // Preset category swatches read the theme's explicit categoryX field so a category that
        // stores one of these tokens auto-recolors when the theme changes (only custom hex stays fixed).
        expect(lightVars['--green']).toBe(t.categoryGreen!)
        expect(lightVars['--gold']).toBe(t.categoryGold!)
        expect(lightVars['--rose']).toBe(t.categoryRose!)
        // Dark tracks its own theme's explicit tokens the same way.
        const td = THEMES.ink
        expect(darkVars['--green']).toBe(td.categoryGreen!)
        expect(darkVars['--gold']).toBe(td.categoryGold!)
        expect(darkVars['--rose']).toBe(td.categoryRose!)
    })
})

describe("a theme's look", () => {
    const wear = (theme: string, appearance: Partial<typeof DEFAULTS.appearance> = {}) => {
        const s = withTheme(theme)
        return settingsToCssVars({ ...s, appearance: { ...s.appearance, ...appearance } } as typeof DEFAULTS)
    }

    it('brings its fonts, lines and cell', () => {
        const v = wear('blueprint')
        expect(v['--ui-font-stack']).toBe(FONT_STACKS['Monaspace Krypton'])
        expect(v['--heading-font']).toBe(FONT_STACKS['Share Tech Mono'])
        // no generic family: a sign the face lacks falls to KaTeX's, never to a system font
        expect(v['--math-font']).toBe("'Monaspace Krypton'")
        expect(v['--ascii-line']).toBe('joined')
        expect(v['--row-h']).toBe('16px')
        expect(v['--cell-w']).toBe('8px')
    })

    it('gives way to a font and a size of your own', () => {
        const v = wear('blueprint', { uiFont: 'Chivo Mono', proseFont: 'Lora', editorFontSize: 18 })
        expect(v['--ui-font-stack']).toBe(FONT_STACKS['Chivo Mono'])
        expect(v['--heading-font']).toBe(FONT_STACKS.Lora)
        expect(v['--math-font']).toBe('KaTeX_Main')
        expect(v['--editor-font-size']).toBe('18px')
        expect(v['--prose-scale']).toBe('1.04')
        expect(v['--row-h']).toBe('16px')
    })

    it('sizes its title and section, never under the prose', () => {
        const v = wear('blueprint')
        expect([v['--fs-h1'], v['--lh-h1'], v['--fw-h1']]).toEqual(['29.6px', '32px', '400'])
        expect([v['--fs-h2'], v['--lh-h2']]).toEqual(['20px', '24px'])
        const large = wear('blueprint', { editorFontSize: 28 })
        expect([large['--fs-h1'], large['--fs-h2'], large['--lh-h2']]).toEqual(['29.6px', '28px', '30px'])
        expect(wear('blueprint', { tokens: { 'fs-h1': '50px' } } as never)['--lh-h1']).toBe('54px')
        const big = wear('chalkboard', { textSize: 150, editorFontSize: linkedSize('editorFontSize', 150), uiFontSize: linkedSize('uiFontSize', 150) } as never)
        const at150 = (px: number) => Math.round(px * textScale(150) * 100) / 100
        expect(big['--fs-h1']).toBe(`${at150(30)}px`)
        expect(big['--fs-h2']).toBe(`${at150(20)}px`)
        expect(big['--lh-h1']).toBe(`${Math.round(32 * textScale(150))}px`)
    })

    it('switches its own equation letters and headings on by attribute, not by name', () => {
        const blueprint = wear('blueprint')
        expect(rootSwitches(blueprint)).toEqual({ math: 'own', headings: 'face sized' })
        expect(blueprint['--math-sum-font']).toBe("'Krypton Sum'")
        const chalk = wear('chalkboard')
        expect(rootSwitches(chalk)).toEqual({ math: 'own', headings: 'sized' })
        expect(chalk['--math-font']).toBe("'Shantell Sans', 'Playpen Sans'")
        expect(chalk['--math-bracket-2-font']).toBe("'Playpen Big 2'")
        for (const theme of ['ink', 'paper', 'cathode', 'riso'])
            expect(rootSwitches(wear(theme))).toEqual({ math: undefined, headings: undefined })
    })

    it('a prose font set as a token takes the headings and equations too', () => {
        const v = wear('blueprint', { tokens: { 'prose-font': 'Lora' } } as never)
        expect(v['--heading-font']).toBe(FONT_STACKS.Lora)
        expect(v['--math-font']).toBe('KaTeX_Main')
        expect(wear('blueprint', { tokens: { 'heading-font': 'Besley' } } as never)['--heading-font']).toBe(FONT_STACKS.Besley)
    })

    it('grows with textSize, rows in whole pixels', () => {
        const at = (textSize: number) => wear('blueprint', { textSize, editorFontSize: linkedSize('editorFontSize', textSize), uiFontSize: linkedSize('uiFontSize', textSize) } as never)
        expect(parseFloat(at(120)['--fs-ui']!)).toBeGreaterThan(14)
        expect(at(120)['--row-h']).toMatch(/^\d+px$/)
        expect(parseFloat(at(120)['--row-h']!)).toBeGreaterThan(16)
    })

    it('is taken by a theme that extends it', () => {
        setCustomThemesFeed(buildThemesFeed([parseCustomTheme('dusk', 'extends: chalkboard\ntokens:\n  bg: "#203040"\n')]))
        const v = wear('dusk')
        setCustomThemesFeed({ themes: [], invalid: [] })
        expect(v['--bg']).toBe('#203040')
        expect(v['--prose-font']).toBe(FONT_STACKS['Shantell Sans'])
        expect(v['--row-h']).toBe('20px')
    })
})

describe('token registry projection', () => {
    it('DEFAULTS project byte-identically to the pre-registry map (plus --color-scheme)', () => {
        expect(settingsToCssVars(DEFAULTS)).toEqual({
            ...snapshot,
        })
    })

    it('a token overrides its own var and the vars the theme pins explicitly stay put', () => {
        const base = settingsToCssVars(DEFAULTS)
        const s = structuredClone(DEFAULTS)
        s.appearance.tokens = { 'sp-3': '10px', accent: '#ff6b6b' }
        const v = settingsToCssVars(s)
        expect(v['--sp-3']).toBe('10px')
        expect(v['--accent']).toBe('#ff6b6b')
        // ink pins accentSoft itself, so the accent override must not recompute it. This holds
        // because of that pin (every built-in theme sets accentSoft), not because overrides never
        // reach derived fallbacks: assert the pin so the test cannot pass for the wrong reason.
        expect(THEMES.ink.accentSoft).toBeDefined()
        expect(v['--accent-soft']).toBe(THEMES.ink.accentSoft!)
        expect(v['--accent-soft']).toBe(base['--accent-soft'])
    })

    it('a non-colour token changes exactly its own var and nothing else', () => {
        const base = settingsToCssVars(DEFAULTS)
        const s = structuredClone(DEFAULTS)
        s.appearance.tokens = { 'sp-3': '10px' }
        const v = settingsToCssVars(s)
        const changed = Object.keys(v).filter(k => v[k] !== base[k])
        expect(changed).toEqual(['--sp-3'])
    })

    it("a settings token beats the theme's own editor-font-size, which beats the projected default", () => {
        const themeYaml = `label: 'Big'\nextends: ink\ntokens:\n  editor-font-size: '14px'\n`
        const parsed = parseCustomTheme('big', themeYaml)
        expect(parsed.theme).toBeDefined()
        setCustomThemesFeed({
            themes: [
                {
                    name: 'big',
                    label: parsed.theme!.label,
                    extends: parsed.theme!.extends,
                    isLight: parsed.theme!.colors.isLight ?? false,
                    tokens: parsed.theme!.tokens,
                    colors: parsed.theme!.colors,
                },
            ],
            invalid: [],
        })
        try {
            const s = structuredClone(DEFAULTS)
            s.appearance.theme = 'big'
            // theme token over the projected legacy default (13.5px)
            expect(settingsToCssVars(s)['--editor-font-size']).toBe('14px')
            // a settings token over the theme's
            s.appearance.tokens = { 'editor-font-size': '18px' }
            expect(settingsToCssVars(s)['--editor-font-size']).toBe('18px')
        } finally {
            setCustomThemesFeed({ themes: [], invalid: [] })
        }
    })
})

describe('appearance.textSize', () => {
    const at = (textSize: number, tokens: Record<string, string> = {}) => {
        const s = structuredClone(DEFAULTS)
        s.appearance.textSize = textSize
        s.appearance.tokens = tokens
        return settingsToCssVars(s)
    }

    it('grows the rows with the text inside them', () => {
        expect(at(100)['--row-h']).toBeUndefined()
        expect(at(120)['--row-h']).toBe('22px')
        expect(at(120, { 'row-h': '30px' })['--row-h']).toBe('30px')
    })

    it('adds nothing at 100', () => {
        const vars = at(100)
        expect(Object.keys(vars).filter(k => k.startsWith('--fs-'))).toEqual(['--fs-ui'])
    })

    it('scales the plain-px type scale by what the interface text grows', () => {
        const vars = at(120)
        // 13 * (13.8 / 11.5)
        expect(vars['--fs-body']).toBe('15.6px')
        for (const k of ['nano', 'micro', 'body-lg', 'lead', 'title', 'display'])
            expect(vars[`--fs-${k}`]).toBeDefined()
    })

    it("stops where uiFontSize's max does", () => {
        // 16 / 11.5, not 2
        expect(at(200)['--fs-body']).toBe('18.1px')
    })

    it('leaves a token override alone', () => {
        const vars = at(120, { 'fs-body': '14px' })
        expect(vars['--fs-body']).toBe('14px')
        expect(vars['--fs-title']).toBe('22.8px')
    })

    it('leaves the intro art sizes and the calc and var ones alone', () => {
        const vars = at(150)
        for (const k of ['hero', 'hero-xl', 'wordmark-display', 'ui-prose', 'h1', 'h5'])
            expect(`--fs-${k}` in vars).toBe(false)
    })
})

describe('setCssVars removal', () => {
    const fakeStyle = (initial: Record<string, string> = {}) => {
        const m = new Map(Object.entries(initial))
        return {
            m,
            colorScheme: '',
            setProperty: (k: string, v: string) => void m.set(k, v),
            getPropertyValue: (k: string) => m.get(k) ?? '',
            removeProperty: (k: string) => void m.delete(k),
            item: (i: number) => [...m.keys()][i] ?? '',
            get length() {
                return m.size
            },
        }
    }
    const hadDocument = 'document' in globalThis
    const priorDocument = (globalThis as any).document
    const install = (style: ReturnType<typeof fakeStyle>) => {
        ;(globalThis as any).document = { documentElement: { style } }
        resetAppliedCssVars()
    }
    // the stub must not leak into other test files sharing this process
    afterEach(() => {
        if (hadDocument) (globalThis as any).document = priorDocument
        else delete (globalThis as any).document
        resetAppliedCssVars()
    })

    it('removes a key that is no longer projected, keeps the rest', () => {
        const st = fakeStyle()
        install(st)
        setCssVars({ '--a': '1', '--b': '2' })
        setCssVars({ '--a': '1' })
        expect([...st.m.keys()]).toEqual(['--a'])
    })

    it('adopts keys the first-paint script set, then removes them if absent', () => {
        const st = fakeStyle({ '--stale': 'x', 'color-scheme': 'dark' })
        install(st)
        setCssVars({ '--a': '1', '--color-scheme': 'light' })
        expect(st.m.has('--stale')).toBe(false)
        expect(st.m.get('color-scheme')).toBe('dark') // non-`--` keys are never adopted
        expect(st.colorScheme).toBe('light')
    })

    it('reads the theme under a see-through window, then puts the window back', () => {
        const st = fakeStyle()
        install(st)
        setCssVarsClear({ '--blue': 'solid' }, { '--blue': 'lifted', '--clear-ground': 'none' })
        expect(readSolid(() => [...st.m])).toEqual([['--blue', 'solid']])
        expect(st.m.get('--blue')).toBe('lifted')
        expect(st.m.get('--clear-ground')).toBe('none')
        expect(() =>
            readSolid(() => {
                throw new Error('no')
            }),
        ).toThrow()
        expect(st.m.get('--blue')).toBe('lifted')
        setCssVars({ '--blue': 'other' })
        expect(readSolid(() => st.m.get('--blue'))).toBe('other')
    })
})
