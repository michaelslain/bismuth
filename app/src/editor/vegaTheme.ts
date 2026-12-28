// app/src/editor/vegaTheme.ts
//
// The Vega-Lite config a ```vega-lite plot is drawn with, from the theme's inks (diagramInks.ts). A
// spec's own `config`, colours and sizes win over it. Same rules as mermaidTheme.ts: what is read in
// `--fg`, what is scanned in `--text-muted`, structure in `--border`, the UI mono face at one size,
// and the category ramp for series, since a series is a category (DESIGN.md).
//
// Pure: no DOM, no vega import, so it is testable under `bun test`.
import type { DiagramInks } from './diagramInks'
import { PLOT_HEIGHT, PLOT_WIDTH } from './vegaSpec'

const HEX_RE = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i

/** Halfway between two hex colours; `a` unchanged when either is written another way. */
export function midpoint(a: string, b: string): string {
    const [x, y] = [HEX_RE.exec(a), HEX_RE.exec(b)]
    if (!x || !y) return a
    const channel = (i: number) =>
        Math.round((parseInt(x[i]!, 16) + parseInt(y[i]!, 16)) / 2)
            .toString(16)
            .padStart(2, '0')
    return `#${channel(1)}${channel(2)}${channel(3)}`
}

/** How a spec that gives no sizes lays out the names along its bottom axis. */
export type PlotLayout = {
    /** Names read level; off, they are turned upright, the way that always fits. */
    level: boolean
    /** One plot, not a row or grid of them. Bands then share the width every other plot has while
     *  their names are level, instead of taking a fixed step each. */
    single: boolean
}

export function vegaConfig(i: DiagramInks, layout: PlotLayout): Record<string, unknown> {
    const size = parseFloat(i.fontSize)
    const read = { color: i.fg, font: i.font, fontSize: size, fontWeight: 'normal' }
    const guide = {
        labelColor: i.muted,
        labelFont: i.font,
        labelFontSize: size,
        titleColor: i.fg,
        titleFont: i.font,
        titleFontSize: size,
        titleFontWeight: 'normal',
    }
    const [green] = i.ramp
    const rose = i.ramp[4]
    // Light to strong on either ground: the low end is a fill step of the theme.
    const sequential = [i.surface2, green]
    return {
        background: 'transparent',
        // Flush with the text column on the left; the other sides hold what vega does not measure:
        // a descender, half a stroke.
        padding: { left: 0, top: 2, right: 2, bottom: Math.ceil(size * 0.3) },
        font: i.font,
        view: {
            continuousWidth: PLOT_WIDTH,
            continuousHeight: PLOT_HEIGHT,
            discreteWidth: layout.single && layout.level ? PLOT_WIDTH : { step: 36 },
            discreteHeight: { step: 24 },
            stroke: null,
        },
        axis: {
            ...guide,
            domainColor: i.muted,
            tickColor: i.muted,
            gridColor: i.border,
            gridOpacity: 0.5,
            labelFlush: false,
            titlePadding: 8,
        },
        // Plots side by side keep their end labels inside, or they run into the next plot's.
        axisX: { labelFlush: !layout.single },
        ...(layout.level && { axisXDiscrete: { labelAngle: 0 } }),
        scale: { barBandPaddingInner: 0.25 },
        legend: { ...guide },
        header: { ...guide },
        title: {
            ...read,
            anchor: 'start',
            offset: 12,
            subtitleColor: i.muted,
            subtitleFont: i.font,
            subtitleFontSize: size,
        },
        mark: { color: green },
        line: { strokeWidth: 1.5 },
        point: { filled: true, opacity: 0.85 },
        rule: { color: i.muted },
        text: read,
        // Slices part by a hairline of the ground, as a mermaid pie's do.
        arc: { stroke: i.ground },
        range: {
            // The six hues, then each again mixed toward the ink, so a seventh series is not the
            // first one's colour.
            category: [...i.ramp, ...i.ramp.map(c => midpoint(c, i.fg))],
            ordinal: sequential,
            ramp: sequential,
            heatmap: sequential,
            diverging: [rose, i.surface2, green],
        },
    }
}
