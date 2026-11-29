// app/src/editor/livePreview/horizontalRule.ts
import { Decoration } from '@codemirror/view'
import type { Range, Line } from '@codemirror/state'
import { hide, syntaxMark } from '../inlineEmphasis'
import { isThematicBreak } from '../thematicBreak'

// A body-level `---` / `***` / `___` thematic break: off the cursor line the literal
// dashes hide and CSS draws a horizontal rule; on it the raw markers show (mono).
const hrLine = Decoration.line({ class: 'cm-hr' })

/** Thematic break (`---` / `***` / `___` / `- - -` on its own line). Frontmatter `---` fences are
 *  handled before this runs, so any match is a body-level rule. Off the cursor line it renders as
 *  a rule (CSS draws the line, the dashes hide); on it the raw markers show. Returns whether the
 *  line is a thematic break, so the caller skips the list and inline passes. */
export function pushThematicBreak(
    deco: Range<Decoration>[],
    line: Line,
    text: string,
    onCursor: boolean,
): boolean {
    if (!isThematicBreak(text)) return false
    if (onCursor) {
        deco.push(syntaxMark.range(line.from, line.to))
    } else {
        deco.push(hrLine.range(line.from))
        if (line.to > line.from) deco.push(hide.range(line.from, line.to))
    }
    return true
}
