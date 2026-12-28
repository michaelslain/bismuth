// app/src/editor/mermaidTheme.ts
//
// The mermaid config a ```mermaid diagram is drawn with, from the theme's inks (diagramInks.ts). The
// mapping keeps DESIGN.md's rules: text in `--fg`, node and cluster edges in `--border`, lines in
// `--text-muted`, fills on the surface steps, the UI mono face, no accent (the diagram is content, not
// the view's one voice), and the category ramp only where mermaid draws categories (pie slices,
// mindmap and timeline sections).
//
// Pure: no DOM, no mermaid import, so the mapping is testable under `bun test`.
import { LABEL_GROUND_VAR, type DiagramInks } from './diagramInks'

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
        pieTitleTextSize: `${Math.round(parseFloat(i.fontSize) * 1.3)}px`,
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
        // whatever the diagram sits on (Diagram sets LABEL_GROUND_VAR from it; a card or an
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
