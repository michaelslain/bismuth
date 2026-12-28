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
import { CATEGORY_SWATCHES, THEMES, DEFAULT_THEME, type ThemeName } from '../themes'
import { fontsOf } from '../../../core/src/theme/fontFamilies'
import { THEME_LOOKS, type ThemeLook } from '../../../core/src/theme/looks'
import { lookMath } from './mathCss'
import { RAMP_HUES } from '../ui/palette'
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

// A family as FONT_STACKS (app/src/settings.ts, which this module cannot import) writes it, for
// every face a theme's look names. A test pins the two together.
const FALLBACKS: Record<string, string> = {
    Libron: 'Georgia, serif',
    'Brygada 1918': 'Georgia, serif',
    Besley: 'Georgia, serif',
    'Shantell Sans': "'Playpen Sans', ui-rounded, sans-serif",
}
const fontStack = (family: string): string => `'${family}', ${FALLBACKS[family] ?? 'ui-monospace, monospace'}`

// Mirrors global.css's `styles/tokens.css` section (--prose-font, --prose-scale) and
// editor.lineHeight's schema default. A headless (CLI) export has no DOM to probe, so these stand
// in for the live values — same role DEFAULT_PALETTE plays for colour.
// Libron, the default theme's prose face, as FONT_STACKS writes it. A literal rather than an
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

/** The heading ramp of a look: the app's steps, or its own title and section sizes. */
export function lookType(look: ThemeLook, base: TypeScale = DEFAULT_TYPE_SCALE): TypeScale {
    const own = (key: string) => parseFloat(look.sizes?.[key] ?? '')
    const h1 = own('fs-h1')
    const h2 = own('fs-h2')
    if (!h1 || !h2) return base
    return {
        ...base,
        stepDisplayPx: h1,
        stepTitlePx: h2,
        headingWeight: [own('fw-h1'), own('fw-h2'), base.headingWeight[2], base.headingWeight[3], base.headingWeight[4], base.headingWeight[5]],
        lhHeading: [own('lh-h1') / h1, own('lh-h2') / h2],
    }
}

/** A built-in theme's own colours and fonts, as an export draws them. */
export function themePalette(name: ThemeName): ThemePalette {
    const t = THEMES[name]
    const fonts = fontsOf({}, THEME_LOOKS[name])
    const tokens: Record<PaletteToken, string> = {
        accent: t.accent,
        blue: t.categoryBlue ?? CATEGORY_SWATCHES.blue,
        violet: t.categoryViolet ?? CATEGORY_SWATCHES.violet,
        green: t.categoryGreen ?? CATEGORY_SWATCHES.green,
        gold: t.categoryGold ?? CATEGORY_SWATCHES.gold,
        rose: t.categoryRose ?? CATEGORY_SWATCHES.rose,
    }
    // A callout's word is text, so its hues are inked for the theme's page.
    const hues: Record<CalloutHue, string> = {
        blue: tokens.blue,
        violet: tokens.violet,
        rose: tokens.rose,
        ...semanticTokens(t),
        'text-muted': t.neutral,
    }
    return {
        scheme: t.isLight ? 'light' : 'dark',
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
        font: fontStack(fonts.ui),
        monoFont: fontStack(fonts.ui),
        proseFont: fontStack(fonts.prose),
        headingFont: fontStack(fonts.heading),
        math: fonts.math ? lookMath(THEME_LOOKS[name], fontStack(fonts.math)) : undefined,
        proseLeading: DEFAULT_PROSE_LEADING,
        codeScale: CODE_SCALE,
        type: lookType(THEME_LOOKS[name]),
        onAccent: t.onAccent ?? (t.isLight ? '#fff' : '#08101F'),
        chrome: chromeScale(),
    }
}

export const DEFAULT_PALETTE: Record<ExportTheme, ThemePalette> = {
    dark: themePalette(DARK_SCOPE),
    light: themePalette(LIGHT_SCOPE),
}

/** The palette to render with: a live-theme override (from the DOM) or the default. */
export function paletteFor(
    theme: ExportTheme,
    override?: ThemePalette,
): ThemePalette {
    return override ?? DEFAULT_PALETTE[theme]
}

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
    // the fourth slot of a stored ramp colour means teal, which reads as green (ui/palette.ts)
    const token = name === 'teal' || slot === '3' ? 'green' : slot ? RAMP_HUES[Number(slot)]! : name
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
