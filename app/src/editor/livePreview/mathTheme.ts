// app/src/editor/livePreview/mathTheme.ts
import type { ThemeSpec } from './themeSpec'

export const mathTheme: ThemeSpec = {
    // text-indent:0 — list lines carry a negative hanging text-indent (it's inherited);
    // without resetting it the KaTeX content shifts left and, when math is the first thing
    // after a list marker, lands on top of (hides) the bullet/number. Set here, it reaches
    // KaTeX's inner inline-blocks by inheritance.
    // `inline`, not `inline-block`: a long expression then wraps with the sentence at KaTeX's
    // break points (after `=`, `+`) instead of dropping onto lines of its own as one unit.
    '.cm-math': {
        display: 'inline',
        'vertical-align': 'baseline',
        'text-indent': '0',
    },
    // Full width for $$…$$ so KaTeX can lay out equation tags / numbers (\tag,
    // numbered align/equation) flush right of the line instead of on top of the equation.
    // `inline-block`, not `block`: CodeMirror keeps a zero-width cursor buffer either side of
    // an inline widget, and a block child pushes each onto a text row of its own, an empty
    // row above and below the equation. Top-aligned, the line is exactly the box's height.
    // Too wide for the column, it scrolls sideways in its own box, as a `$$` block does
    // (mathBlock.ts's `.cm-math-block` carries the reasons for each overflow value), and its
    // padding keeps KaTeX's tallest glyphs inside the clipped height.
    '.cm-math-display': {
        display: 'inline-block',
        'vertical-align': 'top',
        width: '100%',
        'box-sizing': 'border-box',
        padding: '0.15em 0',
        'overflow-x': 'auto',
        'overflow-y': 'hidden',
        'overscroll-behavior-y': 'auto',
    },
    '.cm-math .katex-display': { 'text-align': 'left', margin: '0.25em 0' },
}
