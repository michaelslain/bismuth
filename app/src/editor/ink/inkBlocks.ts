// app/src/editor/ink/inkBlocks.ts
// Reads a CodeMirror view's height map and the draw fences in its document and turns them into
// what the ink overlay needs: where each fence's ink paints (`computePaintedBlocks`) and the seam
// table a new stroke is committed against (`computeSeams`). No framework imports; the view is
// only ever read.
import type { EditorView } from '@codemirror/view'
import type { Text } from '@codemirror/state'
import {
    blockFirstLine,
    drawFenceLineSet,
    type DrawBlock,
} from '../../../../core/src/drawing/drawBlocks'
import { INK_LOGICAL_W } from '../../../../core/src/drawing/model'
import { extractFrontmatterBoundary } from '../frontmatterUtils'
import type { Seam } from '../inkCommit'
import { bandLimit, type PaintedBlock } from './inkGeometry'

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

/** The 1-based line where the markdown block ending at `lastLine` BEGINS — the edge an
 *  attached fence's ink is anchored to. Used by BOTH the seam table and the paint, so the
 *  two cannot disagree about which edge a fence is stored against — and shared with the
 *  EXPORT (app/src/export/inkHtml.ts) through `blockFirstLine` for the same reason, one
 *  layer out: a second copy of this rule is how ink lands on the right words on screen and
 *  the wrong ones in the PDF. The accessor form is what lets that shared helper avoid
 *  splitting the whole document on every repaint. */
export const runFirstLine = (
    doc: Text,
    lastLine: number,
    fenceLines: Set<number>,
    frontmatterClose: number,
): number =>
    blockFirstLine(
        lastLine,
        doc.lines,
        n => doc.line(n).text,
        fenceLines,
        frontmatterClose,
    )

/** Every line covered by a draw fence, and the note's frontmatter close (0 when it has none)
 *  — the two things `runFirstLine` needs, computed once per call site. */
export function runBounds(v: EditorView, blocks: DrawBlock[]) {
    const doc = v.state.doc
    const fenceLines = drawFenceLineSet(blocks, doc.lines)
    const fm = extractFrontmatterBoundary(doc.toString())
    let frontmatterClose = 0
    if (fm) {
        const firstBody = doc.lineAt(fm.from).number
        const lastBody =
            fm.to > fm.from ? doc.lineAt(fm.to).number : firstBody - 1
        frontmatterClose = Math.min(lastBody + 1, doc.lines)
    }
    return { fenceLines, frontmatterClose }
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
 *  this same measurement. */
export function computePaintedBlocks(
    cg: ContentGeom | null,
    blocks: DrawBlock[],
): PaintedBlock[] {
    if (!cg) return []
    const doc = cg.v.state.doc
    const { fenceLines, frontmatterClose } = runBounds(cg.v, blocks)
    const out: PaintedBlock[] = []
    for (const b of blocks) {
        if (b.fromLine > doc.lines) continue
        const anchored =
            !b.standalone &&
            b.attachedToLine !== null &&
            b.attachedToLine <= doc.lines
        // lineBlockAt reads the HEIGHT MAP, which covers the whole document; coordsAtPos
        // would return null for anything outside the rendered viewport and silently snap
        // ink to 0 in a long note.
        if (anchored) {
            const first = runFirstLine(
                doc,
                b.attachedToLine!,
                fenceLines,
                frontmatterClose,
            )
            const topPx = cg.padTop + cg.v.lineBlockAt(doc.line(first).from).top
            const bottomPx =
                cg.padTop +
                cg.v.lineBlockAt(doc.line(b.attachedToLine!).from).bottom
            out.push({
                fromLine: b.fromLine,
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
    return out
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
 *  string, not from the whitespace around it. */
export function computeSeams(
    cg: ContentGeom | null,
    blocks: DrawBlock[],
): Seam[] {
    if (!cg) return []
    const { v, s, padTop } = cg
    const doc = v.state.doc
    const yOf = (top: number) => (padTop + top) / s
    const byFrom = new Map<number, DrawBlock>()
    for (const b of blocks) byFrom.set(b.fromLine, b)
    const { fenceLines, frontmatterClose } = runBounds(v, blocks)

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
        } else if (doc.lineAt(blk.from).text.trim() === '') {
            flushRun()
        } else {
            const lastLine = doc.lineAt(Math.min(blk.to, doc.length)).number
            const first = runFirstLine(
                doc,
                lastLine,
                fenceLines,
                frontmatterClose,
            )
            run = {
                y: yOf(blk.bottom),
                afterLine: lastLine,
                origin: padTop + v.lineBlockAt(doc.line(first).from).top,
                scale: s,
                standalone: false,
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
