// app/src/editor/livePreview.ts
import {
    Decoration,
    type DecorationSet,
    EditorView,
    ViewPlugin,
    type ViewUpdate,
    WidgetType,
} from '@codemirror/view'
import {
    type Range,
    StateField,
    StateEffect,
    type EditorState,
    type Text,
} from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { createSignal, type Setter } from 'solid-js'
import { render } from 'solid-js/web'
import { renderMath, onMathReady } from './katexLoader'
import { latexTokenDecorations, mathSrcMark } from './latexHighlight'
import { mathField } from './mathBlock'
import { wikilinkVisibleRange } from './wikilink'
import { MEMORY_REF_RE } from '../../../core/src/memoryRef'
import { findBareUrls } from './urls'
import { findInlineMath, findSymbolEscapes } from './inlineMath'
import { TAG_NAME_SRC } from '../../../core/src/tags'
import { TaskCheckbox, charToStatus, type TaskStatus } from './TaskCheckbox'
import { reorderAroundLine } from './taskFold'
import { openTaskStatusMenu } from '../taskStatusMenu'
import { LIST_STEP } from './listLayout'
import CodeHeader from '../ui/CodeHeader'
import BlockCopyButton from '../ui/BlockCopyButton'
import { groupTableBlocks } from './tableModel'
import { TableWidget, loadTypeTable } from './tableWidget'
import { watchFitTable } from '../ui/table/fitTable'
import {
    activeTableField,
    notePathFacet,
    setActiveTableEffect,
} from './tableState'
import { htmlBlockField, pushInlineHtml } from './htmlPreview'
import { numberedLine, codeLineNumberTheme } from './codeLineNumbers'
import { isThematicBreak } from './thematicBreak'
import { lineAnchorLabel, parseLineAnchor, type LineAnchor } from './lineAnchor'
import { renderCalloutHtml, CALLOUT_TYPES, type CalloutHeader } from './callout'
import { renderNoteBody, renderInline } from '../bases/markdown'
import { hide, syntaxMark, pushEmphasis } from './inlineEmphasis'
import { findBismuthWords } from './bismuthWord'
import { sanitizeHtml } from '../sanitizeHtml'
import { FIELD_SCAN, isFieldText } from '../../../core/src/taskFields'
import {
    computeBlockRegions,
    scanCalloutLineBlocks,
    calloutBlocksInRange,
    FENCE_RE,
    BLOCKQUOTE_RE,
    quoteRunText,
    type BlockRegions,
} from './blockRegions'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'

// The editor's mono face: Monaspace Xenon, falling back to the platform ui-monospace.
// Shared across every mono region in the live-preview theme (and reused by embedBlock).
export const MONO_FONT = "'Monaspace Xenon', ui-monospace, monospace"

// List nesting depth read from the parse tree, not the raw space count, so it's right
// regardless of how wide each indent step is (2 spaces in legacy notes, 4 in new ones, a
// child clearing a `1. ` marker, …). `pos` should sit on the line's marker. Depth is the
// count of enclosing ListItems minus the item itself (top-level = 0). For legacy 2-space
// notes this equals the old floor(cols/2), so their rendering is unchanged.
// Derive the parse-node type from syntaxTree's return so we don't depend on @lezer/common
// being a direct dependency (it's only present transitively).
type ParseNode = NonNullable<
    ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>['parent']
>
// Visual nesting depth for a list line. Structural (parse-tree) depth handles normal
// nesting and keeps legacy 2-space + new 4-space notes correct. But a first/sole item
// indented with no parent to nest under is structurally depth 0, so Tab on it would be
// invisible — fall back to the raw indent (one level per 4-col Tab) so an indent always
// shows. max() never lowers a properly-nested item's depth: for 2-space content
// structural (cols/2) ≥ raw (cols/4), so legacy rendering is unchanged.
function listDepth(state: EditorState, pos: number, indent: string): number {
    let count = 0
    for (
        let n: ParseNode | null = syntaxTree(state).resolveInner(pos, 1);
        n;
        n = n.parent
    ) {
        if (n.name === 'ListItem') count++
    }
    const structural = Math.max(0, count - 1)
    const raw = Math.floor(indent.replace(/\t/g, '    ').length / 4)
    return Math.max(structural, raw)
}

// `hide` (off-cursor delimiters), `syntaxMark` (revealed delimiters), and the emphasis marks
// (`strong`/`em`/`strike`) + their regex pass live in ./inlineEmphasis (pure, bun-test-importable
// — livePreview itself can't be imported under bun test because of its Solid .tsx imports).
const code = Decoration.mark({ class: 'cm-inline-code' })
const link = Decoration.mark({ class: 'cm-link' })
const wikilink = Decoration.mark({ class: 'cm-wikilink' })
const tag = Decoration.mark({ class: 'cm-tag' })
// `~slug` memory references — the 3rd-brain twin of `.cm-wikilink`. Carries BOTH classes so the
// Editor.tsx mousedown navigation gate (`.cm-link, .cm-wikilink`) opens it with no extra branch.
const memoryRef = Decoration.mark({ class: 'cm-wikilink cm-memory-ref' })
// Every whole-word "bismuth" in prose gets the iridescent bismuth-crystal gradient
// (styled by `.cm-bismuth` in global.css's content section, shared with the reading-mode
// `.bismuth-word`).
const bismuthWord = Decoration.mark({ class: 'cm-bismuth' })
const headingLines = [1, 2, 3, 4, 5, 6].map(l =>
    Decoration.line({ class: `cm-h${l}` }),
)
// The leading `#`s, revealed on the cursor line, render in the mono accent font
// (matching the inline note title) rather than the serif heading face.
const headingMark = Decoration.mark({ class: 'cm-heading-mark' })
const quoteLine = Decoration.line({ class: 'cm-quote' })
const taskDoneMark = Decoration.mark({ class: 'cm-task-done' })
// On the cursor line a list/task marker shows raw; render it in the mono font.
const listMarkerMark = Decoration.mark({ class: 'cm-list-marker' })
// A bracket task field (`[due 2026-09-14]`, `[high]`, `[every week]`) rendered as a chip.
// A mark, not a replace widget: the raw text IS the drawing, so there is nothing to hide
// and no cursor-reveal logic to build.
const fieldMark = Decoration.mark({ class: 'cm-task-field' })
// A code-block / frontmatter body line carries its 1-based in-block line number via
// `numberedLine` (shared with queryBlock); CSS draws it in the left gutter through
// `.cm-code-numbered::before { content: attr(data-codeline) }` (codeLineNumbers.ts).
// Bug #10 (5th round — the DEFINITIVE spec, combining rounds 3 and 4): the round-4 fence-only bars
// were rejected ("floating empty pills"); the user's reference screenshot + words pin the final
// (SUPERSEDED since: no rounding, no fence band, and no left line at all — see the theme rules.)
// look: ONE homogeneous container for the whole frontmatter panel / fenced code block — a uniform
// subtle background tint across ALL lines (fences AND body), rounded top/bottom corners, and a
// CONTINUOUS left vertical accent line running the block's full height — "except with the ---
// lines having grey background... left line should also seamlessly shift to grey color similarly."
// So the ONE delta from the homogeneous card: the opening/closing fence rows (`---` / ```) get a
// visibly DARKER grey band across the container width, and the left line's segment along those
// rows shifts to grey — same inset geometry (thickness/position), just a different color, so the
// line reads seamless with no gap or step. CodeMirror line decorations can't span multiple lines
// in one DOM element, so the container is built from per-line classes:
//   - `cm-block-mid` (body lines): the uniform tint + the left line in the theme accent (the
//     reference's blue — theme-aware by definition since it IS `var(--accent)`).
//   - `cm-block-top` / `cm-block-bottom` (opening/closing fence): the darker grey band, the grey
//     left-line segment, and that end's two rounded corners (the container's roof/floor).
// The greys are `color-mix` off `var(--fg)` so they read correctly on light AND dark themes. The
// left line is an INSET box-shadow (not a real CSS `border`), so nothing shifts the text layout;
// `border-radius` on the fence rows clips both the band and the line-ends to the rounded rect.
// These classes are ALWAYS applied — never keyed off cursor/reveal state — so the container never
// flickers when the caret enters or leaves the block; only the raw fence text (the `---`/backticks)
// brightens for editing when the caret is on that line.
const blockTopRule = Decoration.line({ class: 'cm-block-top' })
const blockBottomRule = Decoration.line({ class: 'cm-block-bottom' })
// The fence text itself (frontmatter `---`, a code block's closing ```) renders ALWAYS VISIBLE in
// very dim mono — never `display:none`-hidden. Two reasons: (1) the original #10 ask, pixel-matched
// by the user's reference: the em dashes are faintly visible INSIDE the container at its top and
// bottom; (2) load-bearing layout — a fully-hidden line collapses to zero height, which erased the
// fence row's rounded corners + grey band (the container looked open-ended). On the caret line the
// fence brightens to the standard `cm-syntax-mark` for editing.
const fenceMark = Decoration.mark({ class: 'cm-fence-syntax' })
// The one tone for fence text — a frontmatter `---`, a code block's ``` and its ```lang label —
// so the two kinds of block open and close with identical rows.
const FENCE_TONE = 'var(--fence-ink)'
const fmKeyMark = Decoration.mark({ class: 'cm-fm-key' })
const tableLine = Decoration.line({ class: 'cm-table' })
// A body-level `---` / `***` / `___` thematic break: off the cursor line the literal
// dashes hide and CSS draws a horizontal rule; on it the raw markers show (mono).
const hrLine = Decoration.line({ class: 'cm-hr' })

// Regex literals evaluated per visible line by buildDecorations() and its helpers
// (pushInline/pushWikilinks/pushMarkdownLinks/pushTags/computeBlockRegions/findCodeBlock).
// Hoisted to module scope so a fresh RegExp isn't allocated for every visible line on
// every keystroke/cursor-move/viewport change. Source + flags are unchanged from their
// former inline literals; every use below is via .match()/.matchAll()/.test()/.exec(),
// none of which leak lastIndex state across calls for these patterns.
const HEADING_RE = /^(#{1,6})\s+/
const TASK_LINE_RE = /^(\s*)([-*+])(\s+)\[([ xX/\\-])\](\s)/
const BULLET_LINE_RE = /^(\s*)([-*+])(\s+)/
const ORDERED_LINE_RE = /^(\s*)(\d+)([.)])(\s+)/
const BLOCK_MATH_RE = /\$\$([^$]+)\$\$/g
const INLINE_CODE_RE = /(`+)((?:(?!\1)[^\n])*?)\1/g
// The leading group swallows a sequence dash too, so `  - type: table` marks `type`.
const FM_KEY_RE = /^(\s*(?:-\s+)?)([A-Za-z0-9_$.-]+)\s*:/
const YAML_LANGS = new Set(['yaml', 'yml'])
// STRONG_STAR_RE / STRONG_UNDERSCORE_RE / EM_RE / STRIKE_RE live in ./inlineEmphasis.
const WIKILINK_RE = /(?<!!)\[\[([^\]]+?)\]\]/g
const MD_LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g
const TAG_RE = new RegExp(`(^|\\s)(#${TAG_NAME_SRC})`, 'gu')
// Fresh instance: MEMORY_REF_RE is module-level + global, so scanning it directly here would share
// `lastIndex` with the renderer's passes.
const MEMORY_REF_LINE_RE = new RegExp(MEMORY_REF_RE.source, 'g')
// Fenced-code-fence detection (FENCE_RE) is imported from ./blockRegions, shared with
// computeBlockRegions() (open + close) there and findCodeBlock() below.

// Notion-style hanging indent for lists. Off the cursor line we replace the whole
// list prefix (indent + marker + spaces) with a single widget and drive ALL spacing
// from CSS instead of the literal markdown whitespace: the text sits at (depth+1)*STEP
// from the margin and the bullet/checkbox hangs in a GUTTER-wide column to its left.
// This keeps the marker→text gap and per-level indent consistent regardless of how the
// source happens to be spaced.
// em added to the text indent per nesting level (shared leaf — see ./listLayout).
// THE MARKER COLUMN IS ONE WIDTH FOR EVERY KIND OF LIST. It is WIDER than LIST_STEP because the
// widest marker is the literal `[ ]` (3 mono advances, ~1.87em), which never fit a 1.6em gutter:
// the task line used to carry a private `margin-left: 0.6em` to buy that room, so a task's text
// started 0.6em right of a plain bullet's and the two kinds of list line never shared a column
// (measured: task text x=86, bullet text x=73). Now the overhang is declared ONCE here and every
// marker class below is this wide, so all list text lands on the same axis.
// The per-level step is still LIST_STEP, and so is the hanging `text-indent`: the indent has to
// cancel exactly ONE step so that row 1's text lands on the same axis as the wrapped rows
// (row-1 text = margin + padding + text-indent + the marker's advance, and the marker's advance
// is -LIST_OVERHANG + LIST_GUTTER = LIST_STEP). Indenting by the full LIST_GUTTER instead pulls
// row 1 LIST_OVERHANG left of its own continuation rows AND hangs the marker box that far
// outside the line box, which the chat composer's zero-padding scroller clips (see :2276).
// foldBlocks.ts's triangle offsets (which read LIST_STEP too) are untouched.
const LIST_GUTTER = 2.2 // em — width of the marker column (>= LIST_STEP; see above)
// Rounded: the raw subtraction is 0.6000000000000001 in binary floating point, and that string
// would be emitted into the stylesheet verbatim.
const LIST_OVERHANG = Math.round((LIST_GUTTER - LIST_STEP) * 1000) / 1000
const indentLineCache = new Map<string, Decoration>()
/** A line decoration giving a list line a depth-based hanging indent. */
function indentLine(cls: string, depth: number): Decoration {
    const key = `${cls}:${depth}`
    let d = indentLineCache.get(key)
    if (!d) {
        const pad = (depth + 1) * LIST_STEP
        d = Decoration.line({
            class: cls,
            attributes: {
                style: `padding-left:${pad}em;text-indent:-${LIST_STEP}em`,
            },
        })
        indentLineCache.set(key, d)
    }
    return d
}

// Bullet glyph widget — replaces the raw marker character (-, *, +) off the cursor line.
// Depth-varied glyph alternates by parity: even depth → • (filled), odd depth → ◦ (hollow)
// NOTE: Task-list lines (- [ ] / - [x]) also match the bullet regex. A follow-up task
// will render those as checkboxes. That checkbox renderer must guard lines BEFORE this
// bullet rule runs (i.e. skip the bullet widget for task lines).
/** The `:12` / `:12–18` after a wikilink's name when it carries a line anchor (lineAnchor.ts). It
 *  carries `cm-wikilink` so a click on it opens the link like the name does (linkClicks.ts). */
class LineAnchorWidget extends WidgetType {
    constructor(readonly label: string) {
        super()
    }
    eq(other: LineAnchorWidget): boolean {
        return other.label === this.label
    }
    toDOM(): HTMLElement {
        const span = document.createElement('span')
        span.className = 'cm-wikilink'
        span.setAttribute('data-line-anchor', '')
        span.textContent = this.label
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

class BulletWidget extends WidgetType {
    private readonly depth: number

    constructor(depth: number) {
        super()
        this.depth = depth
    }

    eq(other: BulletWidget): boolean {
        return other.depth === this.depth
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span')
        span.className = 'cm-bullet'
        const glyph = this.depth % 2 === 0 ? '•' : '◦'
        span.textContent = glyph
        return span
    }

    ignoreEvent(): boolean {
        return true
    }
}

// Ordered-list marker ("1." / "2)" …). Same hanging gutter as BulletWidget so numbered
// and bulleted lists share identical spacing — only the glyph differs (the real number
// stays visible). The min-width keeps single/double digits in the bullet gutter while
// letting bigger numbers grow rather than overlap the text.
class OrderedWidget extends WidgetType {
    constructor(
        private readonly marker: string,
        private readonly depth: number,
    ) {
        super()
    }

    eq(other: OrderedWidget): boolean {
        return other.marker === this.marker && other.depth === this.depth
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span')
        span.className = 'cm-ol-number'
        span.textContent = this.marker
        return span
    }

    ignoreEvent(): boolean {
        return true
    }
}

// DOM node carrying the Solid dispose fn + a status setter, so updateDOM can push
// a new status into the already-mounted component (keeps the node → CSS transitions
// animate instead of snapping on recreate).
type CheckboxDom = HTMLElement & {
    __dispose?: () => void
    __setStatus?: Setter<TaskStatus>
}

// Checkbox widget — mounts the <TaskCheckbox> Solid component in place of the
// "- [ ]" / "- [x]" / "- [/]" / "- [-]" prefix off the cursor line.
class CheckboxWidget extends WidgetType {
    constructor(private readonly status: TaskStatus) {
        super()
    }

    eq(other: CheckboxWidget): boolean {
        return other.status === this.status
    }

    toDOM(): HTMLElement {
        // Gutter span so the box sits in the same hanging column as bullets.
        const wrap = document.createElement('span') as CheckboxDom
        wrap.className = 'cm-checkbox'
        const [status, setStatus] = createSignal<TaskStatus>(this.status)
        wrap.__dispose = render(() => TaskCheckbox({ status }), wrap)
        wrap.__setStatus = setStatus
        return wrap
    }

    // Only the status changed: drive it through the signal so Solid updates the
    // mounted component in place and the CSS transition runs.
    updateDOM(dom: HTMLElement): boolean {
        const setStatus = (dom as CheckboxDom).__setStatus
        if (!setStatus) return false
        setStatus(this.status)
        return true
    }

    destroy(dom: HTMLElement): void {
        ;(dom as CheckboxDom).__dispose?.()
    }

    ignoreEvent(): boolean {
        return false
    }
}

// The copy button a quote wears at the right end of its first line (the same glyph a code block's
// header carries, BlockCopyButton). Positioned absolutely inside the `.cm-quote` line, which
// reserves room for it on the right, so it never moves the text or the caret.
class QuoteCopyWidget extends WidgetType {
    constructor(private readonly text: string) {
        super()
    }

    eq(other: QuoteCopyWidget): boolean {
        return other.text === this.text
    }

    toDOM(): HTMLElement {
        const wrap = document.createElement('span') as HTMLElement & {
            __dispose?: () => void
        }
        wrap.className = 'cm-quote-copywrap'
        wrap.__dispose = render(
            () => BlockCopyButton({ text: this.text, label: 'Copy quote' }),
            wrap,
        )
        return wrap
    }

    destroy(dom: HTMLElement): void {
        ;(dom as HTMLElement & { __dispose?: () => void }).__dispose?.()
    }

    ignoreEvent(): boolean {
        return true // let the button handle its own clicks
    }
}

// Header shown in place of the opening ```lang fence when the cursor is outside
// the block: language label + copy button. Mounts the <CodeHeader> component.
class CodeHeaderWidget extends WidgetType {
    constructor(
        private readonly lang: string,
        private readonly body: string,
    ) {
        super()
    }

    eq(other: CodeHeaderWidget): boolean {
        return other.lang === this.lang && other.body === this.body
    }

    toDOM(): HTMLElement {
        const wrap = document.createElement('div') as HTMLElement & {
            __dispose?: () => void
        }
        wrap.className = 'cm-code-headerwrap'
        wrap.__dispose = render(
            () => CodeHeader({ lang: this.lang, body: this.body }),
            wrap,
        )
        return wrap
    }

    destroy(dom: HTMLElement): void {
        ;(dom as HTMLElement & { __dispose?: () => void }).__dispose?.()
    }

    ignoreEvent(): boolean {
        return true // let the button handle its own clicks
    }
}

// KaTeX widget for math rendering
class MathWidget extends WidgetType {
    private readonly expr: string
    private readonly displayMode: boolean
    private _unsub?: () => void

    constructor(expr: string, displayMode: boolean) {
        super()
        this.expr = expr
        this.displayMode = displayMode
    }

    eq(other: MathWidget): boolean {
        return (
            other.expr === this.expr && other.displayMode === this.displayMode
        )
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span')
        // Display math ($$…$$) needs a full-width block wrapper so KaTeX's equation tags /
        // auto-numbers (\tag, numbered align/equation) can sit at the right margin instead of
        // overlapping the equation; inline math ($…$) stays inline-block.
        span.className = this.displayMode
            ? 'cm-math cm-math-display'
            : 'cm-math'
        span.innerHTML = renderMath(this.expr, this.displayMode)
        // KaTeX not loaded yet → fill in once the lazy chunk lands (same output). Keep the
        // unsubscribe so a widget destroyed before KaTeX loads drops its pending callback.
        if (!span.innerHTML)
            this._unsub = onMathReady(() => {
                span.innerHTML = renderMath(this.expr, this.displayMode)
            })
        return span
    }

    destroy(): void {
        this._unsub?.()
    }

    ignoreEvent(): boolean {
        return false
    }
}

// pushInline / pushEmphasis (bold, italic, strikethrough — incl. the #58 delimiter-only math
// guard so `**bold with $math$ inside**` still bolds) live in ./inlineEmphasis.

/** Style each `[[wikilink]]` on a line — revealing only the basename/alias and hiding
 *  the brackets + folder path off the cursor line. Used for both body and frontmatter
 *  lines so links in properties get the same treatment. Click handling lives in Editor.tsx. */
function pushWikilinks(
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
        if (visTo <= visFrom) {
            // Degenerate token (e.g. empty basename like "[[#heading]]"): underline the whole thing.
            deco.push(wikilink.range(s, end))
            continue
        }
        deco.push(wikilink.range(visFrom, visTo))
        if (!onCursor) {
            if (visFrom > s) deco.push(hide.range(s, visFrom))
            // A line anchor (`#L12`, lineAnchor.ts) reads as `:12` after the name instead of hiding.
            const lines = visTo < end - 2 ? lineAnchorOf(m[1]) : null
            if (lines) {
                const anchorEnd = end - 2 // before the closing `]]`
                deco.push(
                    Decoration.replace({
                        widget: new LineAnchorWidget(lineAnchorLabel(lines)),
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
function pushBlockId(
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
function pushMarkdownLinks(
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
function pushBareUrls(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
) {
    for (const { start, end } of findBareUrls(text)) {
        deco.push(link.range(lineFrom + start, lineFrom + end))
    }
}

/** Tint body `#tag` spans (incl. the leading `#`) in --teal. A tag is `#` at
 *  start-of-line or after whitespace + a name by core's TAG_NAME_SRC (holds a letter, so `#42`
 *  stays plain). The
 *  mark only colors text and hides nothing, so the cursor-line reveal stays consistent
 *  with raw source either way. Heading `#`s never match (callers skip heading lines). */
function pushTags(deco: Range<Decoration>[], text: string, lineFrom: number) {
    for (const m of text.matchAll(TAG_RE)) {
        const tagStart = lineFrom + (m.index ?? 0) + m[1].length
        deco.push(tag.range(tagStart, tagStart + m[2].length))
    }
}

/** Hide the backslash of each `\$` / `\#` escape (the way to write a literal dollar or hash that
 *  would otherwise open math or a tag) unless the caret touches it. Skips escapes inside math,
 *  raw HTML, inline code, links, bare URLs and wikilinks: those keep their source verbatim, and
 *  a hide inside another token's replace decoration would overlap it. */
function pushSymbolEscapes(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    revealsRange: (from: number, to: number) => boolean,
    math: { from: number; to: number }[],
    html: { from: number; to: number }[],
) {
    const escapes = findSymbolEscapes(text)
    if (escapes.length === 0) return
    const prot: { from: number; to: number }[] = [...math, ...html]
    const add = (a: number, len: number) =>
        prot.push({ from: lineFrom + a, to: lineFrom + a + len })
    for (const m of text.matchAll(INLINE_CODE_RE))
        add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(WIKILINK_RE)) add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(MD_LINK_RE)) add(m.index ?? 0, m[0].length)
    for (const { start, end } of findBareUrls(text)) add(start, end - start)
    for (const i of escapes) {
        const from = lineFrom + i
        if (prot.some(p => from < p.to && p.from < from + 2)) continue
        if (revealsRange(from, from + 2)) continue
        deco.push(hide.range(from, from + 1))
    }
}

/** Style each `~slug` MEMORY REFERENCE on a line — the 3rd-brain twin of a `[[wikilink]]`. Unlike a
 *  wikilink there is no bracket syntax to hide: `~slug` IS the persisted text (that is the whole
 *  point), so like `pushTags` this only COLORS the token and hides nothing — the source reads the
 *  same whether or not the caret is on it. Click handling lives in Editor.tsx. */
function pushMemoryRefs(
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

/** Style every whole-word "bismuth" on a body line with the iridescent gradient — skipping any
 *  occurrence that overlaps a protected span (inline code, math, raw-HTML, markdown links, bare
 *  URLs, wikilinks, or a #tag) so the effect never lands inside code / URLs / wikilinks. `math`
 *  and `html` spans are already computed by the caller; the rest are re-scanned here with the same
 *  module regexes the per-line pass uses (cheap — viewport-gated, only when the line has a match). */
function pushBismuth(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    math: { from: number; to: number }[],
    html: { from: number; to: number }[],
) {
    const words = findBismuthWords(text)
    if (words.length === 0) return
    const prot: { from: number; to: number }[] = [...math, ...html]
    const add = (a: number, len: number) =>
        prot.push({ from: lineFrom + a, to: lineFrom + a + len })
    for (const m of text.matchAll(INLINE_CODE_RE))
        add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(WIKILINK_RE)) add(m.index ?? 0, m[0].length)
    for (const m of text.matchAll(MD_LINK_RE)) add(m.index ?? 0, m[0].length)
    for (const { start, end } of findBareUrls(text)) add(start, end - start)
    for (const m of text.matchAll(TAG_RE))
        add((m.index ?? 0) + m[1].length, m[2].length)
    for (const w of words) {
        const from = lineFrom + w.from,
            to = lineFrom + w.to
        if (prot.some(p => from < p.to && p.from < to)) continue
        deco.push(bismuthWord.range(from, to))
    }
}

// `CodeBlock`, `BlockRegions`, `CalloutLineBlock`, `scanCalloutLineBlocks`, and
// `computeBlockRegions` live in `./blockRegions` (a pure, DOM/JSX-free module) so the block-region
// scan — which decides exactly which lines are a block's opening/closing fence vs. its body — is
// unit-testable under `bun test` without mounting a real `EditorView` (see `blockRegions.test.ts`
// and the import comment there for why that split was necessary).

/** Run the per-visible-line decoration pass using pre-computed block regions.
 *  This is cheap: it only iterates view.visibleRanges and must run on every
 *  update (including cursor moves) so that the cursor-line reveal stays correct. */
function buildDecorations(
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
                // The `---` delimiters ALWAYS render as the container's darker-grey fence band
                // (`cm-block-top` / `cm-block-bottom`: grey fill + grey left-line segment + that end's
                // rounded corners) — bug #10, 5th round: one homogeneous card whose fence rows alone go
                // grey (see the `blockTopRule` comment above). The literal dashes stay VISIBLE in very dim
                // mono (`fenceMark`) inside the band; a hidden line would collapse to zero height, erasing
                // the rounded corners (see the fenceMark comment). On the caret line they brighten
                // (`syntaxMark`) for editing.
                const isDelim =
                    line.number === frontmatterOpen ||
                    line.number === frontmatterClose
                if (isDelim) {
                    deco.push(
                        (line.number === frontmatterOpen
                            ? blockTopRule
                            : blockBottomRule
                        ).range(line.from),
                    )
                    if (line.to > line.from)
                        deco.push(
                            (onCursor ? syntaxMark : fenceMark).range(
                                line.from,
                                line.to,
                            ),
                        )
                    pos = line.to + 1
                    continue
                }
                // Property rows carry their 1-based in-block line number (the `---` delimiters never do),
                // matching fenced code, plus `cm-block-mid` for the container's uniform body tint.
                deco.push(
                    numberedLine(
                        'cm-frontmatter cm-block-mid',
                        line.number - (frontmatterOpen ?? 0),
                    ).range(line.from),
                )
                // Mark the `key:` portion (`.cm-fm-key` → a dimmed neutral grey, not accent), leaving values --fg.
                const km = FM_KEY_RE.exec(text)
                if (km) {
                    const start = line.from + km[1].length
                    deco.push(fmKeyMark.range(start, start + km[2].length))
                }
                pushWikilinks(deco, text, line.from, revealsRange)
                pushMarkdownLinks(deco, text, line.from, revealsRange)
                pushBareUrls(deco, text, line.from)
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
                const revealed = activeCodeOpen === codeBlock.open
                const isOpen = line.number === codeBlock.open
                const isClose = line.number === codeBlock.close
                if (isOpen) {
                    // Opening fence: top grey band always; header widget when rendered, raw ``` when revealed.
                    deco.push(blockTopRule.range(line.from))
                    if (!revealed && line.to > line.from) {
                        deco.push(
                            Decoration.replace({
                                widget: new CodeHeaderWidget(
                                    codeBlock.lang,
                                    codeBlock.body,
                                ),
                            }).range(line.from, line.to),
                        )
                    }
                } else if (isClose) {
                    // Closing fence: bottom grey band always. The raw ``` stays VISIBLE in very dim mono
                    // (`fenceMark`) — "same with code blocks" in the #10 ask, and hiding it would collapse
                    // the line and erase the container's bottom rounded corners (see the fenceMark comment).
                    // In edit mode (revealed) it renders unmarked at full mono contrast.
                    deco.push(blockBottomRule.range(line.from))
                    if (!revealed && line.to > line.from)
                        deco.push(fenceMark.range(line.from, line.to))
                } else {
                    // Body line: 1-based in-block number in the gutter, plus `cm-block-mid` for the
                    // container's uniform tint.
                    deco.push(
                        numberedLine(
                            'cm-codeblock cm-block-mid',
                            line.number - codeBlock.open,
                        ).range(line.from),
                    )
                    // A yaml block's keys take the frontmatter key mark, so the two read alike.
                    if (YAML_LANGS.has(codeBlock.lang.toLowerCase())) {
                        const km = FM_KEY_RE.exec(text)
                        if (km) {
                            const start = line.from + km[1].length
                            deco.push(
                                fmKeyMark.range(start, start + km[2].length),
                            )
                        }
                    }
                }
                pos = line.to + 1
                continue
            }

            // GFM table. A non-active block is covered by the block-replace widget pushed
            // above, so its lines need no per-line decoration (skip them). The active
            // (raw-source) block shows monospace pipes for structural / power edits.
            const tableBlock = tableBlockByLine.get(line.number)
            if (tableBlock) {
                if (tableBlock.startLine === activeTableOpen)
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
            if (drawBlockByLine.has(line.number)) {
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
            const hm = text.match(HEADING_RE)
            if (hm) {
                deco.push(headingLines[hm[1].length - 1].range(line.from))
                if (!onCursor)
                    deco.push(hide.range(line.from, line.from + hm[0].length))
                // Revealed: keep the `#`s in the mono accent face (not the serif heading).
                else
                    deco.push(
                        headingMark.range(line.from, line.from + hm[1].length),
                    )
            }

            // blockquote
            const qm = text.match(BLOCKQUOTE_RE)
            if (qm) {
                deco.push(quoteLine.range(line.from))
                // A quote's first line carries its copy button. A revealed callout falls through
                // here as raw `>` lines; it is a callout, not a quote, so it gets none.
                const prev =
                    line.number > 1 ? doc.line(line.number - 1).text : ''
                if (
                    !BLOCKQUOTE_RE.test(prev) &&
                    !calloutBlockByLine.has(line.number)
                )
                    deco.push(
                        Decoration.widget({
                            widget: new QuoteCopyWidget(
                                quoteRunText(doc, line.number),
                            ),
                            side: 1,
                        }).range(line.to),
                    )
                if (!onCursor)
                    deco.push(hide.range(line.from, line.from + qm[0].length))
                else
                    deco.push(
                        syntaxMark.range(line.from, line.from + qm[0].length),
                    )
            }

            // ---- thematic break / horizontal rule: --- / *** / ___ / - - - on its own line ----
            // Same marker char, 3+ times, optional spaces between. Frontmatter `---` fences are
            // handled above (they `continue` before reaching here), so any match is a body-level
            // HR. Off the cursor line it renders as a rule (CSS draws the line, the dashes hide);
            // on it the raw markers show. `continue` so it never falls through to bullet/inline.
            if (isThematicBreak(text)) {
                if (onCursor) {
                    deco.push(syntaxMark.range(line.from, line.to))
                } else {
                    deco.push(hrLine.range(line.from))
                    if (line.to > line.from)
                        deco.push(hide.range(line.from, line.to))
                }
                pos = line.to + 1
                continue
            }

            // ---- task list lines (- [ ] / - [x]) ----
            // Must run BEFORE the bullet block so task lines never get a bullet glyph.
            let isTaskLine = false
            // Inner char: space=todo, x/X=done, "/" or "\"=in-progress, "-"=cancelled.
            const taskMatch = text.match(TASK_LINE_RE)
            if (taskMatch) {
                isTaskLine = true
                const status = charToStatus(taskMatch[4])
                const struck = status === 'done' || status === 'cancelled'
                const taskDepth = listDepth(
                    view.state,
                    line.from + taskMatch[1].length,
                    taskMatch[1],
                )
                if (struck) {
                    // strike only the task text, not the indentation/checkbox
                    const textStart = line.from + taskMatch[0].length
                    if (line.to > textStart)
                        deco.push(taskDoneMark.range(textStart, line.to))
                }
                // An EMPTY item (nothing after the marker) with the caret on it must render the raw
                // marker, not the atomic checkbox widget: a whole-line replace leaves the end-of-line
                // caret unanchored and it renders at the far left (B2). Showing raw keeps it anchored.
                const prefixEnd = line.from + taskMatch[0].length
                // Bracket fields (`[due 2026-09-14]`, `[high]`, `[every week]`) render as chips.
                // FIELD_SCAN is a CANDIDATE matcher only — it finds every bracket group that
                // could not possibly be a wikilink or a markdown link, nothing more. It still
                // matches `[chapter 3]`, `[due sept 14]` and `[due 2026-02-30]` (a real key with
                // a calendar-impossible date), none of which `parseFields` treats as a field. So
                // every candidate is gated through `isFieldText`, which delegates to the SAME
                // `classify()` the parser itself calls — never a second copy of the key whitelist
                // or the date check. Skipping this gate is exactly how the raw text and the
                // rendered chip would drift apart: a chip on `[due 2026-02-30]` would tell the
                // user it IS a recognised date, defeating the whole point of the disambiguation
                // rule that keeps a calendar-impossible date visible as plain text.
                // Field ranges start past `prefixEnd`, so they can never overlap the `hide` range
                // on the indent or `listMarkerMark` on the checkbox.
                FIELD_SCAN.lastIndex = 0
                for (const fm of text
                    .slice(taskMatch[0].length)
                    .matchAll(FIELD_SCAN)) {
                    if (!isFieldText(fm[1]!)) continue
                    const from = prefixEnd + fm.index!
                    deco.push(fieldMark.range(from, from + fm[0].length))
                }
                const emptyActive = prefixEnd === line.to && onCursor
                if (emptyActive || revealsPrefix(line.from, prefixEnd)) {
                    // Raw, but indent like the rendered view (hide the literal leading
                    // whitespace, drive indent from the same hanging-indent decoration) and
                    // show the "- [ ]" marker in the mono font.
                    deco.push(indentLine('cm-task', taskDepth).range(line.from))
                    const indentLen = taskMatch[1].length
                    if (indentLen > 0)
                        deco.push(hide.range(line.from, line.from + indentLen))
                    deco.push(
                        listMarkerMark.range(
                            line.from + indentLen,
                            line.from + taskMatch[0].length,
                        ),
                    )
                } else {
                    // Replace the WHOLE prefix (indent + marker + spaces + [x] + trailing space)
                    // with the checkbox; the gutter + gap come from CSS, not the literal whitespace.
                    deco.push(indentLine('cm-task', taskDepth).range(line.from))
                    deco.push(
                        Decoration.replace({
                            widget: new CheckboxWidget(status),
                        }).range(line.from, line.from + taskMatch[0].length),
                    )
                }
            }

            // ---- bullet list lines ----
            // Thematic breaks (--- / *** / - - -) are handled + `continue`d above, so a line
            // reaching here is never one; only task lines need guarding off the bullet path.
            const bulletMatch = isTaskLine ? null : text.match(BULLET_LINE_RE)
            if (bulletMatch) {
                const depth = listDepth(
                    view.state,
                    line.from + bulletMatch[1].length,
                    bulletMatch[1],
                )
                // Empty active item → render raw marker so the end-of-line caret stays anchored
                // (a whole-line widget replace would place it at the far left). See B2 / task branch.
                const prefixEnd = line.from + bulletMatch[0].length
                const emptyActive = prefixEnd === line.to && onCursor
                if (emptyActive || revealsPrefix(line.from, prefixEnd)) {
                    // Raw, but indent like the rendered view and show the "- " marker in mono.
                    deco.push(indentLine('cm-li', depth).range(line.from))
                    const indentLen = bulletMatch[1].length
                    if (indentLen > 0)
                        deco.push(hide.range(line.from, line.from + indentLen))
                    deco.push(
                        listMarkerMark.range(
                            line.from + indentLen,
                            line.from + bulletMatch[0].length,
                        ),
                    )
                } else {
                    // Replace the WHOLE prefix (indent + marker + spaces) with the bullet glyph
                    // and drive indent + gap from CSS via the hanging-indent line decoration.
                    deco.push(indentLine('cm-li', depth).range(line.from))
                    deco.push(
                        Decoration.replace({
                            widget: new BulletWidget(depth),
                        }).range(line.from, line.from + bulletMatch[0].length),
                    )
                }
            }

            // ---- ordered list lines (1. / 2) / etc.) ----
            // Mirror the bullet treatment so numbers share the same hanging gutter + text
            // alignment; the number stays visible (no glyph swap). Task and bullet lines were
            // matched above (and thematic breaks `continue`d), so they never reach here.
            const orderedMatch =
                isTaskLine || bulletMatch ? null : text.match(ORDERED_LINE_RE)
            if (orderedMatch) {
                const depth = listDepth(
                    view.state,
                    line.from + orderedMatch[1].length,
                    orderedMatch[1],
                )
                // Empty active item → render raw marker so the end-of-line caret stays anchored
                // (a whole-line widget replace would place it at the far left). See B2 / task branch.
                const prefixEnd = line.from + orderedMatch[0].length
                const emptyActive = prefixEnd === line.to && onCursor
                if (emptyActive || revealsPrefix(line.from, prefixEnd)) {
                    // Raw, but indent like the rendered view and show the "1. " marker in mono.
                    deco.push(indentLine('cm-li', depth).range(line.from))
                    const indentLen = orderedMatch[1].length
                    if (indentLen > 0)
                        deco.push(hide.range(line.from, line.from + indentLen))
                    deco.push(
                        listMarkerMark.range(
                            line.from + indentLen,
                            line.from + orderedMatch[0].length,
                        ),
                    )
                } else {
                    // Replace the WHOLE prefix (indent + number + delimiter + spaces) with the
                    // number widget; indent + gap come from the hanging-indent line decoration.
                    deco.push(indentLine('cm-li', depth).range(line.from))
                    const marker = orderedMatch[2] + orderedMatch[3]
                    deco.push(
                        Decoration.replace({
                            widget: new OrderedWidget(marker, depth),
                        }).range(line.from, line.from + orderedMatch[0].length),
                    )
                }
            }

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
            const mathSpans: { from: number; to: number }[] = []
            const inMathSpan = (s: number, e: number) =>
                mathSpans.some(h => s < h.to && e > h.from)
            // Multi-line inline `$…$` spans are owned by the mathBlock StateField (a ViewPlugin
            // can't hold cross-line replace decorations). Seed them so (a) we never emit our own
            // single-line `$…$` replace overlapping one (overlapping replaces throw) and (b) inline
            // emphasis (`**`/`*`/…) inside the math source is skipped. Absolute doc offsets.
            const mlSpans = view.state.field(mathField, false)?.spans ?? []
            const inMlSpan = (s: number, e: number) =>
                mlSpans.some(h => s < h.to && e > h.from)
            for (const s of mlSpans) mathSpans.push({ from: s.from, to: s.to })
            {
                // block math: $$...$$  (single-line, non-empty inner)
                for (const m of text.matchAll(BLOCK_MATH_RE)) {
                    const s = line.from + (m.index ?? 0)
                    const end = s + m[0].length
                    if (inHtmlSpan(s, end)) continue
                    mathSpans.push({ from: s, to: end })
                    if (revealsRange(s, end)) {
                        // Cover the whole revealed inner range in mono FIRST (layered under the color
                        // token marks) so the gaps between LaTeX tokens don't fall back to the body serif.
                        deco.push(mathSrcMark.range(s + 2, end - 2))
                        deco.push(
                            syntaxMark.range(s, s + 2),
                            syntaxMark.range(end - 2, end),
                        )
                        for (const d of latexTokenDecorations(s + 2, m[1]))
                            deco.push(d)
                    } else {
                        deco.push(
                            Decoration.replace({
                                widget: new MathWidget(m[1], true),
                            }).range(s, end),
                        )
                    }
                }

                // inline math: $...$ by the shared rule (editor/inlineMath.ts) — no whitespace
                // just inside either `$`, a closing `$` not followed by a digit, `\$` literal — so
                // a dollar amount like `$5 and $10` stays text.
                // Rendered in KaTeX's inline (text) style, as reading mode renders it: limits sit
                // beside `\lim`/`\sum` and fractions shrink, so a tall expression stays inside the
                // row pitch instead of stretching its line and pushing the lines below apart.
                for (const m of findInlineMath(text)) {
                    const s = line.from + m.from
                    const end = line.from + m.to
                    if (inHtmlSpan(s, end)) continue
                    // A `$` on this line that is actually a delimiter of a multi-line span (owned by
                    // mathBlock) must not be re-claimed here — its replace would overlap mathBlock's.
                    if (inMlSpan(s, end)) continue
                    mathSpans.push({ from: s, to: end })
                    if (revealsRange(s, end)) {
                        // Cover the whole revealed inner range in mono FIRST (under the color marks) so
                        // letters/operators between tokens read as code, not the body serif.
                        deco.push(mathSrcMark.range(s + 1, end - 1))
                        deco.push(
                            syntaxMark.range(s, s + 1),
                            syntaxMark.range(end - 1, end),
                        )
                        for (const d of latexTokenDecorations(s + 1, m.inner))
                            deco.push(d)
                    } else {
                        deco.push(
                            Decoration.replace({
                                widget: new MathWidget(m.inner, false),
                            }).range(s, end),
                        )
                    }
                }
            }

            // inline emphasis (bold/italic/strike). `inMathSpan` guards delimiters inside `$…$`
            // (LaTeX `*`/`_`/`~`), while a token that merely CONTAINS math still renders (#58).
            pushEmphasis(deco, text, line.from, revealsRange, inMathSpan)
            // inline code: run-length-aware so a backtick can live INSIDE a span. A run of N
            // backticks opens a span that closes only on the next run of EXACTLY N backticks
            // (mirrors core/src/wikilinks.ts stripCode + CommonMark). The single-backtick regex
            // (/`([^`]+)`/) couldn't do this — it closed on the first inner backtick. Kept in the
            // SAME inline-token position (before links/wikilinks) so `[[x]]` inside a code span
            // isn't styled as a wikilink. Mirrors pushInline's hide/syntaxMark fence logic.
            for (const m of text.matchAll(INLINE_CODE_RE)) {
                const s = line.from + (m.index ?? 0)
                const end = s + m[0].length
                const fenceLen = m[1].length
                const innerStart = s + fenceLen,
                    innerEnd = end - fenceLen
                if (innerEnd <= innerStart) continue
                const onCursor = revealsRange(s, end)
                deco.push(code.range(innerStart, innerEnd))
                if (!onCursor) {
                    deco.push(hide.range(s, innerStart))
                    deco.push(hide.range(innerEnd, end))
                } else {
                    // Revealed: the backtick fences render in dim Monaspace, not the prose serif.
                    deco.push(syntaxMark.range(s, innerStart))
                    deco.push(syntaxMark.range(innerEnd, end))
                }
            }

            // markdown links [text](url) + bare https://… URLs: show the link text, hide the
            // brackets/url unless the caret touches THIS link (per-token reveal). Shared with the
            // frontmatter branch so links in properties get the same treatment.
            pushMarkdownLinks(deco, text, line.from, revealsRange)
            pushBareUrls(deco, text, line.from)

            // wikilinks [[target#heading|alias]] — reveal only the basename (or alias).
            pushWikilinks(deco, text, line.from, revealsRange)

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

// --- code-block "edit mode" ---------------------------------------------------
// A code block normally renders its ``` fences hidden. It only reveals the raw
// source when the user double-clicks inside it OR starts typing in it; it
// collapses again as soon as the selection leaves that block. We track the
// "active" block by its opening-fence line number (or null) in editor state.
const setActiveCodeEffect = StateEffect.define<number | null>()

// The fenced-code-block ranges are a pure function of the (immutable) doc, so memoize them by doc
// identity. activeCodeField.update() runs findCodeBlock on EVERY transaction — including plain
// cursor moves, which share the same doc object as the previous state — and with everything else on
// the editor's decoration path now viewport-scoped or docChanged-gated, this whole-document fence
// scan was the last O(doc) cost paid on a cursor move in a large note. The cache turns that into an
// O(1) reuse; a fresh doc (a keystroke) recomputes once. WeakMap-keyed so old doc versions are GC'd.
const codeBlockRangesCache = new WeakMap<
    Text,
    { open: number; close: number }[]
>()

function codeBlockRanges(doc: Text): { open: number; close: number }[] {
    const cached = codeBlockRangesCache.get(doc)
    if (cached) return cached
    const ranges: { open: number; close: number }[] = []
    // Fast path (mirrors computeBlockRegions): no "```" anywhere → no fenced blocks, skip the scan.
    if (doc.toString().indexOf('```') !== -1) {
        let open = -1
        for (let i = 1; i <= doc.lines; i++) {
            if (FENCE_RE.test(doc.line(i).text)) {
                if (open === -1) open = i
                else {
                    ranges.push({ open, close: i })
                    open = -1
                }
            }
        }
        // An unclosed fence runs to the end of the document (computeBlockRegions' CodeBlock).
        if (open !== -1) ranges.push({ open, close: doc.lines + 1 })
    }
    codeBlockRangesCache.set(doc, ranges)
    return ranges
}

/** Find the fenced code block containing `lineNumber`, or null. */
function findCodeBlock(
    state: EditorState,
    lineNumber: number,
): { open: number; close: number } | null {
    for (const b of codeBlockRanges(state.doc)) {
        if (lineNumber >= b.open && lineNumber <= b.close) return b
    }
    return null
}

const activeCodeField = StateField.define<number | null>({
    create: () => null,
    update(value, tr) {
        // Explicit request (double-click) wins.
        for (const e of tr.effects)
            if (e.is(setActiveCodeEffect)) return e.value
        const head = tr.state.selection.main.head
        const block = findCodeBlock(tr.state, tr.state.doc.lineAt(head).number)
        // Typing inside a block reveals it.
        if (tr.docChanged) return block ? block.open : null
        // Selection-only move: stay revealed only while still inside the active block;
        // a single click into a different/rendered block does NOT reveal it.
        if (tr.selection) return block && block.open === value ? value : null
        return value
    },
})

// Block-level decorations (here: the editable <table> widget that replaces a whole
// table block) MUST be provided by a StateField — CodeMirror forbids block decorations
// from a ViewPlugin. We rebuild this set whenever the doc changes, the selection moves,
// or the active (raw) table changes (all of which can flip a block between rendered and
// raw). Each non-active table block is replaced by one TableWidget spanning its source.
function buildTableWidgets(state: EditorState): DecorationSet {
    const doc = state.doc
    const activeOpen = state.field(activeTableField, false) ?? null
    const notePath = state.facet(notePathFacet)
    const { blocks } = groupTableBlocks(doc)
    const deco: Range<Decoration>[] = []
    for (const b of blocks) {
        if (b.startLine === activeOpen) continue
        const from = doc.line(b.startLine).from
        const to = doc.line(b.endLine).to
        deco.push(
            Decoration.replace({
                widget: new TableWidget(b.cells, b.aligns, notePath),
                block: true,
            }).range(from, to),
        )
    }
    return Decoration.set(deco, true)
}

const tableWidgetField = StateField.define<DecorationSet>({
    create: state => buildTableWidgets(state),
    update(value, tr) {
        const activeChanged = tr.effects.some(e => e.is(setActiveTableEffect))
        if (tr.docChanged || tr.selection || activeChanged)
            return buildTableWidgets(tr.state)
        return value.map(tr.changes)
    },
    // Provide the rendered-table block ranges as BOTH decorations and atomic ranges.
    // A block `Decoration.replace` is NOT atomic for cursor motion by default, so without
    // this an arrow-key press or selection drag from the paragraph below the table sinks the
    // caret INTO the table's hidden source lines (cursor jumps/disappears, typing lands in
    // the wrong place). Marking the range atomic makes CM step over the whole table as one
    // unit. The active (raw-source) table is excluded from this set, so it stays editable.
    provide: f => [
        EditorView.decorations.from(f),
        EditorView.atomicRanges.of(
            view => view.state.field(f, false) ?? Decoration.none,
        ),
    ],
})

// --- callout "edit mode" ------------------------------------------------------
// A callout normally renders as the CalloutWidget block (icon + title + rendered body). Like a
// code block it reveals its raw blockquote source when DOUBLE-CLICKED (or while you type inside an
// already-revealed one), and collapses back once the caret leaves the block. It ALSO reveals when a
// non-empty selection overlaps it — one selection can span several callouts, so the active set is
// tracked as the header line numbers (1-based) of every revealed callout, not a single slot.
const setActiveCalloutEffect = StateEffect.define<number | null>()

/** The callout block containing `lineNumber` (1-based), returning its header line, or null. */
function calloutBlockAt(state: EditorState, lineNumber: number): number | null {
    for (const c of scanCalloutLineBlocks(state.doc)) {
        if (lineNumber >= c.fromLine && lineNumber <= c.toLine)
            return c.fromLine
    }
    return null
}

/** Contents-equality, so the field can return its PREVIOUS array when nothing changed.
 *  calloutWidgetField.update already rebuilds on tr.docChanged/tr.selection, so this guard buys
 *  nothing on those transactions. What it DOES buy: a transaction that touches neither doc nor
 *  selection (a StateEffect-only dispatch from some other extension, say) still runs this field's
 *  update — and if the current selection is non-empty, the `!sel.empty` branch above re-derives a
 *  fresh array from calloutBlocksInRange even though nothing relevant changed. Without this
 *  comparison that fresh-but-identical array would flip `activeChanged` and rebuild every widget
 *  anyway. */
const sameLines = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && a.every((n, i) => n === b[i])

const activeCalloutField = StateField.define<readonly number[]>({
    create: () => [],
    update(value, tr) {
        const next = ((): readonly number[] => {
            // Explicit request (double-click) wins.
            for (const e of tr.effects)
                if (e.is(setActiveCalloutEffect))
                    return e.value == null ? [] : [e.value]
            const sel = tr.state.selection.main
            // A NON-EMPTY selection reveals the source of every callout it touches — dragging
            // across a rendered callout shows its markdown, which is what the rest of live
            // preview does and what a callout alone did not.
            if (!sel.empty)
                return calloutBlocksInRange(tr.state.doc, sel.from, sel.to)
            const at = calloutBlockAt(
                tr.state,
                tr.state.doc.lineAt(sel.head).number,
            )
            // Typing inside a callout reveals/keeps it.
            if (tr.docChanged) return at == null ? [] : [at]
            // Caret-only move: stay revealed only while the caret is still inside a block that
            // was ALREADY revealed. A single click into a rendered callout does NOT reveal it
            // (double-click does) — that is deliberate, not an oversight.
            if (tr.selection)
                return at != null && value.includes(at) ? [at] : []
            return value
        })()
        return sameLines(next, value) ? value : next
    },
})

type CalloutWrap = HTMLElement & {
    _untype?: () => void
    _uncopy?: () => void
}

// A table in a callout's body is the one Bismuth table (ui/table/typeTable.ts: the typed `+ - | =`
// grid and the shared cell rules), the same table a note's own table widget and a chat message show.
// Each sits in a `.cm-callout-table` frame that leaves room for the edges' overhang and squeezes the
// table to fit the callout (ui/table/fitTable.ts). The typer mounts Solid roots, so it loads lazily
// (tableWidget.ts's loadTypeTable); until then the table has `bismuth-table`'s cell rules, untyped.
// Returns the disposer the widget's destroy() runs.
function typeCalloutTables(wrap: HTMLElement): () => void {
    const tables = Array.from(wrap.querySelectorAll('table'))
    if (!tables.length) return () => {}
    let disposed = false
    const disposers: (() => void)[] = []
    for (const table of tables) {
        table.classList.add('bismuth-table')
        // marked carries a `:--`/`--:` column's alignment as an `align` attribute, which the shared
        // cell rule's `text-align` outranks; the note's table widget sets it inline, and so does
        // this. Only left/right, as there: a centered column renders left.
        for (const cell of Array.from(table.querySelectorAll('th, td'))) {
            const a = cell.getAttribute('align')
            if (a === 'left' || a === 'right')
                (cell as HTMLElement).style.textAlign = a
        }
        const frame = document.createElement('div')
        frame.className = 'cm-callout-table'
        table.replaceWith(frame)
        frame.appendChild(table)
        disposers.push(watchFitTable(frame, table, wrap))
    }
    void loadTypeTable()
        .then(m => {
            if (disposed) return
            for (const table of tables) {
                const typed = m.typeTable(table)
                disposers.push(() => typed.dispose())
            }
        })
        .catch(() => {})
    return () => {
        disposed = true
        for (const d of disposers) d()
    }
}

// The block widget shown in place of a (non-active) callout's raw blockquote source.
class CalloutWidget extends WidgetType {
    constructor(
        private readonly header: CalloutHeader,
        private readonly body: string,
    ) {
        super()
    }

    // Remembered height for CodeMirror's height map while this block is unmeasured (blockHeights.ts).
    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey(
            'callout',
            `${JSON.stringify(this.header)}|${this.body}`,
        ))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: CalloutWidget): boolean {
        return (
            other.header.type === this.header.type &&
            other.header.title === this.header.title &&
            other.header.foldable === this.header.foldable &&
            other.header.collapsed === this.header.collapsed &&
            other.body === this.body
        )
    }

    toDOM(): HTMLElement {
        const wrap = document.createElement('div')
        wrap.className = 'cm-callout-wrap'
        const titleHtml = renderInline(this.header.title)
        const bodyHtml = renderNoteBody(this.body)
        wrap.innerHTML = sanitizeHtml(
            renderCalloutHtml(this.header, bodyHtml, titleHtml),
        )
        ;(wrap as CalloutWrap)._untype = typeCalloutTables(wrap)
        // The title row carries the block copy button at its right end, the one a code block's
        // header and a quote wear; it copies the body without its `>` markers, not the title line.
        // Its click cancels its default, so a foldable callout's <summary> does not toggle.
        const title = wrap.querySelector('.callout-title')
        if (title) {
            const slot = document.createElement('span')
            slot.className = 'cm-callout-copy'
            title.append(slot)
            ;(wrap as CalloutWrap)._uncopy = render(
                () => BlockCopyButton({ text: this.body, label: 'Copy callout' }),
                slot,
            )
        }
        return wrap
    }

    destroy(dom: HTMLElement): void {
        ;(dom as CalloutWrap)._untype?.()
        ;(dom as CalloutWrap)._uncopy?.()
    }

    // THE dblclick EXEMPTION IS LOAD-BEARING — do not simplify this back to `return true`.
    // CodeMirror asks a widget whether to ignore each event that lands inside it, and a blanket
    // `true` ignores ALL of them. Double-click is the ONE way into a rendered callout
    // (calloutDomHandlers below dispatches setActiveCalloutEffect from it), so ignoring it too
    // meant a callout could never be revealed: the moment you finished typing one it rendered as
    // an atomic block widget and became permanently uneditable. The original intent — "enter via
    // double-click, not a stray click" — is what this now actually implements.
    ignoreEvent(event: Event): boolean {
        return event.type !== 'dblclick'
    }
}

// Block decorations must come from a StateField (not a ViewPlugin). Each non-active callout block
// is replaced by one CalloutWidget spanning its source; the active block is excluded so it stays
// editable as a raw blockquote.
function buildCalloutWidgets(state: EditorState): DecorationSet {
    const doc = state.doc
    const active = state.field(activeCalloutField, false) ?? []
    const deco: Range<Decoration>[] = []
    for (const c of scanCalloutLineBlocks(doc)) {
        if (active.includes(c.fromLine)) continue
        const from = doc.line(c.fromLine).from
        const to = doc.line(c.toLine).to
        deco.push(
            Decoration.replace({
                widget: new CalloutWidget(c.header, c.body),
                block: true,
            }).range(from, to),
        )
    }
    return Decoration.set(deco, true)
}

const calloutWidgetField = StateField.define<DecorationSet>({
    create: state => buildCalloutWidgets(state),
    update(value, tr) {
        const activeChanged =
            tr.startState.field(activeCalloutField) !==
            tr.state.field(activeCalloutField)
        if (tr.docChanged || tr.selection || activeChanged)
            return buildCalloutWidgets(tr.state)
        return value.map(tr.changes)
    },
    // Provide the rendered-callout ranges as decorations AND atomic ranges so the caret steps over a
    // rendered callout as one unit (the active/raw block is excluded → still editable).
    provide: f => [
        EditorView.decorations.from(f),
        EditorView.atomicRanges.of(
            view => view.state.field(f, false) ?? Decoration.none,
        ),
    ],
})

// Double-click a rendered callout → reveal its raw blockquote source for editing.
const calloutDomHandlers = EditorView.domEventHandlers({
    dblclick: (e, view) => {
        const pos = view.posAtCoords({
            x: (e as MouseEvent).clientX,
            y: (e as MouseEvent).clientY,
        })
        if (pos == null) return false
        const at = calloutBlockAt(view.state, view.state.doc.lineAt(pos).number)
        if (at == null) return false
        view.dispatch({
            effects: setActiveCalloutEffect.of(at),
            selection: { anchor: view.state.doc.line(at).from },
        })
        view.focus()
        return false
    },
})

// Callout chrome for the editor widget. Scoped under `.cm-callout-wrap` (and EditorView.theme
// already scopes to this editor) so it's self-contained; the per-type accent is generated from the
// shared palette (callout.ts) so it matches the export + in-app rendered surfaces.
const calloutThemeSpec: Record<string, Record<string, string>> = {
    '.cm-callout-wrap': { display: 'block', margin: '0.3em 0' },
    // A callout is a block like a code block, so it takes the same --code-bg fill (a step under
    // --surface-1, toward the note pane), with a 2px accent LEFT EDGE and square corners (--r-0, as
    // global.css's rendered-note callout). The darker fill keeps a body table's typed edges, which
    // are tuned against the note pane, readable.
    '.cm-callout-wrap .callout': {
        margin: '0.4em 0',
        'border-left': '2px solid var(--accent)',
        'border-radius': 'var(--r-0)',
        background: 'var(--code-bg)',
        padding: '0.5em 0.8em',
    },
    '.cm-callout-wrap .callout-title': {
        display: 'flex',
        'align-items': 'center',
        gap: '0.45em',
        'font-weight': '600',
        'font-size': 'var(--fs-ui)',
    },
    // The copy button's slot, pushed to the title row's right end.
    '.cm-callout-wrap .cm-callout-copy': {
        'margin-left': 'auto',
        display: 'inline-flex',
        'font-weight': 'normal',
    },
    '.cm-callout-wrap .callout-icon': {
        display: 'inline-flex',
        flex: '0 0 auto',
    },
    '.cm-callout-wrap .callout-icon svg': { width: '1.1em', height: '1.1em' },
    // `white-space: normal`, not the `break-spaces` CodeMirror's line hands down: marked puts a `\n`
    // after every block, and under `break-spaces` each one renders as an empty line between blocks
    // and under the last. A hard break is a <br> (marked's `breaks`) and code is a <pre>, so neither
    // needs the inherited value.
    '.cm-callout-wrap .callout-content': {
        'margin-top': '0.4em',
        'white-space': 'normal',
    },
    '.cm-callout-wrap .callout-content > :first-child': { 'margin-top': '0' },
    '.cm-callout-wrap .callout-content > :last-child': { 'margin-bottom': '0' },
    // A body table's frame (typeCalloutTables): the padding is the typed edges' half-tile overhang,
    // as chat's ChatTable frame leaves it, so no `+ - | =` is clipped by the scroller. The edges
    // take --table-edge from `.bismuth-table` (global.css), which clears 3:1 on the callout fill too.
    '.cm-callout-wrap .cm-callout-table': {
        'max-width': '100%',
        'overflow-x': 'auto',
        'overflow-y': 'hidden',
        margin: '0.4em 0',
        padding:
            'calc(var(--ascii-tile-h, 1.5em) / 2) calc(var(--ascii-corner-w, 1ch) / 2)',
    },
    '.cm-callout-wrap details.callout > summary': {
        cursor: 'pointer',
        'list-style': 'none',
    },
}
for (const [type] of Object.entries(CALLOUT_TYPES)) {
    calloutThemeSpec[`.cm-callout-wrap .callout-${type}`] = {
        'border-left-color': `var(--callout-${type})`,
    }
    calloutThemeSpec[`.cm-callout-wrap .callout-${type} > .callout-title`] = {
        color: 'var(--fg)',
    }
    calloutThemeSpec[`.cm-callout-wrap .callout-${type} .callout-icon`] = {
        color: `var(--callout-${type})`,
    }
}
const calloutTheme = EditorView.theme(calloutThemeSpec)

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
    EditorView.domEventHandlers({
        dblclick: (e, view) => {
            const pos = view.posAtCoords({
                x: (e as MouseEvent).clientX,
                y: (e as MouseEvent).clientY,
            })
            if (pos == null) return false
            const block = findCodeBlock(
                view.state,
                view.state.doc.lineAt(pos).number,
            )
            if (!block) return false
            view.dispatch({ effects: setActiveCodeEffect.of(block.open) })
            return false // let the default word-selection happen too
        },
        mousedown: (e, view) => {
            const target = e.target as HTMLElement
            // Left-click only for the toggle. A right-click also fires mousedown (button 2) — without
            // this guard it would toggle the task BEFORE the contextmenu handler reads its status.
            // When that right-click lands on a checkbox, also preventDefault so the browser doesn't
            // place the caret on that line (which would move the cursor + reveal the raw source);
            // the status menu then opens without disturbing the cursor.
            if ((e as MouseEvent).button !== 0) {
                if (target.closest('.cm-task-checkbox')) e.preventDefault()
                return false
            }
            // Click a rendered HTML block → drop the cursor into it so it reveals raw
            // source for editing (the field collapses the widget while the cursor is
            // inside). Ignore clicks on links inside it (let them navigate).
            const htmlBlock = target.closest(
                '.cm-html-block',
            ) as HTMLElement | null
            if (htmlBlock && !target.closest('a')) {
                const from = Number(htmlBlock.getAttribute('data-from'))
                if (Number.isFinite(from)) {
                    e.preventDefault()
                    view.dispatch({ selection: { anchor: from } })
                    view.focus()
                    return true
                }
            }
            const box = target.closest('.cm-task-checkbox')
            if (!box) return false
            e.preventDefault() // keep cursor put so the line stays in preview mode
            // posAtDOM returns the replace-widget's anchor (markerStart), which is enough to identify the line.
            const pos = view.posAtDOM(box as HTMLElement)
            const line = view.state.doc.lineAt(pos)
            const m = line.text.match(/^(\s*[-*+]\s+\[)([ xX/\\-])(\])/)
            if (!m) return false
            const innerPos = line.from + m[1].length
            // Clicking only toggles done ⇄ not-done. In-progress ([/]) and cancelled ([-])
            // are set via the right-click status menu (contextmenu handler below).
            const next = m[2] === 'x' || m[2] === 'X' ? ' ' : 'x'
            view.dispatch({
                changes: { from: innerPos, to: innerPos + 1, insert: next },
            })
            // Newly-completed tasks sink to the bottom of their list (mirrors the server's
            // /tasks/toggle reorder, which the in-editor checkbox bypasses).
            const reorder = reorderAroundLine(
                view.state,
                view.state.doc.lineAt(innerPos).number,
            )
            if (reorder) view.dispatch(reorder)
            return true
        },
        // Right-click a checkbox → status menu (To do / In progress / Done / Cancelled, current
        // omitted). Edits the box char in-buffer (the editor persists it), so it round-trips every
        // status — unlike the click toggle, which only flips done ⇄ todo.
        contextmenu: (e, view) => {
            const target = e.target as HTMLElement
            const box = target.closest('.cm-task-checkbox')
            if (!box) return false // not a checkbox — let the normal (pane) context menu handle it
            const pos = view.posAtDOM(box as HTMLElement)
            const line = view.state.doc.lineAt(pos)
            const m = line.text.match(/^(\s*[-*+]\s+\[)([ xX/\\-])(\])/)
            if (!m) return false
            const innerPos = line.from + m[1].length
            e.preventDefault()
            e.stopPropagation() // don't also open the pane's context menu
            openTaskStatusMenu(
                (e as MouseEvent).clientX,
                (e as MouseEvent).clientY,
                m[2],
                char => {
                    view.dispatch({
                        changes: {
                            from: innerPos,
                            to: innerPos + 1,
                            insert: char,
                        },
                    })
                    const reorder = reorderAroundLine(
                        view.state,
                        view.state.doc.lineAt(innerPos).number,
                    )
                    if (reorder) view.dispatch(reorder)
                },
            )
            return true
        },
    }),
    ViewPlugin.fromClass(
        class {
            decorations: DecorationSet
            /** Cached block-region sets — recomputed only when the document changes. */
            private blockRegions: BlockRegions

            constructor(view: EditorView) {
                this.blockRegions = computeBlockRegions(view.state.doc)
                this.decorations = buildDecorations(view, this.blockRegions)
            }

            update(u: ViewUpdate) {
                const activeChanged =
                    u.startState.field(activeCodeField, false) !==
                        u.state.field(activeCodeField, false) ||
                    u.startState.field(activeTableField, false) !==
                        u.state.field(activeTableField, false) ||
                    u.startState.field(activeCalloutField, false) !==
                        u.state.field(activeCalloutField, false)
                if (
                    u.docChanged ||
                    u.viewportChanged ||
                    u.selectionSet ||
                    u.focusChanged ||
                    activeChanged
                ) {
                    // Refresh the block-region cache only when document content changes.
                    // On selectionSet / viewportChanged alone, reuse the cached sets —
                    // the per-line decoration pass (which handles cursor-line reveal) still runs every time.
                    if (u.docChanged) {
                        this.blockRegions = computeBlockRegions(
                            u.view.state.doc,
                        )
                    }
                    this.decorations = buildDecorations(
                        u.view,
                        this.blockRegions,
                    )
                }
            }
        },
        { decorations: v => v.decorations },
    ),
    EditorView.theme({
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
        // `font-size: 0` keeps the run in layout (measurable positions) at zero width — every
        // letter-spacing token in this theme is em-relative, so it collapses to 0 too, and line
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
        // Inline code + the same inline-code marks rendered inside a table cell (inlineMarkdown.ts
        // emits a native <code>): byte-identical styling, so they share one rule.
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
        // note title's serif-era size — a modest ramp, weight 500/600, no tracking below h1.
        '.cm-h1': {
            'font-size': 'var(--fs-h1)',
            'font-weight': 'var(--fw-h1)',
            'line-height': 'var(--lh-tight)',
            'letter-spacing': 'var(--ls-display)',
        },
        '.cm-h2': {
            'font-size': 'var(--fs-h2)',
            'font-weight': 'var(--fw-h2)',
            'line-height': 'var(--lh-tight)',
        },
        '.cm-h3': {
            'font-size': 'var(--fs-h3)',
            'font-weight': 'var(--fw-h3)',
        },
        '.cm-h4': {
            'font-size': 'var(--fs-h4)',
            'font-weight': 'var(--fw-h4)',
        },
        '.cm-h5': {
            'font-size': 'var(--fs-h5)',
            'font-weight': 'var(--fw-h5)',
            // h5/h6 are the only levels that sit BELOW body size, and they earn it by changing
            // register rather than just shrinking — a label, not a stunted heading. The register
            // is TRACKING + MUTED INK, in lowercase: the no-all-caps rule applies to real UI text
            // and a heading is real UI text, so `text-transform: uppercase` is gone from both
            // levels. Neither --fs-h5 nor --fs-h6 moved, so the ramp is unchanged and
            // `headingRamp.test.ts` now pins the register it actually carries (--ls-label plus a
            // muted colour) instead of the case. Drop these two declarations and h5 becomes
            // unjustified small body text.
            'letter-spacing': 'var(--ls-label)',
            color: 'var(--text-muted)',
        },
        '.cm-h6': {
            'font-size': 'var(--fs-h6)',
            'font-weight': 'var(--fw-h6)',
            // Same label register as h5 above. The muted ink replaces the old `opacity: 0.85`,
            // which was a second dimming on top of a colour that already says "label"
            // (DESIGN.md:426-428 wants ink, not opacity).
            'letter-spacing': 'var(--ls-label)',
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
        // `margin-left` is the marker column's overhang past LIST_STEP, and it is the SAME on
        // `.cm-li` and `.cm-task` — that is what puts a bullet's text and a task's text on one
        // axis. Each marker box pulls itself back left by the same amount (below), so the column's
        // right edge still lands on the step and nothing hangs outside the line box.
        // NO line-height of their own: a list or task row is a prose row and takes the host's
        // pitch (the note editor's 22.5px row), so a list between two paragraphs sits on the same
        // rhythm as the paragraphs.
        '.cm-li': {
            'padding-left': '2px',
            'margin-left': `${LIST_OVERHANG}em`,
        },
        // Bullet glyph sits in the hanging gutter (right-aligned, with a fixed gap to the text).
        '.cm-bullet': {
            display: 'inline-block',
            width: `${LIST_GUTTER}em`,
            'margin-left': `-${LIST_OVERHANG}em`,
            'box-sizing': 'border-box',
            'text-align': 'right',
            'padding-right': '0.62em',
            color: 'color-mix(in srgb, var(--fg) 50%, transparent)',
        },
        // Ordered marker: the same LIST_GUTTER column as the bullet and the checkbox, so numbered,
        // bulleted and task text all align on one column.
        //
        // THE GAP IS THE BULLET'S 0.62em, and it only fits because the column is LIST_GUTTER wide.
        // The marker is right-aligned inside the column, so anything wider than (column - gap) hangs
        // off the LEFT edge of the line box. Monaspace advances 0.622em per character, so a
        // two-character marker ("1.", "9.") is 1.244em and needs 1.864em with this gap — which
        // overflowed the OLD 1.6em column by 0.264em. In the note editor that merely spilled into
        // the surrounding chrome; in the chat composer the CodeMirror content box has ZERO
        // horizontal padding and .cm-scroller clips at its edge, so it sliced 3.5px off the left of
        // every numeral (measured: glyph starts x=311.5, clip edge x=315). That is why the gap used
        // to be cut to 0.3em — a workaround for a column too narrow for the brackets next door. At
        // 2.2em the number fits with 0.34em to spare, so the numeral run can carry the SAME gap as
        // the bullets and the two kinds of list finally look alike.
        //
        // width:max-content (floored by min-width) is what handles "10." / "100.": those genuinely
        // exceed the column, so the box grows rightward and pushes the text instead of clipping the
        // number. min-width alone did NOT do this — the box stayed at its floor and overflowed.
        '.cm-ol-number': {
            display: 'inline-block',
            'min-width': `${LIST_GUTTER}em`,
            width: 'max-content',
            'margin-left': `-${LIST_OVERHANG}em`,
            'box-sizing': 'border-box',
            'text-align': 'right',
            'padding-right': '0.62em',
            'white-space': 'nowrap',
            color: 'color-mix(in srgb, var(--fg) 70%, transparent)',
        },
        // Code blocks: monospace text; the container chrome (flat surface) comes
        // from `.cm-block-mid` (always co-applied — see the `blockTopRule` comment near the top of the
        // file), not from this rule.
        // NO line-height OF ITS OWN — it inherits the scroller's row rhythm, which is what the
        // frontmatter panel and rendered tables already do. A local `1.5` put code-block rows at
        // 20.25px inside a document whose every other row is 27px, so a fence read as a cramped
        // patch pasted into the note rather than as part of it. Denser leading for code is a
        // reasonable idea in the abstract; it is the wrong one HERE, because these rows sit
        // directly between prose rows and the mismatch is what you see, not the density.
        // SIZE lives in global.css's size-reset list (--code-font-size), shared with frontmatter.
        '.cm-codeblock': {
            'font-family': 'var(--ui-font-stack)',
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
        // Raw (active) table source — monospace pipes for structural / power edits (#25). The
        // serializer column-pads every row to align the pipes in a monospace column view, but the
        // editor runs with line-wrapping (`white-space: pre-wrap`), so a table wider than the pane
        // SOFT-WRAPS mid-row and the alignment collapses into a jumble ("looks fucked as hell").
        // Force `white-space: pre` on the revealed source lines so each row stays on ONE line and the
        // padded columns actually line up; `overflow-x: auto` lets a too-wide row scroll instead of
        // clipping. A table that fits the pane is unaffected (no wrap needed either way). Sideways
        // only, like `.cm-table-scroll` below: a vertical wheel over a source row scrolls the note.
        '.cm-table': {
            'font-family': MONO_FONT,
            'white-space': 'pre',
            'overflow-x': 'auto',
            'overflow-y': 'hidden',
            'overscroll-behavior-y': 'auto',
        },
        // Rendered editable table (the block-replace widget). Cells are contenteditable.
        // The vertical spacing lives on the OUTER `.cm-table-block` as PADDING, not as a margin
        // on the wrap: CodeMirror measures a block widget's height with getBoundingClientRect,
        // which excludes margins (see measureVisibleLineHeights in @codemirror/view). A margin
        // here would be left out of CM's height model, compressing every line below the table by
        // ~one line, so a click/keystroke under the table landed (and drew the caret) one line
        // too low. Padding is inside the measured box, so the model matches the real layout.
        '.cm-table-block': { padding: '0.6em 0 1.4em 0' },
        // `fit-content` so the wrap hugs the table — the hover toolbar then aligns to the
        // table's top-right corner instead of floating off in the full-width line box.
        // `--cm-td-lh` is the ONE cell line-height, inherited by the display cells, the empty-cell
        // placeholder (`.cm-td-ph` in global.css's CodeMirror theming section), AND the nested in-cell editor (cellEditor.ts `.cm-scroller`)
        // — so the EDIT face and the DISPLAY face share an identical line box and nothing jumps on blur
        // (#62). Compact (always-on) drops it to 1.3 below.
        '.cm-table-wrap': {
            position: 'relative',
            width: 'fit-content',
            'max-width': '100%',
            '--cm-td-lh': '1.5',
        },
        // The cells' grid, padding, alignment and wrapping are the shared markdown table's
        // (ui/table/typeTable.ts + global.css's "Markdown tables" section), so a table in a note is
        // the table a chat message shows: typed `+ - | =` edges, never a `border`. Only what the
        // editable widget adds lives here: a floor width so an empty column stays clickable. The cell
        // line-height is the shared rule's `var(--cm-td-lh)`, set on the wrap below.
        '.cm-table-rendered': {
            'table-layout': 'auto',
        },
        '.cm-table-rendered th, .cm-table-rendered td': {
            'min-width': '2.5em',
        },
        // Inline markdown rendered INSIDE a cell's display face (see inlineMarkdown.ts).
        // `marked` emits native <code>/<a>/<del>; mirror the prose inline-mark styling so a
        // cell looks the same as the same marks elsewhere in the editor. <strong>/<em> use
        // the browser defaults (bold / italic), and wikilinks reuse the `.cm-wikilink` rule.
        // The cell <code> shares the `.cm-inline-code` rule above (identical styling).
        '.cm-table-rendered a': {
            color: 'var(--accent)',
            'text-decoration': 'none',
            'border-bottom': '1px solid var(--accent-soft)',
        },
        '.cm-table-rendered del': { opacity: '0.7' },
        // The cell takes an accent wash while its nested editor (cellEditor.ts) holds focus — a wash,
        // not a ring, because a ring would draw a second box inside the typed `+ - | =` grid.
        // `:focus-within` because focus lands on the mounted editor's contentDOM, not the <td> itself.
        '.cm-td:focus, .cm-td:focus-within': {
            outline: 'none',
            background: 'color-mix(in srgb, var(--accent) 7%, transparent)',
        },
        // `+` edge strips: an add-column strip just off the right edge and an add-row strip just below
        // the bottom edge. Each is a bare `+` in the grid's own ink and face — no box, since the table
        // is typed, not drawn — that appears on table hover and takes the accent under the pointer.
        // The strip is the hit area; only its glyph paints.
        '.cm-table-edge': {
            position: 'absolute',
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'center',
            padding: '0',
            color: 'var(--faint)',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            'font-family': 'var(--ui-font-stack)',
            'font-size': 'var(--fs-ui)',
            'line-height': '1',
            opacity: '0',
            transition: 'opacity var(--dur), color var(--dur)',
        },
        '.cm-table-wrap:hover .cm-table-edge': { opacity: '1' },
        '.cm-table-edge:hover': { color: 'var(--accent)' },
        // Add-column: full-height strip off the right edge. Add-row: full-width strip under it.
        '.cm-table-add-col': {
            top: '0',
            bottom: '0',
            right: '-1.2ch',
            width: '1.6ch',
        },
        '.cm-table-add-row': {
            left: '0',
            right: '0',
            bottom: '-0.6em',
            height: '1.2em',
        },
        // Drag-to-resize: an absolutely-positioned overlay of wide hit strips centered on each
        // COLUMN border (column WIDTH only — row height is auto, #52). Each strip contains a visible
        // 3px grip line so users can discover and grab it; the grip brightens on hover and stays solid
        // while dragging (#62).
        '.cm-table-overlay': {
            position: 'absolute',
            top: '0',
            right: '0',
            bottom: '0',
            left: '0',
            'pointer-events': 'none',
            'z-index': '4',
        },
        '.cm-col-resize': {
            position: 'absolute',
            width: '18px',
            transform: 'translateX(-50%)',
            cursor: 'col-resize',
            'pointer-events': 'auto',
        },
        // The grip is a FULL-HEIGHT, 1px accent line sitting exactly on the column's `|`, shown only
        // while the pointer is on its hit strip or dragging it. At rest, and on plain table hover, it
        // is transparent: the typed `|` already marks every boundary, and a grip there too drew each
        // border twice.
        '.cm-col-resize-grip': {
            position: 'absolute',
            top: '0',
            height: '100%',
            left: '50%',
            width: '1px',
            transform: 'translateX(-50%)',
            background: 'transparent',
            transition: 'background var(--dur) var(--ease)',
        },
        '.cm-col-resize:hover .cm-col-resize-grip, .cm-col-resize--dragging .cm-col-resize-grip':
            { background: 'var(--accent)' },
        // ── #62 compact density: a tighter line-height ──────────────────────────────────────────────
        // Set the shared line-height on the WRAP (compact class rides the wrap) so it flows to BOTH
        // faces + the placeholder via `--cm-td-lh` — never on the display cells alone, or the edit face
        // would keep the 1.5 default and the cell would shrink on blur (the #62 regression). The
        // compound `.cm-table-wrap.cm-table-compact` (higher specificity) wins the var over the plain
        // `.cm-table-wrap` default regardless of source order.
        '.cm-table-wrap.cm-table-compact': { '--cm-td-lh': '1.3' },
        // The scroll box that holds the <table>: a table whose narrowest layout is wider than the note
        // scrolls sideways here instead of spilling under the `+` edge bars — the frame a chat
        // message gives the same table (ui/table/MarkdownTable.module.css). INFINITY mode (below) widens
        // the table to one line per cell and scrolls it the same way. Its padding is the typed grid's
        // overhang (each cell's `+ - | =` sits half a corner tile outside the cell), so the edges
        // stay inside the box it clips to.
        // It scrolls sideways only. `overflow-x: auto` alone computes `overflow-y` to `auto`, and
        // global.css's app-wide `overscroll-behavior: none` then stops a vertical wheel at this box
        // instead of handing it to the note — the note would not scroll while the pointer sat over
        // a table. `overflow-y: hidden` + `overscroll-behavior-y: auto` pass it up.
        '.cm-table-scroll': {
            width: 'fit-content',
            'max-width': '100%',
            'overflow-x': 'auto',
            'overflow-y': 'hidden',
            'overscroll-behavior-y': 'auto',
            'box-sizing': 'border-box',
            padding:
                'calc(var(--ascii-tile-h, 1.5em) / 2) calc(var(--ascii-corner-w, 1ch) / 2)',
        },
        // ── #62 infinity extend: the INNER scroll box scrolls horizontally and the table takes its
        //    natural content width (cells stop wrapping) instead of squashing columns to page width.
        //    Only the inner box clips — the wrap keeps the toolbar + `+` edge bars visible.
        '.cm-table-infinity.cm-table-wrap': { width: '100%' },
        '.cm-table-infinity .cm-table-rendered': {
            width: 'max-content',
            'table-layout': 'auto',
        },
        '.cm-table-infinity .cm-td': { 'white-space': 'nowrap' },
        // Once a person drags a column to a width, the column keeps that width in ∞ mode too, and a
        // one-line cell would paint straight across its neighbours: there the cells wrap inside the
        // dragged widths (global.css breaks an over-long word in a fixed column).
        '.cm-table-infinity .cm-table-rendered[data-fixed-columns] .cm-td': {
            'white-space': 'normal',
        },
        '.cm-table-infinity .cm-td[data-editing="1"]': {
            'white-space': 'pre-wrap',
        },
        // ── #62 hover toolbar (top-right): the ∞ toggle ─────────────────────────────────────────────
        '.cm-table-toolbar': {
            position: 'absolute',
            top: '-1.2em',
            right: '0',
            display: 'flex',
            gap: '1ch',
            opacity: '0',
            transition: 'opacity var(--dur)',
            'z-index': '5',
        },
        '.cm-table-wrap:hover .cm-table-toolbar': { opacity: '1' },
        // An extended wrap is stretched to the page width, so the toolbar's right:0 would float
        // away from a narrow table at the editor's right edge: anchor it over the table's top-left.
        '.cm-table-infinity .cm-table-toolbar': { right: 'auto', left: '0' },
        // A toggle that is ON stays visible at rest: an extended table shows `[∞]` without a hover,
        // so its state is readable. Keyboard focus inside the toolbar reveals it too.
        '.cm-table-toolbar:focus-within, .cm-table-toolbar:has([aria-pressed="true"])': {
            opacity: '1',
        },
        // An icon-only toggle (`∞`). THIRD-PARTY-DOM EXEMPTION (tableWidget.ts builds it as raw DOM
        // inside a CodeMirror widget): it MIRRORS IconButton's `unselected`/`selected` recipe in
        // ui/Button.module.css + ui/IconBrackets.module.css with the same tokens: off is the bare
        // glyph in --text-muted (--fg under the pointer), on is `[∞]` in --accent; no box, no fill.
        // The brackets are generated (`'[' / ''` keeps them out of the accessible name), outer
        // bearing pulled in so the box edge is the ink edge, and laid out but unpainted when off
        // (IconBrackets' `reserved`) so the flip moves nothing. The glyph is text in the brackets'
        // own font and size, so IconBrackets' SVG trim/lift does not apply. Hook: `aria-pressed`.
        '.cm-table-tool': {
            display: 'flex',
            'align-items': 'center',
            padding: '0',
            cursor: 'pointer',
            color: 'var(--text-muted)',
            background: 'transparent',
            border: 'none',
            outline: 'none',
            'font-family': 'var(--ui-font-stack)',
            'font-size': 'var(--fs-ui)',
            'line-height': '1',
            transition: 'color var(--dur)',
        },
        '.cm-table-tool::before': {
            content: "'[' / ''",
            'margin-left': '-0.175em',
            visibility: 'hidden',
        },
        '.cm-table-tool::after': {
            content: "']' / ''",
            'margin-right': '-0.175em',
            visibility: 'hidden',
        },
        '.cm-table-tool:hover': { color: 'var(--fg)' },
        '.cm-table-tool[aria-pressed="true"]': { color: 'var(--accent)' },
        '.cm-table-tool[aria-pressed="true"]::before, .cm-table-tool[aria-pressed="true"]::after':
            { visibility: 'visible' },
        // ── #62 shift-click selected cells + merged (spanned) anchor cell ──────────────────────────
        '.cm-td.cm-td-selected': {
            background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
        },
        // ── #69 drag-to-reorder grips: the standard 2×3-dot grip icon (Lucide grip-horizontal above a
        //    column / grip-vertical at a row's left edge), invisible by default and revealed ONLY for the
        //    hovered or selected column/row (the `--show` class, toggled per-column/row in tableWidget.ts)
        //    — no more every-grip-on-any-hover clutter. The inline SVG paints in `currentColor`.
        '.cm-col-drag, .cm-row-drag': {
            position: 'absolute',
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'center',
            cursor: 'grab',
            'pointer-events': 'auto',
            color: 'var(--faint)',
            opacity: '0',
            transition: 'opacity var(--dur), color var(--dur)',
        },
        '.cm-col-drag': {
            width: '1.7em',
            height: '0.95em',
            transform: 'translate(-50%, -1em)',
        },
        '.cm-row-drag': {
            width: '0.95em',
            height: '1.7em',
            transform: 'translate(-1em, -50%)',
        },
        '.cm-col-drag svg, .cm-row-drag svg': {
            width: '100%',
            height: '100%',
            display: 'block',
        },
        '.cm-col-drag--show, .cm-row-drag--show': { opacity: '0.8' },
        '.cm-col-drag:hover, .cm-row-drag:hover': {
            opacity: '1',
            color: 'var(--accent)',
        },
        '.cm-table-reordering .cm-col-drag--show, .cm-table-reordering .cm-row-drag--show':
            { opacity: '1' },
        '.cm-table-drop-line': {
            position: 'absolute',
            background: 'var(--accent)',
            'border-radius': '2px',
            'z-index': '6',
            'pointer-events': 'none',
        },
        // #69 smoothness: while a column/row is being drag-reordered, tint every cell of that track so
        // the drag reads as a real object moving into a slot (a visual swap), not just a thin line. The
        // `--drag-col` / `--drag-row` classes are toggled on the track's cells for the drag's duration.
        '.cm-td.cm-td-drag-col, .cm-td.cm-td-drag-row': {
            background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
            transition: 'background 90ms',
        },
        // GEOMETRY of the bracket marker. indentLine() gives every `.cm-task` line an INLINE
        // `padding-left:(depth+1)*1.6em; text-indent:-1.6em` (1.6em = LIST_STEP, the hanging gutter),
        // so the first inline box starts at depth*1.6em and wrapped rows start one gutter further in.
        // A literal `[ ]` (3 mono advances, ~1.85em) plus its gap does not fit that gutter, so:
        // - the marker column is LIST_GUTTER wide, and the whole task line is pushed
        //   right by the overhang via margin-left while the column pulls itself back left by
        //   the same amount — so its right edge stays on the gutter and the marker's LEFT edge sits on the
        //   content origin (nothing hangs past the line box, which a zero-padding host such as the
        //   chat composer would clip), wrapped rows still hang exactly under the task text, and
        //   nested depths keep the per-level 1.6em step. All em, so it scales with any host's size.
        // - `.cm-li` carries the IDENTICAL overhang, so a task's text and a plain bullet's text
        //   start on the same column instead of 0.6em apart.
        // - `text-indent` is INHERITED, and an inline-block applies it to its own first line: the
        //   marker is in-flow text, so without `text-indent:0` it paints 1.6em LEFT of its own box
        //   while getBoundingClientRect still reads aligned. Hence text-indent:0 on both.
        '.cm-task': {
            'padding-left': '2px',
            'margin-left': `${LIST_OVERHANG}em`,
        },
        '.cm-checkbox': {
            display: 'inline-block',
            width: `${LIST_GUTTER}em`,
            'margin-left': `-${LIST_OVERHANG}em`,
            'box-sizing': 'border-box',
            'text-align': 'left',
            'text-indent': '0',
            'white-space': 'nowrap',
        },
        // The checkbox itself: the literal `[ ]` / `[x]` / `[/]` / `[-]` bracket marker — the same
        // register as bases/TaskCheck.tsx and the calendar TaskChip. A click toggles done ⇄
        // not-done FROM ANY status (clicking a `[/]` or a `[-]` writes `x`); `doing` and
        // `cancelled` are reached by the right-click status menu or by typing the char.
        // The glyph itself is `ui/BracketToggle` (TaskCheckbox.tsx composes it) — ONE bracket
        // recipe for every checkbox in the app, not a second copy of `[ ]`/`[x]`/`[/]`/`[-]` here.
        // So these rules drive that primitive's three documented custom properties rather than
        // setting `color`, and they are the SAME map `bases/TaskCheck.module.css` declares: `[x]`
        // and `[/]` take the accent, `[ ]` the muted ink, `[-]` the faint one. Two changes fall
        // out of sharing it: `doing` no longer invents a second accent (--accent-purple), and
        // `cancelled` is told by its glyph and ink instead of 0.65 opacity (DESIGN.md:426-428).
        '.cm-task-checkbox': {
            display: 'inline-block',
            'font-family': 'var(--ui-font-stack)',
            'text-indent': '0',
            'white-space': 'nowrap',
            cursor: 'pointer',
            '--bracket-height': 'auto',
            '--bracket-off': 'var(--text-muted)',
        },
        // ORDER IS LOAD-BEARING: `[data-status='cancelled']` and `:hover` are both (0,2,0), so the
        // LATER rule wins and the cancelled rule must come FIRST. Declared the other way round, a
        // cancelled box — which is still clickable, a click toggles it to done — got no hover cue
        // at all. The same order is mirrored in TaskCheckbox.stories.tsx's TASK_CHECKBOX_CSS.
        ".cm-task-checkbox[data-status='cancelled']": {
            '--bracket-off': 'var(--faint)',
        },
        '.cm-task-checkbox:hover': { '--bracket-off': 'var(--accent)' },
        // A completed task's text: struck through and dropped to the muted ink. The 0.55 opacity
        // that used to ride along with the colour was a second, redundant way of saying the same
        // thing, and state is never told by opacity.
        '.cm-task-done': {
            'text-decoration': 'line-through',
            color: 'var(--text-muted)',
        },
        // Raw "- " / "- [ ]" marker on the cursor line, shown in the mono font — IN THE SAME
        // COLUMN, right-aligned, as the glyph it replaces. Left as plain in-flow text it started at
        // the line's content origin while the rendered bullet is right-aligned inside the marker
        // column, so clicking onto a bullet made it jump ~10px to the left (and out from under its
        // own selection wash) at the moment the caret arrived. `width: max-content` floored by
        // `min-width` is the same trick `.cm-ol-number` uses: a marker WIDER than the column (a
        // revealed `- [ ] `) grows its box instead of hanging off the left edge, so it keeps
        // starting exactly where the rendered checkbox starts. `text-indent: 0` because the line's
        // negative hanging indent is INHERITED and an inline-block would otherwise apply it again
        // to its own first line.
        // THE COLUMN IS SIZED IN THE LINE'S EM, NOT THE MARKER'S. The revealed marker renders in
        // the mono face at --code-font-size while the glyph it stands in for renders at the line's
        // own size, so `2.2em` here and `2.2em` on `.cm-bullet` were two different lengths: the
        // column came out 26.4px against the rendered 29.7px and the text after it landed 2.4px
        // left as the caret arrived (measured on `editor-editor--revealed-marks`). Multiplying the
        // ratios by `--prose-font-size` — which is exactly the font-size every CodeMirror host
        // gives `.cm-content` (Editor.tsx, ui/MarkdownField.tsx, chat/ChatComposer.tsx all set
        // `fontSize: var(--prose-font-size)`) — makes both boxes the same absolute width. The
        // `1em` fallback degrades to the old marker-em behaviour if a host ever omits the token.
        '.cm-list-marker': {
            'font-family': MONO_FONT,
            display: 'inline-block',
            'min-width': `calc(${LIST_GUTTER} * var(--prose-font-size, 1em))`,
            width: 'max-content',
            'margin-left': `calc(-${LIST_OVERHANG} * var(--prose-font-size, 1em))`,
            'box-sizing': 'border-box',
            'text-align': 'right',
            'text-indent': '0',
        },
        // text-indent:0 — list lines carry a negative hanging text-indent (it's inherited);
        // without resetting it the KaTeX content shifts left and, when math is the first thing
        // after a list marker, lands on top of (hides) the bullet/number. Set here, it reaches
        // KaTeX's inner inline-blocks by inheritance.
        // `inline`, not `inline-block`: a long expression then wraps with the sentence at KaTeX's
        // break points (after `=`, `+`) instead of dropping onto lines of its own as one unit.
        '.cm-math': {
            display: 'inline',
            'vertical-align': 'baseline',
            'text-indent': '0',
        },
        // Full width for $$…$$ so KaTeX can lay out equation tags / numbers (\tag,
        // numbered align/equation) flush right of the line instead of on top of the equation.
        // `inline-block`, not `block`: CodeMirror keeps a zero-width cursor buffer either side of
        // an inline widget, and a block child pushes each onto a text row of its own, an empty
        // row above and below the equation. Top-aligned, the line is exactly the box's height.
        // Too wide for the column, it scrolls sideways in its own box, as a `$$` block does
        // (mathBlock.ts's `.cm-math-block` carries the reasons for each overflow value), and its
        // padding keeps KaTeX's tallest glyphs inside the clipped height.
        '.cm-math-display': {
            display: 'inline-block',
            'vertical-align': 'top',
            width: '100%',
            'box-sizing': 'border-box',
            padding: '0.15em 0',
            'overflow-x': 'auto',
            'overflow-y': 'hidden',
            'overscroll-behavior-y': 'auto',
        },
        '.cm-math .katex-display': { 'text-align': 'left', margin: '0.25em 0' },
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
        '.cm-diagnostic-error': { 'border-left': '3px solid var(--danger)' },
        '.cm-diagnostic-warning': { 'border-left': '3px solid var(--warning)' },
        // Squiggles are colored by CATEGORY (via each diagnostic's markClass), not by
        // severity — so the severity-based cm-lintRange backgrounds are neutralized and
        // the smooth pastel sine wave is drawn per mark: red=spelling, blue=grammar,
        // purple=properties/settings (3rd-brain).
        '.cm-lintRange-error': { background: 'none' },
        '.cm-lintRange-warning': { background: 'none' },
        '.cm-lintRange-info': { background: 'none' },
        '.spell-mark': {
            background:
                'url(\'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"><path d="M0 3 Q2 1 4 3 T8 3" fill="none" stroke="%23ff9ea0" stroke-width="1.1"/></svg>\') left bottom repeat-x',
        },
        '.grammar-mark': {
            background:
                'url(\'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"><path d="M0 3 Q2 1 4 3 T8 3" fill="none" stroke="%238fb4ff" stroke-width="1.1"/></svg>\') left bottom repeat-x',
        },
        '.property-mark': {
            background:
                'url(\'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"><path d="M0 3 Q2 1 4 3 T8 3" fill="none" stroke="%23b89cff" stroke-width="1.1"/></svg>\') left bottom repeat-x',
        },
    }),
]
