// Transparent mode, pinned: every theme's words still read over the worst desktop, and no page-level
// ground is painted without its see-through half, which would leave a solid box in a clear window.
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { contrastRatio } from '../../core/src/theme/customTheme'
import { seeThroughVars, worstGround } from '../../core/src/theme/seeThrough'
import { DEFAULTS } from './settings'
import { settingsToCssVars } from './settingsCssVars'
import { THEME_NAMES } from './themes'

const APP_SRC = import.meta.dir
const strength = DEFAULTS.appearance.transparency
const varsOf = (theme: string, tokens: Record<string, string> = {}) =>
    settingsToCssVars({ ...DEFAULTS, appearance: { ...DEFAULTS.appearance, theme, tokens } } as typeof DEFAULTS)

describe('transparent mode', () => {
    it('is off by default', () => expect(DEFAULTS.appearance.transparentMode).toBe(false))

    for (const theme of THEME_NAMES) {
        const vars = varsOf(theme)
        const clear = { ...vars, ...seeThroughVars(vars, strength) }
        const light = vars['--color-scheme'] === 'light'
        const worst = worstGround(vars['--bg']!, strength, light)

        it(`${theme}: words read at 4.5:1 over the worst desktop`, () => {
            for (const ink of ['--fg', '--text-muted', '--faint', '--accent', '--danger', '--warning', '--success'])
                expect([ink, contrastRatio(clear[ink]!, worst)! >= 4.5]).toEqual([ink, true])
        })

        it(`${theme}: lines are as plain as the theme drew them`, () => {
            const before = contrastRatio(vars['--border']!, vars['--bg']!)
            if (before === null) return
            expect(contrastRatio(clear['--border']!, worst)!).toBeGreaterThanOrEqual(before - 0.05)
        })

        it(`${theme}: the terminal goes clear only when it is dark on dark`, () =>
            expect('--clear-term' in clear).toBe(!light))
    }

    it('leaves an ink that already reads alone', () => {
        expect(seeThroughVars(varsOf('ink'), strength)['--fg']).toBeUndefined()
    })

    it('reads the page, not the theme: a dark theme given a light page keeps dark words', () => {
        const vars = varsOf('ink', { bg: '#f5f5f5', fg: '#222222', 'text-muted': '#777777', accent: '#2f7f6b' })
        const clear = { ...vars, ...seeThroughVars(vars, strength) }
        const worst = worstGround('#f5f5f5', strength, true)
        for (const ink of ['--text-muted', '--faint', '--accent', '--danger', '--blue'])
            expect([ink, contrastRatio(clear[ink]!, worst)! >= 4.5]).toEqual([ink, true])
    })

    it('keeps the panel of a terminal whose letters would not read on the page', () => {
        const vars = varsOf('ink', { 'term-bg': '#ffffff', 'term-fg': '#1a1a1a' })
        expect('--clear-term' in seeThroughVars(vars, strength)).toBe(false)
    })

    it('thins the code fill there is, and leaves a clear one alone', () => {
        expect(seeThroughVars(varsOf('ink', { 'code-bg': '#203040' }), strength)['--code-bg']).toContain('#203040')
        expect('--code-bg' in seeThroughVars(varsOf('chalkboard'), strength)).toBe(false)
    })

    it('keeps what covers words solid where nothing can be blurred', () => {
        const clear = seeThroughVars(varsOf('ink'), strength, false)
        for (const key of ['--clear-menu', '--clear-stick', '--clear-blur']) expect(key in clear).toBe(false)
        expect(clear['--clear-ground']).toBe('none')
    })

    it('lets the asked share of the desktop through', () => {
        expect(seeThroughVars(varsOf('ink'), 40)['--window-veil']).toContain(' 60%')
    })
})

describe('page grounds', () => {
    const files = (readdirSync(APP_SRC, { recursive: true }) as string[]).filter(f => /\.(css|tsx?)$/.test(f) && !/\.(test|stories)\./.test(f))

    const blank = (m: string) => m.replace(/[^\n]/g, ' ')
    const read = (f: string) => readFileSync(join(APP_SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, blank)

    it('paper is only ever painted as the solid half of a see-through ground', () => {
        const solid: string[] = []
        for (const f of files) {
            // ui/Paper is the sheet itself, laid once behind the whole page
            if (f.endsWith('Paper.module.css')) continue
            const text = read(f)
            for (const m of text.matchAll(/background(?:(?!background)[^;])*?var\(--paper-layer\)/g))
                if (!/var\(--(clear-(ground|term|menu)|window-veil),\s/.test(m[0])) solid.push(`${f}:${text.slice(0, m.index).split('\n').length}`)
        }
        expect(solid).toEqual([])
    })

    // What is meant to stay solid in a see-through window. A box that is not here takes its see-through half:
    // --clear-ground a page, --clear-stick what a page scrolls under, --clear-menu what floats over words.
    const SOLID: Record<string, string> = {
        'bases/BookPageEditor.module.css': 'a button on a sheet of paper',
        'bases/CardFrame.module.css': 'a card',
        'bases/CardsView.module.css': 'a card',
        'bases/PageTurnLayer.module.css': 'a sheet of paper turning',
        'calendar/components/EventChip.module.css': 'an event',
        'calendar/components/views/DragGhost.module.css': 'an event being dragged',
        'chat/ChatSessionProbe.module.css': 'a developer readout',
        'global.css': 'the find bar, and the formula row of a sheet',
        'intro/VaultIntro.module.css': 'the first-run window, which is never clear',
        'preview/CodeFindBar.module.css': 'the find bar',
        'preview/PdfPages.module.css': 'a page of a PDF',
        'shell/AppFrame.module.css': 'the graph behind the switcher, which covers the page',
        'shell/TabRailRow.module.css': 'the field a tab is renamed in',
        'ui/Card.module.css': 'a card',
        'ui/Paper.module.css': 'the sheet itself',
        'ui/TooltipHost.module.css': 'a tooltip',
        'ui/gallery/DesignSystem.module.css': 'Storybook only',
        'ui/gallery/FontSpecimen.module.css': 'Storybook only',
    }

    it('a page colour is painted with a see-through half, or by a surface that is solid on purpose', () => {
        const found = new Set<string>()
        for (const f of files) {
            if (!f.endsWith('.css')) continue
            for (const m of read(f).matchAll(/(?<![\w-])background(?:-color)?\s*:([^;}]*)/g))
                if (/var\(--(bg|editor|rail|menu-bg|paper-layer)\b/.test(m[1]!) && !/var\(--(clear-|window-veil)/.test(m[1]!)) found.add(f)
        }
        expect([...found].sort()).toEqual(Object.keys(SOLID).sort())
    })
})
