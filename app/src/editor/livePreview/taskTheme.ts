// app/src/editor/livePreview/taskTheme.ts
import { LIST_GUTTER, LIST_OVERHANG } from './listMetrics'
import { MONO_FONT } from './monoFont'
import type { ThemeSpec } from './themeSpec'

export const taskTheme: ThemeSpec = {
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
}
