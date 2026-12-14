// app/src/editor/inlineMath.ts
// Pure, DOM-free rule for single-line inline `$…$` math, shared by the live-preview editor and
// table cells (inlineMarkdown). Pandoc's rule, so a plain dollar amount stays text:
//   - the opening `$` is not `$$` and the char just inside it is not whitespace
//   - the closing `$` has no whitespace just inside it and is not followed by a digit or `$`
//   - `\$` is a literal dollar, never a delimiter
// So `$5 and $10`, `$5-$10` and `costs \$5` stay text while `$x^2$` renders.
// The reader (bases/markdown.ts) and the multi-line scan (mathBlock.ts) apply the same rule.

export type InlineMathSpan = { from: number; to: number; inner: string }

// A formula being typed is briefly malformed: `$x + |$` ends in a space, `$a \|$` escapes its own
// closer. With a `caret`, the three rules below accept exactly those states, so the text stays math
// between keystrokes. Each needs the caret right at the spot that breaks the rule, so prose with
// dollar amounts in it reads the same wherever the caret is.

const blank = (src: string, from: number, to: number) =>
    /^[^\S\n]*$/.test(src.slice(from, to))

/** The char just inside the opening `$` may follow: not whitespace, unless the caret is in it. */
export function opensMath(src: string, open: number, caret?: number): boolean {
    const after = src[open + 1]
    if (after === undefined || after === '\n') return false
    if (!/\s/.test(after)) return true
    return caret !== undefined && caret > open && blank(src, open + 1, caret)
}

/** The `$` at `close` may end a span opened at `open`, judged by the char just inside it: not
 *  whitespace, unless the caret is in that whitespace and no word starts right after the `$`. */
export function closesMath(
    src: string,
    open: number,
    close: number,
    caret?: number,
): boolean {
    if (!/\s/.test(src[close - 1])) return true
    return (
        caret !== undefined &&
        caret > open &&
        caret <= close &&
        blank(src, caret, close) &&
        !/[^\s.,;:!?)\]}]/.test(src[close + 1] ?? ' ')
    )
}

/** Whether the `\` at `i` is one the caret just typed against the closing `$`, not `\$`. */
export const isFreshBackslash = (src: string, i: number, caret?: number) =>
    caret === i + 1 && src[i + 1] === '$'

/** If the `$` at `open` begins an inline-math span on its line, return the index just past its
 *  closing `$`; else -1. The caller has already ruled out an escaped `$` (one after `\`). */
export function matchInlineMath(
    src: string,
    open: number,
    caret?: number,
): number {
    if (src[open] !== '$' || src[open + 1] === '$') return -1
    if (!opensMath(src, open, caret)) return -1
    for (let j = open + 1; j < src.length; j++) {
        const ch = src[j]
        if (ch === '\\') {
            if (!isFreshBackslash(src, j, caret)) j++
            continue
        } // skip the escaped char (e.g. \$)
        if (ch === '\n') return -1
        if (ch === '$') {
            if (!closesMath(src, open, j, caret)) return -1
            const next = src[j + 1]
            if (next === '$' || (next !== undefined && next >= '0' && next <= '9'))
                return -1
            return j + 1
        }
    }
    return -1
}

/** Every inline-math span on one line, in order. `$$` pairs and `\`-escaped chars are stepped
 *  over, so neither a display delimiter nor `\$` ever opens a span. `caret` is the caret's index on
 *  this line, when the line is being edited. */
export function findInlineMath(line: string, caret?: number): InlineMathSpan[] {
    const spans: InlineMathSpan[] = []
    let i = 0
    while (i < line.length) {
        const ch = line[i]
        if (ch === '\\') {
            i += 2
            continue
        }
        if (ch !== '$') {
            i++
            continue
        }
        if (line[i + 1] === '$') {
            i += 2
            continue
        }
        const end = matchInlineMath(line, i, caret)
        if (end < 0) {
            i++
            continue
        }
        spans.push({ from: i, to: end, inner: line.slice(i + 1, end - 1) })
        i = end
    }
    return spans
}

/** Every `\$` and `\#` on one line: the index of each escaping backslash. A run of backslashes
 *  pairs off first (`\\$` is an escaped backslash, then a bare `$`). The editor hides these
 *  backslashes off the caret so an escaped dollar or hash reads as the plain character. */
export function findSymbolEscapes(line: string): number[] {
    const out: number[] = []
    for (let i = 0; i < line.length; i++) {
        if (line[i] !== '\\') continue
        const next = line[i + 1]
        if (next === '$' || next === '#') out.push(i)
        i++ // the escaped char (or the second `\` of a pair) is consumed
    }
    return out
}
