// app/src/editor/livePreview/links.ts
import { Decoration, WidgetType } from '@codemirror/view'
import type { Range } from '@codemirror/state'
import { hide, syntaxMark } from '../inlineEmphasis'
import { parseWikilink, wikilinkVisibleRange } from '../wikilink'
import { missingLinkAttrs } from '../missingLink'
import { findBareUrls } from '../urls'
import {
    lineAnchorLabel,
    parseLineAnchor,
    type LineAnchor,
} from '../lineAnchor'
import { MD_LINK_RE, MEMORY_REF_LINE_RE, WIKILINK_RE } from './patterns'

const link = Decoration.mark({ class: 'cm-link' })
const wikilink = Decoration.mark({ class: 'cm-wikilink' })
// `~slug` memory references — the 3rd-brain twin of `.cm-wikilink`. Carries BOTH classes so the
// link clicks of `linkClicks.ts` (`.cm-link, .cm-wikilink`) open it with no extra branch.
const memoryRef = Decoration.mark({ class: 'cm-wikilink cm-memory-ref' })

/** The `:12` / `:12–18` after a wikilink's name when it carries a line anchor (lineAnchor.ts). It
 *  carries `cm-wikilink` so a click on it opens the link like the name does (linkClicks.ts). */
class LineAnchorWidget extends WidgetType {
    constructor(
        readonly label: string,
        readonly missing: Record<string, string> | null,
    ) {
        super()
    }
    eq(other: LineAnchorWidget): boolean {
        return other.label === this.label && !other.missing === !this.missing
    }
    toDOM(): HTMLElement {
        const span = document.createElement('span')
        span.className = 'cm-wikilink'
        span.setAttribute('data-line-anchor', '')
        span.textContent = this.label
        for (const [name, value] of Object.entries(this.missing ?? {})) span.setAttribute(name, value)
        return span
    }
    ignoreEvent(): boolean {
        return false
    }
}

/** The line range of a wikilink's inner text with no alias and a `#L…` anchor, else null. */
function lineAnchorOf(inner: string): LineAnchor | null {
    if (inner.includes('|')) return null
    const hash = inner.indexOf('#')
    return hash === -1 ? null : parseLineAnchor(inner.slice(hash + 1))
}

/** Style each `[[wikilink]]` on a line — revealing only the basename/alias and hiding
 *  the brackets + folder path off the cursor line. Used for both body and frontmatter
 *  lines so links in properties get the same treatment. Click handling lives in Editor.tsx. */
export function pushWikilinks(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    reveals: (from: number, to: number) => boolean,
) {
    // `(?<!!)` skips EMBEDS (`![[...]]`) — they're rendered by embedBlock, not styled as
    // links here (mirrors the graph's extractWikilinks exclusion in core/src/wikilinks.ts).
    for (const m of text.matchAll(WIKILINK_RE)) {
        const s = lineFrom + (m.index ?? 0)
        const end = s + m[0].length
        // Per-token reveal: only the wikilink the caret touches shows its brackets/path.
        const onCursor = reveals(s, end)
        const { from: visFrom, to: visTo } = wikilinkVisibleRange(m[1], s)
        const missing = missingLinkAttrs(parseWikilink(m[1]).target)
        const mark = missing ? Decoration.mark({ class: 'cm-wikilink', attributes: missing }) : wikilink
        if (visTo <= visFrom) {
            // Degenerate token (e.g. empty basename like "[[#heading]]"): underline the whole thing.
            deco.push(mark.range(s, end))
            continue
        }
        deco.push(mark.range(visFrom, visTo))
        if (!onCursor) {
            if (visFrom > s) deco.push(hide.range(s, visFrom))
            // A line anchor (`#L12`, lineAnchor.ts) reads as `:12` after the name instead of hiding.
            const lines = visTo < end - 2 ? lineAnchorOf(m[1]) : null
            if (lines) {
                const anchorEnd = end - 2 // before the closing `]]`
                deco.push(
                    Decoration.replace({
                        widget: new LineAnchorWidget(lineAnchorLabel(lines), missing),
                    }).range(visTo, anchorEnd),
                )
                deco.push(hide.range(anchorEnd, end))
            } else if (end > visTo) deco.push(hide.range(visTo, end))
        } else {
            // Revealed: the `[[`, folder path, and `]]` render in dim Monaspace.
            if (visFrom > s) deco.push(syntaxMark.range(s, visFrom))
            if (end > visTo) deco.push(syntaxMark.range(visTo, end))
        }
    }
}

/** A block id at the end of a line: ` ^id`, `![[x.png]]^id`, or `^id` alone. Matches
 *  core/src/noteSection.ts's rule. The spaces before it hide with it. */
const BLOCK_ID_RE = /(?:^|\s+|(?<=[\])]))\^[A-Za-z0-9-]+\s*$/
export function pushBlockId(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    revealsRange: (from: number, to: number) => boolean,
) {
    if (text.indexOf('^') === -1) return
    const m = BLOCK_ID_RE.exec(text)
    if (!m || m[0].length === 0) return
    const from = lineFrom + m.index
    const to = lineFrom + text.length
    deco.push((revealsRange(from, to) ? syntaxMark : hide).range(from, to))
}

/** Style each markdown link `[text](url)` on a line — showing the link text and hiding the
 *  `[`, `](url)` syntax off the cursor line (revealed in dim Monaspace when the caret touches
 *  it). Used for both body and frontmatter lines so links in properties read as links.
 *  Click handling (open the URL) lives in Editor.tsx. */
export function pushMarkdownLinks(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    reveals: (from: number, to: number) => boolean,
) {
    for (const m of text.matchAll(MD_LINK_RE)) {
        const s = lineFrom + (m.index ?? 0)
        const end = s + m[0].length
        const onCursor = reveals(s, end)
        const textStart = s + 1,
            textEnd = s + 1 + m[1].length
        deco.push(link.range(textStart, textEnd))
        if (!onCursor) {
            deco.push(hide.range(s, textStart))
            deco.push(hide.range(textEnd, end))
        } else {
            // Revealed: the `[`, `](url)` syntax renders in dim Monaspace.
            deco.push(syntaxMark.range(s, textStart))
            deco.push(syntaxMark.range(textEnd, end))
        }
    }
}

/** Style each bare (inexplicit) URL — a plain `https://…` typed without `[text](url)`
 *  syntax — as a clickable link. Nothing is hidden (the URL *is* the visible text). Shared
 *  by body and frontmatter lines; click handling lives in Editor.tsx. */
export function pushBareUrls(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
) {
    for (const { start, end } of findBareUrls(text)) {
        deco.push(link.range(lineFrom + start, lineFrom + end))
    }
}

/** Style each `~slug` MEMORY REFERENCE on a line — the 3rd-brain twin of a `[[wikilink]]`. Unlike a
 *  wikilink there is no bracket syntax to hide: `~slug` IS the persisted text (that is the whole
 *  point), so like `pushTags` this only COLORS the token and hides nothing — the source reads the
 *  same whether or not the caret is on it. Click handling lives in Editor.tsx. */
export function pushMemoryRefs(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
) {
    for (const m of text.matchAll(MEMORY_REF_LINE_RE)) {
        // m[1] is the required boundary char (start-of-line/whitespace/`(`) — the ref itself starts
        // after it and spans `~` + the slug.
        const start = lineFrom + (m.index ?? 0) + m[1].length
        deco.push(memoryRef.range(start, start + 1 + m[2].length))
    }
}
