// app/src/ui/palette.ts
// The canonical theme color-token list. Each token maps to a `--<token>` CSS var set
// at runtime by settingsCssVars from the active theme. This is the single source of
// truth shared by Chip tones, calendar category swatches, and the export palette.
export const PALETTE_TOKENS = [
    'accent',
    'blue',
    'violet',
    'green',
    'gold',
    'rose',
] as const
export type PaletteTokenName = (typeof PALETTE_TOKENS)[number]

/** The hue of each graph ramp slot, `--graph-0` first. */
export const RAMP_HUES = ['rose', 'violet', 'blue', 'gold', 'green'] as const

/** True when `color` is a palette token name (not a raw CSS colour). `teal` is one too: it is in
 *  saved files and reads as green, though no picker offers it. */
export function isPaletteToken(
    color: string | undefined,
): color is PaletteTokenName | 'teal' {
    return color === 'teal' || (!!color && (PALETTE_TOKENS as readonly string[]).includes(color))
}

/** A stored colour to a CSS value: a token becomes `var(--<token>)` so it tracks the theme,
 *  anything else (hex, rgb(), a raw `var(--graph-2)`) passes through. Undefined stays `''`.
 *  A file that stores the ramp's fourth slot means teal, which reads as green. */
export function resolvePaletteColor(color: string | undefined): string {
    if (!color) return ''
    if (color === 'teal' || color === 'var(--teal)' || color === 'var(--graph-3)') return 'var(--green)'
    return isPaletteToken(color) ? `var(--${color})` : color
}

/** One spelling per swatch, so a picker marks the one that shows the stored colour: a ramp slot,
 *  its hue's token and `teal` for green all compare equal. */
export function swatchKey(color: string | undefined): string {
    const value = resolvePaletteColor(color)
    const slot = /^var\(--graph-([0-4])\)$/.exec(value)?.[1]
    return slot ? `var(--${RAMP_HUES[Number(slot)]})` : value
}
