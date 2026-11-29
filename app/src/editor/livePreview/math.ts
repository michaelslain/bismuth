// app/src/editor/livePreview/math.ts
import { Decoration, WidgetType } from '@codemirror/view'
import type { EditorView } from '@codemirror/view'
import type { Range } from '@codemirror/state'
import { renderMath, onMathReady } from '../katexLoader'
import { latexTokenDecorations, mathSrcMark } from '../latexHighlight'
import { mathField } from '../mathBlock'
import { findInlineMath } from '../inlineMath'
import { syntaxMark } from '../inlineEmphasis'
import { BLOCK_MATH_RE } from './patterns'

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

/** Math on one line: `$$…$$` (block) before `$…$` (inline). Each token renders as a widget UNLESS
 *  the caret/selection touches it (per-token, not line-wide) — then that one token shows its raw
 *  source with the LaTeX syntax-highlighted. Returns the spans it claimed (including the
 *  multi-line spans mathBlock's field owns) so inline emphasis and the other passes skip them. */
export function pushMath(
    deco: Range<Decoration>[],
    view: EditorView,
    text: string,
    lineFrom: number,
    revealsRange: (from: number, to: number) => boolean,
    inHtmlSpan: (s: number, e: number) => boolean,
): { from: number; to: number }[] {
    const mathSpans: { from: number; to: number }[] = []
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
            const s = lineFrom + (m.index ?? 0)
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
                for (const d of latexTokenDecorations(s + 2, m[1])) deco.push(d)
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
            const s = lineFrom + m.from
            const end = lineFrom + m.to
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
    return mathSpans
}
