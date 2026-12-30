// app/src/editor/ink/inkBlocks.ts
// Reads a CodeMirror view's height map and the draw fences in its document and turns them into
// what the ink overlay needs: where each fence's ink paints (`computePaintedBlocks`) and the seam
// table a new stroke is committed against (`computeSeams`). No framework imports; the view is
// only ever read.
import type { EditorView } from '@codemirror/view'
import type { Text } from '@codemirror/state'
import {
    drawFenceLineSet,
    scanDrawBlocks,
    type DrawBlock,
} from '../../../../core/src/drawing/drawBlocks'
import {
    columnEdges,
    inkBlockFirstLine,
    scanNoteInk,
    shiftDrawBlocks,
    type ColumnEdges,
} from '../../../../core/src/drawing/noteInk'
import { INK_LOGICAL_W } from '../../../../core/src/drawing/model'
import { penStrokes } from '../../../../core/src/drawing/inkPages'
import { drawnColumns, measured, propertiesOf, type DrawnColumn } from '../columnHost'
import { columnsAsWords, columnsIn } from '../columnsDoc'
import { isShown } from '../showPart'
import { shiftSeams, type Seam, type SeamColumn } from '../inkCommit'
import { bandLimit, type PaintedBlock } from './inkGeometry'

// A document is immutable, so each is scanned once: the paint reads these on every scroll frame.
const ownCache = new WeakMap<Text, DrawBlock[]>()
const edgeCache = new WeakMap<Text, ColumnEdges>()

/** The draw fences of an editor's own text, not those inside its columns. */
function ownInk(doc: Text): DrawBlock[] {
    const cached = ownCache.get(doc)
    if (cached) return cached
    const text = columnsAsWords(doc).toString()
    const found = text.includes('```draw') ? scanDrawBlocks(text) : []
    ownCache.set(doc, found)
    return found
}

function edgesOf(doc: Text): ColumnEdges {
    const cached = edgeCache.get(doc)
    if (cached) return cached
    const edges = columnEdges(columnsIn(doc).length ? [...doc.iterLines()] : [])
    edgeCache.set(doc, edges)
    return edges
}

/** Lines of `doc` above a column's text. */
const linesAbove = (doc: Text, { span }: DrawnColumn): number => doc.lineAt(span.from).number - 1

/** The line that names a column in a seam table (`SeamColumn.line`). */
function columnLine(doc: Text, column: DrawnColumn): number {
    const words = column.span.text.trimEnd()
    if (words) return linesAbove(doc, column) + words.split('\n').length
    return doc.lineAt(columnsIn(doc)[column.block]!.markers[column.column]!.from).number
}

/** Every draw fence of a note, those in its columns too, with lines counted in the note. */
export const noteInk = (doc: Text): DrawBlock[] => [
    ...ownInk(doc),
    ...columnsIn(doc).flatMap(s =>
        s.columns.flatMap(c => shiftDrawBlocks(scanNoteInk(c.text), doc.lineAt(c.from).number - 1)),
    ),
]

/** The editor view's content box in screen space: `s` is the uniform display scale
 *  (contentDOM.width / INK_LOGICAL_W), `padTop` converts height-map coordinates into the
 *  ink-logical space measured from contentDOM's border box. */
export type ContentGeom = {
    v: EditorView
    cr: DOMRect
    s: number
    padTop: number
}

/** Reads the view's live content geometry, or null before it has a width. Reading it live per
 *  paint makes scrolling correct with zero bookkeeping. */
export function contentGeomOf(v: EditorView | undefined): ContentGeom | null {
    if (!v) return null
    const cr = v.contentDOM.getBoundingClientRect()
    if (cr.width <= 0) return null
    return {
        v,
        cr,
        s: cr.width / INK_LOGICAL_W,
        padTop: v.documentTop - cr.top,
    }
}

/** Where a column's own ink-logical space sits in the space of the editor it is drawn in:
 *  `outer = own * scale + (dx, dy)`. */
type Frame = { cg: ContentGeom; dx: number; dy: number; scale: number }

function frameOf(outer: ContentGeom, column: DrawnColumn): Frame | null {
    const cg = contentGeomOf(measured(column.view))
    return cg && {
        cg,
        dx: (cg.cr.left - outer.cr.left) / outer.s,
        dy: (cg.cr.top - outer.cr.top) / outer.s,
        scale: cg.s / outer.s,
    }
}

/** What decides where a block of the text begins. */
function runBounds(v: EditorView, blocks: DrawBlock[]) {
    const { doc } = v.state
    const fenceLines = drawFenceLineSet(blocks, doc.lines)
    const fm = propertiesOf(v.state)
    let frontmatterClose = 0
    if (fm) {
        const firstBody = doc.lineAt(fm.from).number
        const lastBody =
            fm.to > fm.from ? doc.lineAt(fm.to).number : firstBody - 1
        frontmatterClose = Math.min(lastBody + 1, doc.lines)
    }
    const edges = edgesOf(doc)
    return {
        frontmatterClose,
        /** The 1-based line where the markdown block ending at `lastLine` BEGINS: the edge an
         *  attached fence's ink is anchored to. Used by BOTH the seam table and the paint, so the
         *  two cannot disagree about which edge a fence is stored against, and shared with the
         *  EXPORT (app/src/export/inkHtml.ts) through `inkBlockFirstLine` for the same reason, one
         *  layer out: a second copy of this rule is how ink lands on the right words on screen and
         *  the wrong ones in the PDF. */
        firstLine: (lastLine: number): number =>
            inkBlockFirstLine(
                lastLine,
                doc.lines,
                n => doc.line(n).text,
                fenceLines,
                frontmatterClose,
                edges,
            ),
    }
}

/** Every draw fence in the note, with the map that places its payload on screen.
 *
 *  ATTACHED fences anchor to the TOP of the block they decorate, in unscaled pixels. Top,
 *  because markdown grows downward: typing into an annotated paragraph moves its bottom by a
 *  line pitch and leaves its top alone. Pixels, because line heights do not rescale with pane
 *  width but a logical offset does. Both halves are inkCommit.ts's contract, read back.
 *
 *  STANDALONE fences have no block above to anchor to — the widget IS the block — so they
 *  use their own top in the uniform logical space, which the seam table also reports from
 *  this same measurement.
 *
 *  A drawn COLUMN is read the same way in its own space, then placed where the column is. One off
 *  screen is not drawn, and neither is its ink. */
export function computePaintedBlocks(cg: ContentGeom | null): PaintedBlock[] {
    if (!cg) return []
    const doc = cg.v.state.doc
    const blocks = ownInk(doc)
    const { firstLine } = runBounds(cg.v, blocks)
    const out: PaintedBlock[] = []
    for (const b of blocks) {
        if (b.fromLine > doc.lines) continue
        const anchored =
            !b.standalone &&
            b.attachedToLine !== null &&
            b.attachedToLine <= doc.lines
        // Ink of text that is out of view (showPart.ts). A `^id` part ends above the fence of its ink.
        if (!isShown(cg.v.state, doc.line(anchored ? b.attachedToLine! : b.fromLine).from)) continue
        // lineBlockAt reads the HEIGHT MAP, which covers the whole document; coordsAtPos
        // would return null for anything outside the rendered viewport and silently snap
        // ink to 0 in a long note.
        if (anchored) {
            const first = firstLine(b.attachedToLine!)
            const topPx = cg.padTop + cg.v.lineBlockAt(doc.line(first).from).top
            const bottomPx =
                cg.padTop +
                cg.v.lineBlockAt(doc.line(b.attachedToLine!).from).bottom
            out.push({
                fromLine: b.fromLine,
                dx: 0,
                xScale: 1,
                dy: topPx / cg.s,
                yScale: 1 / cg.s,
                strokes: b.strokes,
                limit: bandLimit(topPx / cg.s, bottomPx / cg.s),
                growsDown: false,
            })
            continue
        }
        const blk = cg.v.lineBlockAt(doc.line(b.fromLine).from)
        out.push({
            fromLine: b.fromLine,
            dx: 0,
            xScale: 1,
            dy: (cg.padTop + blk.top) / cg.s,
            yScale: 1,
            strokes: b.strokes,
            limit: bandLimit(
                (cg.padTop + blk.top) / cg.s,
                (cg.padTop + blk.bottom) / cg.s,
            ),
            growsDown: true,
        })
    }
    for (const column of drawnColumns(cg.v)) {
        if (!column.span.text.includes('```draw')) continue
        const f = frameOf(cg, column)
        const above = linesAbove(doc, column)
        const x = (n: number) => n * f!.scale + f!.dx
        const y = (n: number) => n * f!.scale + f!.dy
        for (const pb of computePaintedBlocks(f && f.cg))
            out.push({
                ...pb,
                fromLine: pb.fromLine + above,
                dx: x(pb.dx),
                xScale: pb.xScale * f!.scale,
                dy: y(pb.dy),
                yScale: pb.yScale * f!.scale,
                limit: {
                    minX: x(pb.limit.minX),
                    minY: y(pb.limit.minY),
                    maxX: x(pb.limit.maxX),
                    maxY: y(pb.limit.maxY),
                },
            })
    }
    return out
}

/** How far outside a column's box, in px, a stroke still counts as drawn in it: half the gap
 *  between two columns. */
const COLUMN_SLACK = 16

/** The tables of the columns of one drawn block. */
function columnSeams(cg: ContentGeom, block: number): SeamColumn[] {
    return drawnColumns(cg.v)
        .filter(c => c.block === block)
        .flatMap(column => {
            const f = frameOf(cg, column)
            if (!f) return []
            const own = computeSeams(f.cg)
            // Ink under a column's last words stays with them, at no height of its own: a drawing
            // that reserved some would push down the note's text under the columns.
            const last = own[own.length - 1]
            if (last && !last.standalone) last.y = Infinity
            const box = column.el.getBoundingClientRect()
            return {
                line: columnLine(cg.v.state.doc, column),
                box: {
                    minX: (box.left - cg.cr.left - COLUMN_SLACK) / cg.s,
                    minY: (box.top - cg.cr.top - COLUMN_SLACK) / cg.s,
                    maxX: (box.right - cg.cr.left + COLUMN_SLACK) / cg.s,
                    maxY: (box.bottom - cg.cr.top + COLUMN_SLACK) / cg.s,
                },
                dx: f.dx,
                dy: f.dy,
                scale: f.scale,
                seams: shiftSeams(own, linesAbove(cg.v.state.doc, column)),
            }
        })
}

/** One entry per markdown block, ascending by `y`. A block is a run of consecutive non-blank
 *  lines (blank lines separate blocks — the design's "paragraph boundaries, never line
 *  boundaries"), walked over CodeMirror's own height-map blocks so a fence already replaced
 *  by a widget counts once, at its real height.
 *
 *  FRONTMATTER IS NOT A BLOCK. A fence attached to the closing `---` is flipped to standalone
 *  by the autosave's own frontmatter normalizer within about 800ms, so ink must never be
 *  assigned to that band in the first place; leaving it out means ink drawn over the
 *  frontmatter belongs to the first real block instead. (inkCommit.ts carries the same guard
 *  as defence in depth, for a seam table built anywhere else.)
 *
 *  An ATTACHED fence contributes no band of its own — it is zero-height and the run it
 *  decorates already reports the edge its ink is stored against — but it does CLOSE that
 *  run. A STANDALONE fence is a band of its own. Which one a fence is comes from its info
 *  string, not from the whitespace around it.
 *
 *  A side by side COLUMNS block is a band of its own that carries a table per column. */
export function computeSeams(cg: ContentGeom | null): Seam[] {
    if (!cg) return []
    const { v, s, padTop } = cg
    const doc = v.state.doc
    const blocks = ownInk(doc)
    const spans = columnsIn(doc)
    const yOf = (top: number) => (padTop + top) / s
    const byFrom = new Map<number, DrawBlock>()
    for (const b of blocks) byFrom.set(b.fromLine, b)
    const { firstLine, frontmatterClose } = runBounds(v, blocks)

    const out: Seam[] = []
    let run: Seam | null = null
    const flushRun = () => {
        if (run) out.push(run)
        run = null
    }

    let pos = 0
    for (;;) {
        const blk = v.lineBlockAt(pos)
        const fromLine = doc.lineAt(blk.from).number
        const draw = byFrom.get(fromLine)
        const columns = spans.findIndex(s => s.from === blk.from)
        if (fromLine <= frontmatterClose) {
            flushRun()
        } else if (draw) {
            // ENDS the open run either way. An attached fence sits after the block it
            // decorates, so that block is finished; letting the run continue past it merged
            // the NEXT paragraph into the same band whenever no blank line separated them,
            // and a stroke drawn on paragraph A was then committed into paragraph B's fence
            // — painting correctly, but tied to the wrong block from then on.
            flushRun()
            if (draw.standalone) {
                out.push({
                    y: yOf(blk.bottom),
                    afterLine: Math.max(0, draw.fromLine - 1),
                    origin: yOf(blk.top),
                    scale: 1,
                    standalone: true,
                })
            }
        } else if (columns >= 0) {
            flushRun()
            out.push({
                y: yOf(blk.bottom),
                afterLine: doc.lineAt(spans[columns]!.to).number,
                origin: padTop + blk.top,
                scale: s,
                standalone: false,
                columns: columnSeams(cg, columns),
            })
        } else if (doc.lineAt(blk.from).text.trim() === '') {
            flushRun()
        } else {
            const lastLine = doc.lineAt(Math.min(blk.to, doc.length)).number
            const first = firstLine(lastLine)
            run = {
                y: yOf(blk.bottom),
                afterLine: lastLine,
                origin: padTop + v.lineBlockAt(doc.line(first).from).top,
                scale: s,
                standalone: false,
                row: v.defaultLineHeight / s,
            }
        }
        if (blk.to >= doc.length) break
        pos = blk.to + 1
    }
    flushRun()

    // splitStrokeAtSeams walks the table by index assuming strict ascent, and returns
    // nonsense rather than throwing for anything else. A zero-height block (an empty
    // standalone fence) can tie with its neighbour, so drop ties rather than feed it one:
    // that band's ink falls into the next band, which for a zero-height block is where it
    // visually belongs anyway.
    const ascending: Seam[] = []
    for (const seam of out) {
        if (!ascending.length || seam.y > ascending[ascending.length - 1].y) {
            ascending.push(seam)
        }
    }
    return ascending
}

/** The place in the text that the handwriting of the fence on line `fence` starts beside: where to go for it, since
 *  the fence itself is folded away and its block can be longer than the screen. Ink beside no text gives the line
 *  above its fence. Null when the note has no line `fence`. */
export function placeBesideInk(v: EditorView, fence: number): number | null {
    const { doc } = v.state
    if (fence > doc.lines) return null
    const block = ownInk(doc).find(b => b.fromLine === fence)
    const strokes = penStrokes(block?.strokes ?? [])
    if (!block || block.standalone || block.attachedToLine === null || !strokes.length)
        return doc.line(Math.max(1, fence - 1)).from
    const last = doc.line(block.attachedToLine)
    const top = v.lineBlockAt(doc.line(runBounds(v, ownInk(doc)).firstLine(last.number)).from).top
    let inkTop = Infinity
    for (const s of strokes) for (let i = 1; i < s.pts.length; i += 3) inkTop = Math.min(inkTop, s.pts[i]!)
    const y = top + Math.max(0, inkTop)
    const beside = v.lineBlockAtHeight(y)
    const line = doc.lineAt(beside.from)
    if (line.number > last.number) return last.from
    // a table is one block over many lines, with no place inside it to go to
    if (beside.to > line.to || !beside.height) return line.from
    // one long line wraps over many rows, evenly enough to find the row by its height
    return line.from + Math.floor(Math.min(1, Math.max(0, (y - beside.top) / beside.height)) * line.length)
}
