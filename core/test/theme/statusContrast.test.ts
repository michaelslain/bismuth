import { describe, expect, it } from 'bun:test'
import { contrastRatio } from '../../src/theme/customTheme'
import { THEMES, THEME_NAMES, semanticTokens } from '../../src/theme/tokens'

// Danger and warning are read as small text (a failed run, a refused path), so each meets WCAG AA
// for normal text, 4.5:1, on every surface a light theme draws text on.
describe('status colours on light themes', () => {
    for (const name of THEME_NAMES.filter(n => THEMES[n].isLight)) {
        const t = THEMES[name]
        const surfaces = [t.background, t.surface, t.surface2, t.surface3, t.rail, t.editor]
        for (const key of ['danger', 'warning'] as const)
            it(`${name} ${key} reads at 4.5:1 or more`, () => {
                const colour = semanticTokens(t)[key]
                for (const surface of surfaces)
                    expect(contrastRatio(colour, surface!)!).toBeGreaterThanOrEqual(4.5)
            })
    }
})
