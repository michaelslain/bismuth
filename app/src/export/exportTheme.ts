// app/src/export/exportTheme.ts
// Concrete colors/fonts for the visual export renderers (calendar/cards/kanban/list) and
// the document wrapper. The export document is standalone and carries none of the app's
// `:root` palette vars, so theme tokens (accent/teal/…) and status colors must be resolved
// to literal values here instead of emitting var()/color-mix (which the html2canvas
// rasterizer may drop). The LIVE app palette is read from the DOM at export time
// (resolvePalette.ts) and passed in via ExportOptions; DEFAULT_PALETTE below is the
// headless (CLI) fallback AND the safety net if that DOM probe throws — it embeds an
// inline copy of a NAMED scope's tokens straight from core/src/theme/tokens.ts (design/
// ascii-extended PORTING.md §3d), not a hand-copied literal that can drift from the design
// system. "dark" = the default scope (ink); "light" = paper (the print-friendly light
// scope) — the SAME dark/light → ink/paper mapping core/src/drawing/theme.ts uses, so a
// headless export is deterministic and reproducible regardless of the vault's OWN
// .settings theme (unlike the live in-app path, which mirrors whatever scope is active).
import { escapeAttr } from '../htmlEscape'
import { statusColor } from '../ui/statusColors'
import { mixColors } from './cssColor'
import type { ChromeScale, ExportTheme, ThemePalette, PaletteToken, TypeScale } from './types'
import { CATEGORY_SWATCHES, THEMES, DEFAULT_THEME } from '../themes'
import { semanticTokens } from '../../../core/src/theme/tokens'
import { tokenDef } from '../../../core/src/theme/designTokens'
import { linkedSize, rowPx, textScale } from '../../../core/src/theme/textSize'
import {
    CALLOUT_HUE_SHARE,
    CALLOUT_TYPES,
    type CalloutHue,
} from '../editor/callout'

const DARK_SCOPE = DEFAULT_THEME // "ink"
const LIGHT_SCOPE = 'paper'

const DEFAULT_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif'
// appearance.uiFont's default, in the same shape FONT_STACKS gives it. NOT DEFAULT_FONT: that
// is a sans-serif chrome fallback, and pointing the mono scoping at it rendered code and
// frontmatter in Helvetica.
const DEFAULT_MONO_FONT = "'Monaspace Xenon', ui-monospace, monospace"

// Mirrors global.css's `styles/tokens.css` section (--prose-font, --prose-scale) and
// editor.lineHeight's schema default. A headless (CLI) export has no DOM to probe, so these stand
// in for the live values — same role DEFAULT_PALETTE plays for colour.
// appearance.proseFont's default (Libron) as FONT_STACKS writes it. A literal rather than an
// import: app/src/settings.ts drags the Solid store and the api client in, and this module must
// stay bun-compilable for the cli binary. app/test/settings.test.ts pins both mirrors below to
// their sources.
export const DEFAULT_PROSE_FONT = "'Libron', Georgia, serif"
// Mirrors settings.ts's PROSE_SCALES entry for the default face (global.css's --prose-scale
// default). Measured (canvas ink x-height at a 1000px em): Monaspace Xenon 517, Libron 531 ->
// 0.97. It was 1.00 while IBM Plex Serif was the default (516), 1.04 while Lora was (50.00 vs 51.75), and 1.28 under CMU
// Serif before that. A headless export of a vault on another prose face reads that face's own
// scale out of PROSE_SCALES (cli/src/commands/export.ts); this constant is the fallback.
export const PROSE_SCALE = 0.97
// The app's defaults: --row-h 18px x editor.lineHeight 1.25 = 22.5px of leading on prose set at
// editorFontSize 13.5 x --prose-scale PROSE_SCALE. 22.5 / (13.5 * PROSE_SCALE), "the normal range
// for serif body text" that editor.lineHeight's own schema doc cites, at PROSE_SCALE's measured
// value above.
const DEFAULT_PROSE_LEADING = 22.5 / (13.5 * PROSE_SCALE)
// Mirrors global.css's --code-scale (code size / prose size) for the default face at
// appearance.monoScale's default of 1 — settings.ts's CODE_SCALES entry for Libron. A literal for
// the same reason as the mirrors above; app/test/settings.test.ts pins it to the stylesheet. A
// headless export of a vault on another prose face reads that face's own scale out of CODE_SCALES
// (cli/src/commands/export.ts).
export const CODE_SCALE = 0.95

// The app's note type scale: the fixed design STEPS from global.css's `styles/tokens.css` section,
// not six resolved
// heading sizes. The ramp is applied to a document's own body size by headingSizes() — see
// TypeScale's docs for why carrying resolved pixels coupled heading size to the editor's font
// size and the line box to the export's point size, two settings nothing ties together.
//   --fs-display 24 (h1 floor) · --fs-title 19 (h2 floor) · --fs-body 13 (h5/h6 ceiling)
//   --fw-bold 600 (h1..h3) · --fw-medium 500 (h4..h6) · --lh-tight 1.4 · tracking in em
const DEFAULT_TYPE_SCALE: TypeScale = {
    stepDisplayPx: 24,
    stepTitlePx: 19,
    stepBodyPx: 13,
    headingWeight: [600, 600, 600, 500, 500, 500],
    lhTight: 1.4,
}

/** The chrome sizes at `percent` (`appearance.textSize`), as settingsCssVars.ts projects them, for a
 *  headless export; the app reads its live ones (resolvePalette.ts). */
export function chromeScale(
    percent = 100,
    uiPx = linkedSize('uiFontSize', percent),
    proseScale = PROSE_SCALE,
): ChromeScale {
    const scaled = (key: string) => Math.round(parseFloat(tokenDef(key)!.default) * textScale(percent) * 10) / 10
    return {
        uiPx,
        microPx: scaled('fs-micro'),
        nanoPx: scaled('fs-nano'),
        uiProsePx: uiPx * proseScale * 1.06,
        rowPx: rowPx(percent),
        lhSnug: parseFloat(tokenDef('lh-snug')!.default),
    }
}

/** `share` of hex `a` in hex `b`: what `color-mix(in srgb, a share, b)` resolves to. */
function mixHex(a: string, b: string, share: number): string {
    const at = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16)
    return `#${[1, 3, 5]
        .map(i => Math.round(at(a, i) * share + at(b, i) * (1 - share)))
        .map(v => v.toString(16).padStart(2, '0'))
        .join('')}`
}

function paletteFromScope(theme: ExportTheme): ThemePalette {
    const t = theme === 'light' ? THEMES[LIGHT_SCOPE] : THEMES[DARK_SCOPE]
    // The 7-token category/status palette: accent from the resolved scope, the teal→rose
    // ramp from the ONE fixed source (themes.ts CATEGORY_SWATCHES) so it can't drift from
    // the drawing toolbar / gcal copies — category hues are intentionally scope-invariant.
    const tokens: Record<PaletteToken, string> = {
        accent: t.accent,
        ...CATEGORY_SWATCHES,
    }
    // A callout's word is text, so its hues are the scope's own, inked for the scope's page.
    const hues: Record<CalloutHue, string> = {
        blue: t.categoryBlue ?? CATEGORY_SWATCHES.blue,
        teal: t.categoryTeal ?? CATEGORY_SWATCHES.teal,
        violet: t.categoryViolet ?? CATEGORY_SWATCHES.violet,
        ...semanticTokens(t),
        'text-muted': t.neutral,
    }
    return {
        scheme: theme,
        bg: t.background,
        fg: t.foreground,
        muted: t.neutral,
        textMuted: t.neutral,
        faint: t.faint ?? t.neutral,
        border: t.border,
        cell: t.surface,
        head: t.surface2,
        accent: t.accent,
        tokens,
        callouts: Object.fromEntries(
            Object.entries(CALLOUT_TYPES).map(([type, { hue }]) => [
                type,
                t.isLight
                    ? mixHex(hues[hue], t.foreground, CALLOUT_HUE_SHARE)
                    : hues[hue],
            ]),
        ),
        font: DEFAULT_FONT,
        monoFont: DEFAULT_MONO_FONT,
        proseFont: DEFAULT_PROSE_FONT,
        proseLeading: DEFAULT_PROSE_LEADING,
        codeScale: CODE_SCALE,
        type: DEFAULT_TYPE_SCALE,
        onAccent: t.onAccent ?? (t.isLight ? '#fff' : '#08101F'),
        chrome: chromeScale(),
    }
}

export const DEFAULT_PALETTE: Record<ExportTheme, ThemePalette> = {
    dark: paletteFromScope('dark'),
    light: paletteFromScope('light'),
}

/** The palette to render with: a live-theme override (from the DOM) or the default. */
export function paletteFor(
    theme: ExportTheme,
    override?: ThemePalette,
): ThemePalette {
    return override ?? DEFAULT_PALETTE[theme]
}

// --graph-0..4 are these hues in this order (settingsCssVars).
const GRAPH_TOKENS: PaletteToken[] = ['rose', 'violet', 'blue', 'teal', 'green']

// A colour comes out of a file and goes into a style attribute, so it may be a colour and nothing else.
const LITERAL_COLOR = /^(#[0-9a-f]{3,8}|[a-z]+|(rgb|hsl|hwb|lab|lch|oklab|oklch)a?\([\w\s.,%/+-]*\))$/i

/** A stored color string (theme token name, `var(--token)`, hex, rgb, or named) -> a literal CSS color;
 *  anything else -> the accent. */
export function resolveColor(
    color: string | undefined,
    p: ThemePalette,
): string {
    if (!color) return p.accent
    const name = /^var\(--([\w-]+)\)$/.exec(color)?.[1] ?? color
    const slot = /^graph-([0-4])$/.exec(name)?.[1]
    const token = slot ? GRAPH_TOKENS[Number(slot)]! : name
    if (Object.hasOwn(p.tokens, token)) return p.tokens[token as PaletteToken]
    return LITERAL_COLOR.test(color.trim()) ? color.trim() : p.accent
}

/** Group/column-header color for a (status-ish) key, resolved to a literal color. */
export function groupColorHex(key: string, p: ThemePalette): string {
    return resolveColor(statusColor(key), p)
}

export function hexToRgba(hex: string, alpha: number): string | null {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
    if (!m) return null
    const n = parseInt(m[1], 16)
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/** A `border-left + faint fill` tint for a category/status color (no color-mix). */
export function tintStyle(
    color: string | undefined,
    p: ThemePalette,
    alpha?: number,
): string {
    const c = escapeAttr(resolveColor(color, p))
    const a = alpha ?? (p.scheme === 'dark' ? 0.3 : 0.16)
    // the app's live palette arrives as rgb(), a headless one as hex
    const bg = hexToRgba(c, a) ?? mixColors(c, 'rgba(0, 0, 0, 0)', a) ?? 'transparent'
    return `border-left:3px solid ${c};background:${bg};`
}
