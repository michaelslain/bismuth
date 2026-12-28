import { describe, expect, it } from 'bun:test'
import { THEME_NAMES } from '../../core/src/theme/tokens'
import { DEFAULTS, type Settings } from './settings'
import { settingsToCssVars } from './settingsCssVars'
import {
    MIN_ANSI_CONTRAST,
    ansiColors,
    contrastRatio,
    ensureContrast,
    mixColors,
    parseColor,
} from './terminalAnsi'

const rgb = (c: string) => parseColor(c)!

/** CIE76: how far apart two colours look. */
function colorDistance(a: string, b: string): number {
    const lab = (hex: string) => {
        const [r, g, bl] = rgb(hex).map(v => {
            const s = v / 255
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        }) as [number, number, number]
        const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
        const x = f((0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.95047)
        const y = f(0.2126 * r + 0.7152 * g + 0.0722 * bl)
        const z = f((0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.08883)
        return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
    }
    const [p, q] = [lab(a), lab(b)]
    return Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!)
}

describe('parseColor', () => {
    it('reads hex, short hex and rgb()', () => {
        expect(parseColor('#101116')).toEqual([16, 17, 22])
        expect(parseColor('#fff')).toEqual([255, 255, 255])
        expect(parseColor('rgb(16, 17, 22)')).toEqual([16, 17, 22])
        expect(parseColor('rgba(16, 17, 22, 0.5)')).toEqual([16, 17, 22])
    })
    it('returns null for what it cannot read', () => {
        expect(parseColor('transparent')).toBeNull()
        expect(parseColor('var(--rail)')).toBeNull()
        expect(parseColor('')).toBeNull()
    })
})

describe('contrastRatio', () => {
    it('matches the WCAG endpoints', () => {
        expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
        expect(contrastRatio([9, 9, 9], [9, 9, 9])).toBe(1)
    })
})

describe('ensureContrast', () => {
    it('leaves a colour that already clears the floor untouched', () => {
        expect(ensureContrast('#ffffff', '#c9c4b6', '#101116')).toBe('#ffffff')
    })
    it('returns the input when a colour is unreadable', () => {
        expect(ensureContrast('var(--x)', '#fff', '#000')).toBe('var(--x)')
    })
    it('lifts ink-on-ink black to the floor', () => {
        const out = ensureContrast('#101116', '#C9C4B6', '#101116')
        expect(contrastRatio(rgb(out), rgb('#101116'))).toBeGreaterThanOrEqual(
            MIN_ANSI_CONTRAST,
        )
    })
})

// Every named colour against the terminal's own ground, as the app projects each theme. Printed so the
// numbers land in a report.
describe('the sixteen ANSI colours in every theme', () => {
    const palettes = THEME_NAMES.map(theme => {
        const vars = settingsToCssVars({
            ...DEFAULTS,
            appearance: { ...DEFAULTS.appearance, theme },
        } as Settings)
        const bg = vars['--term-bg']!
        const colors = ansiColors(name => vars[name]!)
        const ratios = Object.entries(colors).map(
            ([name, c]) => [name, contrastRatio(rgb(c), rgb(bg))] as const,
        )
        return { theme, bg, colors, ratios }
    })

    it('prints the lowest per theme', () => {
        console.log(
            palettes
                .map(p => {
                    const [name, ratio] = [...p.ratios].sort((a, b) => a[1] - b[1])[0]!
                    return `${p.theme.padEnd(10)} bg ${p.bg} lowest ${ratio.toFixed(2)}:1 (${name}) cyan ${p.colors.cyan} green ${p.colors.green} blue ${p.colors.blue}`
                })
                .join('\n'),
        )
    })

    for (const name of THEME_NAMES) {
        const palette = () => palettes.find(p => p.theme === name)!
        it(`${name}: all sixteen read at ${MIN_ANSI_CONTRAST}:1 or better`, () => {
            const p = palette()
            expect(p.ratios).toHaveLength(16)
            expect(p.ratios.filter(([, r]) => r < MIN_ANSI_CONTRAST)).toEqual([])
        })
        it(`${name}: cyan is neither the green nor the blue`, () => {
            const { colors } = palette()
            expect(colorDistance(colors.cyan, colors.green)).toBeGreaterThan(12)
            expect(colorDistance(colors.cyan, colors.blue)).toBeGreaterThan(12)
            expect(colorDistance(colors.brightCyan, colors.brightGreen)).toBeGreaterThan(8)
            expect(colorDistance(colors.brightCyan, colors.brightBlue)).toBeGreaterThan(8)
        })
    }
})

describe('mixColors', () => {
    it('mixes by share and leaves an unreadable colour alone', () => {
        expect(mixColors('#000000', 0.5, '#ffffff')).toBe('#808080')
        expect(mixColors('var(--x)', 0.5, '#ffffff')).toBe('var(--x)')
    })
})
