import { contrastRatio, parseColor } from '../terminalAnsi'
import type { PaletteToken, ThemePalette } from './types'

/** What a hue used as text needs on its page (WCAG AA). */
export const MIN_TEXT_CONTRAST = 4.5

/** Whether `color` reads as text on `ground`. False for a colour that cannot be read. */
export function readsOn(color: string, ground: string): boolean {
    const ink = parseColor(color)
    const page = parseColor(ground)
    return !!ink && !!page && contrastRatio(ink, page) >= MIN_TEXT_CONTRAST
}

/** The live theme's hues for a light page. A hue made for a dark ground reads pale on paper, and an
 *  export writes column headings and links in it, so each one that is too faint there is the paper
 *  theme's own instead. */
export function paperTokens(
    live: Record<PaletteToken, string>,
    paper: Pick<ThemePalette, 'bg' | 'tokens'>,
): Record<PaletteToken, string> {
    return Object.fromEntries(
        Object.entries(live).map(([name, color]) => [name, readsOn(color, paper.bg) ? color : paper.tokens[name as PaletteToken]]),
    ) as Record<PaletteToken, string>
}
