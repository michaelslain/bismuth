// app/src/editor/livePreview/listMetrics.ts
import { LIST_STEP } from '../listLayout'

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
export const LIST_GUTTER = 2.2 // em — width of the marker column (>= LIST_STEP; see above)
// Rounded: the raw subtraction is 0.6000000000000001 in binary floating point, and that string
// would be emitted into the stylesheet verbatim.
export const LIST_OVERHANG = Math.round((LIST_GUTTER - LIST_STEP) * 1000) / 1000
