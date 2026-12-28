// app/src/editor/livePreview/tableTheme.ts
import { MONO_FONT } from './monoFont'
import type { ThemeSpec } from './themeSpec'

export const tableTheme: ThemeSpec = {
    // Raw (active) table source — monospace pipes for structural / power edits (#25). The
    // serializer column-pads every row to align the pipes in a monospace column view, but the
    // editor runs with line-wrapping (`white-space: pre-wrap`), so a table wider than the pane
    // SOFT-WRAPS mid-row and the alignment collapses into a jumble ("looks fucked as hell").
    // Force `white-space: pre` on the revealed source lines so each row stays on ONE line and the
    // padded columns actually line up; `overflow-x: auto` lets a too-wide row scroll instead of
    // clipping. A table that fits the pane is unaffected (no wrap needed either way). Sideways
    // only, like `.cm-table-scroll` below: a vertical wheel over a source row scrolls the note.
    '.cm-table': {
        'font-family': MONO_FONT,
        'white-space': 'pre',
        'overflow-x': 'auto',
        'overflow-y': 'hidden',
        'overscroll-behavior-y': 'auto',
    },
    // Rendered editable table (the block-replace widget). Cells are contenteditable.
    // The vertical spacing lives on the OUTER `.cm-table-block` as PADDING, not as a margin
    // on the wrap: CodeMirror measures a block widget's height with getBoundingClientRect,
    // which excludes margins (see measureVisibleLineHeights in @codemirror/view). A margin
    // here would be left out of CM's height model, compressing every line below the table by
    // ~one line, so a click/keystroke under the table landed (and drew the caret) one line
    // too low. Padding is inside the measured box, so the model matches the real layout.
    '.cm-table-block': { padding: '0.6em 0 1.4em 0' },
    // `fit-content` so the wrap hugs the table — the hover toolbar then aligns to the
    // table's top-right corner instead of floating off in the full-width line box.
    // `--cm-td-lh` is the ONE cell line-height, inherited by the display cells, the empty-cell
    // placeholder (`.cm-td-ph` in global.css's CodeMirror theming section), AND the nested in-cell editor (cellEditor.ts `.cm-scroller`)
    // — so the EDIT face and the DISPLAY face share an identical line box and nothing jumps on blur
    // (#62). Compact (always-on) drops it to 1.3 below.
    '.cm-table-wrap': {
        position: 'relative',
        width: 'fit-content',
        'max-width': '100%',
        '--cm-td-lh': '1.5',
    },
    // The cells' grid, padding, alignment and wrapping are the shared markdown table's
    // (ui/table/typeTable.ts + global.css's "Markdown tables" section), so a table in a note is
    // the table a chat message shows: typed `+ - | =` edges, never a `border`. Only what the
    // editable widget adds lives here: a floor width so an empty column stays clickable. The cell
    // line-height is the shared rule's `var(--cm-td-lh)`, set on the wrap below.
    '.cm-table-rendered': {
        'table-layout': 'auto',
    },
    '.cm-table-rendered th, .cm-table-rendered td': {
        'min-width': '2.5em',
    },
    // Inline markdown rendered INSIDE a cell's display face (see cellBlockRender.ts).
    // `marked` emits native <code>/<a>/<del>; mirror the prose inline-mark styling so a
    // cell looks the same as the same marks elsewhere in the editor. <strong>/<em> use
    // the browser defaults (bold / italic), and wikilinks reuse the `.cm-wikilink` rule.
    // The cell <code> shares the `.cm-inline-code` rule above (identical styling).
    '.cm-table-rendered a': {
        color: 'var(--accent)',
        'text-decoration': 'none',
        'border-bottom': '1px solid var(--accent-soft)',
    },
    '.cm-table-rendered del': { opacity: '0.7' },
    // The cell takes an accent wash while its nested editor (cellEditor.ts) holds focus — a wash,
    // not a ring, because a ring would draw a second box inside the typed `+ - | =` grid.
    // `:focus-within` because focus lands on the mounted editor's contentDOM, not the <td> itself.
    '.cm-td:focus, .cm-td:focus-within': {
        outline: 'none',
        background: 'color-mix(in srgb, var(--accent) 7%, transparent)',
    },
    // `+` edge strips: an add-column strip just off the right edge and an add-row strip just below
    // the bottom edge. Each is a bare `+` in the grid's own ink and face — no box, since the table
    // is typed, not drawn — that appears on table hover and takes the accent under the pointer.
    // The strip is the hit area; only its glyph paints.
    '.cm-table-edge': {
        position: 'absolute',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        padding: '0',
        color: 'var(--faint)',
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
        'font-family': 'var(--ui-font-stack)',
        'font-size': 'var(--fs-ui)',
        'line-height': '1',
        opacity: '0',
        transition: 'opacity var(--dur), color var(--dur)',
    },
    '.cm-table-wrap:hover .cm-table-edge': { opacity: '1' },
    '.cm-table-edge:hover': { color: 'var(--accent)' },
    // Add-column: full-height strip off the right edge. Add-row: full-width strip under it.
    '.cm-table-add-col': {
        top: '0',
        bottom: '0',
        right: '-1.2ch',
        width: '1.6ch',
    },
    '.cm-table-add-row': {
        left: '0',
        right: '0',
        bottom: '-0.6em',
        height: '1.2em',
    },
    // Drag-to-resize: an absolutely-positioned overlay of wide hit strips centered on each
    // COLUMN border (column WIDTH only — row height is auto, #52). Each strip contains a visible
    // 3px grip line so users can discover and grab it; the grip brightens on hover and stays solid
    // while dragging (#62).
    '.cm-table-overlay': {
        position: 'absolute',
        top: '0',
        right: '0',
        bottom: '0',
        left: '0',
        'pointer-events': 'none',
        'z-index': '4',
    },
    '.cm-col-resize': {
        position: 'absolute',
        width: '18px',
        transform: 'translateX(-50%)',
        cursor: 'col-resize',
        'pointer-events': 'auto',
    },
    // A read-only table's text is there to select, so the strip stays inside the cell padding and
    // never covers a cell's first letter.
    '.cm-table-readonly .cm-col-resize': { width: '9px' },
    // The grip is a FULL-HEIGHT, 1px accent line sitting exactly on the column's `|`, shown only
    // while the pointer is on its hit strip or dragging it. At rest, and on plain table hover, it
    // is transparent: the typed `|` already marks every boundary, and a grip there too drew each
    // border twice.
    '.cm-col-resize-grip': {
        position: 'absolute',
        top: '0',
        height: '100%',
        left: '50%',
        width: '1px',
        transform: 'translateX(-50%)',
        background: 'transparent',
        transition: 'background var(--dur) var(--ease)',
    },
    '.cm-col-resize:hover .cm-col-resize-grip, .cm-col-resize--dragging .cm-col-resize-grip':
        { background: 'var(--accent)' },
    // ── #62 compact density: a tighter line-height ──────────────────────────────────────────────
    // Set the shared line-height on the WRAP (compact class rides the wrap) so it flows to BOTH
    // faces + the placeholder via `--cm-td-lh` — never on the display cells alone, or the edit face
    // would keep the 1.5 default and the cell would shrink on blur (the #62 regression). The
    // compound `.cm-table-wrap.cm-table-compact` (higher specificity) wins the var over the plain
    // `.cm-table-wrap` default regardless of source order.
    '.cm-table-wrap.cm-table-compact': { '--cm-td-lh': '1.3' },
    // The scroll box that holds the <table>: a table whose narrowest layout is wider than the note
    // scrolls sideways here instead of spilling under the `+` edge bars — the frame a chat
    // message gives the same table (ui/table/MarkdownTable.module.css). INFINITY mode (below) widens
    // the table to one line per cell and scrolls it the same way. Its padding is the typed grid's
    // overhang (each cell's `+ - | =` sits half a corner tile outside the cell), so the edges
    // stay inside the box it clips to.
    // It scrolls sideways only. `overflow-x: auto` alone computes `overflow-y` to `auto`, and
    // global.css's app-wide `overscroll-behavior: none` then stops a vertical wheel at this box
    // instead of handing it to the note — the note would not scroll while the pointer sat over
    // a table. `overflow-y: hidden` + `overscroll-behavior-y: auto` pass it up.
    '.cm-table-scroll': {
        width: 'fit-content',
        'max-width': '100%',
        'overflow-x': 'auto',
        'overflow-y': 'hidden',
        'overscroll-behavior-y': 'auto',
        'box-sizing': 'border-box',
        padding:
            'calc(var(--ascii-tile-h, 1.5em) / 2) calc(var(--ascii-corner-w, 1ch) / 2)',
    },
    // ── #62 infinity extend: the INNER scroll box scrolls horizontally and the table takes its
    //    natural content width (cells stop wrapping) instead of squashing columns to page width.
    //    Only the inner box clips — the wrap keeps the toolbar + `+` edge bars visible.
    '.cm-table-infinity.cm-table-wrap': { width: '100%' },
    '.cm-table-infinity .cm-table-rendered': {
        width: 'max-content',
        'table-layout': 'auto',
    },
    '.cm-table-infinity .cm-td': { 'white-space': 'nowrap' },
    // Once a person drags a column to a width, the column keeps that width in ∞ mode too, and a
    // one-line cell would paint straight across its neighbours: there the cells wrap inside the
    // dragged widths (global.css breaks an over-long word in a fixed column).
    '.cm-table-infinity .cm-table-rendered[data-fixed-columns] .cm-td': {
        'white-space': 'normal',
    },
    '.cm-table-infinity .cm-td[data-editing="1"]': {
        'white-space': 'pre-wrap',
    },
    // ── #62 hover toolbar (top-right): the ∞ toggle ─────────────────────────────────────────────
    '.cm-table-toolbar': {
        position: 'absolute',
        top: '-1.2em',
        right: '0',
        display: 'flex',
        gap: '1ch',
        opacity: '0',
        transition: 'opacity var(--dur)',
        'z-index': '5',
    },
    '.cm-table-wrap:hover .cm-table-toolbar': { opacity: '1' },
    // An extended wrap is stretched to the page width, so the toolbar's right:0 would float
    // away from a narrow table at the editor's right edge: anchor it over the table's top-left.
    '.cm-table-infinity .cm-table-toolbar': { right: 'auto', left: '0' },
    // A toggle that is ON stays visible at rest: an extended table shows `[∞]` without a hover,
    // so its state is readable. Keyboard focus inside the toolbar reveals it too.
    '.cm-table-toolbar:focus-within, .cm-table-toolbar:has([aria-pressed="true"])':
        {
            opacity: '1',
        },
    // An icon-only toggle (`∞`). THIRD-PARTY-DOM EXEMPTION (tableWidget.ts builds it as raw DOM
    // inside a CodeMirror widget): it MIRRORS IconButton's `unselected`/`selected` recipe in
    // ui/Button.module.css + ui/IconBrackets.module.css with the same tokens: off is the bare
    // glyph in --text-muted (--fg under the pointer), on is `[∞]` in --accent; no box, no fill.
    // The brackets are generated (`'[' / ''` keeps them out of the accessible name), outer
    // bearing pulled in so the box edge is the ink edge, and laid out but unpainted when off
    // (IconBrackets' `reserved`) so the flip moves nothing. The glyph is text in the brackets'
    // own font and size, so IconBrackets' SVG trim/lift does not apply. Hook: `aria-pressed`.
    '.cm-table-tool': {
        display: 'flex',
        'align-items': 'center',
        padding: '0',
        cursor: 'pointer',
        color: 'var(--text-muted)',
        background: 'transparent',
        border: 'none',
        outline: 'none',
        'font-family': 'var(--ui-font-stack)',
        'font-size': 'var(--fs-ui)',
        'line-height': '1',
        transition: 'color var(--dur)',
    },
    '.cm-table-tool::before': {
        content: "'[' / ''",
        'margin-left': '-0.175em',
        visibility: 'hidden',
    },
    '.cm-table-tool::after': {
        content: "']' / ''",
        'margin-right': '-0.175em',
        visibility: 'hidden',
    },
    '.cm-table-tool:hover': { color: 'var(--fg)' },
    '.cm-table-tool[aria-pressed="true"]': { color: 'var(--accent)' },
    '.cm-table-tool[aria-pressed="true"]::before, .cm-table-tool[aria-pressed="true"]::after':
        { visibility: 'visible' },
    // ── #62 shift-click selected cells + merged (spanned) anchor cell ──────────────────────────
    '.cm-td.cm-td-selected': {
        background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
    },
    // ── #69 drag-to-reorder grips: the standard 2×3-dot grip icon (Lucide grip-horizontal above a
    //    column / grip-vertical at a row's left edge), invisible by default and revealed ONLY for the
    //    hovered or selected column/row (the `--show` class, toggled per-column/row in tableWidget.ts)
    //    — no more every-grip-on-any-hover clutter. The inline SVG paints in `currentColor`.
    '.cm-col-drag, .cm-row-drag': {
        position: 'absolute',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        cursor: 'grab',
        'pointer-events': 'auto',
        color: 'var(--faint)',
        opacity: '0',
        transition: 'opacity var(--dur), color var(--dur)',
    },
    '.cm-col-drag': {
        width: '1.7em',
        height: '0.95em',
        transform: 'translate(-50%, -1em)',
    },
    '.cm-row-drag': {
        width: '0.95em',
        height: '1.7em',
        transform: 'translate(-1em, -50%)',
    },
    '.cm-col-drag svg, .cm-row-drag svg': {
        width: '100%',
        height: '100%',
        display: 'block',
    },
    '.cm-col-drag--show, .cm-row-drag--show': { opacity: '0.8' },
    '.cm-col-drag:hover, .cm-row-drag:hover': {
        opacity: '1',
        color: 'var(--accent)',
    },
    '.cm-table-reordering .cm-col-drag--show, .cm-table-reordering .cm-row-drag--show':
        { opacity: '1' },
    '.cm-table-drop-line': {
        position: 'absolute',
        background: 'var(--accent)',
        'border-radius': '2px',
        'z-index': '6',
        'pointer-events': 'none',
    },
    // #69 smoothness: while a column/row is being drag-reordered, tint every cell of that track so
    // the drag reads as a real object moving into a slot (a visual swap), not just a thin line. The
    // `--drag-col` / `--drag-row` classes are toggled on the track's cells for the drag's duration.
    '.cm-td.cm-td-drag-col, .cm-td.cm-td-drag-row': {
        background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
        transition: 'background 90ms',
    },
}
