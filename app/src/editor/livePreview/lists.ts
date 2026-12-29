// app/src/editor/livePreview/lists.ts
import { Decoration, WidgetType } from '@codemirror/view'
import type { EditorState, Line, Range } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { hide } from '../inlineEmphasis'
import { LIST_STEP } from '../listLayout'
import { BULLET_LINE_RE, ORDERED_LINE_RE } from './patterns'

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
export function listDepth(
    state: EditorState,
    pos: number,
    indent: string,
): number {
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

// On the cursor line a list/task marker shows raw; render it in the mono font.
export const listMarkerMark = Decoration.mark({ class: 'cm-list-marker' })
const indentLineCache = new Map<string, Decoration>()
/** A line decoration giving a list line a depth-based hanging indent. A host with less room than a
 *  note (a table cell) narrows every level with `--list-step`. */
export function indentLine(cls: string, depth: number): Decoration {
    const key = `${cls}:${depth}`
    let d = indentLineCache.get(key)
    if (!d) {
        const step = `var(--list-step, ${LIST_STEP}em)`
        d = Decoration.line({
            class: cls,
            attributes: {
                style: `padding-left:calc(${depth + 1} * ${step});text-indent:calc(-1 * ${step})`,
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

/** Bullet line (`- item`): hanging indent + the bullet glyph (raw marker on the caret). Returns
 *  whether the line is a bullet line. Task lines are matched first by the caller. */
export function pushBulletLine(
    deco: Range<Decoration>[],
    state: EditorState,
    line: Line,
    text: string,
    onCursor: boolean,
    revealsPrefix: (from: number, to: number) => boolean,
): boolean {
    const bulletMatch = text.match(BULLET_LINE_RE)
    if (!bulletMatch) return false
    const depth = listDepth(
        state,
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
    return true
}

class FenceNumberWidget extends WidgetType {
    constructor(private readonly marker: string) {
        super()
    }

    eq(other: FenceNumberWidget): boolean {
        return other.marker === this.marker
    }

    toDOM(): HTMLElement {
        const span = document.createElement('span')
        span.className = 'cm-fence-number'
        // The characters it stands for: the row is mono, one ch each.
        span.style.width = `${this.marker.length}ch`
        const number = document.createElement('span')
        number.textContent = this.marker
        span.append(number)
        return span
    }

    ignoreEvent(): boolean {
        return true
    }
}

/** The markers in front of a code fence that opens on an item's own line. The row is the code
 *  block's, so they keep their place in its characters, over the code under them. */
export function pushFenceMarks(
    deco: Range<Decoration>[],
    state: EditorState,
    line: Line,
    marks: string,
) {
    for (const m of marks.matchAll(/([-*+])|\d+[.)]/g)) {
        const from = line.from + m.index
        deco.push(
            m[1]
                ? Decoration.replace({
                      widget: new BulletWidget(listDepth(state, from, /^[ \t]*/.exec(marks)![0])),
                  }).range(from, from + 1)
                : Decoration.replace({ widget: new FenceNumberWidget(m[0]) }).range(from, from + m[0].length),
        )
    }
}

// ---- ordered list lines (1. / 2) / etc.) ----
// Mirror the bullet treatment so numbers share the same hanging gutter + text
// alignment; the number stays visible (no glyph swap). Task and bullet lines were
// matched above (and thematic breaks `continue`d), so they never reach here.
export function pushOrderedLine(
    deco: Range<Decoration>[],
    state: EditorState,
    line: Line,
    text: string,
    onCursor: boolean,
    revealsPrefix: (from: number, to: number) => boolean,
) {
    const orderedMatch = text.match(ORDERED_LINE_RE)
    if (!orderedMatch) return
    const depth = listDepth(
        state,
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
