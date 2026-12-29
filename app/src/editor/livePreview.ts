// app/src/editor/livePreview.ts
// The live-preview extension. Each markdown construct owns its decoration builder (and its theme
// slice) in ./livePreview/; this file lists them in the order CodeMirror needs: the state fields
// and block widgets first, then the DOM handlers, the per-line decoration pass, and the theme.
import { EditorView } from '@codemirror/view'
import { activeTableField } from './tableState'
import { htmlBlockField } from './htmlPreview'
import { codeLineNumberTheme } from './codeLineNumbers'
import { activeCodeField } from './livePreview/codeBlocks'
import { tableWidgetField } from './livePreview/tables'
import {
    activeCalloutField,
    calloutWidgetField,
    calloutDomHandlers,
    calloutTheme,
} from './livePreview/callouts'
import { liveDomHandlers } from './livePreview/domHandlers'
import { decorationPlugin } from './livePreview/decorationPlugin'
import { inlineTheme } from './livePreview/inlineTheme'
import { ruleTheme } from './livePreview/ruleTheme'
import { listTheme } from './livePreview/listTheme'
import { codeTheme } from './livePreview/codeTheme'
import { frontmatterTheme } from './livePreview/frontmatterTheme'
import { tableTheme } from './livePreview/tableTheme'
import { taskTheme } from './livePreview/taskTheme'
import { mathTheme } from './livePreview/mathTheme'
import { htmlTheme } from './livePreview/htmlTheme'
import { lintTheme } from './livePreview/lintTheme'
import { MONO_FONT } from './livePreview/monoFont'

// The editor's mono face (reused by embedBlock).
export { MONO_FONT }

export const livePreview = [
    activeCodeField,
    activeTableField,
    tableWidgetField,
    htmlBlockField,
    activeCalloutField,
    calloutWidgetField,
    calloutDomHandlers,
    calloutTheme,
    codeLineNumberTheme,
    liveDomHandlers,
    decorationPlugin,
    EditorView.theme({
        ...inlineTheme,
        // Revealed heading `#`s: mono accent (matches the inline note-title hash),
        // weight 500, so the syntax never renders in the serif heading face.
        // Revealed markdown delimiters (heading `#`, `**`, `*`, `` ` ``, `>`, link/
        // wikilink brackets, frontmatter `---`) render in normal-text-color Monaspace.
        // Only the inline note-title `#` is accented; in-editor syntax is not.
        // The `> span` rules also style the inner markdown-highlighter token span
        // (e.g. `<span class="cm-heading-mark"><span class="ͼ…">#</span></span>`),
        // which would otherwise override the color/font with its own token color.
        '.cm-heading-mark, .cm-heading-mark > span': {
            'font-family': MONO_FONT,
            color: 'var(--fg)',
            'font-weight': '500',
        },
        '.cm-syntax-mark, .cm-syntax-mark > span': {
            'font-family': MONO_FONT,
            color: 'var(--fg)',
        },
        // Headings sit off the fixed type scale (ASCII redesign), not em-multipliers off the
        // note title's serif-era size — a modest ramp, weight 500/600, no tracking.
        // A title and a section take the theme's heading face (the prose face where it has none);
        // ### and below stay in the text's.
        '.cm-h1': {
            'font-family': 'var(--heading-font)',
            'font-size': 'var(--fs-h1)',
            'font-weight': 'var(--fw-h1)',
            'line-height': 'var(--lh-h1)',
        },
        '.cm-h2': {
            'font-family': 'var(--heading-font)',
            'font-size': 'var(--fs-h2)',
            'font-weight': 'var(--fw-h2)',
            'line-height': 'var(--lh-h2)',
        },
        // CodeMirror's 1em image beside a widget sits on the baseline, and in a heading face set on a
        // line close to its own size that pushes the line taller than it is: a theme that sizes its
        // own headings takes the height away.
        ':is(:root, [data-file-theme])[data-headings~="sized"] & :is(.cm-h1, .cm-h2) .cm-widgetBuffer:not([data-file-theme]:not([data-headings~="sized"]) *)':
            { height: '0' },
        '.cm-h3': {
            'font-size': 'var(--fs-h3)',
            'font-weight': 'var(--fw-h3)',
        },
        // A theme can keep a section's marks in view, faint, until the caret brings back the typed ones
        // in the same place.
        ':is(.cm-h2, .cm-h3):has(.cm-hidden-heading-mark)::before': {
            color: 'var(--faint)',
            'font-family': 'var(--ui-font-stack)',
            'font-size': 'var(--fs-ui)',
            'font-weight': 'var(--fw-regular)',
            'white-space': 'pre',
        },
        '.cm-h2:has(.cm-hidden-heading-mark)::before': { content: 'var(--h2-mark)' },
        '.cm-h3:has(.cm-hidden-heading-mark)::before': { content: 'var(--h3-mark)' },
        '.cm-h4': {
            'font-size': 'var(--fs-h4)',
            'font-weight': 'var(--fw-h4)',
        },
        '.cm-h5': {
            'font-size': 'var(--fs-h5)',
            'font-weight': 'var(--fw-h5)',
            // h5/h6 are the only levels that sit BELOW body size, and they earn it by changing
            // register rather than just shrinking: muted ink, in lowercase, so they read as a label
            // rather than a stunted heading. `headingRamp.test.ts` pins the muted colour; drop it and
            // h5 becomes unjustified small body text.
            color: 'var(--text-muted)',
        },
        '.cm-h6': {
            'font-size': 'var(--fs-h6)',
            'font-weight': 'var(--fw-h6)',
            // Same label register as h5 above. The muted ink replaces the old `opacity: 0.85`,
            // which was a second dimming on top of a colour that already says "label"
            // (DESIGN.md:426-428 wants ink, not opacity).
            color: 'var(--text-muted)',
        },
        // `position: relative` + the right padding hold the quote's copy button (QuoteCopyWidget):
        // every quote line reserves the glyph's width, so wrapped text never runs under it and the
        // quote keeps one right edge.
        '.cm-quote': {
            'border-left': '2px solid var(--border)',
            'padding-left': '8px',
            'padding-right':
                'calc(var(--icon) + 2 * var(--sp-1) + var(--sp-2))',
            position: 'relative',
            opacity: '0.85',
        },
        // Pinned to the first line's top-right corner and centred on that line's height (`1lh`), not
        // on the whole wrapped line box. `line-height: inherit` takes the row pitch back from
        // global.css's `span { line-height: 1 }` reset, which would make `1lh` the font size.
        '.cm-quote-copywrap': {
            'line-height': 'inherit',
            position: 'absolute',
            top: '0',
            right: '0',
            height: '1lh',
            display: 'flex',
            'align-items': 'center',
        },
        ...ruleTheme,
        ...listTheme,
        ...codeTheme,
        ...frontmatterTheme,
        ...tableTheme,
        ...taskTheme,
        ...mathTheme,
        ...htmlTheme,
        ...lintTheme,
    }),
]
