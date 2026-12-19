// app/src/editor/scrollSpot.ts
// A CodeMirror scroll snapshot as plain data, so a note's place can be stored across a restart.
//
// `view.scrollSnapshot()` is the reliable way to put a fresh view back where an old one was: it
// anchors to a DOCUMENT POSITION (the line at the top of the view) and the pixels between that
// line's top and the view's top, and CodeMirror re-applies it as it measures off-screen lines
// (scrollMemory.ts says why a pixel scrollTop lands at the bottom instead). The effect it returns is
// an opaque object that cannot go into localStorage, so this module reads its two numbers out and
// builds the same snapshot effect back from them.
//
// The snapshot's value is CodeMirror's internal `ScrollTarget` (`range`, `yMargin`, `xMargin`,
// `isSnapshot`); `scrollSpot.test.ts` pins that shape, so an upgrade that changes it fails there.
// When it cannot be read or built, the spot is skipped (`undefined`) or the restore falls back to
// the public `scrollIntoView`, which lands on the same line.
//
// A raw position goes stale when text above it changes while the spot sits in storage (an agent's
// write, an edit made with the app closed), so a stored spot also carries its line: the number, the
// opening words and the column. `resolveSpotPos` lands on that line again when the text moved, the
// copy nearest the old line number when several lines start the same way.
import {
    EditorSelection,
    type Text,
    type StateEffect,
    type StateEffectType,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/** Where a note is scrolled: the position at the top of the view, how far the view's top sits
 *  below that line's top, in pixels, and the sideways scroll (a wide line with wrapping off). */
export type NoteScrollSpot = {
    pos: number
    yMargin: number
    xMargin?: number
    /** The line `pos` was on (1-based), its opening words, and `pos`'s column in it. */
    line?: number
    text?: string
    col?: number
}

/** How many of a line's opening characters a spot keeps to find the line again. */
export const SPOT_ANCHOR_CHARS = 48
/** The shortest opening that is searched for; a shorter one (a blank line) is too common. */
const MIN_ANCHOR_CHARS = 3

type TargetShape = {
    range: { head: number }
    yMargin: number
    xMargin?: number
    isSnapshot?: boolean
}

export function isNoteScrollSpot(v: unknown): v is NoteScrollSpot {
    const s = v as NoteScrollSpot
    return (
        !!s &&
        Number.isInteger(s.pos) &&
        s.pos >= 0 &&
        Number.isFinite(s.yMargin) &&
        (s.xMargin === undefined || Number.isFinite(s.xMargin)) &&
        (s.line === undefined || (Number.isInteger(s.line) && s.line >= 1)) &&
        (s.text === undefined || typeof s.text === 'string') &&
        (s.col === undefined || (Number.isInteger(s.col) && s.col >= 0))
    )
}

/** `spot` with the line it sits on in `doc` recorded beside its position. */
export function anchorSpot(spot: NoteScrollSpot, doc: Text): NoteScrollSpot {
    const line = doc.lineAt(Math.min(spot.pos, doc.length))
    return {
        ...spot,
        line: line.number,
        text: line.text.slice(0, SPOT_ANCHOR_CHARS),
        col: spot.pos - line.from,
    }
}

/** The position in `doc` the spot points at now: its own position while its line still sits
 *  there, else the line with the same opening words nearest the old line number, else the same
 *  line number, else the position clamped to the document. */
export function resolveSpotPos(spot: NoteScrollSpot, doc: Text): number {
    const clamped = Math.min(spot.pos, doc.length)
    if (spot.text === undefined || spot.col === undefined) return clamped
    const col = spot.col
    const at = (n: number) => {
        const l = doc.line(n)
        return l.from + Math.min(col, l.length)
    }
    const here = doc.lineAt(clamped)
    if (here.text.startsWith(spot.text) && clamped - here.from === col) return clamped
    if (spot.text.trim().length >= MIN_ANCHOR_CHARS) {
        const want = spot.line ?? here.number
        let best = 0
        for (let n = 1; n <= doc.lines; n++) {
            if (!doc.line(n).text.startsWith(spot.text)) continue
            if (!best || Math.abs(n - want) < Math.abs(best - want)) best = n
        }
        if (best) return at(best)
    }
    if (spot.line !== undefined && spot.line <= doc.lines) return at(spot.line)
    return clamped
}

/** The plain spot a `view.scrollSnapshot()` effect holds, or undefined when it is not one. */
export function spotOfSnapshot(
    effect: StateEffect<unknown>,
): NoteScrollSpot | undefined {
    const t = effect.value as TargetShape | undefined
    if (!t || t.isSnapshot !== true) return undefined
    const spot: NoteScrollSpot = { pos: t.range?.head, yMargin: t.yMargin }
    if (typeof t.xMargin === 'number' && t.xMargin !== 0) spot.xMargin = t.xMargin
    return isNoteScrollSpot(spot) ? spot : undefined
}

/** A snapshot effect that scrolls a view of `doc` back to `spot`. */
export function snapshotOfSpot(
    spot: NoteScrollSpot,
    doc: Text,
): StateEffect<unknown> {
    const pos = resolveSpotPos(spot, doc)
    const probe = EditorView.scrollIntoView(pos)
    const Target = (probe.value as object).constructor as new (
        ...args: unknown[]
    ) => TargetShape
    const built = new Target(
        EditorSelection.cursor(pos),
        'start',
        'start',
        spot.yMargin,
        spot.xMargin ?? 0,
        true,
    )
    if (built.isSnapshot === true && built.range?.head === pos)
        return (
            probe as unknown as { type: StateEffectType<unknown> }
        ).type.of(built)
    // The internal shape moved: land the same line at the top through the public API.
    return EditorView.scrollIntoView(pos, {
        y: 'start',
        yMargin: spot.yMargin,
    }) as StateEffect<unknown>
}
