// app/src/editor/livePreview/fenceMarks.ts
import { Decoration } from '@codemirror/view'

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
export const blockTopRule = Decoration.line({ class: 'cm-block-top' })
export const blockBottomRule = Decoration.line({ class: 'cm-block-bottom' })
// The fence text itself (frontmatter `---`, a code block's closing ```) renders ALWAYS VISIBLE in
// very dim mono — never `display:none`-hidden. Two reasons: (1) the original #10 ask, pixel-matched
// by the user's reference: the em dashes are faintly visible INSIDE the container at its top and
// bottom; (2) load-bearing layout — a fully-hidden line collapses to zero height, which erased the
// fence row's rounded corners + grey band (the container looked open-ended). On the caret line the
// fence brightens to the standard `cm-syntax-mark` for editing.
export const fenceMark = Decoration.mark({ class: 'cm-fence-syntax' })
// The one tone for fence text — a frontmatter `---`, a code block's ``` and its ```lang label —
// so the two kinds of block open and close with identical rows.
export const FENCE_TONE = 'var(--fence-ink)'
export const fmKeyMark = Decoration.mark({ class: 'cm-fm-key' })
