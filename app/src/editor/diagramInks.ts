// app/src/editor/diagramInks.ts
//
// The fence languages drawn as pictures (` ```mermaid ` diagrams, ` ```vega-lite ` plots) and the
// inks they are drawn in. Both libraries derive shades and bake colours into their SVG, so they need
// concrete colours, never a `var(--…)`: the live app reads them off `:root` (`inksFromStyle`), an
// export reads them off its resolved palette (`inksFromPalette`). mermaidTheme.ts and vegaTheme.ts
// turn the inks into each library's config.
//
// Pure: no DOM and no library import, so it is testable under `bun test`.
import { CATEGORY_SWATCHES, THEMES } from '../../../core/src/theme/tokens'

/** The fence languages a surface draws instead of showing as code. */
export const DIAGRAM_LANGS = ['mermaid', 'vega-lite'] as const
export type DiagramLang = (typeof DIAGRAM_LANGS)[number]

export const isDiagramLang = (lang: string): lang is DiagramLang =>
    (DIAGRAM_LANGS as readonly string[]).includes(lang)

/** The custom property a drawn mermaid diagram reads its edge-label halo colour from. */
export const LABEL_GROUND_VAR = '--mermaid-label-ground'

export type DiagramInks = {
    /** Light or dark: derived shades are picked by it. */
    dark: boolean
    /** The ground the diagram sits on (cluster fills, edge-label backgrounds). */
    ground: string
    fg: string
    muted: string
    border: string
    /** Node fill. */
    surface: string
    /** Second fill step (notes, alternate nodes). */
    surface2: string
    /** The six hues: green, blue, violet, gold, rose, red. */
    ramp: string[]
    font: string
    fontSize: string
}

/** Ink's values, the fallback for any token that is missing or not a plain colour. */
const INK = THEMES.ink
const C = CATEGORY_SWATCHES
export const DEFAULT_INKS: DiagramInks = {
    dark: true,
    ground: INK.editor ?? INK.background,
    fg: INK.foreground,
    muted: INK.neutral,
    border: INK.border,
    surface: INK.surface,
    surface2: INK.surface2,
    ramp: [C.green, C.blue, C.violet, C.gold, C.rose, INK.danger!],
    font: "'Chivo Mono', ui-monospace, monospace",
    fontSize: '12px',
}

// What the drawing libraries' colour parsers read: hex, rgb(a), hsl(a). A token holding anything else
// (`color-mix(…)`, a keyword) falls back to Ink's value rather than failing the render.
const COLOUR_RE = /^(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))$/i

const colour = (v: string | undefined, fallback: string): string => {
    const t = (v ?? '').trim()
    return COLOUR_RE.test(t) ? t : fallback
}

/** Relative luminance of a hex colour, 0–1; null for anything that is not hex. */
function luminance(hex: string): number | null {
    let h = hex.replace('#', '')
    if (h.length === 3 || h.length === 4)
        h = h
            .slice(0, 3)
            .split('')
            .map(c => c + c)
            .join('')
    if (h.length !== 6 && h.length !== 8) return null
    const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

// `--teal` is green, so the sixth series takes the theme's red.
const RAMP_TOKENS = ['--green', '--blue', '--violet', '--gold', '--rose', '--danger']

/** The inks from a computed style: `get('--fg')` and so on, as `getPropertyValue` returns them. */
export function inksFromStyle(get: (name: string) => string): DiagramInks {
    const d = DEFAULT_INKS
    const ground = colour(get('--editor'), colour(get('--bg'), d.ground))
    const lum = ground.startsWith('#') ? luminance(ground) : null
    const scheme = get('--color-scheme').trim()
    const font = get('--ui-font-stack').trim() || d.font
    const size = get('--code-font-size').trim()
    return {
        dark: scheme ? scheme !== 'light' : lum === null ? true : lum < 0.5,
        ground,
        fg: colour(get('--fg'), d.fg),
        muted: colour(get('--text-muted'), d.muted),
        border: colour(get('--border'), d.border),
        surface: colour(get('--surface-1'), d.surface),
        surface2: colour(get('--surface-2'), d.surface2),
        ramp: RAMP_TOKENS.map((t, i) => colour(get(t), d.ramp[i]!)),
        font,
        fontSize: /^\d+(\.\d+)?px$/.test(size) ? size : d.fontSize,
    }
}

/** The slice of an export palette the inks need (export/types.ts's ThemePalette). */
export type PaletteInks = {
    scheme: 'dark' | 'light'
    bg: string
    fg: string
    muted: string
    border: string
    cell: string
    head: string
    tokens: Partial<Record<'blue' | 'violet' | 'green' | 'gold' | 'rose', string>>
    /** Its `danger` word is the theme's red. */
    callouts?: Record<string, string>
    monoFont: string
}

/** The inks for an exported document, from its resolved palette. */
export function inksFromPalette(p: PaletteInks): DiagramInks {
    const d = DEFAULT_INKS
    const hues = [
        ...(['green', 'blue', 'violet', 'gold', 'rose'] as const).map(k => p.tokens[k]),
        p.callouts?.danger,
    ]
    return {
        dark: p.scheme === 'dark',
        ground: colour(p.bg, d.ground),
        fg: colour(p.fg, d.fg),
        muted: colour(p.muted, d.muted),
        border: colour(p.border, d.border),
        surface: colour(p.cell, d.surface),
        surface2: colour(p.head, d.surface2),
        ramp: hues.map((c, i) => colour(c, d.ramp[i]!)),
        font: p.monoFont || d.font,
        fontSize: d.fontSize,
    }
}

/** A stable string for a set of inks: two renders with the same key draw identically. */
export const inksKey = (i: DiagramInks): string =>
    [i.dark ? 'd' : 'l', i.ground, i.fg, i.muted, i.border, i.surface, i.surface2, ...i.ramp, i.font, i.fontSize].join('|')
