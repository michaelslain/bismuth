// app/src/editor/livePreview/headings.ts
import { Decoration } from '@codemirror/view'
import type { Range, Line } from '@codemirror/state'
import { hideHeadingMark } from '../inlineEmphasis'
import { HEADING_RE } from './patterns'

const headingLines = [1, 2, 3, 4, 5, 6].map(l =>
    Decoration.line({ class: `cm-h${l}` }),
)
// The leading `#`s, revealed on the cursor line, render in the mono accent font
// (matching the inline note title) rather than the serif heading face.
const headingMark = Decoration.mark({ class: 'cm-heading-mark' })

/** Heading line: size the whole line, hide the leading "#"s off the cursor line. Returns the
 *  heading match (null on a non-heading line). */
export function pushHeading(
    deco: Range<Decoration>[],
    line: Line,
    text: string,
    onCursor: boolean,
): RegExpMatchArray | null {
    const hm = text.match(HEADING_RE)
    if (hm) {
        deco.push(headingLines[hm[1].length - 1].range(line.from))
        if (!onCursor)
            deco.push(hideHeadingMark.range(line.from, line.from + hm[0].length))
        // Revealed: keep the `#`s in the mono accent face (not the serif heading).
        else deco.push(headingMark.range(line.from, line.from + hm[1].length))
    }
    return hm
}
