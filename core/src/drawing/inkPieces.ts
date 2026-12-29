// Handwriting beside several paragraphs of a note is stored in pieces: each stroke is cut where it crosses from
// one block to the next, and each piece goes in the fence of its own block, measured from that block's top
// (app/src/editor/inkCommit.ts). A piece alone is half letters, so reading ink starts by putting them together.
import type { DrawBlock } from './drawBlocks'
import { penStrokes } from './inkPages'
import type { Stroke } from './model'

export type InkPiecesJoined = {
    /** The strokes in the space of the first piece. */
    strokes: Stroke[]
    /** The fences they came from, in order. */
    blocks: DrawBlock[]
}

type Cut = {
    /** How far down the lower ink moves to continue the upper. */
    gap: number
    /** The strokes it was cut through, by their place in the upper and in the lower fence. */
    through: { upper: number; lower: number }[]
}

/** Both ends of every stroke, each named by what the two halves of a cut share. */
const endsOf = (strokes: readonly Stroke[]): { stroke: number; y: number; name: string }[] =>
    strokes.flatMap((s, stroke) =>
        [s.pts.slice(0, 3), s.pts.slice(-3)].map(([x, y, pressure]) => ({ stroke, y: y!, name: [x, pressure, s.w, s.c].join() })),
    )

/** Where strokes were cut between two fences, or null when none was. */
function cutBetween(upper: readonly Stroke[], lower: readonly Stroke[]): Cut | null {
    const below = endsOf(lower)
    // a cut is made where the block above ends, so it starts the ink of the lower one, at its top or higher
    const top = lower.reduce((least, s) => s.pts.reduce((a, v, i) => (i % 3 === 1 ? Math.min(a, v) : a), least), Infinity)
    if (top > 0) return null
    const named = new Map<string, number>()
    for (const e of below) if (e.y === top) named.set(e.name, e.stroke)
    // the upper block may have grown since, with ink lower down: the height most of the strokes share is the cut.
    // Above the lowest ink one stroke is no proof: with a mouse, separate strokes often start alike
    const byHeight = new Map<number, Cut['through']>()
    for (const e of endsOf(upper)) {
        const stroke = named.get(e.name)
        if (stroke !== undefined) byHeight.set(e.y, [...(byHeight.get(e.y) ?? []), { upper: e.stroke, lower: stroke }])
    }
    let best: Cut | null = null
    const bottom = upper.reduce((most, s) => s.pts.reduce((a, v, i) => (i % 3 === 1 ? Math.max(a, v) : a), most), -Infinity)
    for (const [y, through] of byHeight) {
        if (y < bottom && through.length < 2) continue
        if (!best || through.length > best.through.length || (through.length === best.through.length && y - top > best.gap))
            best = { gap: y - top, through }
    }
    return best
}

/** One stroke alone that runs on through a whole block is a line drawn down the margin, not writing: what it
 *  passes stays apart, each remark beside its own block. */
function isMarginLine(cut: Cut, before: Cut | null | undefined, after: Cut | null | undefined): boolean {
    const alone = (c: Cut | null | undefined) => (c?.through.length === 1 ? c.through[0] : undefined)
    const only = alone(cut)
    if (!only) return false
    return alone(before)?.lower === only.upper || alone(after)?.upper === only.lower
}

const down = (s: Stroke, by: number): Stroke => ({ ...s, pts: s.pts.map((v, i) => (i % 3 === 1 ? v + by : v)) })

/** The handwriting of a note's draw fences, those that hold pieces of the same writing as one. */
export function joinInkPieces(blocks: readonly DrawBlock[]): InkPiecesJoined[] {
    const chain: { block: DrawBlock; strokes: Stroke[]; cut: Cut | null }[] = []
    const alone: InkPiecesJoined[] = []
    for (const block of blocks) {
        const strokes = penStrokes(block.strokes)
        if (!strokes.length) continue
        const above = chain.at(-1)
        const cut = above ? cutBetween(above.strokes, strokes) : null
        // a drawing of its own holds the rest of writing that ran off the last paragraph; one that holds none
        // is no part of the writing beside it
        if (block.standalone && !cut) alone.push({ strokes, blocks: [block] })
        else chain.push({ block, strokes, cut })
    }
    const joined: InkPiecesJoined[] = []
    let moved = 0
    chain.forEach(({ block, strokes, cut }, i) => {
        const open = joined.at(-1)
        if (open && cut && !isMarginLine(cut, chain[i - 1]?.cut, chain[i + 1]?.cut)) {
            moved += cut.gap
            open.blocks.push(block)
            open.strokes.push(...strokes.map(s => down(s, moved)))
        } else {
            moved = 0
            joined.push({ strokes: [...strokes], blocks: [block] })
        }
    })
    return [...joined, ...alone].sort((a, b) => a.blocks[0]!.fromLine - b.blocks[0]!.fromLine)
}
