// app/src/editor/livePreview/ruleTheme.ts
import type { ThemeSpec } from './themeSpec'

export const ruleTheme: ThemeSpec = {
    // Rendered horizontal rule (a `---` / `***` "em-dash" break): off the cursor line the dashes
    // are hidden, so draw a centered rule via a pseudo-element. It must be ALWAYS clearly visible on
    // EVERY theme — the earlier fixed `rgba(128,128,128,·)` mid-grey WAS the "dashes still not always
    // visible" bug: on a light theme (bg ≈ #F1EFF7) a 128-grey line at 0.6α renders as faint light
    // grey over near-white (~rgb(173) on ~rgb(243) — low contrast, near-invisible), and on any bg
    // near mid-grey it disappears outright. `color-mix` off `var(--fg)` (the readable text color —
    // always high-contrast with the bg on light AND dark themes) guarantees a visible rule, the same
    // theme-aware technique the bullets / list numbers / frontmatter key already use. The line height
    // never collapses (fixed 1.2em) so the rule always has a box to sit in. On the cursor line the raw
    // `---` shows in full-contrast mono (`.cm-syntax-mark` = var(--fg)) — the dashes are visible there too.
    '.cm-hr': { position: 'relative', height: '1.2em' },
    '.cm-hr::before': {
        content: '""',
        position: 'absolute',
        left: '0',
        right: '0',
        top: 'calc(50% - 1px)',
        'border-top':
            '2px solid color-mix(in srgb, var(--fg) 45%, transparent)',
    },
}
