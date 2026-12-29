// app/src/editor/ink/inkSession.ts
// Pure planning for the ink overlay's drawing session: turning the op log into document text,
// and carrying pending erases across a document change the overlay did not make. No framework
// imports; the overlay owns the signals and the dispatch.
import type { ChangeDesc, Text } from '@codemirror/state'
import type { Stroke } from '../../../../core/src/drawing/model'
import { closeDrawings } from '../../../../core/src/drawing/noteInk'
import { moveSeams, planCommitStrokes, planErase, type Seam } from '../inkCommit'
import { remapAnchorLine } from '../inkRemap'
import type { InkOp } from './inkGeometry'

/** A plan that could not apply is dropped, and dropping it silently is the defect this whole
 *  path was rewritten for. There is no user-facing channel from inside the overlay, so the
 *  console is the loud part — but the STRUCTURAL guarantee is the one that matters: the op is
 *  only ever dropped after the document has been consulted, never applied to a guess. */
export const dropped = (what: string, reason: string, detail: unknown): void => {
    console.warn(`[ink] dropped a pending ${what}: ${reason}`, detail)
}

/** Turn the session's op log into the document text it commits to.
 *
 *  Erases go first, each resolved against the text AS IT STANDS at that point in the loop —
 *  addressing a stroke by its own content makes splice ordering moot, because the second op
 *  re-finds its stroke wherever the first splice left it. Every added stroke then goes in
 *  through a single planCommitStrokes call, which orders the fence inserts bottom-up for itself. */
export function planSessionText(
    before: string,
    pending: InkOp[],
    seams: Seam[],
    standalonePad: number,
): string {
    // Erasing closes a fence nothing closed, which moves the lines under it: that is done first, for all.
    const { text: closed, lineOf } = pending.some(op => op.kind === 'erase')
        ? closeDrawings(before)
        : { text: before, lineOf: (line: number) => line }
    let text = closed
    for (const op of pending) {
        if (op.kind !== 'erase') continue
        const plan = planErase(text, { ...op.ref, fromLine: lineOf(op.ref.fromLine) })
        if (plan.ok) {
            text = plan.text
            continue
        }
        // Its fence moved out from under it, or another writer had already taken that
        // stroke. Either way there is nothing here to erase, and erasing whatever now sits
        // at that index would remove ink the user never pointed at.
        dropped('erase', plan.reason, op.ref)
    }
    return planCommitStrokes(
        text,
        pending.flatMap(o => (o.kind === 'add' ? [o.stroke] : [])),
        closed === before ? seams : moveSeams(seams, lineOf),
        standalonePad,
    )
}

/** The pending erases carried across a foreign change: each erase's `fromLine` is remapped, an
 *  erase whose fence was deleted is dropped audibly, and adds pass through. Returns `prev`
 *  itself when nothing moved — this runs on every foreign keystroke and the canvases repaint
 *  off the op log's identity. */
export function remapOps(
    prev: InkOp[],
    changes: ChangeDesc,
    beforeDoc: Text,
    afterDoc: Text,
): InkOp[] {
    const out: InkOp[] = []
    let moved = false
    for (const op of prev) {
        if (op.kind !== 'erase') {
            out.push(op)
            continue
        }
        const fromLine = remapAnchorLine(
            changes,
            beforeDoc,
            afterDoc,
            op.ref.fromLine,
        )
        if (fromLine === null) {
            // The change deleted across the fence. There is no line to carry this to,
            // and the nearest surviving one would just be a guess at somebody else's
            // fence — so the op goes, and it goes audibly.
            dropped('erase', 'fence deleted by another writer', op.ref)
            moved = true
            continue
        }
        if (fromLine !== op.ref.fromLine) moved = true
        out.push({ kind: 'erase', ref: { ...op.ref, fromLine } })
    }
    return moved ? out : prev
}

/** The pending add strokes, in order. */
export const pendingStrokesOf = (ops: InkOp[]): Stroke[] =>
    ops.flatMap(o => (o.kind === 'add' ? [o.stroke] : []))
