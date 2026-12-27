// app/src/ui/ascii/cellEdgesMount.ts
// A typed cell's edges in markup built as a string (an export's calendar): the string holds a
// mount naming the edges, and typeCellEdges.ts draws the app's AsciiCellEdges into it. A document
// nobody types keeps the mount empty, for its own stylesheet to rule (export/calendarCss.ts). Pure.
import type { AsciiEdge } from './AsciiCellEdges'

export const CELL_EDGES_ATTR = 'data-cell-edges'
export const CELL_HEAVY_ATTR = 'data-cell-heavy'

/** The mount of one cell's edges; `heavyBottom` types the bottom `=`. Its host is `position: relative`. */
export const cellEdgesHtml = (edges: AsciiEdge[], heavyBottom = false): string =>
    `<span class="exp-cell-edges" data-table-edges ${CELL_EDGES_ATTR}="${edges.join(' ')}"${heavyBottom ? ` ${CELL_HEAVY_ATTR}="bottom"` : ''}></span>`
