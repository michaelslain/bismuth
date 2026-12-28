// app/src/editor/inlineMarkdown.ts
// The HTML for an image / PDF / media embed inside a table cell. Vault text is the user's own
// (trusted) and injected as innerHTML — the same trust model as app/src/bases/markdown.ts.
import { escapeHtml } from '../htmlEscape'
import {
    type EmbedSpec,
    specForMarkdownImage,
    specForWikiEmbed,
} from './embedSpec'
import { missingLinkAttrs } from './missingLink'

/** An embed in a cell. `wiki` = `![[target]]` (target is the inner text, e.g. "cat.png" or
 *  "doc.pdf#page=2"); non-wiki = a markdown `![alt](url)` image (target is the url). */
export type CellEmbed = {
    type: 'embed'
    wiki: boolean
    target: string
    alt: string | null
}

/** How much vertical room a cell embed may take before it's capped (keeps a big image/pdf from
 *  blowing the row height). Width is always capped to the cell via `max-width:100%`. */
const CELL_EMBED_MAX_H = 240

// NOTE: this attr-escape additionally escapes `>` (via escapeHtml) — a different set
// than the canonical escapeAttr (`& < "`) — so it stays local to preserve behavior.
function escapeAttr(s: string): string {
    return escapeHtml(s).replace(/"/g, '&quot;')
}

/** A clickable chip standing for a target that is not shown as media. */
function chipHtml(target: string, label: string): string {
    const missing = Object.entries(missingLinkAttrs(target) ?? {})
        .map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
        .join('')
    return `<span class="cm-wikilink" data-wikilink="${escapeAttr(target)}"${missing}>${escapeHtml(label)}</span>`
}

/** Build display HTML for a cell embed segment. Images/PDFs/audio/video render as real media
 *  pulled from GET /asset (via the injected `assetUrl`, exactly like embedBlock.ts); a note
 *  transclusion — or a target we can't classify as media — falls back to a clickable wikilink
 *  chip so it stays openable (#33) rather than broken. Sizes are inline so the media fits the
 *  cell (`max-width:100%`, a capped height) with no external CSS. */
export function renderEmbedHtml(
    seg: CellEmbed,
    assetUrl: (t: string) => string,
): string {
    const spec: EmbedSpec | null = seg.wiki
        ? specForWikiEmbed(seg.target, assetUrl)
        : specForMarkdownImage(seg.target, seg.alt ?? '', assetUrl)
    // Unclassifiable (e.g. `.draw`) or a plain note embed → a clickable chip, not a broken box.
    if (!spec || spec.kind === 'note') {
        const target = spec?.target ?? seg.target
        return chipHtml(target, seg.alt ?? target)
    }
    if (spec.kind === 'image' && spec.src) {
        const size = spec.width ? `width:${spec.width}px;` : ''
        return (
            `<img class="cm-cell-embed cm-cell-embed-img" src="${escapeAttr(spec.src)}" alt="${escapeAttr(spec.alt ?? '')}"` +
            ` loading="lazy" style="${size}max-width:100%;max-height:${CELL_EMBED_MAX_H}px;border-radius:4px;` +
            `display:inline-block;vertical-align:middle;object-fit:contain">`
        )
    }
    if (spec.kind === 'pdf' && spec.src) {
        // Hide the browser viewer's toolbar + thumbnail rail so a compact in-cell embed shows the page.
        const params = [spec.page, 'toolbar=0', 'navpanes=0', 'view=FitH']
            .filter(Boolean)
            .join('&')
        return (
            `<iframe class="cm-cell-embed cm-cell-embed-pdf" src="${escapeAttr(spec.src + '#' + params)}"` +
            ` style="width:100%;height:${CELL_EMBED_MAX_H}px;border:1px solid var(--border);border-radius:6px;` +
            `background:var(--surface-2)"></iframe>`
        )
    }
    if (spec.kind === 'audio' && spec.src) {
        return `<audio class="cm-cell-embed" controls src="${escapeAttr(spec.src)}" style="max-width:100%;vertical-align:middle"></audio>`
    }
    if (spec.kind === 'video' && spec.src) {
        return (
            `<video class="cm-cell-embed" controls src="${escapeAttr(spec.src)}"` +
            ` style="max-width:100%;max-height:${CELL_EMBED_MAX_H}px;border-radius:6px;vertical-align:middle"></video>`
        )
    }
    // Media kind but no resolved src → a chip fallback.
    return chipHtml(seg.target, seg.alt ?? seg.target)
}
