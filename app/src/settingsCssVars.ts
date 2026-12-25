// app/src/settingsCssVars.ts
// The single place that projects user settings into CSS custom properties on :root.
// Appearance/UI values that are consumed by CSS (fonts, sizes, colors, spacing,
// widths, animation durations) live here as `--var` mappings; the CSS files
// reference them via var(--name, <fallback>). Adding a CSS-driven setting means
// adding one line to settingsToCssVars + one var() reference in the stylesheet.
import { paletteTop } from './palette/paletteTop'
import {
    FONT_STACKS,
    PROSE_SCALES,
    CODE_SCALES,
    DEFAULT_CODE_SCALE,
    DEFAULT_PROSE_SCALE,
    DEFAULT_ACCENT_PALETTE,
    type Settings,
} from './settings'
import { resolveAppearance, semanticTokens, shadowTokens } from './themes'
import { refreshAsciiGlyphTiles } from './ui/ascii/asciiGlyphTiles'
import { overridePx, overrideVars } from './effectiveTokens'
import { customThemeOverrides } from './customThemes'
import { bumpThemeEpoch } from './themeEpoch'
import { DESIGN_TOKENS } from '../../core/src/theme/designTokens'
import { rowPx, textScale, textSizeOf } from '../../core/src/theme/textSize'

/** Type-scale tokens that are intro art, so `textSize` leaves them alone. */
const ART_SIZES = new Set(['fs-hero', 'fs-hero-xl', 'fs-wordmark-display'])

/** The plain-px type-scale tokens no setting owns, with their default px. The calc/var ones follow
 *  the sizes they are built from. */
const TEXT_TOKENS = DESIGN_TOKENS.flatMap(t => {
    const px = overridePx(t.default)
    return t.group === 'type-scale' && !t.setting && !ART_SIZES.has(t.key) && px !== undefined
        ? [{ key: t.key, px }]
        : []
})

/** `TEXT_TOKENS` and the row unit at `appearance.textSize`. Empty at 100. */
function textSizeVars(s: Settings): Record<string, string> {
    const percent = textSizeOf(s.appearance)
    if (percent === 100) return {}
    const scale = textScale(percent)
    const sizes = TEXT_TOKENS.map(t => [`--${t.key}`, `${Math.round(t.px * scale * 10) / 10}px`])
    return { ...Object.fromEntries(sizes), '--row-h': `${rowPx(percent)}px` }
}

/** Pure: the full `{ "--var": "value" }` map for the given settings. DOM-free + testable.
 *  The color tokens (--bg/--fg/--border/--panel/--text-muted/surfaces/etc.) all come from
 *  the selected Bismuth theme (app/src/themes.ts), which carries the full base palette —
 *  background, surfaces, border, text, muted, accent, and the graph node ramp — so the whole
 *  app + graph share one source of color. global.css's tokens section :root keeps only literal first-paint fallbacks. */
export function settingsToCssVars(s: Settings): Record<string, string> {
    const a = resolveAppearance(s.appearance)
    const palette = a.accentPalette?.length
        ? a.accentPalette
        : DEFAULT_ACCENT_PALETTE
    // --accent-purple drives editor syntax + task accents; use the palette's purple (index 1)
    // so it tracks the theme's graph ramp instead of a stray hardcoded lavender.
    const accentPurple = palette[1] ?? palette[0] ?? a.accent
    // Light themes are the app's first; a handful of dark-assuming structural surfaces
    // (rail, pop-bg, scrim, label-halo, editor pane) branch on this. See LIGHT_THEMES.md Part B.
    const light = !!a.isLight
    const mix = (a1: string, p: number, a2: string) =>
        `color-mix(in srgb, ${a1} ${p}%, ${a2})`
    // Graph ramp anchors reused as the design's named chrome accents (teal→blue→violet)
    // and the iridescent gradient — sourced from the palette so they re-tint per theme.
    // accentPalette is ordered [rose, violet, blue, teal, green] (tokens.ts's own comment
    // on THEMES, verified against every theme's literal array) — so teal is index 3 and
    // violet is index 1, NOT the 0/3 this used to read (visual-unification audit §2.2/§4.7:
    // that swap fed teal a rose hex and violet a teal hex the moment a theme omitted its
    // explicit categoryTeal/categoryViolet field; masked today because all four shipped
    // themes set every category* explicitly, so this fix changes no current rendering,
    // only the fallback a future theme would get). blue was already correct at index 2.
    const teal = palette[3] ?? palette[2] ?? a.accent
    const blue = palette[2] ?? palette[1] ?? a.accent
    const violet = palette[1] ?? palette[0] ?? a.accent
    // Semantic status colors + the flat elevation shadow color, tuned per light/dark (source of
    // truth: core/src/theme/tokens.ts). Projected so components read var(--danger)/var(--shadow-hard)
    // instead of hardcoding reds/greens or dark-only near-black shadows.
    const sem = semanticTokens(a)
    const shadow = shadowTokens(a)
    // Dark themes have ONE ground under every pane: the graph canvas tone. The note pane and the
    // floating HUD surfaces derive from it, so nothing paints a lighter band over the canvas.
    const canvas = a.graphBg ?? mix(a.background, 86, '#000')
    return {
        '--color-scheme': light ? 'light' : 'dark',
        '--bg': a.background,
        '--fg': a.foreground,
        '--accent': a.accent,
        // Base UI colors come straight from the theme (mockup palette): explicit border,
        // surfaces, and muted text. The extra tints below prefer an explicit theme field
        // (the ASCII redesign's per-scope values) and fall back to the original
        // color-mix derivation for any theme that doesn't set one.
        '--border': a.border,
        // Hairline border (design's --border2): one notch softer than --border.
        '--border-soft':
            a.borderSoft ??
            `color-mix(in srgb, ${a.foreground} 10%, transparent)`,
        '--text-muted': a.neutral,
        // Tertiary / disabled text (design's --faint): the .4–.5 opacity-on-fg used app-wide.
        '--faint':
            a.faint ?? `color-mix(in srgb, ${a.foreground} 42%, transparent)`,
        '--panel': a.surface,
        '--hover-bg':
            a.hoverBg ?? `color-mix(in srgb, ${a.foreground} 8%, transparent)`,
        '--surface-1': a.surface,
        '--surface-2': a.surface2,
        '--surface-3':
            a.surface3 ??
            `color-mix(in srgb, ${a.foreground} 14%, transparent)`,
        // Sidebar + topbar rail (design's --rail). Dark: a notch under the canvas.
        // Light: the design's #EAE7F3 — bg pulled toward the border so the rail reads
        // as a distinct surface, not the flat near-canvas wash a surface2-mix produced.
        // (mix(bg 70%, border) lands on #EBE8F3 for oxide-light ≈ the design value.)
        '--rail':
            a.rail ??
            (light
                ? mix(a.background, 70, a.border)
                : mix(a.background, 88, '#000')),
        // Menus and dropdown lists (context menu, Select, autocomplete). Dark: well under the rail,
        // so a menu reads as a darker slot over the note rather than a lighter card on it. Light:
        // the canvas, unchanged.
        '--menu-bg':
            a.menuBg ??
            (light ? a.background : mix(a.background, 50, '#000')),
        // Editor / main pane (design's --editor): the graph canvas tone on dark, lifted toward
        // white on light. mix(surface 64%, bg) ≈ the design's #FAF8FD for oxide-light.
        '--editor':
            a.editor ??
            (light ? mix(a.surface, 64, a.background) : canvas),
        // Popover / floating-card surfaces (legends, graph cards, structure picker).
        '--pop-bg':
            a.popBg ??
            (light
                ? mix(a.surface, 84, 'transparent')
                : mix(canvas, 82, 'transparent')),
        '--pop-bg-strong':
            a.popBgStrong ??
            (light
                ? mix(a.surface, 90, 'transparent')
                : mix(canvas, 88, 'transparent')),
        // Modal scrim (command/quick/template overlays). Light: a soft lavender-grey veil
        // from the theme's neutral (design's rgba(120,110,150,.32) ≈ oxide-light neutral),
        // NOT the heavy near-black a foreground-tint gave. Dark: fg-tinted veil.
        '--scrim-bg':
            a.scrimBg ??
            (light
                ? mix(a.neutral, 32, 'transparent')
                : mix(a.foreground, 62, 'transparent')),
        // Backdrop scrim behind modals/overlays (design's --overlay-bg): same fallback as
        // --scrim-bg, since the two coincide in every ASCII scope.
        '--overlay-bg':
            a.overlayBg ??
            (light
                ? mix(a.neutral, 32, 'transparent')
                : mix(a.foreground, 62, 'transparent')),
        // Graph hub-label halo: near-black on dark, the design's translucent white on light.
        '--label-halo':
            a.labelHalo ?? (light ? mix('#fff', 90, 'transparent') : '#05060a'),
        // Graph canvas backdrop (design's --graph-bg): a FLAT color per theme now, not a
        // gradient. Falls back to the original radial-gradient derivation for any theme
        // that doesn't set an explicit graphBg.
        '--graph-bg':
            a.graphBg ??
            (light
                ? `radial-gradient(120% 90% at 50% 30%, ${mix('#fff', 60, a.background)} 0%, ${mix(a.background, 50, a.border)} 72%)`
                : `radial-gradient(120% 90% at 50% 30%, ${a.background} 0%, ${mix(a.background, 60, '#000')} 72%)`),
        // Depth-vignette edge color: fade toward the lavender border on light (a gentle deepening),
        // toward black on dark. The vignette overlay (.graph-vignette) blends from transparent to this.
        '--vignette-edge':
            a.vignetteEdge ??
            (light
                ? mix(a.background, 50, a.border)
                : mix(a.background, 70, '#000')),
        // Graph edges + node tints.
        '--graph-edge': a.graphEdge ?? mix(a.foreground, 18, 'transparent'),
        '--node-cold': a.nodeCold ?? mix(a.foreground, 24, a.background),
        '--node-self': a.nodeSelf ?? a.foreground,
        // Terminal stays a dark ink panel in BOTH modes (intentional per LIGHT_THEMES.md).
        '--term-bg': a.termBg ?? (light ? '#2B2740' : '#08090E'),
        '--term-fg': a.termFg ?? (light ? '#E3DEF2' : '#C7CCE0'),
        // Bases offline map surfaces.
        '--map-sea': a.surface2,
        '--map-land': a.surface,
        '--map-coast': mix(a.accent, 45, a.surface),
        '--accent-purple': accentPurple,
        // Accent tint background (selected tab / row) + text color on a solid accent fill.
        '--accent-soft':
            a.accentSoft ?? `color-mix(in srgb, ${a.accent} 14%, transparent)`,
        // Text on a solid accent fill (selected tab, primary button). The light themes use
        // mid-tone accents, so white reads where the dark themes' near-black ink does
        // (matches the design's --on-accent: #fff on light / #08101F on dark).
        '--on-accent': a.onAccent ?? (light ? '#fff' : '#08101F'),
        // Foreground over an arbitrary-photo scrim (--scrim-bg): always white, in every theme —
        // there's no "always-legible-on-a-photo" semantic to derive from light/dark, since the
        // photo content it sits on isn't theme-tinted either.
        '--on-scrim': a.onScrim ?? '#fff',
        // Named chrome accents + iridescent gradient (built from the graph ramp, unless the
        // theme pins its own category hues).
        '--teal': a.categoryTeal ?? teal,
        '--blue': a.categoryBlue ?? blue,
        '--violet': a.categoryViolet ?? violet,
        '--grad': (() => {
            const g0 = palette[0] ?? a.accent,
                g1 = palette[1] ?? a.accent,
                g2 = palette[2] ?? a.accent
            const g3 = palette[3] ?? a.accent,
                g4 = palette[4] ?? a.accent
            const gold = a.categoryGold ?? palette[4] ?? palette[3] ?? a.accent
            return `linear-gradient(120deg, ${g0}, ${g1}, ${g2}, ${g3}, ${g4}, ${gold})`
        })(),
        // Graph ramp exposed positionally for canvas/legend/tag consumers.
        '--graph-0': palette[0] ?? a.accent,
        '--graph-1': palette[1] ?? a.accent,
        '--graph-2': palette[2] ?? a.accent,
        '--graph-3': palette[3] ?? a.accent,
        '--graph-4': palette[4] ?? a.accent,
        // Category hues (statuses / event categories / map pins / chart series). These are the
        // preset category swatches, so they MUST derive from the theme's accent ramp — that way a
        // category that stores one of these tokens auto-recolors when the theme changes (only
        // custom hex colours stay fixed). A theme may still pin a specific hue via ColorTokens;
        // otherwise every swatch comes straight from the palette, for dark and light alike.
        // green = index 4, rose = index 0 (see the accentPalette order note above the
        // teal/blue/violet consts) — this used to read palette[1]/palette[3] (violet/teal).
        '--green': a.categoryGreen ?? palette[4] ?? palette[3] ?? a.accent,
        '--gold': a.categoryGold ?? palette[4] ?? palette[3] ?? a.accent,
        '--rose': a.categoryRose ?? palette[0] ?? a.accent,
        // Semantic status colors (SEMANTIC — distinct from the categorical --green/--rose above).
        // Destructive/success/caution affordances everywhere read these; light themes get their
        // own accessible values instead of inheriting the dark-tuned olive/red.
        '--danger': sem.danger,
        '--success': sem.success,
        '--warning': sem.warning,
        // Bloom is a theme decision (only cathode turns it on); components read the token,
        // never a hardcoded shadow.
        '--glow-accent': a.glowAccent ?? 'none',
        '--glow-text': a.glowText ?? 'none',
        // The four blurred elevation shadows (--shadow-menu/-popup/-card/-modal) were deleted
        // 2026-08-27 (visual-unification audit §9.3, wave 1) — every former consumer now reads
        // --lift instead. --shadow-hard is the flat shadow color --lift (the tokens section of global.css) composites against — see
        // ShadowTokens.hard's doc comment in core/src/theme/tokens.ts for why it isn't
        // just a fifth blurred shadow.
        '--shadow-hard': shadow.hard,
        '--ui-font-stack':
            FONT_STACKS[s.appearance.uiFont] ?? FONT_STACKS['Monaspace Xenon'],
        '--prose-font':
            FONT_STACKS[s.appearance.proseFont] ?? FONT_STACKS['Libron'],
        '--prose-scale': String(
            PROSE_SCALES[s.appearance.proseFont] ?? DEFAULT_PROSE_SCALE,
        ),
        '--code-scale': String(
            CODE_SCALES[s.appearance.proseFont] ?? DEFAULT_CODE_SCALE,
        ),
        '--editor-font-size': s.appearance.editorFontSize + 'px',
        '--icon': s.appearance.iconSize + 'px',
        '--sidebar-width': s.appearance.sidebarWidth + 'px',
        '--sidebar-graph-height': s.appearance.sidebarGraphHeight + 'px',
        '--tab-rail-width': s.appearance.tabRailWidth + 'px',
        '--fs-ui': s.appearance.uiFontSize + 'px',
        '--mono-scale': String(s.appearance.monoScale),
        '--palette-top-offset': paletteTop(s.ui.paletteTopOffset),
        '--pane-divider-width': s.ui.paneDividerWidth + 'px',
        '--prose-line-height': String(s.editor.lineHeight),
        '--month-cell-min-h': s.calendar.monthCellMinHeight + 'px',
        '--time-gutter-width': s.calendar.timeGutterWidth + 'px',
        '--cursor-width': s.appearance.cursorWidth + 'px',
        '--cursor-glide': s.appearance.cursorGlideMs + 'ms',
        '--cursor-blink': s.appearance.cursorBlinkSeconds + 's',
        '--card-grid-min': s.ui.cardGridMinWidth + 'px',
        '--kanban-col-min': s.ui.kanbanColumnMinWidth + 'px',
        '--kanban-col-max': s.ui.kanbanColumnMaxWidth + 'px',
        '--map-min-height': s.ui.mapMinHeight + 'px',
        ...textSizeVars(s),
        // Registry overrides (settings tokens > the theme's own), over everything above.
        ...overrideVars(s, customThemeOverrides()),
    }
}

/** The keys the last setCssVars applied, so a key that stops being projected (an override
 *  removed) is taken off :root instead of lingering. Null until the first call, which adopts
 *  whatever `--` keys the index.html first-paint script already set. */
let applied: Set<string> | null = null

/** Forget the applied key set (test seam). */
export function resetAppliedCssVars(): void {
    applied = null
}

/** Apply a precomputed `{ "--var": "value" }` map to the document root, removing any key the
 *  previous call applied that is absent now. No-op outside the DOM. Split out so callers that
 *  also cache the map (for the pre-bundle theme script) can compute it once. The inline script
 *  in index.html applies the SAME map shape from cache. */
export function setCssVars(vars: Record<string, string>): void {
    if (typeof document === 'undefined') return
    const style = document.documentElement.style
    if (applied === null) {
        applied = new Set()
        for (let i = 0; i < style.length; i++) {
            const k = style.item(i)
            if (k.startsWith('--')) applied.add(k)
        }
    }
    for (const k of applied) if (!(k in vars)) style.removeProperty(k)
    applied = new Set(Object.keys(vars))
    for (const [k, v] of Object.entries(vars)) style.setProperty(k, v)
    // color-scheme: native form controls + scrollbars follow the theme's light/dark
    const scheme = vars['--color-scheme']
    if (scheme) style.colorScheme = scheme
    // the typed grid's glyph mask tiles are drawn in the UI font at its size: re-rasterise if
    // either just changed (a no-op, after one cheap read, when nothing in its key did)
    refreshAsciiGlyphTiles()
    // surfaces that bake token values into their output (mermaid diagrams) redraw
    bumpThemeEpoch()
}
