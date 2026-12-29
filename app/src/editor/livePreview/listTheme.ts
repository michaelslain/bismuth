// app/src/editor/livePreview/listTheme.ts
import { LIST_GUTTER, LIST_OVERHANG } from './listMetrics'
import type { ThemeSpec } from './themeSpec'

export const listTheme: ThemeSpec = {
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
    // In front of a code fence on the item's own line, a marker is one of that mono row's characters.
    '.cm-block-top .cm-bullet': {
        width: '1ch',
        'margin-left': '0',
        'padding-right': '0',
        'text-align': 'center',
    },
    // The number itself is in the face of the list's other numbers, and ends where they do.
    '.cm-fence-number': { display: 'inline-block', 'text-align': 'right', 'white-space': 'nowrap' },
    '.cm-fence-number > span': {
        'font-family': 'var(--prose-font)',
        'font-size': 'var(--prose-font-size)',
        color: 'color-mix(in srgb, var(--fg) 70%, transparent)',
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
}
