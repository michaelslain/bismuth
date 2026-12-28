// app/src/editor/livePreview/inlineTheme.ts
import type { ThemeSpec } from './themeSpec'

export const inlineTheme: ThemeSpec = {
    // Off-cursor delimiters collapse to ZERO ADVANCE — they must NOT be `display: none`.
    // A display:none element generates no boxes, so `Range.getClientRects()` anywhere inside
    // it is empty and CodeMirror's `coordsAtPos()` returns null for every position in the run.
    // `drawSelection`'s `rectanglesForRange` seeds each edge rect with `top = 1e9` /
    // `bottom = -1e9` and only replaces those inside `addSpan`, which bails on a null coord —
    // so a selection whose start or end lands in a hidden run keeps a sentinel and paints a
    // band 1e9px tall (Chrome clamps it to 2^25 = 33,554,428px). That is the "accent slab
    // running from the line to the bottom of the pane" bug, and it is reachable from ordinary
    // use: on the CURSOR line a list item's literal leading indent is hidden with this same
    // mark (see the `hide.range(line.from, …)` calls above), so a drag anchored on a nested
    // bullet puts the selection's endpoint exactly inside one.
    // `font-size: 0` keeps the run in layout (measurable positions) at zero width — and line
    // heights, tops and text x-positions are byte-identical to display:none.
    // `visibility: hidden` states the actual intent — present in layout, never painted — and
    // is what keeps a deliberately zero-advance run classified as hidden rather than as
    // collapsed content (bench/storyAudit.ts skips display:none / visibility:hidden subtrees;
    // font-size:0 alone made every delimiter in the editor a "zero-size but has text" lead).
    // Ligatures + contextual alternates OFF: in the native macOS WKWebView (the Tauri app — NOT
    // Chrome, NOT Playwright's WebKit) CoreText shapes a size-0 Monaspace run with `calt` (texture
    // healing) on and leaves real advance width between glyphs while every single glyph measures
    // 0 — a hidden `](https://…)` ate 4 cells, so `[text](url), ` showed a gap before the comma.
    '.cm-hidden-syntax': {
        'font-size': '0',
        visibility: 'hidden',
        'font-variant-ligatures': 'none',
        'font-feature-settings': '"calt" 0, "liga" 0',
    },
    '.cm-strong': { 'font-weight': 'bold' },
    '.cm-em': { 'font-style': 'italic' },
    '.cm-strike': { 'text-decoration': 'line-through', opacity: '0.7' },
    // Legacy optical correction from the serif-prose era: the --mono-scale factor
    // (settings: appearance.monoScale, default 1 — no-op now that prose is Monaspace
    // too) let mono code optically match a serif body. It lives only where mono sits
    // inside prose (code regions here + the flashcard .card-md code in
    // bases/FlipCard.module.css) —
    // NOT on the all-mono UI chrome. Keep all mono regions (inline code, blocks,
    // frontmatter, tables) on it in case a future theme reintroduces the mismatch.
    // Inline code + the same inline-code marks rendered inside a table cell (which
    // hold a native <code>): byte-identical styling, so they share one rule.
    // Inline code + code blocks read the user's chosen UI font (var(--ui-font-stack), not the
    // fixed Xenon-only MONO_FONT) on --surface-2, per the ASCII redesign's flat register.
    // SIZE lives in global.css (--fs-rel-code), with every other mono-in-prose size.
    '.cm-inline-code, .cm-table-rendered code': {
        'font-family': 'var(--ui-font-stack)',
        background: 'var(--surface-2)',
        padding: '0 3px',
        'border-radius': '3px',
    },
    // Links + wikilinks: accent with a SOFT underline (a faint accent rule that
    // sits below the text) rather than a hard text-decoration line.
    '.cm-link': {
        color: 'var(--accent)',
        cursor: 'pointer',
        'text-decoration': 'none',
        'border-bottom': '1px solid var(--accent-soft)',
    },
    '.cm-wikilink': {
        color: 'var(--accent)',
        cursor: 'pointer',
        'text-decoration': 'none',
        'border-bottom': '1px solid var(--accent-soft)',
    },
    // A link to nothing (missingLink.ts): muted ink over a dashed line, still a pointer.
    '.cm-wikilink[data-missing-link]': {
        color: 'var(--text-muted)',
        'border-bottom': '1px dashed var(--faint)',
    },
    // Body #hashtags read --accent, in the editor's mono face at the editor size — the same pair
    // ui/Tag, the chat transcript, the Milkdown chip and the in-table chip use (global.css's
    // `.bismuth-tag`), so a #tag reads identically on every surface and in every theme (the
    // user's call, 2026-09-03; --accent rather than a fixed hue so the four themes each keep
    // their own tag colour). --ui-font-stack rather than the MONO_FONT literal so
    // appearance.uiFont still governs it, per the family-list note in global.css's CodeMirror
    // theming section; the token's default IS MONO_FONT's stack, so this is a no-op under default
    // settings. The SIZE comes from that section's size list (a class that sets font-family
    // inline here needs an entry there — see that comment).
    '.cm-tag': {
        color: 'var(--accent)',
        'font-family': 'var(--ui-font-stack)',
    },
    // `~slug` memory refs read VIOLET: they are links (they navigate, so they keep .cm-wikilink's
    // pointer + soft underline) but they point at the THIRD brain, not a vault note — blue stays
    // "vault link", teal stays "tag". Declared after .cm-wikilink so the hue override wins on
    // source order (both are single-class selectors).
    '.cm-memory-ref': {
        color: 'var(--violet)',
        'border-bottom-color':
            'color-mix(in srgb, var(--violet) 14%, transparent)',
    },
    // Footnotes (livePreview/footnotes.ts): a reference `[^1]` is its label in small raised
    // accent type, the way a printed page marks one; its note opens in the app tooltip on hover.
    // A definition line `[^1]: text` reads muted, led by the same small label.
    '.cm-footnote-ref, .cm-footnote-label': {
        color: 'var(--accent)',
        'font-size': 'var(--fs-micro)',
        'vertical-align': 'super',
        'line-height': '0',
    },
    '.cm-footnote-ref': {
        cursor: 'help',
    },
    '.cm-footnote-label': {
        'margin-right': 'var(--sp-2)',
    },
    '.cm-footnote-def': {
        color: 'var(--text-muted)',
    },
}
