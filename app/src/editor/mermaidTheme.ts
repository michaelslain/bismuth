// app/src/editor/mermaidTheme.ts
//
// The inks a ```mermaid diagram is drawn in, and the mermaid config they become. Mermaid derives
// shades from its theme variables with a colour library, so it needs concrete colours, never a
// `var(--…)`: the live app reads them off `:root` (`inksFromStyle`), an export reads them off its
// resolved palette (`inksFromPalette`). The mapping keeps DESIGN.md's rules: text in `--fg`, node
// and cluster edges in `--border`, lines in `--text-muted`, fills on the surface steps, the UI mono
// face, no accent (the diagram is content, not the view's one voice), and the category ramp only
// where mermaid draws categories (pie slices, mindmap and timeline sections).
//
// Pure: no DOM, no mermaid import, so the mapping is testable under `bun test`.
import { CATEGORY_SWATCHES, THEMES } from '../../../core/src/theme/tokens'

/** The fence language a diagram is written in. */
export const MERMAID_FENCE_LANG = 'mermaid'

/** The custom property a drawn diagram reads its edge-label halo colour from. */
export const LABEL_GROUND_VAR = '--mermaid-label-ground'

export type DiagramInks = {
    /** Light or dark: mermaid picks its derived shades by it. */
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
    /** The six category hues, teal → rose. */
    ramp: string[]
    font: string
    fontSize: string
}

/** Ink's values, the fallback for any token that is missing or not a colour mermaid can read. */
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
    ramp: [C.teal, C.blue, C.violet, C.green, C.gold, C.rose],
    font: "'Monaspace Xenon', ui-monospace, monospace",
    fontSize: '12px',
}

// What mermaid's colour library parses: hex, rgb(a), hsl(a). A token holding anything else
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

const RAMP_TOKENS = ['--teal', '--blue', '--violet', '--green', '--gold', '--rose']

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
    tokens: Partial<Record<'teal' | 'blue' | 'violet' | 'green' | 'gold' | 'rose', string>>
    monoFont: string
}

/** The inks for an exported document, from its resolved palette. */
export function inksFromPalette(p: PaletteInks): DiagramInks {
    const d = DEFAULT_INKS
    const keys = ['teal', 'blue', 'violet', 'green', 'gold', 'rose'] as const
    return {
        dark: p.scheme === 'dark',
        ground: colour(p.bg, d.ground),
        fg: colour(p.fg, d.fg),
        muted: colour(p.muted, d.muted),
        border: colour(p.border, d.border),
        surface: colour(p.cell, d.surface),
        surface2: colour(p.head, d.surface2),
        ramp: keys.map((k, i) => colour(p.tokens[k], d.ramp[i]!)),
        font: p.monoFont || d.font,
        fontSize: d.fontSize,
    }
}

/** A stable string for a set of inks: two renders with the same key draw identically. */
export const inksKey = (i: DiagramInks): string =>
    [i.dark ? 'd' : 'l', i.ground, i.fg, i.muted, i.border, i.surface, i.surface2, ...i.ramp, i.font, i.fontSize].join('|')

/** The mermaid config that draws in these inks. */
export function mermaidConfig(i: DiagramInks): Record<string, unknown> {
    const vars: Record<string, string | boolean> = {
        darkMode: i.dark,
        // No soft shadow and no gradient fill (DESIGN.md: hairlines, never a blur or a shadow).
        dropShadow: 'none',
        useGradient: false,
        background: i.ground,
        fontFamily: i.font,
        fontSize: i.fontSize,
        textColor: i.fg,
        titleColor: i.fg,
        lineColor: i.muted,
        primaryColor: i.surface,
        primaryTextColor: i.fg,
        primaryBorderColor: i.border,
        secondaryColor: i.surface2,
        secondaryTextColor: i.fg,
        secondaryBorderColor: i.border,
        tertiaryColor: i.ground,
        tertiaryTextColor: i.fg,
        tertiaryBorderColor: i.border,
        mainBkg: i.surface,
        nodeBorder: i.border,
        nodeTextColor: i.fg,
        clusterBkg: i.ground,
        clusterBorder: i.border,
        edgeLabelBackground: i.ground,
        noteBkgColor: i.surface2,
        noteTextColor: i.fg,
        noteBorderColor: i.border,
        actorBkg: i.surface,
        actorBorder: i.border,
        actorTextColor: i.fg,
        actorLineColor: i.muted,
        signalColor: i.muted,
        signalTextColor: i.fg,
        labelBoxBkgColor: i.surface,
        labelBoxBorderColor: i.border,
        labelTextColor: i.fg,
        loopTextColor: i.fg,
        activationBkgColor: i.surface2,
        activationBorderColor: i.border,
        sequenceNumberColor: i.ground,
        // Slices at full strength (mermaid dims them to 0.7), and the pie's type on the app's scale.
        pieOpacity: '1',
        pieTitleTextSize: '15px',
        pieSectionTextSize: i.fontSize,
        pieLegendTextSize: i.fontSize,
        pieTitleTextColor: i.fg,
        pieSectionTextColor: i.ground,
        pieLegendTextColor: i.fg,
        pieStrokeColor: i.ground,
        pieOuterStrokeColor: i.border,
    }
    i.ramp.forEach((c, n) => {
        vars[`pie${n + 1}`] = c
        vars[`cScale${n}`] = c
        vars[`cScaleLabel${n}`] = i.ground
    })
    return {
        startOnLoad: false,
        // mermaid sanitizes labels itself and runs no click handlers or scripts.
        securityLevel: 'strict',
        // Labels as SVG text, not HTML inside <foreignObject>: the app sanitizer strips
        // foreignObject, which would leave every node blank.
        htmlLabels: false,
        theme: 'base',
        // mermaid 12's "neo" look reserves an icon band above every sequence actor's name and
        // rounds and shadows shapes; the classic look draws plain boxes, which the hairline rules want.
        look: 'classic',
        fontFamily: i.font,
        // The global size, as a number of px: sequence diagrams size their actors, messages and
        // notes from it (16 by default), so it has to match the theme variable's.
        fontSize: parseFloat(i.fontSize),
        themeVariables: vars,
        // No filters: mermaid points some shapes (sequence actors) at a drop-shadow <filter> the app
        // sanitizer strips, and an element whose filter is missing paints nothing at all. And
        // square corners on the boxes mermaid rounds by itself (sequence actors).
        // An edge label's own background box sits below its text with SVG labels, so the edge ran
        // through the words. A halo clears the line behind the text instead, in the colour of
        // whatever the diagram sits on (MermaidDiagram sets LABEL_GROUND_VAR from it; a card or an
        // embed is not the editor's ground), else the ground.
        themeCSS: `* { filter: none !important; } rect.actor { rx: 0; ry: 0; } .edgeLabel rect.background { display: none; } .edgeLabel text { paint-order: stroke; stroke: var(${LABEL_GROUND_VAR}, ${i.ground}); stroke-width: 4px; stroke-linejoin: round; }`,
        // Straight segments, closer to the typed `- | / \` edges than mermaid's default curves.
        // A label wraps past this width; mermaid's default of 200 broke short labels in the mono
        // face onto two lines.
        flowchart: { curve: 'linear', wrappingWidth: 280 },
        // A sequence diagram starts on the text column (mermaid insets it 50px), with actor boxes
        // two rows tall.
        sequence: { diagramMarginX: 0, diagramMarginY: 8, height: 36, width: 120 },
    }
}
