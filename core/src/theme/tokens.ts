// core/src/theme/tokens.ts
// THE single source of truth for Bismuth's color system. Lives in `core` (not `app`)
// because the dependency runs app → core: core CANNOT import app, so every color a
// core consumer needs (gcal event-color mapping, drawing paper/ink, the settings
// schema's theme enum) must be able to import FROM here. `app/src/themes.ts` is a
// thin, byte-identical re-export of this module so the frontend keeps its import path.
//
// DOM-free + Solid-free + dependency-free (pure data + pure functions) so it unit-tests
// in isolation and is safe to import from the backend, the CLI, and the browser alike.
//
// What lives here:
//   • ColorTokens type + each theme's fourteen colours (palette.ts mixes the rest) + THEME_NAMES/LABELS/DEFAULT.
//     ("ink" default dark, "paper" light, "cathode" phosphor-terminal, "riso" cream+indigo,
//     "blueprint" navy drafting paper, "chalkboard" green board.)
//   • CATEGORY_SWATCHES / ACCENT_RAMP — the fixed blue→rose category ramp that was
//     hand-copied into the drawing toolbar, export theme, gcal, and global.css's `App.css`
//     section's fallbacks.
//   • THEME_ACCENTS — per-theme accent hex (replaces gcal's hand-mirrored copy).
//   • SEMANTIC_* / SHADOW_* — status colors + the flat elevation shadow color, per light/dark
//     (projected by settingsCssVars so components read var(--danger)/var(--shadow-hard) not
//     literals).

import { applyColorTokens } from './designTokens'
import { colorsFromPalette, type Palette, type PaletteOptions } from './palette'

/** The resolved color tokens every consumer reads. `neutral` is the edge/muted grey;
 *  `accentPalette` is the graph node ramp. Everything past `accentPalette` is optional:
 *  each documents the CSS var it feeds. `settingsCssVars` prefers an explicit field when
 *  present and falls back to its existing color-mix derivation when a theme omits it. */
export interface ColorTokens {
    background: string // canvas / --bg
    foreground: string // text / --fg
    neutral: string // muted text + graph edges / --text-muted
    accent: string // --accent
    border: string // --border
    surface: string // --surface-1 / --panel
    surface2: string // --surface-2
    accentPalette: string[] // graph nodes/clusters/tags
    // Light theme flag: drives color-scheme + the light/dark branch of derived
    // structural surfaces (rail, pop-bg, scrim, label-halo, …) in settingsCssVars.
    isLight?: boolean

    // ── Structural surfaces (each an explicit override of a settingsCssVars derivation) ──
    rail?: string // --rail
    editor?: string // --editor
    surface3?: string // --surface-3
    borderSoft?: string // --border-soft
    faint?: string // --faint
    hoverBg?: string // --hover-bg
    menuBg?: string // --menu-bg
    popBg?: string // --pop-bg
    popBgStrong?: string // --pop-bg-strong
    scrimBg?: string // --scrim-bg
    overlayBg?: string // --overlay-bg
    labelHalo?: string // --label-halo
    graphBg?: string // --graph-bg (a FLAT color now, not a gradient)
    graphEdge?: string // --graph-edge
    nodeCold?: string // --node-cold
    nodeSelf?: string // --node-self
    vignetteEdge?: string // --vignette-edge
    termBg?: string // --term-bg
    termFg?: string // --term-fg
    glowAccent?: string // --glow-accent (bloom is a theme decision — only cathode glows)
    glowText?: string // --glow-text
    accentSoft?: string // --accent-soft
    rainbow?: string[] // --grad's stops
    onAccent?: string // --on-accent
    onScrim?: string // --on-scrim (always-legible foreground over an arbitrary-photo scrim)

    // Category hues (Bases statuses, calendar event categories, map pins, chart series).
    // CATEGORICAL, not semantic — distinct from --success/--danger so destructive/success
    // affordances are untouched. Optional: each defaults to the Bismuth design value in
    // settingsCssVars; a theme only sets them to re-tint categories for its own palette.
    categoryTeal?: string // --teal
    categoryBlue?: string // --blue
    categoryViolet?: string // --violet
    categoryGreen?: string // --green
    categoryGold?: string // --gold
    categoryRose?: string // --rose

    // Semantic status overrides (each theme sets these explicitly; see SEMANTIC_* below
    // for the light/dark fallback pair semanticTokens() uses when a theme omits them).
    danger?: string
    success?: string
    warning?: string
}

/** Ordered theme names; the first (`ink`) is the default. */
export const THEME_NAMES = ['ink', 'paper', 'cathode', 'riso', 'blueprint', 'chalkboard'] as const

export type ThemeName = (typeof THEME_NAMES)[number]

/** The default theme name. */
export const DEFAULT_THEME: ThemeName = 'ink'

/** Human display names (used in the schema doc string). */
export const THEME_LABELS: Record<ThemeName, string> = {
    ink: 'Ink',
    paper: 'Paper',
    cathode: 'Cathode',
    riso: 'Riso',
    blueprint: 'Blueprint',
    chalkboard: 'Chalkboard',
}

/** The fixed category swatch ramp — the named `--<token>` hues a category color may
 *  reference, each once (`teal` reads as green). This is the ONE ramp that was hand-copied (and left to
 *  drift) into the drawing toolbar, the export theme, gcal's color map, and global.css's
 *  `App.css` section's :root fallbacks. Every one of those now sources it from here. Values are
 *  the `.ink` scope's category hues. */
export const CATEGORY_SWATCHES = {
    blue: '#8fa3d3',
    violet: '#ab9acd',
    green: '#a3be8c',
    gold: '#cbb27e',
    rose: '#ce93ae',
} as const

export type CategorySwatchName = keyof typeof CATEGORY_SWATCHES

// ── PDF viewer surface colors ─────────────────────────────────────────────────
// Not theme tokens — the PDF page itself is pdf.js's own raster, always painted on WHITE
// (pdf.js's default page background) regardless of the app's active theme, so anything meant to
// read as "part of the page" has to match THAT fixed white rather than a theme surface. Used by
// app/src/preview/PdfPages.tsx (margin) and core/src/drawing/pageHighlights.ts (highlight fill).

/** The PDF page's own paper — pdf.js's default page background, not a theme colour. PdfPages
 *  fills its drawable margin with this so the margin reads as a continuation of the page rather
 *  than a mismatched app surface. */
export const PDF_PAGE_PAPER = '#FFFFFF'

/** The ink the book reader's text mode sets a transcription in, on PDF_PAGE_PAPER: the text page
 *  is the same sheet as the scan it was read from, in every theme. */
export const BOOK_TEXT_INK = '#1D1B18'

/** A muted line on that paper: a page that is not transcribed yet. */
export const BOOK_TEXT_MUTED = '#8C877F'

/** The hairline between a PDF page and its margin paper — a faint neutral rule, deliberately
 *  subtle since the two are meant to read as one continuous sheet. */
export const PDF_PAGE_RULE = '#E4E4E4'

/** The default ('hl') PDF text-highlight fill — a bright highlighter yellow. Distinct from
 *  CATEGORY_SWATCHES.gold (a muted UI category hue): a text highlight needs to read as an actual
 *  highlighter mark, not a tag colour. */
export const PDF_HIGHLIGHT_YELLOW = '#FFE14D'

/** The PDF highlighter's colours, in the order the bar shows them. Bright highlighter inks like
 *  PDF_HIGHLIGHT_YELLOW, not the muted CATEGORY_SWATCHES. `c` is what a new highlight stores:
 *  yellow stays the 'hl' sentinel (so it extends highlights read back from the file as yellow),
 *  every other colour is its hex. */
export const PDF_HIGHLIGHT_COLORS: readonly { c: string; name: string; hex: string }[] = [
    { c: 'hl', name: 'yellow', hex: PDF_HIGHLIGHT_YELLOW },
    { c: '#8CE99A', name: 'green', hex: '#8CE99A' },
    { c: '#74C0FC', name: 'blue', hex: '#74C0FC' },
    { c: '#F783AC', name: 'pink', hex: '#F783AC' },
    { c: '#FFA94D', name: 'orange', hex: '#FFA94D' },
]

/** The category swatch hexes in canonical token order (blue, violet, green,
 *  gold, rose). The single source for the "accent ramp" literal. */
export const ACCENT_RAMP: readonly string[] = [
    CATEGORY_SWATCHES.blue,
    CATEGORY_SWATCHES.violet,
    CATEGORY_SWATCHES.green,
    CATEGORY_SWATCHES.gold,
    CATEGORY_SWATCHES.rose,
]

/** Every theme's fourteen colours. */
export const PALETTES: Record<ThemeName, Palette> = {
    ink: {
        page: '#141519', panel: '#1e2027', raised: '#2a2d36', line: '#3f4350',
        text: '#e8e3d6', muted: '#a5a297', faint: '#8e8b83', accent: '#93bdb0',
        red: '#d28b7e', gold: '#cbb27e', green: '#a3be8c', blue: '#8fa3d3', violet: '#ab9acd', pink: '#ce93ae',
    },
    paper: {
        page: '#f0ede7', panel: '#e7e3db', raised: '#dcd7cd', line: '#c0b9ad',
        text: '#2e2c29', muted: '#57534d', faint: '#69645c', accent: '#375d54',
        red: '#8a3828', gold: '#6f4d08', green: '#46632f', blue: '#475a8a', violet: '#655588', pink: '#8a4461',
    },
    cathode: {
        page: '#05070a', panel: '#0c1217', raised: '#15202a', line: '#1f4441',
        text: '#ddf3ea', muted: '#7db3a7', faint: '#6d8f88', accent: '#35f0e0',
        red: '#ff6b5a', gold: '#ffc23d', green: '#5cfa8a', blue: '#7397ff', violet: '#b581ff', pink: '#ff66ae',
    },
    riso: {
        page: '#ede7d8', panel: '#e3dbc7', raised: '#d8cfb8', line: '#b5aa8d',
        text: '#22285e', muted: '#494c74', faint: '#5f5d71', accent: '#2e36a8',
        red: '#96241a', gold: '#734200', green: '#41662a', blue: '#2f5490', violet: '#63489e', pink: '#9f2963',
    },
    blueprint: {
        page: '#151c49', panel: '#1e2554', raised: '#2d3566', line: '#515a92',
        text: '#f0ead9', muted: '#aeb5dc', faint: '#959fd8', accent: '#8fdcff',
        red: '#f2a093', gold: '#efd488', green: '#bfe39a', blue: '#9db6ff', violet: '#c3aef2', pink: '#f0a5c8',
    },
    chalkboard: {
        page: '#194539', panel: '#255044', raised: '#396255', line: '#688d80',
        text: '#f4f2ea', muted: '#dfe8e1', faint: '#c3d4c9', accent: '#fdec9a',
        red: '#f8bfae', gold: '#f0d27c', green: '#c3dd94', blue: '#b3cdf2', violet: '#d3c2f0', pink: '#f3b6c4',
    },
}

/** Green and gold dark enough to read on paper turn to mud in a gradient, so the light themes' rainbows leave
 *  them out and run there and back. */
const THEME_OPTIONS: Partial<Record<ThemeName, PaletteOptions>> = {
    paper: { isLight: true, rainbow: ['#c0296a', '#8443c4', '#3560d0', '#0a7379', '#3560d0', '#8443c4', '#c0296a'] },
    cathode: { glow: true },
    riso: { isLight: true, rainbow: ['#bb3818', '#c61f58', '#8b36a8', '#2e36a8', '#8b36a8', '#c61f58', '#bb3818'] },
}

/** Theme name → full color tokens, mixed from its palette. accentPalette is the graph ramp:
 *  pink, violet, blue, gold, green. */
export const THEMES = Object.fromEntries(
    THEME_NAMES.map(n => [n, colorsFromPalette(PALETTES[n], THEME_OPTIONS[n])]),
) as Record<ThemeName, ColorTokens>

/** Per-theme `--accent` hex, derived from THEMES so it can never drift. Replaces the
 *  hand-mirrored table gcal/colors.ts used to resolve the `accent` category token. */
export const THEME_ACCENTS: Record<ThemeName, string> = Object.fromEntries(
    THEME_NAMES.map(n => [n, THEMES[n].accent]),
) as Record<ThemeName, string>

// ── Semantic status colors ────────────────────────────────────────────────────
// Invariant across a theme's hue but tuned per light/dark for legibility. Projected
// by settingsCssVars as --danger/--success/--warning so components stop hardcoding
// reds/greens. Every theme also sets danger/success/warning explicitly on their
// own ColorTokens (semanticTokens() prefers those); these are the fallback pair for
// any future theme that omits them — ink's values (dark) and paper's (light).
export interface SemanticTokens {
    danger: string
    success: string
    warning: string
}
/** Dark fallback — the `.ink` scope's values. */
export const SEMANTIC_DARK: SemanticTokens = {
    danger: PALETTES.ink.red,
    success: PALETTES.ink.green,
    warning: PALETTES.ink.gold,
}
/** Light fallback — the `.paper` scope's values. */
export const SEMANTIC_LIGHT: SemanticTokens = {
    danger: PALETTES.paper.red,
    success: PALETTES.paper.green,
    warning: PALETTES.paper.gold,
}

// ── Elevation shadow color ─────────────────────────────────────────────────────
// `--shadow-menu/-popup/-card/-modal` (the four blurred elevation shadows) were DELETED
// 2026-08-27 (visual-unification audit §9.3, wave 1): no blur survives the redesign, and every
// former consumer now reads `--lift` (app/src/global.css's `styles/tokens.css` section:
// `2px 2px 0 var(--shadow-hard)`,
// a zero-blur hard-offset "TUI drop-shadow") instead. `hard` is not itself a box-shadow value —
// it is the flat shadow COLOR that token composites against. Because it has no blur to soften it,
// it needs MORE opacity than the old blurred shadows did on light backgrounds to still read as a
// shadow rather than disappear — hence 0.35 here vs. the old 0.10-0.14 range.
export interface ShadowTokens {
    hard: string
}
export const SHADOW_DARK: ShadowTokens = {
    hard: 'rgba(0,0,0,.45)',
}
export const SHADOW_LIGHT: ShadowTokens = {
    hard: 'rgba(16, 24, 40, .35)',
}

/** True for the built-in theme names (a custom theme may never shadow one). */
export function isBuiltinTheme(name: string): name is ThemeName {
    return (THEME_NAMES as readonly string[]).includes(name)
}

/** Resolve a theme name to its color tokens; unknown names fall back to the default.
 *  `custom` maps a name to the tokens of a VALID custom theme; a built-in name always wins.
 *  This is also the legacy-settings migration path: a vault's `.settings` saved under
 *  the pre-redesign 12-theme system (any of the old theme-name strings) is an unknown
 *  name here and silently resolves to DEFAULT_THEME ("ink") instead of throwing. The same
 *  fallback paints ink for a custom theme whose file is missing or invalid. */
export function resolveTheme(
    name: string,
    custom?: Readonly<Record<string, ColorTokens>>,
): ColorTokens {
    if (isBuiltinTheme(name)) return THEMES[name]
    if (custom && Object.prototype.hasOwnProperty.call(custom, name))
        return custom[name]
    return THEMES[DEFAULT_THEME]
}

/** resolveTheme(a.theme, custom), then a.tokens' FIELD tokens on top (applyColorTokens). */
export function resolveAppearance(
    a: { theme: string; tokens?: Readonly<Record<string, string>> },
    custom?: Readonly<Record<string, ColorTokens>>,
): ColorTokens {
    const base = resolveTheme(a.theme, custom)
    if (!a.tokens || Object.keys(a.tokens).length === 0) return base
    return applyColorTokens(base, a.tokens)
}

/** The semantic status trio for a resolved theme: prefer the theme's own explicit
 *  danger/success/warning, else fall back to the light/dark pair. */
export function semanticTokens(t: ColorTokens): SemanticTokens {
    return {
        danger:
            t.danger ??
            (t.isLight ? SEMANTIC_LIGHT.danger : SEMANTIC_DARK.danger),
        success:
            t.success ??
            (t.isLight ? SEMANTIC_LIGHT.success : SEMANTIC_DARK.success),
        warning:
            t.warning ??
            (t.isLight ? SEMANTIC_LIGHT.warning : SEMANTIC_DARK.warning),
    }
}

/** The elevation shadow set for a resolved theme (light vs dark). */
export function shadowTokens(t: ColorTokens): ShadowTokens {
    return t.isLight ? SHADOW_LIGHT : SHADOW_DARK
}
