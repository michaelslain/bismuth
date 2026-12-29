// app/src/editor/livePreview/buildDecorations.ts
import {
    Decoration,
    type DecorationSet,
    type EditorView,
} from '@codemirror/view'
import type { Range } from '@codemirror/state'
import { activeTableField } from '../tableState'
import { pushInlineHtml } from '../htmlPreview'
import { pushEmphasis } from '../inlineEmphasis'
import { type BlockRegions } from '../blockRegions'
import { activeCodeField, pushCodeBlockLine } from './codeBlocks'
import { activeCalloutField } from './callouts'
import { pushFrontmatterLine } from './frontmatter'
import { pushHeading } from './headings'
import { pushQuote } from './quotes'
import { pushThematicBreak } from './horizontalRule'
import { pushTaskLine } from './tasks'
import { pushBulletLine, pushFenceMarks, pushOrderedLine } from './lists'
import { pushMath } from './math'
import { tableInSelection, tableLine } from './tables'
import { pushFootnoteDef, pushFootnoteRefs } from './footnotes'
import {
    pushBareUrls,
    pushBlockId,
    pushMarkdownLinks,
    pushMemoryRefs,
    pushWikilinks,
} from './links'
import {
    pushBismuth,
    pushInlineCode,
    pushSymbolEscapes,
    pushTags,
} from './inlineTokens'

/** Run the per-visible-line decoration pass using pre-computed block regions.
 *  This is cheap: it only iterates view.visibleRanges and must run on every
 *  update (including cursor moves) so that the cursor-line reveal stays correct. */
export function buildDecorations(
    view: EditorView,
    regions: BlockRegions,
): DecorationSet {
    const {
        frontmatterLines,
        frontmatterOpen,
        frontmatterClose,
        tableBlockByLine,
        codeBlockByLine,
        htmlBlockLines,
        calloutBlockByLine,
        drawBlockByLine,
        columnLines,
        footnotes,
    } = regions
    const deco: Range<Decoration>[] = []
    const doc = view.state.doc
    // Lines touched by any selection range. A line "reveals" its raw markdown (instead
    // of the rendered live-preview) when the cursor is on it OR when it falls inside a
    // selection — so highlighting text exposes its markdown across the whole range, not
    // just the caret line. Spans are precomputed per range (cheap) to avoid a doc.lineAt
    // per visible line.
    // An UNFOCUSED editor reveals nothing — every line renders as live-preview. This matters for
    // multi-editor surfaces like the Bases cards grid: each card's editor keeps its caret at offset
    // 0, so without the focus gate every unfocused card would expose its first line as raw markdown.
    // (The update() trigger below re-runs this pass on focus change so the reveal flips in/out.)
    const selSpans = view.hasFocus
        ? view.state.selection.ranges.map(
              r =>
                  [doc.lineAt(r.from).number, doc.lineAt(r.to).number] as const,
          )
        : []
    const isRevealed = (n: number) =>
        selSpans.some(([a, b]) => n >= a && n <= b)
    // Per-token reveal: an INLINE token (bold/italic/code/link/wikilink/math) shows its raw
    // markdown only when a selection range touches that specific token's character span —
    // not merely because the caret is somewhere on the same line. Touching the boundary
    // counts (caret right before/after the markers), matching Obsidian's live preview.
    // Line-level structure (headings, lists, blockquotes, …) still keys on `isRevealed`.
    // Gate per-token reveal by focus too (like the line-level `selSpans` above): an unfocused
    // editor reveals nothing and renders fully. Without this, a card editor whose default caret
    // sits at offset 0 reveals line 1's task prefix → the first `- [ ]` shows raw instead of a
    // checkbox. update() re-runs on focusChanged, so reveal flips correctly on focus enter/leave.
    const selRanges = view.hasFocus ? view.state.selection.ranges : []
    const revealsRange = (from: number, to: number) =>
        selRanges.some(r => r.from <= to && r.to >= from)
    // A line-prefix marker (list bullet / task checkbox) reveals its raw `- ` / `- [ ]`
    // ONLY when the caret sits within the marker itself — not when it's anywhere on the
    // line. Half-open `[from, to)` so Home (start of the text, just past the marker) keeps
    // the bullet/checkbox rendered; you must click onto the marker to edit it raw.
    const revealsPrefix = (from: number, to: number) =>
        selRanges.some(r => r.from < to && r.to >= from)
    // The table block (by header line) currently shown as raw source, if any. The
    // rendered <table> block widgets themselves come from tableWidgetField (a StateField)
    // — block decorations may not be provided by a ViewPlugin. Here we only need the
    // active-block id so the per-line pass below renders the raw source for it.
    const activeTableOpen = view.state.field(activeTableField, false) ?? null
    // The code block (by opening-fence line) currently in edit mode, if any.
    const activeCodeOpen = view.state.field(activeCodeField, false) ?? null
    // The callout blocks (by header line) currently revealed for raw editing, if any. A rendered
    // (non-active) callout is covered by the CalloutWidget block-replace, so the per-line pass skips
    // its lines; an active one falls through to render as a raw blockquote.
    const activeCalloutLines = view.state.field(activeCalloutField, false) ?? []

    for (const { from, to } of view.visibleRanges) {
        let pos = from
        while (pos <= to) {
            const line = view.state.doc.lineAt(pos)
            const onCursor = isRevealed(line.number)
            const text = line.text

            // frontmatter: dim lines and skip inline markdown — but still highlight any
            // wikilinks, markdown links, and bare URLs (e.g. a `source: "[[Note]]"`,
            // `link: "[x](url)"`, or `homepage: https://…` property) so they read as links.
            if (frontmatterLines.has(line.number)) {
                pushFrontmatterLine(
                    deco,
                    line,
                    text,
                    onCursor,
                    frontmatterOpen,
                    frontmatterClose,
                    revealsRange,
                )
                pos = line.to + 1
                continue
            }

            // fenced code block. The whole block is ONE homogeneous container (bug #10, 5th round):
            // uniform body tint, with the ``` fence rows as darker-grey
            // bands whose left-line segment shifts to grey (rounded corners on the container's roof and
            // floor) — on AND off cursor. The opening fence also shows the lang + copy header widget
            // (riding the top band) when rendered; the closing ``` stays dim-visible. Entering edit mode
            // (double-click / typing) reveals the raw ``` on both fences without disturbing the
            // container, which never keys off reveal state.
            const codeBlock = codeBlockByLine.get(line.number)
            if (codeBlock) {
                pushCodeBlockLine(deco, line, text, codeBlock, activeCodeOpen)
                if (codeBlock.marks && line.number === codeBlock.open && activeCodeOpen !== codeBlock.open)
                    pushFenceMarks(deco, view.state, line, codeBlock.marks)
                pos = line.to + 1
                continue
            }

            // GFM table. A non-active block is covered by the block-replace widget pushed
            // above, so its lines need no per-line decoration (skip them). The active
            // (raw-source) block, and a block a selection takes in, shows monospace pipes.
            const tableBlock = tableBlockByLine.get(line.number)
            if (tableBlock) {
                if (
                    tableBlock.startLine === activeTableOpen ||
                    tableInSelection(
                        view.state,
                        doc.line(tableBlock.startLine).from,
                        doc.line(tableBlock.endLine).to,
                    )
                )
                    deco.push(tableLine.range(line.from))
                pos = line.to + 1
                continue
            }

            // HTML block: rendered by htmlBlockField (or shown raw when the cursor is
            // inside it). Either way the per-line markdown pass must leave these lines
            // alone — skip so we don't misread raw HTML as headings/lists/etc.
            if (htmlBlockLines.has(line.number)) {
                pos = line.to + 1
                continue
            }

            // ```draw block: rendered by drawBlock.ts's block-replace widget, which never
            // reveals its raw source (unlike code/callout blocks, there is no "active" state
            // here) — skip unconditionally so the per-line pass never decorates or re-reads
            // the encoded ink payload as markdown.
            // The same for a side by side columns block (columnsBlock.ts).
            if (drawBlockByLine.has(line.number) || columnLines.has(line.number)) {
                pos = line.to + 1
                continue
            }

            // Callout block: rendered as the CalloutWidget unless it's the active (revealed) block.
            // When rendered, skip the line entirely (the block-replace covers it). When active, fall
            // through so the lines render as a normal (raw) blockquote for editing.
            const calloutBlock = calloutBlockByLine.get(line.number)
            if (
                calloutBlock &&
                !activeCalloutLines.includes(calloutBlock.fromLine)
            ) {
                pos = line.to + 1
                continue
            }

            // headings: size the whole line, hide the leading "#"s off the cursor line
            const hm = pushHeading(deco, line, text, onCursor)

            // blockquote
            pushQuote(
                deco,
                doc,
                line,
                text,
                onCursor,
                calloutBlockByLine.has(line.number),
            )

            // ---- thematic break / horizontal rule: --- / *** / ___ / - - - on its own line ----
            // Same marker char, 3+ times, optional spaces between. Frontmatter `---` fences are
            // handled above (they `continue` before reaching here), so any match is a body-level
            // HR. Off the cursor line it renders as a rule (CSS draws the line, the dashes hide);
            // on it the raw markers show. `continue` so it never falls through to bullet/inline.
            if (pushThematicBreak(deco, line, text, onCursor)) {
                pos = line.to + 1
                continue
            }

            // ---- footnote definition (`[^1]: text`): a muted line led by its small label ----
            pushFootnoteDef(deco, text, line.from, onCursor)

            // ---- task list lines (- [ ] / - [x]) ----
            // Must run BEFORE the bullet block so task lines never get a bullet glyph.
            const isTaskLine = pushTaskLine(
                deco,
                view.state,
                line,
                text,
                onCursor,
                revealsPrefix,
            )

            // ---- bullet list lines ----
            // Thematic breaks (--- / *** / - - -) are handled + `continue`d above, so a line
            // reaching here is never one; only task lines need guarding off the bullet path.
            const isBulletLine =
                !isTaskLine &&
                pushBulletLine(
                    deco,
                    view.state,
                    line,
                    text,
                    onCursor,
                    revealsPrefix,
                )

            // ---- ordered list lines (1. / 2) / etc.) ----
            // Mirror the bullet treatment so numbers share the same hanging gutter + text
            // alignment; the number stays visible (no glyph swap). Task and bullet lines were
            // matched above (and thematic breaks `continue`d), so they never reach here.
            if (!isTaskLine && !isBulletLine)
                pushOrderedLine(
                    deco,
                    view.state,
                    line,
                    text,
                    onCursor,
                    revealsPrefix,
                )

            // inline HTML (<br>, <b>…</b>, <span style=…>…</span>, …): off the cursor
            // line each grouped span becomes a rendered widget; on it the raw tags dim.
            // Returns the covered spans so math (the other inline REPLACE) can skip them
            // — two overlapping replace decorations would throw.
            const htmlSpans = pushInlineHtml(
                deco,
                view.state,
                line.from,
                line.to,
                onCursor,
            )
            const inHtmlSpan = (s: number, e: number) =>
                htmlSpans.some(h => s < h.to && e > h.from)

            // math: process $$...$$ (block) before $...$ (inline). Each token renders as a widget
            // UNLESS the caret/selection touches it (per-token, not line-wide) — then that one token
            // shows its raw source with the LaTeX syntax-highlighted ($ delimiters dimmed, \commands /
            // braces / ^_ etc. marked), the same per-token reveal the inline **/`` ` `` tokens use.
            const mathSpans = pushMath(
                deco,
                view,
                text,
                line.from,
                revealsRange,
                inHtmlSpan,
            )
            const inMathSpan = (s: number, e: number) =>
                mathSpans.some(h => s < h.to && e > h.from)

            // inline emphasis (bold/italic/strike). `inMathSpan` guards delimiters inside `$…$`
            // (LaTeX `*`/`_`/`~`), while a token that merely CONTAINS math still renders (#58).
            pushEmphasis(deco, text, line.from, revealsRange, inMathSpan)
            // inline code: run-length-aware (see pushInlineCode). Kept in the SAME inline-token
            // position (before links/wikilinks) so `[[x]]` inside a code span isn't styled as a
            // wikilink.
            pushInlineCode(deco, text, line.from, revealsRange)

            // markdown links [text](url) + bare https://… URLs: show the link text, hide the
            // brackets/url unless the caret touches THIS link (per-token reveal). Shared with the
            // frontmatter branch so links in properties get the same treatment.
            pushMarkdownLinks(deco, text, line.from, revealsRange)
            pushBareUrls(deco, text, line.from)

            // wikilinks [[target#heading|alias]] — reveal only the basename (or alias).
            pushWikilinks(deco, text, line.from, revealsRange)

            // footnote references `[^1]`: a small raised label whose hover shows the note.
            pushFootnoteRefs(deco, text, line.from, footnotes, revealsRange)

            // `~slug` memory references — the 3rd brain's `[[wikilink]]`.
            pushMemoryRefs(deco, text, line.from)

            // body #hashtags — tint TEAL. Skipped on heading lines so heading "#"s
            // are never tinted (frontmatter/code/table lines already `continue` above).
            if (!hm) pushTags(deco, text, line.from)

            // A block id (` ^id` at the line's end, noteSection.ts) marks the block for
            // `[[Note#^id]]` links and embeds; it hides until the caret touches it.
            pushBlockId(deco, text, line.from, revealsRange)

            // `\$` / `\#` escapes: hide the backslash so a literal dollar or hash reads plain.
            pushSymbolEscapes(
                deco,
                text,
                line.from,
                revealsRange,
                mathSpans,
                htmlSpans,
            )

            // iridescent "bismuth": tint every whole-word occurrence, skipping any that sit inside
            // code / math / raw-HTML / links / URLs / wikilinks / tags (frontmatter + fenced code
            // lines already `continue`d above, so this only runs on prose lines).
            pushBismuth(deco, text, line.from, mathSpans, htmlSpans)

            pos = line.to + 1
        }
    }
    // sort=true: CodeMirror sorts the ranges (avoids manual add-order constraints)
    return Decoration.set(deco, true)
}
