// app/src/editor/livePreview/htmlTheme.ts
import type { ThemeSpec } from './themeSpec'

export const htmlTheme: ThemeSpec = {
    // Rendered raw HTML. Inline spans flow with the prose; block elements get a
    // little breathing room. Images stay responsive. Links inherit the editor's
    // accent link styling. Both are sanitized before injection (sanitizeHtml.ts).
    '.cm-html-inline': { 'white-space': 'normal' },
    '.cm-html-block': { margin: '0.4em 0', 'line-height': '1.55' },
    '.cm-html-inline img, .cm-html-block img': {
        'max-width': '100%',
        height: 'auto',
    },
    '.cm-html-inline a, .cm-html-block a': {
        color: 'var(--accent)',
        'text-decoration': 'none',
        'border-bottom': '1px solid var(--accent-soft)',
    },
}
