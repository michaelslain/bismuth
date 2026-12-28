// core/src/theme/palette.ts
// A theme's colours are fourteen: four grounds, three inks, one accent and six hues. Every other colour
// of the app (hover tints, veils, soft lines, the graph's ramp, the terminal) is mixed from them here, so
// a new theme is fourteen values and cannot miss one. Pure and bundle-safe: plain hex and rgba come out,
// because the graph, the terminal and exports read colours by script.
import type { ColorTokens } from './tokens'

export const PALETTE_KEYS = [
    'page', 'panel', 'raised', 'line', 'text', 'muted', 'faint', 'accent',
    'red', 'gold', 'green', 'blue', 'violet', 'pink',
] as const
export type PaletteKey = (typeof PALETTE_KEYS)[number]
/** Six-digit hex per name. */
export type Palette = Record<PaletteKey, string>

const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))

/** `share` (0 to 1) of `a` over `b`, as hex: what `color-mix(in srgb, a share, b)` paints. */
export function mixHex(a: string, share: number, b: string): string {
    const over = channels(b)
    return `#${channels(a)
        .map((v, i) => Math.round(v * share + over[i]! * (1 - share)).toString(16).padStart(2, '0'))
        .join('')}`
}

/** `hex` at `alpha`, as rgba(). */
export const fade = (hex: string, alpha: number): string => `rgba(${channels(hex).join(',')},${alpha})`

export type PaletteOptions = {
    isLight?: boolean
    /** The moving rainbow's stops, first and last the same so it repeats without an edge. Default: the hues. */
    rainbow?: string[]
    /** Text and focus bloom in the accent. */
    glow?: boolean
}

export function colorsFromPalette(p: Palette, o: PaletteOptions = {}): ColorTokens {
    const light = o.isLight === true
    return {
        background: p.page,
        foreground: p.text,
        neutral: p.muted,
        accent: p.accent,
        border: p.line,
        surface: p.panel,
        surface2: p.raised,
        // green stays last, where a colour stored as `var(--graph-4)` expects it
        accentPalette: [p.pink, p.violet, p.blue, p.gold, p.green],
        ...(light ? { isLight: true } : {}),
        rail: p.page,
        editor: p.page,
        surface3: mixHex(p.text, 0.07, p.raised),
        borderSoft: mixHex(p.line, 0.6, p.page),
        faint: p.faint,
        hoverBg: fade(p.text, 0.06),
        menuBg: p.page,
        popBg: fade(p.page, 0.9),
        popBgStrong: fade(p.page, 0.96),
        scrimBg: light ? fade(p.muted, 0.32) : fade(p.page, 0.66),
        overlayBg: light ? fade(p.muted, 0.32) : fade(p.page, 0.66),
        labelHalo: p.page,
        graphBg: p.page,
        graphEdge: mixHex(p.faint, 0.45, p.line),
        nodeCold: mixHex(p.faint, 0.6, p.page),
        nodeSelf: p.text,
        vignetteEdge: p.page,
        // the terminal is dark in every theme
        termBg: light ? p.text : p.page,
        termFg: light ? p.page : p.text,
        glowAccent: o.glow ? `0 0 12px ${fade(p.accent, 0.35)}` : `0 0 0 1px ${fade(p.accent, 0.16)}`,
        glowText: o.glow ? `0 0 8px ${fade(p.accent, 0.28)}` : 'none',
        accentSoft: fade(p.accent, 0.14),
        onAccent: p.page,
        onScrim: light ? p.page : p.text,
        rainbow: o.rainbow ?? [p.pink, p.violet, p.blue, p.green, p.gold, p.pink],
        // one green: a category saved as teal wears it too
        categoryTeal: p.green,
        categoryBlue: p.blue,
        categoryViolet: p.violet,
        categoryGreen: p.green,
        categoryGold: p.gold,
        categoryRose: p.pink,
        danger: p.red,
        success: p.green,
        warning: p.gold,
    }
}
