// app/src/editor/livePreview/codeTheme.ts
import { FENCE_TONE } from './fenceMarks'
import { MONO_FONT } from './monoFont'
import type { ThemeSpec } from './themeSpec'

export const codeTheme: ThemeSpec = {
    // Code blocks: monospace text; the container chrome (flat surface) comes
    // from `.cm-block-mid` (always co-applied — see the `blockTopRule` comment near the top of the
    // file), not from this rule.
    // Its line is --code-row: the scroller's own row, as the frontmatter panel and rendered tables have,
    // except in a theme drawn on cells, whose code sits on the rows of the names beside it. A local `1.5` put code-block rows at
    // 20.25px inside a document whose every other row is 27px, so a fence read as a cramped
    // patch pasted into the note rather than as part of it. Denser leading for code is a
    // reasonable idea in the abstract; it is the wrong one HERE, because these rows sit
    // directly between prose rows and the mismatch is what you see, not the density.
    // SIZE lives in global.css's size-reset list (--code-font-size), shared with frontmatter.
    '.cm-codeblock': {
        'font-family': 'var(--ui-font-stack)',
        'line-height': 'var(--code-row)',
    },
    // In-block line numbers (`.cm-code-numbered`) are styled by `codeLineNumberTheme`
    // (codeLineNumbers.ts), shared with the ```query source view. Positioned relative to the
    // line's own padding box (`left: -2.7em`), so the `.cm-block-mid` padding below doesn't shift
    // it — padding is inside the box it's measured from.
    //
    // A flat --code-bg block (the fill code, frontmatter and callouts share) with no left edge, no rounding, no darker "fence band" —
    // every non-fence line of a frontmatter panel / fenced code block (shared chrome, see the
    // `blockTopRule` comment near the top of the file) gets this uniform treatment.
    '.cm-block-mid': {
        padding: '0 0.5em',
    },
    // The `---` / opening-``` fence row: same flat surface as the body, just its
    // own row — no rounding, no distinct band color, so the whole block reads as one continuous
    // flat card. Size: global.css's size-reset list (--code-font-size), so a `---` and a ```
    // fence row are the same size by construction.
    // NO VERTICAL PADDING OR MARGIN: a fence row is exactly one scroller pitch, like the body
    // rows between the fences and the prose rows around the block. Any padding here makes
    // the `---` rows visibly taller than the property rows they enclose, and breaks the note's
    // row rhythm at both ends of every block.
    '.cm-block-top': {
        'font-family': MONO_FONT,
        padding: '0 0.5em',
    },
    // A block's BOTTOM fence row (frontmatter closing `---`, code closing ```): mirror of
    // `.cm-block-top`.
    '.cm-block-bottom': {
        'font-family': MONO_FONT,
        padding: '0 0.5em',
    },
    // WHY THE BLOCK FILL IS A PSEUDO-ELEMENT AND NOT A `background` ON THE LINE.
    // CodeMirror paints a text selection into `.cm-selectionLayer`, an absolutely-positioned
    // sibling of `.cm-content` parked at a NEGATIVE z-index, inside the stacking context that
    // `.cm-scroller` opens (`position: relative; z-index: 0`). In CSS painting order a
    // negative-z-index child paints BEFORE in-flow block backgrounds — so the opaque
    // `background: var(--surface-1)` these three line decorations used to carry painted straight
    // over the selection rect. Dragging a selection across a fenced code block or a frontmatter
    // panel made the accent wash vanish for exactly those rows, while the prose around them
    // (transparent lines, letting the layer show through) kept it: the "highlight goes behind
    // code blocks" report. The inset accent edge moved here for the same reason — an inset
    // box-shadow paints with the background, in the same step, so it occluded the wash too.
    //
    // Painting the fill through an absolutely-positioned pseudo UNDER the selection layer fixes
    // that with byte-identical geometry: `inset: 0` resolves against the line's PADDING box,
    // which is the same rect `background` covered (these lines have no border), and margins stay
    // outside it either way.
    //
    // WHY -10 AND NOT -1. The selection layer's z-index is not a constant. LayerView.setOrder
    // (@codemirror/view) computes it as `(above ? 150 : -1) - pos`, where `pos` is the layer's
    // index across ALL registered layers — the `above` ones included. drawSelection registers
    // the cursor layer first, so the selection layer measures **-2** here, not -1 (read off the
    // running app, not inferred), and anything that adds another layer shifts it again. -10 sits
    // clear of that whole range. It also avoids a TIE: at equal z-index the winner is tree
    // order, and `.cm-content` happens to precede the layer, so -2 would appear to work for a
    // reason far too incidental to rest on.
    //
    // Two more load-bearing details:
    //  - `::after`, NOT `::before`. Every `.cm-block-mid` line is also `.cm-code-numbered` (see
    //    the `numberedLine()` calls above), and codeLineNumbers.ts already owns that line's
    //    `::before` to draw the in-block gutter number.
    //  - `position: relative` on the lines, with NO z-index. codeLineNumbers.ts already sets it
    //    on body lines; the two fence rows need it so the fill gets the right containing block.
    //    Adding a z-index would make each line its own stacking context, trapping the `::after`
    //    inside it — above the selection layer again, i.e. the bug straight back.
    '.cm-block-top, .cm-block-mid, .cm-block-bottom': {
        position: 'relative',
    },
    '.cm-block-top::after, .cm-block-mid::after, .cm-block-bottom::after': {
        content: '""',
        position: 'absolute',
        inset: '0',
        'z-index': '-10',
        background: 'var(--code-bg)',
        'pointer-events': 'none',
    },
    // The always-visible fence text inside the band (frontmatter `---`, code closing ```): very
    // dim — clearly quieter than the block's content — but never hidden (a hidden line collapses
    // the row). The `> span` override is load-bearing (mirrors `.cm-fm-key`): CodeMirror nests
    // syntax-highlighter token spans inside the mark, and their own token color would win without it.
    '.cm-fence-syntax, .cm-fence-syntax > span': {
        color: FENCE_TONE,
    },
    // The header widget rides the opening fence's row — it inherits that row's
    // `.cm-block-top` padding, so the lang label/copy button sit inset from the left edge like the
    // raw ``` text would, with no styling of its own needed here.
    // LINE-HEIGHT IS THE WHOLE STORY OF THIS ROW'S HEIGHT. The widget is block-level inside a
    // CodeMirror line, so it inherits the EDITOR's line-height (27px at the default font size)
    // — a 10.5px label and a 14px icon were sitting in a 27px band, which made every code block
    // in the app open with a header roughly twice as tall as its own content. Nothing in the
    // rules below asked for that; it came in through inheritance, which is why the explicit
    // `font-size` here was not enough on its own to shrink the row. `line-height: 1` on the
    // wrap is what actually collapses it, and CodeMirror is fine with a short line — it
    // measures line heights rather than assuming them.
    // INLINE-BLOCK, NOT BLOCK: CodeMirror parks zero-width `cm-widgetBuffer` imgs beside a
    // replace widget, and a block-level widget pushed each of them onto its own anonymous line
    // box at the editor's full line-height — a blank row above AND below the label.
    '.cm-code-headerwrap': {
        display: 'inline-block',
        'vertical-align': 'middle',
        width: '100%',
        'line-height': '1',
    },
}
