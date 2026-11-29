// app/src/editor/livePreview/frontmatterTheme.ts
import { MONO_FONT } from './monoFont'
import type { ThemeSpec } from './themeSpec'

export const frontmatterTheme: ThemeSpec = {
    // Frontmatter: monospace property rows at --code-font-size — the SAME size as a fenced code
    // block (global.css's size-reset list), not the --fs-ui chrome size it once sat at. Plenty of
    // notes are mostly frontmatter (a book note is a dozen property rows and one query), so it is
    // sized as note content, at --code-font-size like every other mono run in a note. The
    // container chrome (flat surface) still comes from `.cm-block-mid` (always co-applied).
    '.cm-frontmatter': {
        'font-family': MONO_FONT,
    },
    // Property KEYS (date / tags / icon …): --text-muted, NOT a theme-accent color, so the
    // frontmatter panel stays theme-agnostic. A ```yaml / ```yml fenced block's keys carry the
    // SAME mark (buildDecorations), so a key reads identically in frontmatter and in a yaml
    // block; other languages keep their syntax colour. The `> span` is load-bearing (mirrors
    // `.cm-syntax-mark`/`.cm-heading-mark` above): CodeMirror nests the YAML syntax-highlighter
    // token INSIDE this mark — `<span class="cm-fm-key"><span class="ͼ…">key</span></span>` —
    // and that inner token is `t.propertyName → var(--accent)` (codeHighlight.ts). Coloring only
    // `.cm-fm-key` leaves the inner accent token to win, so the key STILL renders accent; this is
    // exactly why coloring only the outer mark shows no visible effect. Overriding the child span
    // forces the muted tone through.
    '.cm-fm-key, .cm-fm-key > span': { color: 'var(--text-muted)' },
}
