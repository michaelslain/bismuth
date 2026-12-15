// app/src/editor/blockRegions.ts
//
// Pure (no CodeMirror `view` / DOM / JSX) scan of a document into the block regions live-preview
// decorates: fenced code blocks, YAML frontmatter, GFM tables, blank-line HTML blocks, and
// Obsidian callouts. Extracted out of livePreview.ts so this logic — which decides EXACTLY which
// lines are a block's opening/closing fence vs. its body (the data bug #10's card top/mid/bottom
// classification is built from) — can be unit-tested directly under `bun test`, without mounting a
// real CodeMirror `EditorView`.
//
// Why this had to move: livePreview.ts statically imports two Solid/JSX widgets (TaskCheckbox.tsx,
// CodeHeader.tsx). `bun test`'s bundler can't resolve Solid's `jsxImportSource` for those (Solid
// has no runtime `jsx-runtime` module — it's a compile-time-only transform, unlike React/Preact),
// so ANYTHING that imports livePreview.ts — even just for its pure helpers — fails to even load
// under `bun test`. This file has none of that, so it (and its tests) run headless with no DOM.
import type { Text } from '@codemirror/state'
import { extractFrontmatterBoundary } from './frontmatterUtils'
import { type TableBlock, groupTableBlocks } from './tableModel'
import { scanHtmlBlocks } from './htmlPreview'
import { scanCallouts, type CalloutHeader } from './callout'
import { BUTTON_FENCE_LANG } from '../../../core/src/buttons/buttonBlock'
import { isDiagramLang } from './diagramInks'
import { collectFootnotes } from './livePreview/footnotes'
import {
    drawFenceKind,
    scanDrawBlocks,
    type DrawBlock,
} from '../../../core/src/drawing/drawBlocks'

export interface CodeBlock {
    open: number // line number of the opening ``` fence
    // line number of the closing ``` fence. A fence with no closer yet (a reply still streaming
    // in, a fence being typed) runs to the end of the document, as markdown reads it, and its
    // `close` is the line past the last one, so no real line is drawn as a closing fence.
    close: number
    lang: string // info string after the opening fence
    body: string // the code lines joined with "\n" (for the copy button)
}

/** A callout blockquote run located in the document (1-based line range + parsed header + body). */
export interface CalloutLineBlock {
    fromLine: number
    toLine: number
    header: CalloutHeader
    body: string
}

export interface BlockRegions {
    frontmatterLines: Set<number>
    // The `---` delimiter line numbers of the frontmatter block (null if no
    // frontmatter). Hidden like a code fence until the cursor enters the block.
    frontmatterOpen: number | null
    frontmatterClose: number | null
    fenceLines: Set<number>
    codeLines: Set<number>
    // GFM pipe tables grouped into blocks, plus a line → block lookup. A block renders
    // as the editable <table> widget unless it is the "active" (raw-source) block.
    tableBlocks: TableBlock[]
    tableBlockByLine: Map<number, TableBlock>
    // Every line that belongs to a fenced code block → its block. An unclosed fence's block runs
    // to the last line.
    codeBlockByLine: Map<number, CodeBlock>
    // Line numbers covered by a blank-line-delimited HTML block. The block itself
    // is rendered by htmlBlockField (a StateField widget); the per-line pass skips
    // these lines so it neither double-decorates nor misreads the raw HTML.
    htmlBlockLines: Set<number>
    // Obsidian `> [!type]` callout blocks → a line→block lookup. Each (non-active) block renders as
    // the CalloutWidget (calloutWidgetField); the per-line pass skips its lines unless the block is
    // the active (revealed-for-editing) one, in which case the lines render as a raw blockquote.
    calloutBlockByLine: Map<number, CalloutLineBlock>
    // Every line (fence + payload) of a ```draw block → its block. Rendered by drawBlock.ts's
    // block-replace widget, which never reveals its raw source, so the per-line pass skips every
    // one of these lines unconditionally (unlike code/callout blocks, there is no "active" state).
    drawBlockByLine: Map<number, DrawBlock>
    // The ``` fence marker lines (open + close) of every ```draw block, a subset of the keys of
    // drawBlockByLine. Kept separate because livePreview needs to distinguish "this is a draw
    // fence, never decorate it as an ordinary code block" from "this is any line of a draw block."
    drawFenceLines: Set<number>
    // Footnote definitions (`[^label]: text`) outside code: label → note text, read by the
    // reference marks so hovering `[^label]` shows its note.
    footnotes: Map<string, string>
}

// Fenced-code-fence detection, shared by computeBlockRegions() (open + close) and
// livePreview.ts's findCodeBlock() (double-click / active-block tracking).
export const FENCE_OPEN_RE = /^\s*```(.*)$/
export const FENCE_RE = /^\s*```/

/** Every line (1-based) of each fenced block, both fences included, mapped to that block's
 *  opening and last line: the lines live preview draws as code (whatever the fence's language),
 *  which are never markdown structure. A fence with no closer runs to the end of the document, as
 *  computeBlockRegions() treats it; its `close` is then the document's last line. */
export function fencedLines(
    doc: Text,
): Map<number, { open: number; close: number }> {
    const lines = new Map<number, { open: number; close: number }>()
    if (doc.toString().indexOf('```') === -1) return lines
    for (let i = 1; i <= doc.lines; i++) {
        if (!FENCE_OPEN_RE.test(doc.line(i).text)) continue
        let j = i + 1
        while (j <= doc.lines && !FENCE_RE.test(doc.line(j).text)) j++
        if (j > doc.lines) j = doc.lines
        const block = { open: i, close: j }
        for (let k = i; k <= j; k++) lines.set(k, block)
        i = j
    }
    return lines
}

// A `Text` doc is immutable and shared across selection-only transactions, so this whole-document
// callout scan is a pure function of `doc`. Memoize by doc identity: it runs once per document
// VERSION instead of the 2-3 times a single keystroke or cursor move fans out to (computeBlockRegions
// + activeCalloutField's calloutBlockAt + buildCalloutWidgets), and a pure cursor move (same doc
// object) reuses the previous scan for free. WeakMap-keyed so old doc versions are GC'd. Every caller
// only iterates the result read-only.
const calloutBlockCache = new WeakMap<Text, CalloutLineBlock[]>()

/** All callout blocks in `doc` (1-based line ranges). Shared by computeBlockRegions, the widget
 *  field, and the active-block lookup so every callout consumer agrees on the same ranges.
 *  Memoized by doc identity (see calloutBlockCache). */
export function scanCalloutLineBlocks(doc: Text): CalloutLineBlock[] {
    const cached = calloutBlockCache.get(doc)
    if (cached) return cached
    const lines: string[] = []
    for (let i = 1; i <= doc.lines; i++) lines.push(doc.line(i).text)
    const result = scanCallouts(lines).map(c => ({
        fromLine: c.fromLine + 1,
        toLine: c.toLine + 1,
        header: c.header,
        body: c.body,
    }))
    calloutBlockCache.set(doc, result)
    return result
}

/** Header lines (1-based, ascending) of every callout block overlapping the doc-offset range
 *  [from, to]. Lives here rather than in livePreview.ts because this module has a test file and
 *  that one does not — the overlap arithmetic is exactly the part worth pinning. */
export function calloutBlocksInRange(
    doc: Text,
    from: number,
    to: number,
): number[] {
    const out: number[] = []
    for (const c of scanCalloutLineBlocks(doc)) {
        const start = doc.line(c.fromLine).from
        const end = doc.line(c.toLine).to
        if (from <= end && to >= start) out.push(c.fromLine)
    }
    return out
}

// A blockquote line: `>` then one optional space. livePreview.ts hides this prefix off the cursor.
export const BLOCKQUOTE_RE = /^>\s?/

/** What a quote's copy button writes, for the quote run starting at `fromLine` (1-based): every
 *  consecutive `>` line with ONE level of `>` and its space removed, joined with "\n". A nested
 *  `>>` keeps its inner level and a bare `>` stays a blank line, so the copy keeps the quote's
 *  shape. `fromLine` must be the run's first line. */
export function quoteRunText(doc: Text, fromLine: number): string {
    const out: string[] = []
    for (let n = fromLine; n <= doc.lines; n++) {
        const text = doc.line(n).text
        const m = text.match(BLOCKQUOTE_RE)
        if (!m) break
        out.push(text.slice(m[0].length))
    }
    return out.join('\n')
}

/** Scan the whole document once and return the block-region sets.
 *  Called only when the document content changes (or on first construction). */
export function computeBlockRegions(doc: Text): BlockRegions {
    const fenceLines = new Set<number>() // the ``` marker lines
    const codeLines = new Set<number>() // lines inside a fence
    // Group fences into closed blocks so we can hide the ``` lines / show a header.
    const codeBlockByLine = new Map<number, CodeBlock>()
    // Materialize the doc once; reused for the fence/HTML fast-path checks and the frontmatter
    // boundary below (which previously did its own doc.toString()).
    const full = doc.toString()
    // Fast path: without "```" anywhere there are no fenced code blocks, so skip the per-line fence
    // scan — the dominant cost of this per-keystroke function on a large note — leaving the three
    // code sets empty exactly as the loop would. (Absence of the substring is a sound guarantee;
    // its presence still runs the precise line-by-line matcher.)
    if (full.indexOf('```') !== -1) {
        let i = 1
        while (i <= doc.lines) {
            const m = doc.line(i).text.match(FENCE_OPEN_RE)
            if (m) {
                const open = i
                const bodyLines: string[] = []
                let j = i + 1
                while (j <= doc.lines && !FENCE_RE.test(doc.line(j).text)) {
                    bodyLines.push(doc.line(j).text)
                    j++
                }
                // ```query is owned by queryBlock.ts, ```graph by graphBlock.ts, ```button by buttonBlock.ts,
                // ```mermaid and ```vega-lite by diagramBlock.ts, and ```draw
                // by drawBlock.ts — each replaces its whole fence with the rendered view. Skip
                // them here so livePreview doesn't ALSO render them as code blocks (which would
                // collide with that block replace and leak the raw source).
                // Still advance past their lines so the body isn't re-processed as markdown.
                // Unclosed, none of them renders yet, so the fence reads as code until it closes.
                const lang = m[1].trim()
                if (
                    j <= doc.lines &&
                    (lang === 'query' ||
                        lang === 'graph' ||
                        lang === BUTTON_FENCE_LANG ||
                        // diagramBlock.ts draws only an opener at column 0, so an indented one
                        // stays a code block here
                        (isDiagramLang(lang) &&
                            doc.line(open).text.startsWith('```')) ||
                        drawFenceKind(lang) !== null)
                ) {
                    i = j + 1
                    continue
                }
                // Record the block and mark all its lines. With no closing fence (j is past
                // the last line) the block runs to the end: markdown reads it so, and a
                // reply streaming a code block in would otherwise show its `# comments` as
                // headings until the closer arrives.
                const block: CodeBlock = {
                    open,
                    close: j,
                    lang: m[1].trim(),
                    body: bodyLines.join('\n'),
                }
                fenceLines.add(open)
                if (j <= doc.lines) fenceLines.add(j)
                for (let k = open + 1; k < j; k++) codeLines.add(k)
                for (let k = open; k <= Math.min(j, doc.lines); k++)
                    codeBlockByLine.set(k, block)
                i = j + 1
                continue
            }
            i++
        }
    }

    // precompute YAML frontmatter lines from the shared boundary helper (single source
    // of truth for the fence range, also used by validation + autocomplete + Harper).
    const frontmatterLines = new Set<number>()
    let frontmatterOpen: number | null = null
    let frontmatterClose: number | null = null
    const fmRange = extractFrontmatterBoundary(full)
    if (fmRange) {
        const firstLine = doc.lineAt(fmRange.from).number // line after the opening fence
        const lastBodyLine =
            fmRange.to > fmRange.from
                ? doc.lineAt(fmRange.to).number
                : firstLine - 1
        // include the opening fence line, the body lines, and the closing fence line
        for (let i = firstLine - 1; i <= lastBodyLine + 1; i++) {
            if (i >= 1 && i <= doc.lines) frontmatterLines.add(i)
        }
        frontmatterOpen = firstLine - 1 // the opening `---`
        frontmatterClose = lastBodyLine + 1 // the closing `---`
    }

    // precompute GFM table blocks (header + separator + contiguous body rows)
    const { blocks: tableBlocks, byLine: tableBlockByLine } =
        groupTableBlocks(doc)

    // precompute blank-line-delimited HTML blocks (rendered by htmlBlockField). Fast path: an HTML
    // block needs a "<", so skip the scan entirely when the document contains none.
    const htmlBlockLines = new Set<number>()
    if (full.indexOf('<') !== -1) {
        for (const b of scanHtmlBlocks(doc)) {
            for (let k = b.fromLine; k <= b.toLine; k++) htmlBlockLines.add(k)
        }
    }

    // precompute callout blocks (rendered by calloutWidgetField)
    const calloutBlockByLine = new Map<number, CalloutLineBlock>()
    for (const c of scanCalloutLineBlocks(doc)) {
        for (let k = c.fromLine; k <= c.toLine; k++)
            calloutBlockByLine.set(k, c)
    }

    // precompute ```draw blocks (rendered by drawBlock.ts). Fast path: a draw fence needs
    // "```draw" somewhere, so skip the scan entirely when the document has none.
    const drawBlockByLine = new Map<number, DrawBlock>()
    const drawFenceLines = new Set<number>()
    if (full.indexOf('```draw') !== -1) {
        for (const b of scanDrawBlocks(full)) {
            drawFenceLines.add(b.fromLine)
            drawFenceLines.add(b.toLine)
            for (let k = b.fromLine; k <= b.toLine; k++)
                drawBlockByLine.set(k, b)
        }
    }

    // precompute footnote definitions. Fast path: a definition needs "[^".
    const footnotes =
        full.indexOf('[^') === -1
            ? new Map<string, string>()
            : collectFootnotes(
                  doc,
                  n => codeLines.has(n) || frontmatterLines.has(n),
              )

    return {
        footnotes,
        frontmatterLines,
        frontmatterOpen,
        frontmatterClose,
        fenceLines,
        codeLines,
        tableBlocks,
        tableBlockByLine,
        codeBlockByLine,
        htmlBlockLines,
        calloutBlockByLine,
        drawBlockByLine,
        drawFenceLines,
    }
}
