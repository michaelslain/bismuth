// app/src/editor/livePreview/codeBlocks.ts
import { Decoration, WidgetType } from '@codemirror/view'
import {
    type Range,
    type Line,
    StateField,
    StateEffect,
    type EditorState,
    type Text,
} from '@codemirror/state'
import { render } from 'solid-js/web'
import CodeHeader from '../../ui/CodeHeader'
import { numberedLine } from '../codeLineNumbers'
import { FENCE_RE, type CodeBlock } from '../blockRegions'
import { FM_KEY_RE, YAML_LANGS } from './patterns'
import {
    blockBottomRule,
    blockTopRule,
    fenceMark,
    fmKeyMark,
} from './fenceMarks'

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

// --- code-block "edit mode" ---------------------------------------------------
// A code block normally renders its ``` fences hidden. It only reveals the raw
// source when the user double-clicks inside it OR starts typing in it; it
// collapses again as soon as the selection leaves that block. We track the
// "active" block by its opening-fence line number (or null) in editor state.
export const setActiveCodeEffect = StateEffect.define<number | null>()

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
export function findCodeBlock(
    state: EditorState,
    lineNumber: number,
): { open: number; close: number } | null {
    for (const b of codeBlockRanges(state.doc)) {
        if (lineNumber >= b.open && lineNumber <= b.close) return b
    }
    return null
}

export const activeCodeField = StateField.define<number | null>({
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

/** fenced code block. The whole block is ONE homogeneous container (bug #10, 5th round):
 *  uniform body tint, with the ``` fence rows as darker-grey
 *  bands whose left-line segment shifts to grey (rounded corners on the container's roof and
 *  floor) — on AND off cursor. The opening fence also shows the lang + copy header widget
 *  (riding the top band) when rendered; the closing ``` stays dim-visible. Entering edit mode
 *  (double-click / typing) reveals the raw ``` on both fences without disturbing the
 *  container, which never keys off reveal state.
 */
export function pushCodeBlockLine(
    deco: Range<Decoration>[],
    line: Line,
    text: string,
    codeBlock: CodeBlock,
    activeCodeOpen: number | null,
) {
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
                deco.push(fmKeyMark.range(start, start + km[2].length))
            }
        }
    }
}
