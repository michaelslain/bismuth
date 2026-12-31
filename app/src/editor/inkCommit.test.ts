// app/src/editor/inkCommit.test.ts
//
// planCommitStrokes is the whole "a stroke becomes markdown" step, and it is pure text-to-text, so
// everything that matters about it can be pinned headlessly: which fence a piece lands in,
// WHERE inside that fence it lands (the coordinate rebasing that makes ink follow its text),
// and that the prose comes back byte-identical when the fences are stripped again.
//
// The geometry assertions are the point. Fence COUNTS pass for a commit that stores every
// stroke at the wrong offset, which is exactly the failure a user would see as "my drawing is
// nowhere near the words" — so most tests below read the decoded stroke back and check numbers.
import { describe, expect, test } from 'bun:test'
import {
    DEFAULT_STANDALONE_PAD,
    planCommitStrokes,
    planErase,
    planReorder,
    planStrokeEdit,
    resolveStrokeIndex,
    type Plan,
    type Seam,
    type StrokeRef,
} from './inkCommit'
import { ChangeSet, Text } from '@codemirror/state'
import { remapSeams } from './inkRemap'
import { planSessionText } from './ink/inkSession'
import { scaleStrokes, translateStrokes } from '../drawing/lasso'
import { STANDALONE_PAD } from './drawBlock'
import { standaloneHeight } from './drawBlockGeometry'
import type { DrawBlock } from '../../../core/src/drawing/drawBlocks'
import { encodeStrokes } from '../../../core/src/drawing/inkCodec'
import type { Stroke } from '../../../core/src/drawing/model'
import {
    insertDrawBlock,
    scanDrawBlocks,
    writeDrawBlock,
} from '../../../core/src/drawing/drawBlocks'

import { closeDrawings, codeAtEnds, editColumn, keepsWords, openCode, readsNoWorse, scanNoteInk } from '../../../core/src/drawing/noteInk'
import { findColumns, writeColumns } from '../../../core/src/noteColumns'

function removeDrawBlock(text: string, block: DrawBlock): string {
    const lines = text.split('\n')
    let openIdx = block.fromLine - 1
    const closeIdx = block.toLine - 1

    // A standalone fence is preceded by a blank line that exists only to separate it from
    // the previous block. Deleting the fence but not that blank line leaves it stacked
    // against whatever blank line follows the fence, doubling the separator. Swallow it too
    // so removal restores exactly one blank line, matching the attached case (which never had
    // a leading blank to begin with).
    if (block.standalone && openIdx > 0 && lines[openIdx - 1].trim() === '') {
        openIdx -= 1
    }

    const before = lines.slice(0, openIdx)
    const after = lines.slice(closeIdx + 1)
    return [...before, ...after].join('\n')
}

const doc = 'First paragraph.\n\nSecond paragraph.\n'

// The two paragraphs, described the way InkOverlay's seam table describes them: each block ends
// at `y` (ink-logical, the cut line) and stores its attached ink against its own TOP in unscaled
// pixels (`origin`), reached by multiplying a logical y by the live content `scale`. SCALE 2 is
// chosen so every expected number below can be read off by hand.
const SCALE = 2
const seams: Seam[] = [
    { y: 100, afterLine: 1, origin: 10, scale: SCALE, standalone: false },
    { y: 200, afterLine: 3, origin: 150, scale: SCALE, standalone: false },
]
/** What an attached band stores for a logical y, per the contract. */
const stored = (yLogical: number, seam: Seam) =>
    Math.round(yLogical * seam.scale! - seam.origin!)

const pen = (pts: number[]): Stroke => ({ t: 'pen', c: 'fg', w: 5, pts })

/** Every y in a decoded stroke, in the order they were drawn. */
const ys = (s: Stroke): number[] => s.pts.filter((_, i) => i % 3 === 1)
const xs = (s: Stroke): number[] => s.pts.filter((_, i) => i % 3 === 0)

/** Unwrap a plan that must have applied. Throws with the REASON when it did not, so a
 *  regression reads as "plan did not apply: fence-gone" rather than as a mystery undefined —
 *  which is the same property the plans themselves now have and the reason they have it. */
const applied = (plan: Plan): string => {
    if (!plan.ok) throw new Error(`plan did not apply: ${plan.reason}`)
    return plan.text
}

/** planStrokeEdit for the geometry tests, which are all about WHERE the ink ended up and take
 *  it as given that the edit landed. The contract test at the end of that describe asserts the
 *  failure shapes directly. */
const edited = (...args: Parameters<typeof planStrokeEdit>): string =>
    applied(planStrokeEdit(...args))

/** Strip every ```draw fence back out, bottom-up so earlier line numbers stay valid. What
 *  survives is what planCommitStrokes promised not to touch. */
function stripFences(text: string): string {
    let out = text
    for (;;) {
        const blocks = scanDrawBlocks(out)
        if (!blocks.length) return out
        out = removeDrawBlock(out, blocks[blocks.length - 1])
    }
}

describe('planCommitStrokes — which fence a piece lands in', () => {
    test('a stroke inside one block creates one fence attached to it', () => {
        const out = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        const blocks = scanDrawBlocks(out)
        expect(blocks).toHaveLength(1)
        expect(blocks[0].attachedToLine).toBe(1)
    })

    test('a stroke crossing a seam writes two fences', () => {
        const out = planCommitStrokes(doc, [pen([10, 50, 180, 10, 150, 180])], seams)
        expect(scanDrawBlocks(out)).toHaveLength(2)
    })

    // The line-shift trap: inserting a fence for the FIRST block adds three lines, so the second
    // block's `afterLine` of 3 no longer points at "Second paragraph." planCommitStrokes writes
    // bottom-up for exactly this reason. Checking only the fence COUNT is not enough here — this
    // pins that each fence hangs off the right prose line.
    test('both fences attach to the prose line they belong to, not a shifted one', () => {
        const out = planCommitStrokes(doc, [pen([10, 50, 180, 10, 150, 180])], seams)
        const lines = out.split('\n')
        const blocks = scanDrawBlocks(out)
        expect(blocks.map(b => b.attachedToLine)).toEqual([1, 6])
        expect(lines[blocks[0].attachedToLine! - 1]).toBe('First paragraph.')
        expect(lines[blocks[1].attachedToLine! - 1]).toBe('Second paragraph.')
    })

    test('committing twice into the same block appends rather than replaces', () => {
        const a = pen([10, 20, 180, 20, 40, 180])
        const b = pen([30, 20, 180, 40, 40, 180])
        const out = planCommitStrokes(planCommitStrokes(doc, [a], seams), [b], seams)
        const blocks = scanDrawBlocks(out)
        expect(blocks).toHaveLength(1)
        expect(blocks[0].strokes).toHaveLength(2)
        // …and the FIRST stroke survives the append intact, which "length 2" alone would not say.
        expect(xs(blocks[0].strokes[0])).toEqual([10, 20])
        expect(xs(blocks[0].strokes[1])).toEqual([30, 40])
    })

    test('a stroke below every seam lands in a standalone fence at the end', () => {
        const out = planCommitStrokes(doc, [pen([10, 400, 180, 20, 430, 180])], seams)
        const blocks = scanDrawBlocks(out)
        expect(blocks).toHaveLength(1)
        expect(blocks[0].attachedToLine).toBeNull()
        expect(blocks[0].fromLine).toBeGreaterThan(3)
    })

    test('with no seams at all everything is the trailing band', () => {
        const out = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], [])
        expect(scanDrawBlocks(out)).toHaveLength(1)
    })

    // A composed contract rather than a single branch: planCommitStrokes's own length guard is an early
    // out, and splitStrokeAtSeams independently drops any piece left with fewer than two points.
    // Removing EITHER leaves this passing; removing both does not. Pinned anyway, because "a
    // stray tap must not edit the note" is the behaviour, not the branch.
    test('a stroke with fewer than two points writes nothing', () => {
        expect(planCommitStrokes(doc, [pen([10, 20, 180])], seams)).toBe(doc)
        expect(planCommitStrokes(doc, [pen([])], seams)).toBe(doc)
    })

    // A whole debounced drawing session goes in as ONE call, and every stroke in it was measured
    // against the SAME seam table (nothing was dispatched between them). Writing them one at a
    // time top-down is a shipped bug this exists to prevent: the first fence adds three lines,
    // and the second stroke's `afterLine: 3` then points at the payload of the first fence
    // instead of at "Second paragraph."
    test('several strokes in one flush each land in their own block', () => {
        const out = planCommitStrokes(
            doc,
            [
                pen([10, 20, 180, 20, 40, 180]),
                pen([10, 150, 180, 20, 170, 180]),
            ],
            seams,
        )
        const lines = out.split('\n')
        const blocks = scanDrawBlocks(out)
        expect(blocks).toHaveLength(2)
        expect(lines[blocks[0].attachedToLine! - 1]).toBe('First paragraph.')
        expect(lines[blocks[1].attachedToLine! - 1]).toBe('Second paragraph.')
        expect(ys(blocks[0].strokes[0])).toEqual([
            stored(20, seams[0]),
            stored(40, seams[0]),
        ])
        expect(ys(blocks[1].strokes[0])).toEqual([
            stored(150, seams[1]),
            stored(170, seams[1]),
        ])
    })

    test('several strokes into one block keep the order they were drawn', () => {
        const out = planCommitStrokes(
            doc,
            [
                pen([10, 20, 180, 20, 40, 180]),
                pen([30, 20, 180, 40, 40, 180]),
            ],
            seams,
        )
        const [b] = scanDrawBlocks(out)
        expect(b.strokes.map(xs)).toEqual([
            [10, 20],
            [30, 40],
        ])
    })
})

// ── The trailing band, which is where a whole SKETCH goes ────────────────────────────────────
// Drawing several strokes in blank space is the feature's headline case: "a block with ink and
// no text is a drawing." It is also the one place where writing piece-by-piece re-derived the
// insertion point from an already-mutated document, so each stroke created a fence of its own
// and was independently re-normalized. Five strokes forming a house came out as five drawings
// reserving 500px for 160px of ink. Everything below is that case.
describe('planCommitStrokes — a multi-stroke drawing in blank space', () => {
    const sketch = [
        pen([100, 400, 180, 200, 400, 180]),
        pen([100, 480, 180, 200, 480, 180]),
        pen([150, 560, 180, 250, 560, 180]),
    ]

    test('becomes ONE standalone fence, not one per stroke', () => {
        const out = planCommitStrokes(doc, sketch, seams)
        const blocks = scanDrawBlocks(out)
        expect(blocks).toHaveLength(1)
        expect(blocks[0].attachedToLine).toBeNull()
        expect(blocks[0].strokes).toHaveLength(3)
    })

    // The GROUP is anchored, not each stroke: the sketch keeps its internal geometry, and the
    // whole of it keeps its real distance below the block boundary above (seams[1], at y=200).
    // Anchoring per stroke would flatten every stroke onto that boundary and destroy the drawing.
    test('keeps its internal geometry and anchors the group once', () => {
        const [b] = scanDrawBlocks(planCommitStrokes(doc, sketch, seams))
        expect(b.strokes.map(ys)).toEqual([
            [400 - seams[1].y, 400 - seams[1].y],
            [480 - seams[1].y, 480 - seams[1].y],
            [560 - seams[1].y, 560 - seams[1].y],
        ])
        expect(b.strokes.map(xs)).toEqual([
            [100, 200],
            [100, 200],
            [150, 250],
        ])
    })

    // The widget top is the boundary, so the box has to reach from there all the way past the
    // ink — not just around it. Reserving only the sketch's own span would leave the drawing
    // hanging 200px below its own box, and the text after it would ride up over the ink.
    test('reserves from the boundary above down to a pad past the ink', () => {
        const [b] = scanDrawBlocks(planCommitStrokes(doc, sketch, seams))
        expect(standaloneHeight(b.strokes, DEFAULT_STANDALONE_PAD)).toBe(
            560 - seams[1].y + DEFAULT_STANDALONE_PAD,
        )
    })

    // Whether the note ends with a newline no longer changes anything: the trailing band is a
    // DRAWING because that is what the band says, not because of what whitespace happens to
    // precede the insertion point. The bug shape here was the first piece inserting one way and
    // every later one then re-deriving the insertion point from the grown text and going the
    // other, so a sketch came apart into differently-moded fences.
    test('is one standalone drawing whether or not the note ends with a newline', () => {
        const tight = 'First paragraph.\n\nSecond paragraph.'
        for (const text of [doc, tight]) {
            const blocks = scanDrawBlocks(planCommitStrokes(text, sketch, seams))
            expect(blocks).toHaveLength(1)
            expect(blocks[0].standalone).toBe(true)
            expect(blocks[0].strokes).toHaveLength(3)
            expect(ys(blocks[0].strokes[0])).toEqual([
                400 - seams[1].y,
                400 - seams[1].y,
            ])
        }
    })

    test('leaves the prose alone in both shapes', () => {
        expect(stripFences(planCommitStrokes(doc, sketch, seams))).toBe(doc)
        const tight = 'First paragraph.\n\nSecond paragraph.'
        expect(stripFences(planCommitStrokes(tight, sketch, seams))).toBe(tight)
    })
})

// ── "the block transition is not seamless, and blocks are visible" ───────────────────────────
// The user's own words, drawing freely across a real note. Two separate arithmetic faults, both
// of them normalization applied to ink that had a real edge to measure against:
//
//   - a stroke crossing out of a paragraph came apart at the seam, because the lower half was
//     re-seated `pad` below a widget top instead of continuing from the seam it was cut at;
//   - a sketch made of several sessions stacked into consecutive drawings, each normalized to
//     its own pad and each reserving another pad below its ink.
//
// One paragraph, ending at CUT_Y. `origin`/`scale` are non-trivial on purpose: an assertion that
// only holds when both halves of the attached transform are applied is the assertion that
// catches a half-done fix.
const CUT_Y = 60
const cutDoc = 'A paragraph.\n'
const cutSeams: Seam[] = [
    { y: CUT_Y, afterLine: 1, origin: 10, scale: SCALE, standalone: false },
]

/** A vertical stroke from `from` to `to` in absolute capture coordinates, a point every 10. */
const vert = (from: number, to: number, x = 100): Stroke => {
    const pts: number[] = []
    for (let y = from; y <= to; y += 10) pts.push(x, y, 180)
    return pen(pts)
}

const top = (s: Stroke) => Math.min(...ys(s))
const bottom = (s: Stroke) => Math.max(...ys(s))

/** Undo an attached band's transform: `stored = y * scale - origin`, so this reads a stored y
 *  back as the absolute ink-logical coordinate it was captured at. */
const absolute = (stored: number, seam: Seam) =>
    (stored + seam.origin!) / seam.scale!

describe('planCommitStrokes — a stroke cut at a seam stays contiguous', () => {
    const cut = () => planCommitStrokes(cutDoc, [vert(5, 205)], cutSeams)

    test('the continuation stores its offset from the SEAM, not from a pad', () => {
        const drawing = scanDrawBlocks(cut()).find(b => b.standalone)!
        // The cut point is at CUT_Y and the widget's top IS the seam, so the piece starts at 0
        // and every later point keeps its own distance below it.
        expect(ys(drawing.strokes[0])).toEqual([
            0, 5, 15, 25, 35, 45, 55, 65, 75, 85, 95, 105, 115, 125, 135, 145,
        ])
    })

    test('the two halves meet: the same absolute y, read out of both frames', () => {
        const blocks = scanDrawBlocks(cut())
        const attached = blocks.find(b => !b.standalone)!
        const drawing = blocks.find(b => b.standalone)!
        // Each half is stored against its own band's anchor, so the seam point reads as a
        // different NUMBER in each fence. Undoing each transform has to land on the same y:
        // the attached half in pixels below its block top, the drawing in logical units below
        // its widget top — which is the seam itself.
        expect(absolute(bottom(attached.strokes[0]), cutSeams[0])).toBe(CUT_Y)
        expect(top(drawing.strokes[0]) + CUT_Y).toBe(CUT_Y)
    })

    // The arithmetic above only holds if the widget really does begin at the seam, and that is a
    // question about WHERE THE FENCE WAS WRITTEN. Appended at the end of the note instead, the
    // drawing starts a blank line's height lower and the halves are torn by exactly that much.
    test('the drawing fence follows its block directly, with no blank line between', () => {
        const out = cut()
        const lines = out.split('\n')
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        const between = lines.slice(1, drawing.fromLine - 1)
        expect(between.some(l => l.trim() === '')).toBe(false)
        expect(lines[0]).toBe('A paragraph.')
    })

    // WAS: "ink drawn wholly in blank space IS still normalized to the pad". That was the
    // design's original rule and it is the defect this test now pins the fix for — normalizing
    // re-seated the drawing under a widget that lands wherever the fence's lines fall, which is
    // not where the pen was (measured in the running app: drawn at 105, reappeared at 146).
    // Ink that originates in empty space is anchored to the boundary above it, exactly the way
    // a cut continuation is, and the two cases now differ only in the offset they store.
    test('ink drawn wholly in blank space keeps its distance from the boundary above', () => {
        const out = planCommitStrokes(cutDoc, [vert(300, 400)], cutSeams)
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        expect(top(drawing.strokes[0])).toBe(300 - CUT_Y)
        expect(bottom(drawing.strokes[0])).toBe(400 - CUT_Y)
    })

    // The offset above is only worth anything if the widget really starts at the boundary, which
    // is a question about WHERE THE FENCE WAS WRITTEN — the same pairing the cut case needs. The
    // widget top IS the seam, so this reads as "the ink paints back at the absolute y it was
    // drawn at", which is the whole of "seamless" for a drawing made in empty space.
    test('the drawing paints back at the absolute y the pen drew it at', () => {
        const out = planCommitStrokes(cutDoc, [vert(300, 400)], cutSeams)
        const lines = out.split('\n')
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        const between = lines.slice(1, drawing.fromLine - 1)
        expect(between.some(l => l.trim() === '')).toBe(false)
        // widget top (= the seam) + stored y === the y the pen was at.
        expect(CUT_Y + top(drawing.strokes[0])).toBe(300)
    })

    // The last resort, and the only place a pad is still invented: with no band above at all
    // there is no edge in the document to measure against.
    test('ink in a note with no blocks above it is still normalized', () => {
        const out = planCommitStrokes(cutDoc, [vert(300, 400)], [])
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        expect(top(drawing.strokes[0])).toBe(DEFAULT_STANDALONE_PAD)
    })

    // The block is usually already annotated by the time a stroke runs out of it — the same
    // gesture writes both fences, and a later session writes a second continuation past the
    // first fence. The drawing has to clear that fence and still start at the seam, which it
    // does because an ATTACHED widget reserves zero height.
    test('a continuation is written after the fence the block already carries', () => {
        const first = planCommitStrokes(
            cutDoc,
            [pen([10, 20, 180, 20, 40, 180])],
            cutSeams,
        )
        const out = planCommitStrokes(first, [vert(5, 205)], cutSeams)
        const blocks = scanDrawBlocks(out)
        const attached = blocks.filter(b => !b.standalone)
        const drawing = blocks.find(b => b.standalone)!
        // ONE annotation fence, carrying both sessions' ink — not a second one, and not the
        // paragraph's pixel-anchored ink appended into the drawing's logical-space payload.
        expect(attached).toHaveLength(1)
        expect(attached[0].strokes).toHaveLength(2)
        expect(drawing.fromLine).toBe(attached[0].toLine + 1)
        expect(top(drawing.strokes[0])).toBe(0)
        expect(stripFences(out)).toBe(cutDoc)
    })

    // A flush can carry both kinds at once. The GROUP is anchored, not each piece: the sketch
    // keeps its internal geometry and the continuation is what fixes the group to the seam.
    test('a group holding one continuation anchors the whole group to the seam', () => {
        const out = planCommitStrokes(
            cutDoc,
            [vert(5, 205), vert(300, 320, 200)],
            cutSeams,
        )
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        expect(top(drawing.strokes[0])).toBe(0)
        expect(ys(drawing.strokes[1])).toEqual([240, 250, 260])
    })

    // planStrokeEdit clamps a standalone fence's topmost ink into [0, 2*pad] so a lasso edit
    // cannot leave ink outside its own box. Ink seated at 0 is already inside that range, so a
    // continuation is not yanked off its seam the first time the user drags something.
    test('a seam-anchored drawing survives a lasso edit unmoved', () => {
        const out = cut()
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        const same = edited(out, drawing.fromLine, [0], s => s)
        expect(scanDrawBlocks(same).find(b => b.standalone)!.strokes).toEqual(
            drawing.strokes,
        )
    })
})

// ── A second session extends the drawing already there ───────────────────────────────────────
// The user's real note carried three consecutive ```draw block fences from one sketch. Each new
// session's ink fell below the previous drawing's box, and `writeBand` only ever looked for a
// fence at `afterLine + 1` — which for the trailing band is the end of the note, never the fence
// the last session wrote.

/** The seam table InkOverlay builds once a note's last block is a standalone drawing: the
 *  drawing is a band of its own, running from its widget top down to `standaloneHeight` below
 *  it, and everything past that is the trailing band. Mirrors buildSeams (InkOverlay.tsx):
 *  `{ y: yOf(blk.bottom), afterLine: draw.fromLine - 1, origin: yOf(blk.top), scale: 1 }`.
 *
 *  THIS TABLE IS REBUILT PER SESSION, which is the thing a hand-written fixture gets wrong:
 *  the real app calls buildSeams on every pointerdown, so an existing standalone fence has a
 *  band of its own from the second session onward. Reusing one stale table across three
 *  sessions reports three fences where the code produces one.
 *
 *  Only the live height map knows where the widget landed, so `widgetTop` is given here. */
function withDrawingBand(
    text: string,
    base: Seam[],
    widgetTop: number,
): Seam[] {
    const drawing = scanDrawBlocks(text)
        .filter(b => b.standalone)
        .pop()
    if (!drawing) return base
    return [
        ...base,
        {
            y:
                widgetTop +
                standaloneHeight(drawing.strokes, DEFAULT_STANDALONE_PAD),
            afterLine: drawing.fromLine - 1,
            origin: widgetTop,
            scale: 1,
            standalone: true,
        },
    ]
}

describe('planCommitStrokes — a second session extends the drawing already there', () => {
    // Where the widget lands: the first session is ANCHORED to the paragraph's own bottom edge
    // and its fence is written directly after that paragraph with no blank line between, so the
    // widget top IS the seam. `the first fence really does start at the seam` below pins that,
    // so this constant cannot quietly drift away from what the code produces.
    const WIDGET_TOP = CUT_Y
    const boxBottom = (table: Seam[]) => table[table.length - 1].y

    /** One session of one stroke, then the seam table the NEXT session would be built against. */
    const session = (text: string, stroke: Stroke, table: Seam[]) => {
        const out = planCommitStrokes(text, [stroke], table)
        return { out, next: withDrawingBand(out, cutSeams, WIDGET_TOP) }
    }

    // The fixture's own premise, asserted rather than assumed.
    test('the first fence really does start at the seam', () => {
        const a = session(cutDoc, vert(300, 320), cutSeams)
        const drawing = scanDrawBlocks(a.out).find(d => d.standalone)!
        expect(drawing.fromLine).toBe(2)
        expect(a.out.split('\n')[0]).toBe('A paragraph.')
        expect(WIDGET_TOP + top(drawing.strokes[0])).toBe(300)
    })

    // The property that makes stacking IMPOSSIBLE rather than merely unlikely: the ink never
    // moves, so the pen is still over the drawing on the next stroke however many sessions go
    // by. Three sessions at the IDENTICAL pen position used to produce three fences, because
    // each one was relocated further from the hand than the last.
    test('three sessions at the SAME pen position stay one fence, unmoved', () => {
        let cur = session(cutDoc, vert(300, 340), cutSeams)
        for (const x of [140, 180]) {
            cur = session(cur.out, vert(300, 340, x), cur.next)
        }
        const drawings = scanDrawBlocks(cur.out).filter(d => d.standalone)
        expect(drawings).toHaveLength(1)
        expect(drawings[0].strokes).toHaveLength(3)
        // Every stroke came back to the same absolute y, which is the y all three were drawn at.
        for (const st of drawings[0].strokes) {
            expect(WIDGET_TOP + top(st)).toBe(300)
        }
    })

    test('three sessions of one sketch make ONE fence holding three strokes', () => {
        const a = session(cutDoc, vert(300, 320), cutSeams)
        const b = session(a.out, vert(boxBottom(a.next) + 4, boxBottom(a.next) + 40), a.next)
        const c = session(b.out, vert(boxBottom(b.next) + 10, boxBottom(b.next) + 50), b.next)
        const drawings = scanDrawBlocks(c.out).filter(d => d.standalone)
        expect(drawings).toHaveLength(1)
        expect(drawings[0].strokes).toHaveLength(3)
        // One fence, so exactly one pair of markers — and the prose it grew around is untouched.
        expect(c.out.split('\n').filter(l => l.startsWith('```'))).toHaveLength(2)
        expect(stripFences(c.out)).toBe(cutDoc)
    })

    test('extending stores the new ink where it was drawn, and moves none of the old', () => {
        const a = session(cutDoc, vert(300, 320), cutSeams)
        const before = ys(scanDrawBlocks(a.out).find(d => d.standalone)!.strokes[0])
        const start = boxBottom(a.next) + 4
        const b = session(a.out, vert(start, start + 40), a.next)
        const strokes = scanDrawBlocks(b.out).find(d => d.standalone)!.strokes
        // The first stroke is untouched…
        expect(ys(strokes[0])).toEqual(before)
        // …and the second is stored against the SAME widget top, so it lands where the pen was
        // rather than being re-normalized to the pad on top of the ink already there.
        expect(top(strokes[1])).toBe(start - WIDGET_TOP)
    })

    // The zero-distance case, and the one that ties both defects together: a stroke drawn out of
    // the BOTTOM of a drawing is cut at the box edge, so its lower half is a continuation. It
    // must extend the same drawing rather than open a sibling fence underneath it.
    test('a stroke drawn out of the bottom of a drawing extends it, contiguously', () => {
        const a = session(cutDoc, vert(300, 320), cutSeams)
        const edge = boxBottom(a.next)
        const out = planCommitStrokes(a.out, [vert(edge - 30, edge + 30)], a.next)
        const drawings = scanDrawBlocks(out).filter(d => d.standalone)
        expect(drawings).toHaveLength(1)
        expect(drawings[0].strokes).toHaveLength(3)
        const [upper, lower] = drawings[0].strokes
            .slice(1)
            .sort((x, y) => top(x) - top(y))
        expect(bottom(upper)).toBe(top(lower))
        expect(bottom(upper)).toBe(edge - WIDGET_TOP)
    })

    test('ink well clear of an existing drawing starts a new one', () => {
        const a = session(cutDoc, vert(300, 320), cutSeams)
        const edge = boxBottom(a.next)
        const far = edge + 200
        const out = planCommitStrokes(a.out, [vert(far, far + 40)], a.next)
        const drawings = scanDrawBlocks(out).filter(d => d.standalone)
        expect(drawings).toHaveLength(2)
        // …and it is a drawing of its OWN — a second fence, with its own box and its own drag
        // handle — but it is still ANCHORED, to the bottom edge of the drawing above it, so the
        // 200px of blank space the user deliberately left between the two sketches survives.
        // Normalizing here would have slid it up to `pad` below that edge and closed the gap.
        expect(top(drawings[1].strokes[0])).toBe(far - edge)
        expect(edge + top(drawings[1].strokes[0])).toBe(far)
        // Directly after the first fence, with no separator: a blank line between them would put
        // a whole line pitch between the two boxes and tear the second one off its anchor.
        expect(drawings[1].fromLine).toBe(drawings[0].toLine + 1)
        expect(stripFences(out)).toBe(cutDoc)
    })
})

describe('planCommitStrokes — where inside the fence the ink lands', () => {
    // An attached fence stores its ink against the TOP of the block it decorates, in unscaled
    // pixels: `y * scale - origin`. Get either half wrong and the annotation walks away from its
    // words — down a line pitch every time the paragraph is typed into, or 37px every time the
    // pane is resized.
    test('scales y into pixels and re-bases against the block top', () => {
        const out = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        const [s] = scanDrawBlocks(out)[0].strokes
        expect(ys(s)).toEqual([20 * SCALE - 10, 40 * SCALE - 10])
    })

    test('leaves x in the logical column, unscaled by the anchor', () => {
        const out = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        expect(xs(scanDrawBlocks(out)[0].strokes[0])).toEqual([10, 20])
    })

    // A standalone band is on the uniform logical scale — a drawing with no text under it has
    // nothing to stay aligned with, so it should scale as a whole.
    test('an existing standalone fence stores in logical units against its widget top', () => {
        const first = planCommitStrokes(doc, [pen([10, 400, 180, 20, 430, 180])], seams)
        const block = scanDrawBlocks(first)[0]
        const withDrawing: Seam[] = [
            ...seams,
            {
                y: 400,
                afterLine: block.fromLine - 1,
                origin: 300,
                scale: 1,
                standalone: true,
            },
        ]
        const out = planCommitStrokes(
            first,
            [pen([50, 350, 180, 60, 360, 180])],
            withDrawing,
        )
        const blocks = scanDrawBlocks(out)
        expect(blocks).toHaveLength(1)
        expect(blocks[0].strokes).toHaveLength(2)
        expect(ys(blocks[0].strokes[1])).toEqual([50, 60])
    })

    // The two halves of a cut stroke must still MEET on screen. Each is stored against its own
    // band's anchor, so the seam point reads as a different NUMBER in each fence — undoing each
    // band's own transform has to land both on the same absolute y.
    test('the two halves of a cut stroke meet at the seam once re-based', () => {
        const out = planCommitStrokes(doc, [pen([10, 50, 180, 10, 150, 180])], seams)
        const [top, bottom] = scanDrawBlocks(out).map(b => b.strokes[0])
        const undo = (v: number, seam: Seam) =>
            (v + seam.origin!) / seam.scale!
        const lastOfTop = ys(top)[ys(top).length - 1]
        expect(undo(lastOfTop, seams[0])).toBe(100)
        expect(undo(ys(bottom)[0], seams[1])).toBe(100)
    })

    // A new standalone fence anchors to the boundary above it and stores its true offset below
    // that edge, and `standaloneHeight` reaches from the same edge to a pad past the ink — so
    // this is the assertion that the drawing lands INSIDE the box the editor draws for it AND
    // at the y it was drawn at, which are two different ways to be wrong.
    test('a new standalone fence stores its offset below the boundary above', () => {
        const out = planCommitStrokes(doc, [pen([10, 400, 180, 20, 430, 180])], seams)
        const [s] = scanDrawBlocks(out)[0].strokes
        expect(ys(s)).toEqual([400 - seams[1].y, 430 - seams[1].y])
        const h = standaloneHeight([s], DEFAULT_STANDALONE_PAD)
        expect(h).toBe(430 - seams[1].y + DEFAULT_STANDALONE_PAD)
        expect(Math.min(...ys(s))).toBeGreaterThanOrEqual(0)
        expect(Math.max(...ys(s)) + DEFAULT_STANDALONE_PAD).toBe(h)
    })

    test('the pad default matches what drawBlock actually reserves', () => {
        expect(DEFAULT_STANDALONE_PAD).toBe(STANDALONE_PAD)
    })

    // `pad` now reaches exactly two decisions: the offset a NORMALIZED fence gets (the empty
    // table below, the one case with no boundary to anchor to), and how far below a drawing a
    // new stroke still counts as part of it. Passing a different one has to move both.
    test('a caller-supplied pad is honoured where a pad is still used', () => {
        const out = planCommitStrokes(doc, [pen([10, 400, 180, 20, 430, 180])], [], 3)
        expect(ys(scanDrawBlocks(out)[0].strokes[0])).toEqual([3, 33])
    })

    // inkCodec's zigzag varint is integer-only, so a fractional coordinate would round-trip to
    // something else entirely. planCommitStrokes rounds before encoding so no caller can forget.
    test('fractional capture coordinates round-trip losslessly', () => {
        const out = planCommitStrokes(
            doc,
            [pen([10.4, 20.6, 180.2, 20.5, 40.9, 179.7])],
            seams,
        )
        const [s] = scanDrawBlocks(out)[0].strokes
        // Rounded to [10, 21, 180, 21, 41, 180], then y * 2 - 10.
        expect(s.pts).toEqual([10, 32, 180, 21, 72, 180])
    })

    test('tool, colour, width and straightness survive the commit', () => {
        const hl: Stroke = {
            t: 'hl',
            c: '#f2b705',
            w: 18,
            straight: true,
            pts: [10, 20, 255, 300, 40, 255],
        }
        const [s] = scanDrawBlocks(planCommitStrokes(doc, [hl], seams))[0].strokes
        expect(s.t).toBe('hl')
        expect(s.c).toBe('#f2b705')
        expect(s.w).toBe(18)
        expect(s.straight).toBe(true)
    })
})

// ── Frontmatter ─────────────────────────────────────────────────────────────────────────────
// A fence directly after the closing `---` is owned by the note's METADATA block —
// scanDrawBlocks reports attachedToLine = the closing `---` — but InkOverlay's buildSeams
// deliberately gives the frontmatter no band at all, so ink stored there anchors to an edge the
// commit path can never produce again. Editor.tsx's autosave also rewrites that exact slot
// (normalizeFrontmatterSpacing inserts a blank line there), so a fence written into it gets a
// line spliced in above it by an edit the user did not make. (This guard originally existed for
// a third reason, now gone: back when a fence's mode was inferred from a blank line above it,
// that same insertion flipped the fence's mode mid-save. The mode is in the info string now.)
describe('planCommitStrokes — never hangs a fence off a frontmatter close', () => {
    const fm = '---\ntitle: Note\n---\n\nFirst paragraph.\n'
    const fmSeams: Seam[] = [
        { y: 100, afterLine: 3, origin: 10, scale: SCALE },
        { y: 200, afterLine: 5, origin: 150, scale: SCALE },
    ]

    test('puts the fence below the separator, not against the ---', () => {
        const out = planCommitStrokes(fm, [pen([10, 20, 180, 20, 40, 180])], fmSeams)
        const [b] = scanDrawBlocks(out)
        // The line above the fence is the frontmatter's blank separator, not the `---` itself.
        const lines = out.split('\n')
        expect(lines[b.fromLine - 2]).toBe('')
        expect(lines[b.fromLine - 3]).toBe('---')
    })

    // The shape that would otherwise flip a second time: no separator yet, so the normalizer is
    // about to insert one. Insert it here instead and the result is a fixed point.
    test('adds the separator the normalizer would have added', () => {
        const tight = '---\ntitle: Note\n---\nFirst paragraph.\n'
        const out = planCommitStrokes(
            tight,
            [pen([10, 20, 180, 20, 40, 180])],
            [{ y: 100, afterLine: 3, origin: 10, scale: SCALE }],
        )
        const [b] = scanDrawBlocks(out)
        const lines = out.split('\n')
        expect(lines.slice(0, 4)).toEqual(['---', 'title: Note', '---', ''])
        expect(b.fromLine).toBe(5)
        // …and the prose that used to butt against the frontmatter is still there, in order.
        expect(out).toContain('First paragraph.')
    })

    // The blank line the guard adds must match the document's line endings — a bare LF spliced
    // into a CRLF note is the same defect insertDrawBlock was fixed for, one function away.
    test('the separator it adds matches a CRLF note', () => {
        const tight = '---\r\ntitle: Note\r\n---\r\nFirst paragraph.\r\n'
        const out = planCommitStrokes(
            tight,
            [pen([10, 20, 180, 20, 40, 180])],
            [{ y: 100, afterLine: 3, origin: 10, scale: SCALE }],
        )
        expect(out).not.toMatch(/[^\r]\n/)
        expect(scanDrawBlocks(out)).toHaveLength(1)
    })

    // The guard uses the SHARED frontmatter boundary (frontmatterUtils.ts), which closes on
    // `---` alone — the same rule core/src/frontmatter.ts's parser and normalizeFrontmatter.ts
    // use. A private copy here also accepted YAML's `...` terminator, so on a note like this one
    // it inserted a separator the parser did not want and the normalizer would never produce.
    test('a `...`-terminated block is ordinary prose, not frontmatter', () => {
        const dots = '---\ntitle: Note\n...\nFirst paragraph.\n'
        const out = planCommitStrokes(
            dots,
            [pen([10, 20, 180, 20, 40, 180])],
            [{ y: 100, afterLine: 3, origin: 10, scale: SCALE }],
        )
        const [b] = scanDrawBlocks(out)
        // The fence follows the `...` line directly: no blank line spliced in above it.
        expect(b.fromLine).toBe(4)
        expect(out.split('\n').slice(0, 3)).toEqual(['---', 'title: Note', '...'])
    })

    test('a fence for a block BELOW the frontmatter is untouched by the guard', () => {
        const out = planCommitStrokes(fm, [pen([10, 150, 180, 20, 170, 180])], fmSeams)
        const [b] = scanDrawBlocks(out)
        expect(b.attachedToLine).toBe(5)
        expect(out.split('\n')[4]).toBe('First paragraph.')
    })
})

describe('planCommitStrokes — the prose', () => {
    test('removing a standalone fence leaves exactly one blank line between the prose', () => {
        // insertDrawBlock writes no leading blank, so add the separator a real note carries.
        const withFence = insertDrawBlock(
            'Before.\n\nAfter.\n',
            1,
            [pen([10, 20, 180, 20, 40, 180])],
            true,
        ).replace('Before.\n```', 'Before.\n\n```')
        const blocks = scanDrawBlocks(withFence)
        expect(blocks).toHaveLength(1)
        expect(blocks[0].standalone).toBe(true)
        const out = removeDrawBlock(withFence, blocks[0])
        expect(out).toContain('Before.\n\nAfter.')
        expect(out).not.toContain('\n\n\n')
    })

    test('leaves the prose untouched', () => {
        const out = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        expect(out).toContain('First paragraph.')
        expect(out).toContain('Second paragraph.')
    })

    // Stronger than `toContain`: strip every fence back out and the document must be byte-
    // identical to what went in — no reordered lines, no lost or gained blank lines.
    test('stripping the fences again returns the original document byte for byte', () => {
        const one = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        expect(stripFences(one)).toBe(doc)
        const two = planCommitStrokes(doc, [pen([10, 50, 180, 10, 150, 180])], seams)
        expect(stripFences(two)).toBe(doc)
        // A fence appended past the last line: the note keeps its trailing newline (planCommitStrokes
        // restores it) and removeDrawBlock's blank-line swallow gives the terminator back, so
        // this round-trips exactly too.
        const tail = planCommitStrokes(doc, [pen([10, 400, 180, 20, 430, 180])], seams)
        expect(tail.endsWith('\n')).toBe(true)
        expect(stripFences(tail)).toBe(doc)
    })

    // A code block is a block like any other, and ink drawn over it annotates it. What used to
    // happen instead: the line above the insertion point is a ``` marker, the old inference read
    // that as "standalone", and the ink was normalized into a drawing box of its own.
    test('ink over a code block annotates it rather than becoming a drawing', () => {
        const withCode = 'Intro.\n\n```ts\nconst x = 1\n```\n'
        const codeSeams: Seam[] = [
            { y: 50, afterLine: 1, origin: 0, scale: SCALE, standalone: false },
            { y: 200, afterLine: 5, origin: 60, scale: SCALE, standalone: false },
        ]
        const out = planCommitStrokes(
            withCode,
            [pen([10, 120, 180, 20, 150, 180])],
            codeSeams,
        )
        const [b] = scanDrawBlocks(out)
        expect(b.standalone).toBe(false)
        expect(b.attachedToLine).toBe(5)
        expect(ys(b.strokes[0])).toEqual([
            stored(120, codeSeams[1]),
            stored(150, codeSeams[1]),
        ])
    })

    // The marker, not the whitespace. A band that says "attached" gets an attached fence even
    // when a blank line sits directly above the insertion point, which the old rule read as
    // standalone — and that reading is what an Enter keypress could later flip.
    test('a blank line above the insertion point does not force a drawing', () => {
        const spaced = 'Intro.\n\nBody.\n'
        const out = planCommitStrokes(
            spaced,
            [pen([10, 20, 180, 20, 40, 180])],
            [{ y: 100, afterLine: 2, origin: 10, scale: SCALE, standalone: false }],
        )
        const [b] = scanDrawBlocks(out)
        expect(b.standalone).toBe(false)
        expect(ys(b.strokes[0])).toEqual([20 * SCALE - 10, 40 * SCALE - 10])
    })
})

// ── "when i finish drawing, things jump around, spacing is made" ─────────────────────────────
// The user's third report on the same complaint, and the last of its three causes. A STANDALONE
// fence is a block widget with real height; an ATTACHED one reserves nothing and paints over the
// text it decorates. So every pixel a standalone fence gains above the prose is a pixel the whole
// rest of the note moves down, the instant the pen lifts.
//
// Measured in the running component (a heading, a standalone drawing, then two paragraphs): one
// stroke drawn across the drawing's lower edge grew its reserved height by exactly one `pad` and
// pushed both paragraphs down 45.2 CSS px — and it does that again on every stroke, cumulatively,
// which is the "spacing is made" the user is describing.
//
// THE RULE: a drawing never displaces text.
//   - ink inside the span the document already occupies attaches, reserves ZERO height, paints over
//   - ink past the last line of content becomes ONE standalone block AT THE END, where there is
//     nothing left to displace — and text typed afterwards still flows below it
//   - no fence with a non-zero reserved height is ever written above existing content
//
// The assertions below are about DISPLACEMENT, not about fence counts: a count stays green while
// the text still moves.

/** The 1-based last line a READER sees — the last non-blank line that is not part of a ```draw
 *  fence. Written out here rather than imported so the tests and the module cannot agree with each
 *  other about a wrong answer. */
function lastContent(text: string): number {
    const lines = text.split('\n')
    const inFence = new Set<number>()
    for (const b of scanDrawBlocks(text)) {
        for (let n = b.fromLine; n <= b.toLine; n++) inFence.add(n)
    }
    for (let n = lines.length; n >= 1; n--) {
        if (!inFence.has(n) && lines[n - 1].trim() !== '') return n
    }
    return 0
}

/** How many units of document a note's drawings reserve ABOVE its last line of content — the
 *  number every line below them is pushed down by. An attached fence contributes nothing by
 *  construction (drawBlock.ts reserves no height for one); a standalone one contributes its
 *  whole box.
 *
 *  This is the displacement itself, not a proxy for it. A fence COUNT stays green while a
 *  drawing quietly grows and the prose slides down. */
function reservedAboveText(text: string): number {
    const last = lastContent(text)
    let total = 0
    for (const b of scanDrawBlocks(text)) {
        if (b.standalone && b.fromLine < last) {
            total += standaloneHeight(b.strokes, DEFAULT_STANDALONE_PAD)
        }
    }
    return total
}

/** THE invariant: committing ink adds not one unit of reserved height above the prose. A drawing
 *  ALREADY sitting above text is allowed to stay — it got there legitimately, drawn at the end
 *  of a shorter note with text typed after it, which is the feature this whole surface exists
 *  for. What it may not do is grow, and no new one may appear above the text either. */
function expectNoHeightAddedAboveText(before: string, after: string) {
    expect(reservedAboveText(after)).toBe(reservedAboveText(before))
}

const lineNumberOf = (text: string, needle: string) =>
    text.split('\n').findIndex(l => l.includes(needle)) + 1

describe('planCommitStrokes — a drawing never displaces text', () => {
    // The user's own note shape: a standalone drawing ABOVE all the prose. It gets there
    // legitimately — drawn at the end of a note that was only a heading, then text typed after
    // it, which is the feature this whole surface exists for — and from then on it is a
    // height-reserving block with paragraphs underneath.
    const WIDGET_TOP = 30
    const INK_TOP = 40
    const INK_BOTTOM = 260
    // The widget runs from its top down to one pad past its lowest ink (standaloneHeight).
    const BOX_BOTTOM = INK_BOTTOM + DEFAULT_STANDALONE_PAD
    const aboveDoc = insertDrawBlock(
        '# Draw Test\n\nAlpha paragraph.\n\nBeta paragraph.\n',
        1,
        [vert(INK_TOP - WIDGET_TOP, INK_BOTTOM - WIDGET_TOP)],
        true,
    )
    const drawingLine = scanDrawBlocks(aboveDoc)[0].fromLine
    const alphaLine = lineNumberOf(aboveDoc, 'Alpha paragraph.')
    const betaLine = lineNumberOf(aboveDoc, 'Beta paragraph.')

    // Mirrors buildSeams over that layout: the heading's run, the drawing's own band (widget top
    // to widget bottom, in logical units), then the two paragraphs, each storing pixels against
    // its own top.
    const ALPHA_TOP = BOX_BOTTOM + 10
    const BETA_TOP = ALPHA_TOP + 30
    const aboveSeams: Seam[] = [
        { y: 20, afterLine: 1, origin: 0, scale: SCALE, standalone: false },
        {
            y: BOX_BOTTOM,
            afterLine: drawingLine - 1,
            origin: WIDGET_TOP,
            scale: 1,
            standalone: true,
        },
        {
            y: ALPHA_TOP + 20,
            afterLine: alphaLine,
            origin: ALPHA_TOP * SCALE,
            scale: SCALE,
            standalone: false,
        },
        {
            y: BETA_TOP + 20,
            afterLine: betaLine,
            origin: BETA_TOP * SCALE,
            scale: SCALE,
            standalone: false,
        },
    ]
    const boxHeight = (text: string) => {
        const d = scanDrawBlocks(text).find(b => b.standalone)!
        return standaloneHeight(d.strokes, DEFAULT_STANDALONE_PAD)
    }

    // The fixture's own premise, asserted rather than assumed: the drawing really is above the
    // prose and really does reserve height.
    test('the fixture really is a height-reserving drawing above the prose', () => {
        expect(drawingLine).toBeLessThan(alphaLine)
        expect(boxHeight(aboveDoc)).toBeGreaterThan(0)
        expect(BOX_BOTTOM).toBe(
            WIDGET_TOP + boxHeight(aboveDoc),
        )
    })

    // THE measured defect. A stroke drawn across the drawing's lower edge is cut there, and the
    // upper piece used to be appended into the drawing at exactly the box's bottom — one `pad`
    // below its lowest ink — so standaloneHeight grew by a pad and both paragraphs moved down.
    test('a stroke across the drawing lower edge does not grow the box', () => {
        const before = boxHeight(aboveDoc)
        const out = planCommitStrokes(
            aboveDoc,
            [vert(BOX_BOTTOM - 30, BOX_BOTTOM + 20)],
            aboveSeams,
        )
        expect(boxHeight(out)).toBe(before)
    })

    // …and again, and again. The growth was cumulative — every stroke another pad — which is
    // exactly what "spacing is made" describes. One call cannot see that; three can.
    test('three strokes across that edge still do not grow it', () => {
        let out = aboveDoc
        for (let i = 0; i < 3; i++) {
            out = planCommitStrokes(
                out,
                [vert(BOX_BOTTOM - 30, BOX_BOTTOM + 20, 100 + i * 40)],
                aboveSeams,
            )
        }
        expect(boxHeight(out)).toBe(boxHeight(aboveDoc))
    })

    test('ink drawn inside that drawing does not grow it either', () => {
        const before = boxHeight(aboveDoc)
        const out = planCommitStrokes(
            aboveDoc,
            [vert(INK_BOTTOM - 20, BOX_BOTTOM - 1)],
            aboveSeams,
        )
        expect(boxHeight(out)).toBe(before)
    })

    // Where that ink goes instead, and the reason it is allowed to go there: an ATTACHED fence
    // reserves nothing, so the block it hangs off can be anywhere. Reading the stored y back
    // through the attached transform has to give the absolute y the pen was at — the ink stays
    // exactly where it was drawn, it just stops being able to push the note around.
    test('it attaches instead, and paints back at the y it was drawn at', () => {
        const out = planCommitStrokes(
            aboveDoc,
            [vert(INK_BOTTOM - 20, INK_BOTTOM)],
            aboveSeams,
        )
        const added = scanDrawBlocks(out).filter(b => !b.standalone)
        expect(added).toHaveLength(1)
        const seam = aboveSeams[2]
        expect(absolute(top(added[0].strokes[0]), seam)).toBe(INK_BOTTOM - 20)
        expect(absolute(bottom(added[0].strokes[0]), seam)).toBe(INK_BOTTOM)
    })

    // A cut stroke must not come apart, which is the defect an earlier round of this same
    // complaint fixed. Both halves now land in ONE attached fence, so they are stored in one
    // frame and meet exactly.
    test('a stroke cut at that edge stays contiguous, in one fence', () => {
        const out = planCommitStrokes(
            aboveDoc,
            [vert(BOX_BOTTOM - 30, BOX_BOTTOM + 20)],
            aboveSeams,
        )
        const attached = scanDrawBlocks(out).filter(b => !b.standalone)
        expect(attached).toHaveLength(1)
        const seam = aboveSeams[2]
        const ends = attached[0].strokes
            .map(s => [absolute(top(s), seam), absolute(bottom(s), seam)])
            .sort((a, b) => a[0] - b[0])
        expect(ends[0][0]).toBe(BOX_BOTTOM - 30)
        expect(ends[ends.length - 1][1]).toBe(BOX_BOTTOM + 20)
        // the pieces meet at the seam rather than leaving a gap
        for (let i = 1; i < ends.length; i++) expect(ends[i][0]).toBe(ends[i - 1][1])
    })

    test('the invariant holds wherever the ink lands in that note', () => {
        const ys = [
            10,
            60,
            200,
            BOX_BOTTOM - 5,
            BOX_BOTTOM + 5,
            ALPHA_TOP + 5,
            BETA_TOP + 40,
        ]
        for (const y of ys) {
            const out = planCommitStrokes(aboveDoc, [vert(y, y + 20)], aboveSeams)
            expectNoHeightAddedAboveText(aboveDoc, out)
        }
        // …and one stroke down the whole note, which lands a piece in every band at once.
        expectNoHeightAddedAboveText(
            aboveDoc,
            planCommitStrokes(aboveDoc, [vert(10, BETA_TOP + 60)], aboveSeams),
        )
    })

    // A SEAM TABLE GOES STALE. It is captured at pointerdown and spent up to COMMIT_DELAY later,
    // so anything appended to the note in between — an external edit arriving over SSE, the
    // autosave's own normalizer, the user typing at the end — leaves the table's last band no
    // longer the last block. The trailing band's fence used to be written directly after that
    // band, which puts a height-reserving drawing above everything that arrived: the 314px
    // displacement the user measured. There is nothing in the stale table to anchor against, so
    // it falls back to the end of the note.
    test('a stale seam table cannot put a drawing above the text that arrived', () => {
        const grown = doc + '\nA third paragraph that arrived after pen-down.\n'
        const out = planCommitStrokes(grown, [vert(400, 480)], seams)
        expectNoHeightAddedAboveText(grown, out)
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        expect(drawing.fromLine).toBeGreaterThan(
            lineNumberOf(out, 'A third paragraph'),
        )
    })

    // The other half of a stale table: the band above is the DRAWING, and a piece landing within
    // a pad of its box joins it — which is right when nothing is under it, and grows it into the
    // prose when something now is.
    test('a stale seam table cannot grow the drawing above the text that arrived', () => {
        // The note as it stood at pen-down: a heading and a drawing, nothing under it.
        const penDown = insertDrawBlock(
            '# Draw Test\n',
            1,
            [vert(INK_TOP - WIDGET_TOP, INK_BOTTOM - WIDGET_TOP)],
            true,
        )
        const stale: Seam[] = [
            { y: 20, afterLine: 1, origin: 0, scale: SCALE, standalone: false },
            {
                y: BOX_BOTTOM,
                afterLine: scanDrawBlocks(penDown)[0].fromLine - 1,
                origin: WIDGET_TOP,
                scale: 1,
                standalone: true,
            },
        ]
        // …and as it stands by the time the debounce fires.
        const arrived = penDown + '\nA paragraph that arrived after pen-down.\n'
        const out = planCommitStrokes(
            arrived,
            [vert(BOX_BOTTOM + 4, BOX_BOTTOM + 40)],
            stale,
        )
        expectNoHeightAddedAboveText(arrived, out)
    })

    // ── The two behaviours that must NOT regress ────────────────────────────────────────────
    test('ink in the gap between two paragraphs still attaches, reserving nothing', () => {
        const out = planCommitStrokes(doc, [pen([10, 150, 180, 20, 170, 180])], seams)
        const [b] = scanDrawBlocks(out)
        expect(b.standalone).toBe(false)
        expect(b.attachedToLine).toBe(3)
        expectNoHeightAddedAboveText(doc, out)
    })

    test('ink past the last paragraph is still ONE standalone drawing at the end', () => {
        const out = planCommitStrokes(doc, [vert(400, 440), vert(450, 490, 200)], seams)
        const drawings = scanDrawBlocks(out).filter(b => b.standalone)
        expect(drawings).toHaveLength(1)
        expect(drawings[0].fromLine).toBeGreaterThan(
            lineNumberOf(out, 'Second paragraph.'),
        )
        expect(stripFences(out)).toBe(doc)
    })

    // The user's ORIGINAL request, and the thing this rule must not take away: a drawing at the
    // end still reserves its height, so text typed afterwards flows BELOW it rather than through
    // it. Nothing is displaced because nothing is under it yet.
    test('a drawing at the end still reserves height for text to flow after', () => {
        const out = planCommitStrokes(doc, [vert(400, 440)], seams)
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        expect(standaloneHeight(drawing.strokes, DEFAULT_STANDALONE_PAD)).toBeGreaterThan(0)
        const typed = out + 'Typed after the drawing.\n'
        expect(lineNumberOf(typed, 'Typed after the drawing.')).toBeGreaterThan(
            drawing.toLine,
        )
    })

    test('a note whose only content is a heading gets its drawing below the heading', () => {
        const headingOnly = '# Just a heading\n'
        const out = planCommitStrokes(
            headingOnly,
            [vert(200, 260)],
            [{ y: 20, afterLine: 1, origin: 0, scale: SCALE, standalone: false }],
        )
        expectNoHeightAddedAboveText(headingOnly, out)
        const drawing = scanDrawBlocks(out).find(b => b.standalone)!
        expect(drawing.fromLine).toBeGreaterThan(1)
        expect(stripFences(out)).toBe(headingOnly)
    })

    test('a note with frontmatter keeps its drawing below the body, not above it', () => {
        const fm = '---\ntitle: Draw Test\n---\n\nBody paragraph.\n'
        const bodyLine = lineNumberOf(fm, 'Body paragraph.')
        const out = planCommitStrokes(
            fm,
            [vert(300, 360)],
            [
                {
                    y: 60,
                    afterLine: bodyLine,
                    origin: 40 * SCALE,
                    scale: SCALE,
                    standalone: false,
                },
            ],
        )
        expectNoHeightAddedAboveText(fm, out)
        expect(
            scanDrawBlocks(out).find(b => b.standalone)!.fromLine,
        ).toBeGreaterThan(lineNumberOf(out, 'Body paragraph.'))
    })
})

// ── planErase: the eraser's text-to-text half ───────────────────────────────────────────────
//
// An erase is the one plan in this module that DESTROYS something, and it is spent up to
// COMMIT_DELAY after the user made it — so every test here is really about the window in which
// another writer (the daemon, the CLI, a second window, an external editor) moved the note
// underneath a reference that was captured before it moved.
//
// Two failure shapes, and the second is the worse one:
//   - the fence is no longer at that line, and the erase evaporates. The stroke comes back on
//     the next repaint. That is the user's "switching to draw mode can bring back things that
//     were already deleted".
//   - the fence IS at that line but its payload was rewritten, so the index now names a
//     DIFFERENT stroke. Nothing looks wrong afterwards and there is no report to tell you.

/** The reference the overlay records when the user erases the stroke at `index` of the fence
 *  opening at `fromLine` — the fence line as a HINT, and the stroke itself as the address. */
const refTo = (text: string, fromLine: number, index: number): StrokeRef => ({
    fromLine,
    index,
    stroke: scanDrawBlocks(text).find(b => b.fromLine === fromLine)!.strokes[
        index
    ],
})

describe('planErase', () => {
    const twoStrokes = (): string => {
        const a = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        return planCommitStrokes(a, [pen([30, 20, 180, 40, 40, 180])], seams)
    }

    // BOTH indices, deliberately: erasing only index 0 would pass for an implementation that
    // ignores the reference and always drops the first stroke.
    test('removes exactly the named stroke, first or last', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        const withoutFirst = scanDrawBlocks(
            applied(planErase(text, refTo(text, from, 0))),
        )[0].strokes
        expect(withoutFirst).toHaveLength(1)
        expect(xs(withoutFirst[0])).toEqual([30, 40])
        const withoutLast = scanDrawBlocks(
            applied(planErase(text, refTo(text, from, 1))),
        )[0].strokes
        expect(withoutLast).toHaveLength(1)
        expect(xs(withoutLast[0])).toEqual([10, 20])
    })

    test('erasing the last stroke leaves an empty fence rather than deleting it', () => {
        const text = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        const from = scanDrawBlocks(text)[0].fromLine
        const out = applied(planErase(text, refTo(text, from, 0)))
        const blocks = scanDrawBlocks(out)
        expect(blocks).toHaveLength(1)
        expect(blocks[0].strokes).toEqual([])
    })

    // WAS: 'an unknown fence or out-of-range index changes nothing', which asserted
    // `planErase(...) === text` for all three. That is precisely the silent no-op this whole
    // round exists to remove: "returned its input" and "applied, and the document happened not
    // to change" were the same value, so `flushNow` could not tell them apart and dropped the
    // op either way. The cases are unchanged; what they must produce is not.
    test('an unknown fence or a stroke that is not there is REPORTED, never a silent no-op', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        const ref = refTo(text, from, 0)
        expect(planErase(text, { ...ref, fromLine: 999 })).toEqual({
            ok: false,
            reason: 'fence-gone',
        })
        // An out-of-range index no longer decides anything on its own — the stroke is the
        // address — so these two are now the same failure: that stroke is not in this fence.
        expect(
            planErase(text, { ...ref, index: 7, stroke: pen([1, 2, 3]) }),
        ).toEqual({ ok: false, reason: 'stroke-gone' })
        expect(
            planErase(text, { ...ref, index: -1, stroke: pen([1, 2, 3]) }),
        ).toEqual({ ok: false, reason: 'stroke-gone' })
    })

    test('leaves the prose byte-identical', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        const out = applied(planErase(text, refTo(text, from, 0)))
        expect(stripFences(out)).toBe(doc)
    })
})

describe('planErase — a reference that another writer moved under', () => {
    const twoStrokes = (): string => {
        const a = planCommitStrokes(doc, [pen([10, 20, 180, 20, 40, 180])], seams)
        return planCommitStrokes(a, [pen([30, 20, 180, 40, 40, 180])], seams)
    }

    test('a line shift ABOVE the fence is reported, not applied to whatever is there now', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        const ref = refTo(text, from, 1)
        // Another writer inserted a line at the top: every line number below it moved by one,
        // including the fence's. The reference still says `from`.
        const shifted = 'A line another writer added.\n' + text
        expect(planErase(shifted, ref)).toEqual({
            ok: false,
            reason: 'fence-gone',
        })
        // …and the document really is untouched, so nothing was half-applied on the way out.
        expect(scanDrawBlocks(shifted)[0].strokes).toHaveLength(2)
    })

    test('the SAME reference, remapped through that shift, still erases the right stroke', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        const ref = refTo(text, from, 1)
        const shifted = 'A line another writer added.\n' + text
        const out = applied(planErase(shifted, { ...ref, fromLine: from + 1 }))
        const left = scanDrawBlocks(out)[0].strokes
        expect(left).toHaveLength(1)
        expect(xs(left[0])).toEqual([10, 20])
    })

    test('a line shift BELOW the fence never moved the reference, and the erase lands', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        const ref = refTo(text, from, 1)
        // Appending below the fence shifts nothing above it, so an unremapped reference is
        // still correct — the discriminator that proved only the SHIFT loses the erase.
        const out = applied(
            planErase(text + '\nAppended by another writer.\n', ref),
        )
        const left = scanDrawBlocks(out)[0].strokes
        expect(left).toHaveLength(1)
        expect(xs(left[0])).toEqual([10, 20])
    })

    test('a fence whose payload another writer rewrote loses the stroke the user AIMED at', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        // The user aims at the second stroke, [30, 40].
        const ref = refTo(text, from, 1)
        expect(xs(ref.stroke)).toEqual([30, 40])

        // A second pane commits its own stroke into the same fence, FIRST in the list. Index 1
        // now names [30, 40]'s neighbour, not [30, 40].
        const block = scanDrawBlocks(text)[0]
        const intruder = pen([70, 20, 180, 80, 40, 180])
        const rewritten = writeDrawBlock(text, block, [
            intruder,
            ...block.strokes,
        ])
        expect(xs(scanDrawBlocks(rewritten)[0].strokes[1])).toEqual([10, 20])

        const left = scanDrawBlocks(applied(planErase(rewritten, ref)))[0]
            .strokes
        // The user's own stroke is gone and BOTH of the others survive. Addressing by index
        // would have taken [10, 20] — a different stroke, silently.
        expect(left.map(xs)).toEqual([
            [70, 80],
            [10, 20],
        ])
    })

    test('a stroke another writer already deleted is dropped, never applied to a guess', () => {
        const text = twoStrokes()
        const from = scanDrawBlocks(text)[0].fromLine
        const ref = refTo(text, from, 1)
        // The other writer removed exactly that stroke. There is nothing left to erase, and
        // erasing "whatever is at index 1" would take the one stroke the user still wants.
        const block = scanDrawBlocks(text)[0]
        const rewritten = writeDrawBlock(text, block, [block.strokes[0]])
        expect(planErase(rewritten, ref)).toEqual({
            ok: false,
            reason: 'stroke-gone',
        })
        expect(scanDrawBlocks(rewritten)[0].strokes.map(xs)).toEqual([[10, 20]])
    })

    test('one of two identical strokes goes, and only one', () => {
        // Identity alone is ambiguous when the user draws the same stroke twice. It does not
        // matter WHICH twin the resolver picks — they are byte-identical, so removing either
        // removes exactly the pixels the user pointed at, and that is the property that makes
        // the identity fallback safe to have. What must not happen is the neighbour going, or
        // the op being dropped as unresolvable.
        const twin = pen([10, 20, 180, 20, 40, 180])
        const text = insertDrawBlock(
            doc,
            1,
            [twin, twin, pen([90, 20, 180])],
            false,
        )
        const from = scanDrawBlocks(text)[0].fromLine
        const out = applied(
            planErase(text, { fromLine: from, index: 1, stroke: twin }),
        )
        expect(scanDrawBlocks(out)[0].strokes.map(xs)).toEqual([[10, 20], [90]])
    })
})

// The tie-break the case above deliberately cannot observe — at the document level two twins
// are interchangeable, so the preference is only visible at this function's own boundary.
describe('resolveStrokeIndex', () => {
    const a = pen([10, 20, 180])
    const b = pen([50, 20, 180])

    test('prefers the recorded index when it still holds that stroke', () => {
        expect(resolveStrokeIndex([a, a, b], { index: 1, stroke: a })).toBe(1)
        expect(resolveStrokeIndex([a, a, b], { index: 0, stroke: a })).toBe(0)
    })

    test('falls back to the match NEAREST the recorded index when it does not', () => {
        // Another writer prepended a stroke, so everything shifted by one.
        expect(resolveStrokeIndex([b, a, a], { index: 2, stroke: a })).toBe(2)
        expect(resolveStrokeIndex([a, a, b], { index: 2, stroke: a })).toBe(1)
    })

    test('reports null rather than settling for whatever is at that index', () => {
        expect(resolveStrokeIndex([a, a], { index: 0, stroke: b })).toBeNull()
        expect(resolveStrokeIndex([], { index: 0, stroke: a })).toBeNull()
        expect(resolveStrokeIndex([a], { index: 9, stroke: b })).toBeNull()
    })

    test('a stroke differing only in width, colour or tool is a DIFFERENT stroke', () => {
        // The eraser records what the fence decoded, so these all round-trip exactly. Treating
        // any of them as a match would erase ink the user did not point at.
        expect(
            resolveStrokeIndex([{ ...a, w: a.w + 1 }], { index: 0, stroke: a }),
        ).toBeNull()
        expect(
            resolveStrokeIndex([{ ...a, c: 'accent' }], { index: 0, stroke: a }),
        ).toBeNull()
        expect(
            resolveStrokeIndex([{ ...a, t: a.t === 'hl' ? 'pen' : 'hl' }], { index: 0, stroke: a }),
        ).toBeNull()
        expect(
            resolveStrokeIndex([{ ...a, pts: [10, 21, 180] }], {
                index: 0,
                stroke: a,
            }),
        ).toBeNull()
    })
})

// ── planCommitStrokes: a pending ADD against a seam table another writer moved under ─────────
//
// The erase half above is the one the user reported, but an add carries the same staleness
// through a different field. `sessionSeams` is captured at pen-DOWN and spent up to
// COMMIT_DELAY later; its `afterLine`s are raw line numbers, so a foreign insert above the pen
// re-parents the ink onto whatever block moved into that slot.
//
// What is NOT stale, and this is why remapping only `afterLine` is enough: `origin` is the
// block's TOP and the stroke's y was captured in the same layout, so a pure line shift moves
// both rigidly and the stored offset below the block top is unchanged. The ADDRESS moves; the
// geometry does not.

describe('planCommitStrokes — a seam table another writer moved under', () => {
    const inked = (text: string, table: Seam[]) =>
        planCommitStrokes(text, [pen([10, 50, 180, 20, 60, 180])], table)
    /** Which prose line the note's one fence ended up decorating. */
    const owner = (out: string) => {
        const b = scanDrawBlocks(out)[0]
        return out.split('\n')[b.attachedToLine! - 1]
    }

    test('the stale table re-parents the ink onto the line that took that slot', () => {
        // Baseline: band 0 ends at y=100 after line 1, so ink at y=50 decorates paragraph one.
        expect(owner(inked(doc, seams))).toBe('First paragraph.')
        // Another writer inserts a line at the top. Line 1 is now THEIRS.
        const shifted = 'A line another writer added.\n' + doc
        expect(owner(inked(shifted, seams))).toBe(
            'A line another writer added.',
        )
    })

    test('the SAME table, remapped through that shift, keeps the ink on its own paragraph', () => {
        const shifted = 'A line another writer added.\n' + doc
        const remapped = seams.map(s => ({ ...s, afterLine: s.afterLine + 1 }))
        expect(owner(inked(shifted, remapped))).toBe('First paragraph.')
        // …and the stored geometry is untouched by the remap: `origin` still describes the
        // block's top in the layout the stroke was drawn in.
        const stroke = scanDrawBlocks(inked(shifted, remapped))[0].strokes[0]
        expect(ys(stroke)).toEqual([
            stored(50, seams[0]),
            stored(60, seams[0]),
        ])
    })
})

// ── planStrokeEdit: the lasso's text-to-text half ───────────────────────────────────────────
// Same discipline as the planCommitStrokes block above: assertions read the decoded strokes back and
// check NUMBERS. A count of strokes in a fence is identical whether the move landed where the
// user dragged it or 300px away.

/** A note whose ATTACHED fence carries two strokes at known coordinates. */
function attachedPair(): string {
    return insertDrawBlock(
        'Annotated paragraph.\n\nSecond paragraph.\n',
        1,
        [pen([10, 20, 180, 30, 40, 180]), pen([100, 60, 180, 120, 80, 180])],
        false,
    )
}

/** A standalone drawing whose ink is seated at STANDALONE_PAD, the shape planCommitStrokes creates. */
function standaloneSketch(): string {
    return insertDrawBlock(
        'Heading.\n\nText after the drawing.\n',
        2,
        [
            pen([10, STANDALONE_PAD, 180, 50, STANDALONE_PAD + 100, 180]),
            pen([60, STANDALONE_PAD + 20, 180, 90, STANDALONE_PAD + 60, 180]),
        ],
        true,
    )
}

describe('planStrokeEdit', () => {
    test('moves only the selected strokes, by exactly the delta asked for', () => {
        const text = attachedPair()
        const from = scanDrawBlocks(text)[0].fromLine
        const out = edited(text, from, [1], s =>
            translateStrokes(s, 7, 13),
        )
        const [a, b] = scanDrawBlocks(out)[0].strokes
        expect(xs(a)).toEqual([10, 30])
        expect(ys(a)).toEqual([20, 40])
        expect(xs(b)).toEqual([107, 127])
        expect(ys(b)).toEqual([73, 93])
    })

    // The codec's zigzag varint is integer-only, so a fractional coordinate comes back
    // TRUNCATED rather than rounded. Every drag produces fractions, and the difference between
    // 20.6 → 21 and 20.6 → 20 is a stroke that creeps upward one pixel per drag.
    test('rounds a fractional move rather than letting the codec truncate it', () => {
        const text = attachedPair()
        const from = scanDrawBlocks(text)[0].fromLine
        const out = edited(text, from, [0], s =>
            translateStrokes(s, 0.4, 0.6),
        )
        const [a] = scanDrawBlocks(out)[0].strokes
        expect(xs(a)).toEqual([10, 30])
        expect(ys(a)).toEqual([21, 41])
    })

    test('a resize scales the stored stroke width along with the geometry', () => {
        const text = attachedPair()
        const from = scanDrawBlocks(text)[0].fromLine
        const out = edited(text, from, [0, 1], s =>
            scaleStrokes(s, 10, 20, 2),
        )
        const [a, b] = scanDrawBlocks(out)[0].strokes
        expect(a.w).toBe(10)
        expect(b.w).toBe(10)
        expect(xs(a)).toEqual([10, 50])
        expect(ys(a)).toEqual([20, 60])
    })

    test('an ATTACHED fence is never re-seated — its y is an offset from real text', () => {
        const text = attachedPair()
        const from = scanDrawBlocks(text)[0].fromLine
        const out = edited(text, from, [0, 1], s =>
            translateStrokes(s, 0, 40),
        )
        // Every y moved by the full 40. Re-seating would have pulled the pair back so the
        // topmost stroke sat at the standalone padding, silently undoing the drag.
        expect(ys(scanDrawBlocks(out)[0].strokes[0])).toEqual([60, 80])
    })

    // A shrink about the ink's BOTTOM edge leaves the lowest point exactly where it was, so the
    // box does not move at all and nothing needs re-seating. The assertion is that the resize is
    // honoured EXACTLY — the floor must not fire here and drag the drawing somewhere it was not
    // put. (Note what is NOT asserted: "maxY <= standaloneHeight" cannot fail now that the height
    // is `maxY + pad`, so it would be a test that passes for any implementation at all.)
    test('a resize about the ink bottom is honoured exactly, with no re-seating', () => {
        const text = standaloneSketch()
        const from = scanDrawBlocks(text)[0].fromLine
        const bottom = STANDALONE_PAD + 100
        const before = scanDrawBlocks(text)[0].strokes
        const out = edited(text, from, [0, 1], s =>
            scaleStrokes(s, 0, bottom, 0.5),
        )
        const strokes = scanDrawBlocks(out)[0].strokes
        expect(strokes.flatMap(ys)).toEqual(
            before.flatMap(ys).map(y => Math.round(bottom + (y - bottom) * 0.5)),
        )
        expect(Math.min(...strokes.flatMap(ys))).toBeGreaterThanOrEqual(0)
    })

    // The clamp is a CLAMP, not a normalize: inside the box nothing is moved, so a drag lands
    // where the pointer left it. A normalize back to `pad` would undo every vertical drag and
    // the ink would snap out from under the cursor the moment the commit fired.
    test('a small move inside a standalone box is honoured exactly', () => {
        const text = standaloneSketch()
        const from = scanDrawBlocks(text)[0].fromLine
        const before = scanDrawBlocks(text)[0].strokes.flatMap(ys)
        const out = edited(text, from, [0, 1], s =>
            translateStrokes(s, 0, 10),
        )
        expect(scanDrawBlocks(out)[0].strokes.flatMap(ys)).toEqual(
            before.map(y => y + 10),
        )
    })

    // The clamp is a FLOOR, not a range. The old ceiling sat at `2 * pad`, which was the box's
    // bottom edge back when the height was `span + 2*pad`; the box now grows down with its ink
    // (InkOverlay's `growsDown` already let a resize run past that ceiling), and an anchored
    // drawing legitimately stores a minY of hundreds — the gap between the block boundary above
    // it and where the pen was. A `2 * pad` ceiling would have teleported one to the top of its
    // own box on the first lasso edit, which is the jump this whole contract exists to stop.
    test('a move DOWN is honoured in full and the box grows to hold it', () => {
        const text = standaloneSketch()
        const from = scanDrawBlocks(text)[0].fromLine
        const before = scanDrawBlocks(text)[0].strokes.flatMap(ys)
        const down = edited(text, from, [0, 1], s =>
            translateStrokes(s, 0, 400),
        )
        const strokes = scanDrawBlocks(down)[0].strokes
        expect(strokes.flatMap(ys)).toEqual(before.map(y => y + 400))
        // …and the ink is still inside its own box, because the box grew with it by the full
        // drag. A height measured from the ink's own SPAN would not have moved at all.
        expect(
            standaloneHeight(strokes, STANDALONE_PAD) -
                standaloneHeight(scanDrawBlocks(text)[0].strokes, STANDALONE_PAD),
        ).toBe(400)
    })

    test('a move UP past the widget top is floored at the boundary', () => {
        const text = standaloneSketch()
        const from = scanDrawBlocks(text)[0].fromLine
        const up = edited(text, from, [0, 1], s =>
            translateStrokes(s, 0, -400),
        )
        expect(Math.min(...scanDrawBlocks(up)[0].strokes.flatMap(ys))).toBe(0)
    })

    test('re-seating a standalone fence keeps the strokes RELATIVE positions', () => {
        const text = standaloneSketch()
        const from = scanDrawBlocks(text)[0].fromLine
        // Move only the second stroke down. Re-seating shifts the pair as a whole, so the gap
        // between them must have grown by exactly the drag.
        const before = scanDrawBlocks(text)[0].strokes
        const gapBefore = Math.min(...ys(before[1])) - Math.min(...ys(before[0]))
        const out = edited(text, from, [1], s =>
            translateStrokes(s, 0, 30),
        )
        const after = scanDrawBlocks(out)[0].strokes
        expect(Math.min(...ys(after[1])) - Math.min(...ys(after[0]))).toBe(
            gapBefore + 30,
        )
        expect(Math.min(...after.flatMap(ys))).toBe(STANDALONE_PAD)
    })

    test('leaves the prose byte-identical', () => {
        const text = attachedPair()
        const out = edited(text, scanDrawBlocks(text)[0].fromLine, [0], s =>
            translateStrokes(s, 5, 5),
        )
        expect(stripFences(out)).toBe('Annotated paragraph.\n\nSecond paragraph.\n')
    })

    // WAS: 'an unknown fence, an empty selection or a broken edit changes nothing', which
    // asserted `=== text` for all four. Same four cases, same behaviour on the document — but a
    // caller has to be able to TELL that its edit did not land, which "your input, back" never
    // said. commitSelectionEdit used to compare against `before` and return, so a lasso drag
    // against a fence that had moved was discarded with nothing written and nothing said.
    test('an unknown fence, an empty selection or a broken edit is REPORTED, never a silent no-op', () => {
        const text = attachedPair()
        const from = scanDrawBlocks(text)[0].fromLine
        expect(planStrokeEdit(text, 999, [0], s => s)).toEqual({
            ok: false,
            reason: 'fence-gone',
        })
        expect(planStrokeEdit(text, from, [], s => s)).toEqual({
            ok: false,
            reason: 'nothing-to-edit',
        })
        expect(planStrokeEdit(text, from, [9], s => s)).toEqual({
            ok: false,
            reason: 'nothing-to-edit',
        })
        // An `edit` that returns the wrong number of strokes would otherwise leave the fence
        // half-rewritten.
        expect(planStrokeEdit(text, from, [0, 1], s => s.slice(0, 1))).toEqual({
            ok: false,
            reason: 'edit-rejected',
        })
    })
})

// ── planReorder: dragging a drawing block to a new place ────────────────────────────────────

const REORDER_INK = [pen([10, STANDALONE_PAD, 180, 90, STANDALONE_PAD + 60, 180])]

/** Heading / drawing / paragraph / paragraph, with the drawing standalone at the top. */
function reorderNote(): string {
    return insertDrawBlock(
        'Alpha paragraph.\n\nBravo paragraph.\n\nCharlie paragraph.\n',
        2,
        REORDER_INK,
        true,
    )
}

describe('planReorder', () => {
    test('a drawing nothing closes is closed as it moves, and takes in no other', () => {
        const ink = (x: number) => encodeStrokes([{ t: 'pen', c: 'fg', w: 5, pts: [x, 2, 180, 3, 4, 180] }])
        const F = '```'
        const text = `- a\n  ${F}draw block\n  ${ink(1)}\n- b\n\ntext\n\n${F}draw block\n${ink(2)}\n${F}\n\nend`
        expect(planReorder(text, scanDrawBlocks(text)[0], 6)).toBe(
            `- a\n- b\n\ntext\n\n  ${F}draw block\n  ${ink(1)}\n  ${F}\n\n${F}draw block\n${ink(2)}\n${F}\n\nend`,
        )
    })

    test('a drawing of a list item that lands under code nobody closed in another is not that code', () => {
        const F = '```'
        const strokes: Stroke[] = [{ t: 'pen', c: 'fg', w: 5, pts: [1, 2, 180, 3, 4, 180] }]
        const drawing = (lead: string) => [`${F}draw block`, encodeStrokes(strokes), F].map(l => lead + l).join('\n')
        const drop = (text: string, under: string) => planReorder(text, scanNoteInk(text)[0]!, text.split(/\r?\n/).lastIndexOf(under) + 1)
        const found = (out: string) => scanNoteInk(out).map(b => [b.standalone, b.strokes])

        const above = `- a\n\n${drawing('  ')}\n- b\n  ${F}js\n  let x`
        for (const tail of ['', '\n', '\n\n\n', '\n- c', '\n\ntext']) {
            const out = drop(above + tail, '  let x')
            expect(out.replace(/\n+$/, '\n')).toStartWith(`- a\n\n- b\n  ${F}js\n  let x\n  ${F}\n\n${drawing('  ')}`)
            expect(found(out)).toEqual([[true, strokes]])
        }
        // on one of the blank lines after that code, which are still in it
        const blank = planReorder(`${above}\n\n\n`, scanNoteInk(above)[0]!, above.split('\n').length + 1)
        expect(found(blank)).toEqual([[true, strokes]])
        // the code comes first, its fence is on the item's own line, in tildes and with Windows line ends
        const under = `1. ~~~~\r\n   code\r\n2. b\r\n\r\n${drawing('\t').replaceAll('\n', '\r\n')}\r\n\r\nend\r\n`
        const up = drop(under, '   code')
        expect(up).toBe(`1. ~~~~\r\n   code\r\n   ~~~~\r\n\r\n${drawing('\t').replaceAll('\n', '\r\n')}\r\n\r\n2. b\r\n\r\nend\r\n`)
        expect(found(up)).toEqual([[true, strokes]])
        // one at the margin ends the item, so that code gets no closing line
        const margin = drop(`${drawing('')}\n\n- b\n  ${F}js\n  let x`, '  let x')
        expect(margin).toBe(`\n- b\n  ${F}js\n  let x\n\n${drawing('')}`)
        expect(found(margin)).toEqual([[true, strokes]])
    })

    test('moves the fence down the note and carries its ink with it byte-for-byte', () => {
        const text = reorderNote()
        const block = scanDrawBlocks(text)[0]
        const lines = text.split('\n')
        const charlie = lines.findIndex(l => l.startsWith('Charlie')) + 1
        const out = planReorder(text, block, charlie)

        const moved = scanDrawBlocks(out)
        expect(moved).toHaveLength(1)
        expect(moved[0].standalone).toBe(true)
        // The ink survived the move unchanged — a reorder is line surgery, not a re-encode.
        expect(moved[0].strokes).toEqual(REORDER_INK)
        // …and it really is below Charlie now, not merely still present.
        const outLines = out.split('\n')
        expect(moved[0].fromLine).toBeGreaterThan(
            outLines.findIndex(l => l.startsWith('Charlie')) + 1,
        )
    })

    test('the prose keeps its own order and content', () => {
        const text = reorderNote()
        const lines = text.split('\n')
        const charlie = lines.findIndex(l => l.startsWith('Charlie')) + 1
        const out = planReorder(text, scanDrawBlocks(text)[0], charlie)
        expect(out).not.toBe(text)
        expect(stripFences(out).trim().split('\n').filter(l => l.trim())).toEqual([
            'Alpha paragraph.',
            'Bravo paragraph.',
            'Charlie paragraph.',
        ])
    })

    // The failure a naive splice leaves behind: the blank line that separated the fence from the
    // block above stays put, stacks against the one below, and the note grows a blank line every
    // time the user drags the drawing.
    test('leaves no doubled blank line where the fence used to be', () => {
        const text = reorderNote()
        let out = text
        for (let i = 0; i < 3; i++) {
            const block = scanDrawBlocks(out)[0]
            const lines = out.split('\n')
            const bravo = lines.findIndex(l => l.startsWith('Bravo')) + 1
            out = planReorder(out, block, bravo)
        }
        expect(out).not.toContain('\n\n\n')
    })

    test('adds the separator a landing spot lacks', () => {
        const text = reorderNote()
        // Dropped immediately after Bravo's own line, which carries no blank of its own on
        // that side: the fence must not end up welded to the paragraph above it.
        const lines = text.split('\n')
        const bravo = lines.findIndex(l => l.startsWith('Bravo')) + 1
        const out = planReorder(text, scanDrawBlocks(text)[0], bravo)
        const outLines = out.split('\n')
        const fenceIdx = scanDrawBlocks(out)[0].fromLine - 1
        expect(outLines[fenceIdx - 1].trim()).toBe('')
        expect(outLines[fenceIdx - 2]).toContain('Bravo')
    })

    test('a drop on the fence itself is a no-op', () => {
        const text = reorderNote()
        const block = scanDrawBlocks(text)[0]
        expect(planReorder(text, block, block.fromLine)).toBe(text)
        expect(planReorder(text, block, block.toLine - 1)).toBe(text)
        // Both boundary slots too: directly above the fence and directly below it are the
        // place it already occupies.
        expect(planReorder(text, block, block.fromLine - 1)).toBe(text)
        expect(planReorder(text, block, block.toLine)).toBe(text)
    })

    test('moving to the very top keeps the note terminated', () => {
        const text = reorderNote()
        const block = scanDrawBlocks(text)[0]
        const lines = text.split('\n')
        const charlie = lines.findIndex(l => l.startsWith('Charlie')) + 1
        const moved = planReorder(text, block, charlie)
        const back = planReorder(moved, scanDrawBlocks(moved)[0], 0)
        expect(scanDrawBlocks(back)[0].fromLine).toBe(1)
        expect(back.endsWith('\n')).toBe(true)
        expect(scanDrawBlocks(back)[0].strokes).toEqual(REORDER_INK)
    })

    test('a fence dropped past the last line still terminates the file', () => {
        const text = reorderNote()
        const out = planReorder(text, scanDrawBlocks(text)[0], 999)
        expect(out.endsWith('\n')).toBe(true)
        expect(scanDrawBlocks(out)).toHaveLength(1)
    })
})

// Side by side columns: a stroke inside one column is written into that column, in the column's own
// units; one that reaches further goes after the block. Nothing drawn is ever dropped.
describe('ink over columns', () => {
    const text = `above\n\n${writeColumns(['left', 'right one\n\nright two'])}\n\nend`
    const line = (s: string, t = text) => t.split('\n').indexOf(s) + 1
    const box = (minX: number, maxX: number) => ({ minX, maxX, minY: 100, maxY: 300 })
    const table = (t = text): Seam[] => [
        { y: 90, afterLine: line('above', t), origin: 0, scale: 1, standalone: false },
        {
            y: 300,
            afterLine: line('<!-- /columns -->', t),
            origin: 100,
            scale: 1,
            standalone: false,
            columns: [
                { line: line('left', t), box: box(0, 480), dx: 0, dy: 100, scale: 0.5, seams: [{ y: Infinity, afterLine: line('left', t), origin: 0, scale: 0.5 }] },
                {
                    line: line('right two', t),
                    box: box(520, 1000),
                    dx: 520,
                    dy: 100,
                    scale: 0.5,
                    seams: [
                        { y: 100, afterLine: line('right one', t), origin: 0, scale: 0.5 },
                        { y: Infinity, afterLine: line('right two', t), origin: 50, scale: 0.5 },
                    ],
                },
            ],
        },
        { y: Infinity, afterLine: line('end', t), origin: 310, scale: 1, standalone: false },
    ]
    const owners = (t: string) => {
        const lines = t.split('\n')
        return scanNoteInk(t).map(b => ({ on: lines[b.attachedToLine! - 1], strokes: b.strokes }))
    }
    const prose = (t: string) => t.replace(/```draw[^\n]*\n[^\n]*\n```\n?/g, '').replace(/\n{2,}/g, '\n\n')

    test('a stroke in the right column is stored on the words under it, in that column', () => {
        const out = planCommitStrokes(text, [pen([540, 170, 255, 600, 180, 255])], table())
        const [only, ...rest] = owners(out)
        expect(rest).toEqual([])
        expect(only!.on).toBe('right two')
        // x: (540 - 520) / 0.5; y: ((170 - 100) / 0.5) * 0.5 - 50
        expect(only!.strokes[0]!.pts.slice(0, 2)).toEqual([40, 20])
        // drawn 5 wide, painted at half scale
        expect(only!.strokes[0]!.w).toBe(10)
        expect(prose(out)).toBe(prose(text))
    })

    test('a stroke across both columns goes after the block', () => {
        const out = planCommitStrokes(text, [pen([300, 150, 255, 700, 160, 255])], table())
        expect(owners(out).map(o => o.on)).toEqual(['<!-- /columns -->'])
        expect(prose(out)).toBe(prose(text))
    })

    test('strokes in, across and around the columns are all kept', () => {
        const drawn = [
            pen([10, 10, 255, 20, 20, 255]),
            pen([10, 150, 255, 20, 160, 255]),
            pen([540, 120, 255, 600, 130, 255]),
            pen([540, 170, 255, 600, 180, 255]),
            pen([300, 150, 255, 700, 160, 255]),
            pen([10, 330, 255, 20, 340, 255]),
        ]
        const out = planCommitStrokes(text, drawn, table())
        expect(owners(out).map(o => o.on)).toEqual(['above', 'left', 'right one', 'right two', '<!-- /columns -->', 'end'])
        expect(owners(out).flatMap(o => o.strokes)).toHaveLength(6)
    })

    test('a column that went away since leaves its ink on the block, or on the note', () => {
        const stroke = [pen([540, 170, 255, 600, 180, 255])]
        const fewer = `above\n\n${writeColumns(['left'])}\n\nend`
        for (const [now, seams] of [
            [fewer, table(fewer).map(s => ({ ...s }))],
            ['above\n\nleft\n\nend', table().map((s, i) => ({ ...s, afterLine: [1, 3, 5][i]! }))],
        ] as const)
            expect(scanNoteInk(planCommitStrokes(now, stroke, [...seams])).flatMap(b => b.strokes)).toHaveLength(1)
    })

    test('an empty column takes ink without touching the other', () => {
        const empty = `above\n\n${writeColumns(['left', ''])}\n\nend`
        const seams = table(empty)
        Object.assign(seams[1]!.columns![1]!, { seams: [], line: line('<!-- column -->', empty) })
        const out = planCommitStrokes(empty, [pen([540, 170, 255, 600, 180, 255])], seams)
        expect(scanNoteInk(out).flatMap(b => b.strokes)).toHaveLength(1)
        expect(findColumns(out.split('\n'))[0]!.columns).toHaveLength(2)
        expect(prose(out)).toContain('left')
    })

    test('erasing one stroke in a column leaves the rest of the note as it was', () => {
        const out = planCommitStrokes(text, [pen([540, 170, 255, 600, 180, 255])], table())
        const [block] = scanNoteInk(out)
        const erased = planErase(out, { fromLine: block!.fromLine, index: 0, stroke: block!.strokes[0]! })
        expect(erased.ok && prose(erased.text)).toBe(prose(text))
    })

    // After an edit by somebody else while the ink waits: the table follows it.
    const after = (from: number, to: number, insert = '', t = text) => {
        const before = Text.of(t.split('\n'))
        const changes = ChangeSet.of({ from, to, insert }, before.length)
        const now = changes.apply(before)
        return { now: now.toString(), seams: remapSeams(changes, before, now, table(t)) }
    }

    test('a column removed or added before the one drawn on does not take its ink', () => {
        const stroke = [pen([540, 170, 255, 600, 180, 255])]
        for (const { now, seams } of [
            after(text.indexOf('left'), text.indexOf('right one')),
            after(text.indexOf('left'), text.indexOf('left'), 'new\n\n<!-- column -->\n\n'),
        ])
            expect(owners(planCommitStrokes(now, stroke, seams)).map(o => o.on)).toEqual(['right two'])
    })

    test('ink on a column taken away meanwhile stays on the block, not on a neighbour', () => {
        const { now, seams } = after(text.indexOf('left'), text.indexOf('right one'))
        const out = planCommitStrokes(now, [pen([10, 150, 255, 20, 160, 255])], seams)
        expect(owners(out).map(o => o.on)).toEqual(['<!-- /columns -->'])
    })

    test('ink on an empty first column taken away meanwhile does not go to the next one', () => {
        const t = `above\n\n${writeColumns(['', 'right one\n\nright two'])}\n\nend`
        const before = Text.of(t.split('\n'))
        const seams = table(t)
        Object.assign(seams[1]!.columns![0]!, { seams: [], line: line('<!-- columns -->', t) })
        const changes = ChangeSet.of({ from: t.indexOf('<!-- columns -->') + 16, to: t.indexOf('right one') }, before.length)
        const now = changes.apply(before)
        const out = planCommitStrokes(now.toString(), [pen([10, 150, 255, 20, 160, 255])], remapSeams(changes, before, now, seams))
        expect(owners(out).map(o => o.on)).toEqual(['<!-- /columns -->'])
    })

    test('a drawing right above the block and a column are both kept in one flush', () => {
        const t = insertDrawBlock(text, 2, [pen([10, 20, 255, 60, 30, 255])], true)
        const seams = table(t)
        seams.splice(1, 0, { y: 98, afterLine: line('```draw block', t) - 1, origin: 91, scale: 1, standalone: true })
        const out = planCommitStrokes(t, [pen([10, 94, 255, 20, 95, 255]), pen([10, 150, 255, 20, 160, 255]), pen([540, 170, 255, 600, 180, 255])], seams)
        expect(owners(out).map((o): unknown[] => [o.on, o.strokes.length])).toEqual([
            [undefined, 1],
            ['left', 1],
            ['right two', 1],
            ['<!-- /columns -->', 1],
        ])
        expect(prose(out)).toBe(prose(t))
    })

    test('ink low on a drawing right above the block stays off the column under it', () => {
        const t = insertDrawBlock(text, 2, [pen([10, 20, 255, 60, 30, 255])], true)
        const seams = table(t)
        seams.splice(1, 0, { y: 110, afterLine: line('```draw block', t) - 1, origin: 91, scale: 1, standalone: true })
        const out = planCommitStrokes(t, [pen([10, 102, 255, 20, 104, 255])], seams)
        expect(owners(out).map((o): unknown => o.on)).toEqual([undefined, '<!-- /columns -->'])
    })

    test('under a code fence nobody closed, ink joins one drawing on the block', () => {
        const open = `above\n\n${writeColumns(['```js\nleft', 'right one\n\nright two'])}\n\nend`
        const seams = table(open)
        seams[1]!.columns![0]!.seams.unshift({ y: 60, afterLine: line('```js', open) - 1, origin: 0, scale: 0.5 })
        const inside = planCommitStrokes(open, [pen([10, 110, 255, 20, 170, 255])], seams)
        expect(owners(inside).map(o => [o.on, o.strokes.length])).toEqual([['<!-- /columns -->', 1]])
        const twice = planCommitStrokes(inside, [pen([300, 150, 255, 700, 160, 255])], table(inside))
        expect(owners(twice).map(o => [o.on, o.strokes.length])).toEqual([['<!-- /columns -->', 2]])
    })
})

// A drawing whose closing line is missing (a hand edit, a sync cut short): whatever is written under it
// would be its code, so it is closed first, and the table and the erases follow.
describe('ink in a note with a drawing nothing closes', () => {
    const F = '```'
    const ink = (y: number): Stroke => pen([10, y, 180, 30, y + 2, 180])
    const open = `${F}draw\n${encodeStrokes([ink(5)])}`
    const text = `x\n${open}\nThanks\n\nend\n`
    const seams: Seam[] = [
        { y: 20, afterLine: 1, origin: 0, scale: 1 },
        { y: 60, afterLine: 4, origin: 30, scale: 1 },
        { y: 100, afterLine: 6, origin: 80, scale: 1 },
    ]
    const owners = (t: string) => {
        const lines = t.split('\n')
        return scanNoteInk(t).map(b => [b.standalone ? 'own' : lines[b.attachedToLine! - 1], b.strokes.length])
    }
    const prose = (t: string) => t.replace(/```draw[^\n]*\n[^\n]*\n```\n?/g, '')

    test('ink under the words keeps them and every drawing, write after write', () => {
        const once = planCommitStrokes(text, [ink(50)], seams)
        expect(owners(once)).toEqual([['x', 1], ['Thanks', 1]])
        expect(prose(once)).toBe('x\nThanks\n\nend\n')
        const all = planCommitStrokes(text, [ink(10), ink(50), ink(90), ink(200)], seams)
        expect(owners(all)).toEqual([['x', 2], ['Thanks', 1], ['end', 1], ['own', 1]])
        expect(prose(all)).toBe('x\nThanks\n\nend\n')
        const [, second] = scanNoteInk(once)
        const erased = planErase(once, { fromLine: second!.fromLine, index: 0, stroke: second!.strokes[0]! })
        expect(erased.ok && owners(erased.text)).toEqual([['x', 1], ['Thanks', 0]])
    })

    test('nothing under it, or no ink in it', () => {
        const bare = planCommitStrokes(`x\n${open}`, [ink(50)], seams.slice(0, 1))
        expect(owners(bare)).toEqual([['x', 1], ['own', 1]])
        const words = planCommitStrokes(`x\n${F}draw\nsome words`, [ink(50)], [seams[0]!, { ...seams[1]!, afterLine: 3 }])
        expect(owners(words)).toEqual([['x', 0], ['some words', 1]])
    })

    test('a tap changes nothing', () => {
        expect(planCommitStrokes(text, [pen([1, 1, 1])], seams)).toBe(text)
    })

    test('an erase and a stroke in one session', () => {
        const ref = { fromLine: 2, index: 0, stroke: ink(5) }
        const out = planSessionText(text, [{ kind: 'erase', ref }, { kind: 'add', stroke: ink(50) }], seams, STANDALONE_PAD)
        expect(owners(out)).toEqual([['x', 0], ['Thanks', 1]])
        const below = planCommitStrokes(text, [ink(90)], seams)
        const last = scanNoteInk(below).at(-1)!
        const both = planSessionText(
            `x\n${open}\n${below.split('\n').slice(last.fromLine - 1).join('\n')}`,
            [{ kind: 'erase', ref: { fromLine: 4, index: 0, stroke: last.strokes[0]! } }, { kind: 'erase', ref }],
            seams,
            STANDALONE_PAD,
        )
        expect(scanNoteInk(both).map(b => b.strokes.length)).toEqual([0, 0])
    })

    test('a drawing dragged under it stays a drawing', () => {
        const block = insertDrawBlock(`a\n\n${text}`, 1, [ink(30)], true)
        const moved = planReorder(block, scanDrawBlocks(block)[0]!, block.trimEnd().split('\n').length)
        expect(owners(moved)).toEqual([['x', 1], ['own', 1]])
        expect(prose(moved).replace(/\n+/g, ' ')).toBe('a x Thanks end ')
    })

    test('in a column too', () => {
        const note = `${writeColumns([`left\n${open}\nThanks`, 'right'])}\n\nend`
        const { text: closed, lineOf } = closeDrawings(note)
        const lines = [note, closed].map(t => t.split('\n'))
        for (const word of ['left', 'Thanks', 'right', '<!-- /columns -->', 'end'])
            expect(lines[1]![lineOf(lines[0]!.indexOf(word) + 1) - 1]).toBe(word)
        expect(closeDrawings(closed).text).toBe(closed)
    })
})

// A fence written among the lines of code is that code, and its ink is never found again.
describe('ink on code', () => {
    const F = '```'
    const ink = (y: number): Stroke => pen([10, y, 180, 30, y + 2, 180])
    const owners = (t: string) => {
        const lines = t.split('\n')
        return scanNoteInk(t).map(b => [b.standalone ? 'own' : lines[b.attachedToLine! - 1], b.strokes.map(ys)])
    }
    const prose = (t: string) => t.replace(/```draw[^\n]*\r?\n[^\n]*\n```\r?\n?/g, '')
    // A row is 20 high.
    const seams: Seam[] = [
        { y: 20, afterLine: 1, origin: 0, scale: 1 },
        { y: 80, afterLine: 4, origin: 40, scale: 1, row: 20 },
    ]
    const open = `x\n\n${F}js\ncode`

    test('code nobody closed gets its closing line, and the ink goes under it', () => {
        for (const [end, nl] of [['', '\n'], ['\n', '\n'], ['\n\n', '\n'], ['\n', '\r\n']]) {
            const text = (open + end).replaceAll('\n', nl!)
            const closed = `${open}\n${F}${end}`.replaceAll('\n', nl!)
            const on = planCommitStrokes(text, [ink(50)], seams)
            expect(owners(on).map(([o, s]) => [String(o).trim(), s])).toEqual([[F, [[10, 12]]]])
            expect(prose(on).trimEnd()).toBe(closed.trimEnd())
            // Under it, the ink is measured from below the closing line.
            const under = planCommitStrokes(text, [ink(150)], seams)
            expect(owners(under)).toEqual([['own', [[50, 52]]]])
            // Ink on the row the closing line takes is on the code: a drawing starts no higher than its own top.
            const across = planCommitStrokes(text, [pen([10, 85, 180, 10, 120, 180])], seams)
            expect(owners(across).map(([o, s]) => [String(o).trim(), s])).toEqual([[F, [[45, 60]]], ['own', [[0, 20]]]])
            expect(prose(under).trimEnd()).toBe(closed.trimEnd())
        }
    })

    test('the code stays as it is for ink above it', () => {
        const out = planCommitStrokes(open, [ink(5)], seams)
        expect(owners(out)).toEqual([['x', [[5, 7]]]])
        expect(prose(out)).toBe(open)
    })

    test('a longer or tilde fence is closed by its own run', () => {
        for (const run of ['````', '~~~']) {
            const out = planCommitStrokes(`x\n\n${run}\n${F}`, [ink(150)], seams)
            expect(out).toStartWith(`x\n\n${run}\n${F}\n${run}\n`)
            expect(owners(out)).toEqual([['own', [[50, 52]]]])
        }
    })

    test('ink between the lines of code goes under the code, where it was drawn', () => {
        const table: Seam[] = [
            { y: 40, afterLine: 2, origin: 0, scale: 1, row: 20 },
            { y: 80, afterLine: 4, origin: 60, scale: 1, row: 20 },
        ]
        for (const close of [`\n${F}`, '']) {
            const seams = close ? [table[0]!, { ...table[1]!, y: 100, afterLine: 5 }] : table
            const out = planCommitStrokes(`${F}js\na\n\nb${close}`, [ink(10), ink(70)], seams)
            expect(owners(out)).toEqual([[F, [[10, 12], [-50, -48]]]])
            expect(prose(out).trimEnd()).toBe(`${F}js\na\n\nb\n${F}`)
        }
    })

    test('ink in one code that ends where another starts leaves both', () => {
        const text = `${F}\na\n\nb\n${F}\n${F}\nc\n\nd\n${F}`
        const table: Seam[] = [2, 7, 10].map((afterLine, i) => ({ y: 100 * (i + 1), afterLine, origin: 0, scale: 1 }))
        const out = planCommitStrokes(text, [ink(10), ink(110)], table)
        expect(owners(out)).toEqual([[F, [[110, 112], [10, 12]]]])
        expect(prose(out).trimEnd()).toBe(text)
    })

    test('ink in code right above code nobody closed is in neither', () => {
        for (const run of ['~~~', F]) {
            const text = `${F}js\na\n\nb\n${F}\n${run}\nc`
            const table: Seam[] = [2, 7].map((afterLine, i) => ({ y: 100 * (i + 1), afterLine, origin: 0, scale: 1 }))
            const out = planCommitStrokes(text, [ink(10)], table)
            expect(owners(out)).toEqual([[run, [[10, 12]]]])
            expect(prose(out).trimEnd()).toBe(`${text}\n${run}`)
        }
    })

    test('a drawing in a list item with its ink at the margin is no open code', () => {
        const text = `- a\n  ${F}draw\n${encodeStrokes([ink(5)])}\n  ${F}\n\nmore\n\nlast`
        const out = planCommitStrokes(text, [ink(10)], [{ y: 100, afterLine: 6, origin: 0, scale: 1 }])
        expect(owners(out).map(o => o[0])).toEqual(['- a', 'more'])
        expect(out).toEndWith(`${F}\n\nlast`)
    })

    test('a drawing dropped inside code leaves the ink of that code on it', () => {
        const code = insertDrawBlock(`x\n\n${F}js\na\n\nb\n${F}\n\nend`, 7, [ink(5)])
        const text = insertDrawBlock(code, 1, [ink(30)], true)
        const out = planReorder(text, scanDrawBlocks(text)[0]!, text.split('\n').indexOf('a') + 1)
        expect(owners(out)).toEqual([[F, [[5, 7]]], ['own', [[30, 32]]]])
    })

    test('dragging off a drawing that ended the code of a list item loses no drawing', () => {
        const d = (y: number, lead = '') => [`${F}draw block`, encodeStrokes([ink(y)]), F].map(l => lead + l).join('\n')
        const item = `- a\n  ${F}\n  code\n${d(5)}\n  words\n\n${d(30, '  ')}\n\nend`
        for (const note of [item, item.replaceAll('\n', '\r\n'), `${writeColumns([item, 'right'])}\n\nend`])
            for (const to of [0, note.split('\n').length]) {
                const out = planReorder(note, scanNoteInk(note)[0]!, to)
                expect(scanNoteInk(out).flatMap(b => b.strokes.map(ys)).sort()).toEqual([[30, 32], [5, 7]])
                expect(out.replaceAll('\r', '')).toContain(`  code\n  ${F}\n  words`)
            }
    })

    test('dragging off a drawing that ended a quoted code leaves the words under it words', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        const quote = `> ${F}\n> code\n${d}\n> words\n\nend`
        for (const note of [quote, quote.replaceAll('\n', '\r\n'), `${writeColumns([quote, 'right'])}\n\nend`])
            for (const to of [0, note.split('\n').length]) {
                const out = planReorder(note, scanNoteInk(note)[0]!, to)
                expect(scanNoteInk(out).map(b => b.strokes.map(ys))).toEqual([[[5, 7]]])
                expect(out.replaceAll('\r', '')).toContain(`> code\n\n> words`)
                expect(readsNoWorse(out, note)).toBe(true)
            }
    })

    test('and those under a deeper indented fence of a list item', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        for (const head of [`- a\n  ${F}\n  code`, `- a\n\n    ${F}\n    code`]) {
            const note = `${head}\n${d}\n      words\n\nend`
            const out = planReorder(note, scanNoteInk(note)[0]!, 0)
            expect(scanNoteInk(out)).toHaveLength(1)
            expect(out).toContain(`code\n  ${F}\n      words`)
            expect(readsNoWorse(out, note)).toBe(true)
        }
    })

    test('a fence that was text under a drawing takes no words into code once it is gone', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        const note = `- a\n${d}\n    ${F}\nwords\n\n  more`
        for (const text of [note, note.replaceAll('\n', '\r\n')]) {
            const out = planReorder(text, scanNoteInk(text)[0]!, 0)
            expect(scanNoteInk(out)).toHaveLength(1)
            expect(out.replaceAll('\r', '')).toContain(`    ${F}\n    ${F}\nwords`)
            expect(readsNoWorse(out, text)).toBe(true)
        }
    })

    test('a whole code block further down does not stop the words above it staying words', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        const block = (lead: string) => [`${F}js`, 'x', F].map(l => lead + l).join('\n')
        for (const note of [
            `> ${F}\n> code\n${d}\n> words\n${block('> ')}\n\nend`,
            `- a\n  ${F}\n  code\n${d}\n  words\n${block('  ')}\n\nend`,
        ]) {
            const out = planReorder(note, scanNoteInk(note)[0]!, 0)
            expect(scanNoteInk(out)).toHaveLength(1)
            expect(readsNoWorse(out, note)).toBe(true)
        }
    })

    test('the closing line a mend adds keeps Windows line ends, and reaches past a line of words', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        const atEnd = `- a\n${d}\n    ${F}`.replaceAll('\n', '\r\n')
        expect(planReorder(atEnd, scanNoteInk(atEnd)[0]!, 0)).not.toMatch(/(^|[^\r])\n/)
        const later = `- a\n${d}\n  text\n    ${F}\n  words\n  more\n\nend`
        expect(readsNoWorse(planReorder(later, scanNoteInk(later)[0]!, 0), later)).toBe(true)
    })

    test('the closing line a mend adds goes into no other drawing and no code block', () => {
        const d = (y: number, lead = '') => [`${F}draw block`, encodeStrokes([ink(y)]), F].map(l => lead + l).join('\n')
        const two = `- a\n${d(5)}\n  text\n${d(30, '  ')}\n    ${F}`
        expect(scanNoteInk(planReorder(two, scanNoteInk(two)[0]!, 0)).map(b => b.strokes.map(ys))).toEqual([[[5, 7]], [[30, 32]]])
        const code = `- a\n${d(5)}\n  text\n  ${F}js\n  [[x]]\n  ${F}\n    ${F}\n\nend`
        expect(planReorder(code, scanNoteInk(code)[0]!, 0)).toContain(`  ${F}js\n  [[x]]\n  ${F}\n`)
    })

    test('quoted code rejoins its own closing line', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        const note = `> ${F}\n> code\n${d}\n> more\n> ${F}\n\nend`
        expect(planReorder(note, scanNoteInk(note)[0]!, 0)).toContain(`> ${F}\n> code\n> more\n> ${F}`)
    })

    test('a closing line that would hide a drawing is not written', () => {
        const d = (y: number, lead = '') => [`${F}draw block`, encodeStrokes([ink(y)]), F].map(l => lead + l).join('\n')
        const above = `- a\n\n    ${F}\n    code\n${d(5)}\n\n    words\n\nend\n\n${d(30)}`
        const closedBelow = `- a\n\n    ${F}\n    code\n${d(5)}\n    more\n    ${F}\n\n    text\n\n${d(30, '    ')}\n\nend`
        for (const [note, to] of [[above, 1], [closedBelow, 0], [closedBelow, closedBelow.split('\n').length]] as const) {
            const out = planReorder(note, scanNoteInk(note)[0]!, to)
            expect(scanNoteInk(out)).toHaveLength(2)
        }
    })

    test('a closing line that would trade some words or a drawing for others is not written', () => {
        const d = (y: number, lead = '') => [`${F}draw block`, encodeStrokes([ink(y)]), F].map(l => lead + l).join('\n')
        const fewer = `- a\n\n    ${F}\n    code\n${d(5)}\n    w1\n    w2\n    w3\n    ${F}\n\n    w4\n\n    w5\n\nend`
        const traded = `- a\n\n    ~~~\n    code\n${d(5)}\n${d(30, '    ')}\n    ~~~\n\n    w1\n\nend`
        const stray = `- a\n  - b\n    ${F}\n    code\n${d(5)}\n\n    more\n\nend`
        for (const [note, to] of [[fewer, 0], [stray, 2]] as const) {
            const out = planReorder(note, scanNoteInk(note)[0]!, to)
            expect(out.split('\n').length).toBeLessThanOrEqual(note.split('\n').length + 2)
            expect(out.split('\n').filter(l => l.trim() === F || l.trim() === '~~~').length).toBe(
                note.split('\n').filter(l => l.trim() === F || l.trim() === '~~~').length,
            )
        }
        // the plain move would put the second drawing inside code, so this one takes its closing lines
        const both = planReorder(traded, scanNoteInk(traded)[0]!, 0)
        expect(scanNoteInk(both).map(b => b.strokes.map(ys))).toEqual([[[5, 7]], [[30, 32]]])
        expect(readsNoWorse(both, traded)).toBe(true)
    })

    test('a drawing dragged to the end of a note that ends in list code is still found', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        for (const note of [
            `- a\n${d}\n  ${F}js\nword`,
            `- a\n${d}\n  ${F}js\n~~~`,
            `- ${F}\n${d}\n  ${F}\nword\n`,
            `- ${F}\n${d}\n  ${F}\n> q`,
        ]) {
            const out = planReorder(note, scanNoteInk(note)[0]!, note.split('\n').length)
            expect(scanNoteInk(out).map(b => b.strokes.map(ys))).toEqual([[[5, 7]]])
            expect(out.trimEnd().endsWith(d)).toBe(true)
        }
    })

    test('a move that ends code hiding another drawing still moves', () => {
        const d = (y: number, open = `${F}draw block`) => [open, encodeStrokes([ink(y)]), F].join('\n')
        const hidden = `- a\n${d(5)}\n  ${F}js\nword\n\n${d(30)}\n`
        for (const [note, to] of [
            [hidden, 0],
            [hidden, hidden.split('\n').length],
            [`- a\n${d(5)}\n  ~~~\n${d(30, `${F}draw`)}`, 8],
        ] as const) {
            const out = planReorder(note, scanNoteInk(note)[0]!, to)
            expect(out).not.toBe(note)
            expect(scanNoteInk(out).map(b => b.strokes.map(ys)).sort()).toEqual([[[30, 32]], [[5, 7]]])
        }
    })

    test('uncovering a hidden drawing never turns words into code', () => {
        const d = (y: number) => [`${F}draw block`, encodeStrokes([ink(y)]), F].join('\n')
        const note = `- a\n  ${F}\n  code\n${d(5)}\n  - [ ] call [[Bob]]\n  ${F}\n${d(30)}\n  ${F}\n\ntail\n`
        for (const to of [0, note.split('\n').length]) {
            const out = planReorder(note, scanNoteInk(note)[0]!, to)
            expect(out === note || readsNoWorse(out, note)).toBe(true)
        }
    })

    test('a note with Windows line ends has them on every line after a move', () => {
        const d = [`${F}draw block`, encodeStrokes([ink(5)]), F].join('\n')
        for (const note of [`${d}\n`, `words\n\n${d}\nmore\n`, `- a\n${d}\n  ${F}js\nword`, `${d}\n\n${F}js\nx`]) {
            const windows = note.replaceAll('\n', '\r\n')
            for (let to = 0; to <= note.split('\n').length; to++) {
                const out = planReorder(windows, scanNoteInk(windows)[0]!, to)
                expect(out).not.toMatch(/(^|[^\r])\n|\r(?!\n)/)
                expect(out.replaceAll('\r\n', '\n')).toBe(planReorder(note, scanNoteInk(note)[0]!, to))
            }
        }
    })

    test('code with its own closing line further down is left to it', () => {
        const note = `- a\n  ${F}\n  one\n${F}draw block\n${encodeStrokes([ink(5)])}\n${F}\n  two\n  ${F}\n`
        expect(planReorder(note, scanNoteInk(note)[0]!, 0)).toContain(`  one\n  two\n  ${F}`)
    })

    test('a drawing dropped where it already is changes nothing', () => {
        const note = `- a\n  ${F}\n  code\n\n${F}draw block\n${encodeStrokes([ink(5)])}\n${F}\n\n  words\n\nend`
        expect(planReorder(note, scanNoteInk(note)[0]!, 3)).toBe(note)
    })

    test('ink in code of a list item goes under that code', () => {
        const text = `- a\n  ${F}\n  b\n\n  c\n\nend`
        const table: Seam[] = [3, 5, 7].map((afterLine, i) => ({ y: 100 * (i + 1), afterLine, origin: 0, scale: 1 }))
        const out = planCommitStrokes(text, [ink(10)], table)
        expect(owners(out)).toEqual([['  c', [[10, 12]]]])
        expect(prose(out)).toBe(text)
    })

    test('a table older than the note still leaves the ink outside the code', () => {
        const out = planCommitStrokes(`${F}js\na\n\nb\n${F}`, [ink(10)], [{ y: 40, afterLine: 2, origin: 0, scale: 1 }])
        expect(owners(out)).toEqual([[F, [[10, 12]]]])
    })

    test('a drawing dropped on code goes under it', () => {
        const drawn = insertDrawBlock(`x\n\n${F}js\na\n\nb`, 1, [ink(30)], true)
        for (const text of [drawn, `${drawn}\n${F}\n\nend`])
            for (const word of ['a', 'b']) {
                const out = planReorder(text, scanDrawBlocks(text)[0]!, text.split('\n').indexOf(word) + 1)
                expect(owners(out)).toEqual([['own', [[30, 32]]]])
                expect(out).toContain(`${F}js\na\n\nb\n${F}\n\n${F}draw block`)
            }
    })
})

describe('a note with mixed or unclosed code', () => {
    const ink = (y: number): Stroke => pen([10, y, 180, 30, y + 2, 180])
    const F = '```'
    const d = (y: number, lead = '') => [`${F}draw block`, encodeStrokes([ink(y)]), F].map(l => lead + l).join('\n')

    test('a move leaves no code open at the note end, and turns no words into code', () => {
        for (const note of [
            `- b\n  ${F}\n${d(5)}`,
            `- b\n  ~~~\n${d(5)}\n- a\n\n- b`,
            `${d(5)}\nwords\n- a\n- b\n  ${F}\n- a\n- ${F}\n    ${F}`,
        ]) {
            for (let to = 0; to <= note.split('\n').length; to++) {
                const out = planReorder(note, scanNoteInk(note)[0]!, to)
                expect(openCode(out)).toBeNull()
                expect(keepsWords(out, note)).toBe(true)
                expect(scanNoteInk(out)).toHaveLength(1)
            }
        }
    })

    test('columns are found with Windows line ends, so a fence open in one hides nothing in the other', () => {
        const note = `${writeColumns([`${F}js\ncode`, d(5)])}\n\nend`.replaceAll('\n', '\r\n')
        expect(scanNoteInk(note).map(b => b.strokes.map(ys))).toEqual([[[5, 7]]])
    })

    test('ink committed to a note with Windows line ends adds no other line ends', () => {
        const note = `${F}js\nx`.replaceAll('\n', '\r\n')
        const out = planCommitStrokes(note, [ink(10)], [{ y: 40, afterLine: 2, origin: 0, scale: 1 }])
        expect(scanNoteInk(out)).toHaveLength(1)
        expect(out).not.toMatch(/(^|[^\r])\n|\r(?!\n)/)
    })

    test('a move leaves no new code open to the end of a column', () => {
        const note = `${writeColumns([`- b\n  ~~~\n${d(5)}`, 'right'])}\n\nend`
        for (let to = 0; to <= note.split('\n').length; to++) {
            const out = planReorder(note, scanNoteInk(note)[0]!, to)
            expect(codeAtEnds(out).filter((open, i) => open && !codeAtEnds(note)[i])).toEqual([])
        }
    })

    test('ink in a column with Windows line ends, under a first line without them, is kept', () => {
        const note = `first\n${writeColumns(['b\nc', 'right']).replaceAll('\n', '\r\n')}`
        const lines = note.split('\n')
        const column = { line: 4, box: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, dx: 0, dy: 0, scale: 1, seams: [{ y: 100, afterLine: 4 }] }
        const close = lines.findIndex(l => l.includes('/columns')) + 1
        const out = planCommitStrokes(note, [ink(10)], [{ y: 200, afterLine: close, columns: [column] }])
        expect(scanNoteInk(out)).toHaveLength(1)
        expect(out).not.toContain('\r\r')
    })
})

test('a column with Windows line ends in a mixed note takes strokes as a plain one does', () => {
    const F = '```'
    const ink = (y: number): Stroke => pen([10, y, 180, 30, y + 2, 180])
    const commit = (note: string, under?: string): string => {
        let out = note
        for (let n = 0; n < 2; n++) {
            const lines = out.split('\n').map(l => l.replace(/\r$/, ''))
            const close = lines.indexOf('<!-- /columns -->') + 1
            const line = under ? lines.indexOf(under) + 1 : lines.indexOf('<!-- column -->') - 1
            const column = { line, box: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, dx: 0, dy: 0, scale: 1, seams: [{ y: 100, afterLine: line }] }
            out = planCommitStrokes(out, [ink(10)], [{ y: 200, afterLine: close, columns: [column] }])
        }
        return out
    }
    for (const left of ['b\n\nc', `b\n${F}\ncode`, `- b\n  ${F}\n  code`, `b\n\n${F}draw\n${encodeStrokes([ink(5)])}\nkept words\n${F}`]) {
        const columns = writeColumns([left, 'right'])
        const out = commit(`first\n${columns.replaceAll('\n', '\r\n')}`)
        expect(out).not.toContain('\r\r')
        expect(out.replaceAll('\r', '')).toBe(commit(`first\n${columns}`))
    }
    // the stroke joins the drawing under `b`, whose closing line is the column's last
    const drawn = writeColumns([`b\n${F}draw\n${encodeStrokes([ink(5)])}\nkept words\n${F}`, 'right'])
    const out = commit(`first\n${drawn.replaceAll('\n', '\r\n')}`, 'b')
    expect(out).not.toContain('\r\r')
    expect(out.replaceAll('\r', '')).toBe(commit(`first\n${drawn}`, 'b'))
})

test('a column that stops ending in code does not let the note start to', () => {
    const d = `\`\`\`draw block\n${encodeStrokes([pen([10, 5, 180, 30, 7, 180])])}\n\`\`\``
    const note = `${writeColumns([`- b\n  ~~~\n${d}\n  \`\`\``, 'right'])}\n\n- q\n  ~~~`
    for (let to = 0; to <= note.split('\n').length; to++)
        expect(openCode(planReorder(note, scanNoteInk(note)[0]!, to)) === null).toBe(openCode(note) === null)
})

test('a column that stops ending in code does not let another one start to', () => {
    const d = `\`\`\`draw block\n${encodeStrokes([pen([10, 5, 180, 30, 7, 180])])}\n\`\`\``
    const note = writeColumns(['- q\n\n  ~~~', `- b\n  ~~~\n${d}\n  \`\`\``])
    for (let to = 0; to <= note.split('\n').length; to++) {
        const before = codeAtEnds(note)
        expect(codeAtEnds(planReorder(note, scanNoteInk(note)[0]!, to)).some((open, i) => open && !before[i])).toBe(false)
    }
})

test('a move in a column with Windows line ends lands as in a plain note', () => {
    const d = `\`\`\`draw block\n${encodeStrokes([pen([10, 5, 180, 30, 7, 180])])}\n\`\`\``
    const plain = `first\n${writeColumns([`- a\n\n  \`\`\`\n  code\n${d}\n  more`, 'right'])}\n\nend`
    const mixed = plain.replaceAll('\n', '\r\n').replace('first\r\n', 'first\n')
    for (let to = 0; to <= plain.split('\n').length; to++) {
        const out = planReorder(mixed, scanNoteInk(mixed)[0]!, to)
        expect(out.replaceAll('\r', '')).toBe(planReorder(plain, scanNoteInk(plain)[0]!, to))
    }
})

test('a column with Windows line ends keeps a lone carriage return and takes a doubled one', () => {
    const column = (left: string) => `first\n${writeColumns([left, 'right']).replaceAll('\n', '\r\n')}`
    const lone = column('one\rtwo')
    expect(editColumn(lone, findColumns(lone.split('\n'))[0]!, 0, c => c)).toBe(lone)
    const d = `\`\`\`draw block\n${encodeStrokes([pen([10, 5, 180, 30, 7, 180])])}\n\`\`\``
    const doubled = column(`- a\n\n  \`\`\`\n  code\n  \`\`\`\r\n${d}\n  more`)
    for (let to = 0; to <= doubled.split('\n').length; to++)
        expect(() => planReorder(doubled, scanNoteInk(doubled)[0]!, to)).not.toThrow()
})

test('a stroke into a column with a doubled line end is found again', () => {
    const note = `first\n${writeColumns(['a\nb', 'right']).replaceAll('\n', '\r\n')}`.replace('a\r\n', 'a\r\r\n')
    const lines = note.split('\n').map(l => l.replace(/\r+$/, ''))
    const line = lines.indexOf('b') + 1
    const column = { line, box: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, dx: 0, dy: 0, scale: 1, seams: [{ y: 100, afterLine: line }] }
    const close = lines.indexOf('<!-- /columns -->') + 1
    const out = planCommitStrokes(note, [pen([10, 10, 180, 30, 12, 180])], [{ y: 200, afterLine: close, columns: [column] }])
    expect(scanNoteInk(out)).toHaveLength(1)
    expect(out).not.toContain('\r\r')
})
