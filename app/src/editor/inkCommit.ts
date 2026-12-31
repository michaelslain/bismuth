// app/src/editor/inkCommit.ts
//
// The PURE half of "a stroke becomes markdown": given a note's text, the strokes of one drawing
// session in absolute ink-logical coordinates, and a table describing the note's blocks, produce
// the new note text with each stroke cut at every seam it crossed and each piece written into its
// owning block's ```draw fence (creating fences that do not exist yet).
//
// NO CodeMirror and NO DOM import, deliberately, for two reasons: it runs headless under
// `bun test` (see the comment at the top of blockRegions.ts for why that constraint exists here),
// and text-to-text is what lets InkOverlay apply a whole drawing session as ONE transaction.
//
// ── A PLAN THAT CANNOT APPLY IS NEVER SILENT ────────────────────────────────────────────────
//
// A plan is made when the user's hand moves and spent up to COMMIT_DELAY later, so between the
// two anything else may have written the note — the daemon, the CLI, a second window, an
// external editor. Two rules follow, and both are load-bearing:
//
//   - **A pending op is addressed by something that survives an edit.** A raw line number does
//     not: a foreign insert above the fence moves it, and looking the fence up by the old number
//     found nothing. A raw stroke index does not either: a foreign rewrite of that fence's
//     payload leaves the index naming a DIFFERENT stroke. So an erase carries a StrokeRef — a
//     remapped line plus the stroke itself — and resolves the index from the stroke's content.
//   - **A failure is REPORTED, never returned as the input text.** Those two used to be the same
//     value. `flushNow` could not tell them apart, so it dropped the op either way, and the
//     erased stroke reappeared on the next repaint: *"switching to daraw mode can bring back
//     things that were already deleted"*, reproduced 5/5 and traced to exactly this.
//
// An unresolvable op is dropped LOUDLY. It is never applied to a guess — splicing a different
// stroke is worse than losing an erase, because nothing looks wrong afterwards.
//
// The remapping itself is not here: the change set exists only inside CodeMirror's update
// listener, so it lives in the (equally headless, CodeMirror-state-only) inkRemap.ts, and this
// module takes the already-remapped reference as an argument.
//
// ── The coordinate contract ─────────────────────────────────────────────────────────────────
// The user asked for one thing: "if a drawing is drawn on text, it follows the text." Two edges
// of that are easy to get wrong, and both were, before this contract:
//
//   - ATTACHED (` ```draw `, decorating the block above it). Its ink is stored relative to the
//     TOP of that block, in UNSCALED PIXELS.
//       * TOP, not bottom, because markdown grows DOWNWARD. Typing into an annotated paragraph
//         moves its bottom by a full line pitch and leaves its top exactly where it was, so the
//         top is the zero-drift edge for the common direction. Bottom-anchoring maximises drift
//         (measured: an annotation slid 18px on one typed line).
//       * PIXELS, not the 680px logical column, because line heights do not rescale with pane
//         width but a logical offset does. Storing y scaled made ink walk away from its text
//         whenever the pane resized (measured: 37px at 55% width, with no text change at all).
//         x STAYS scaled, so the annotation keeps spanning the same words; a narrow pane
//         therefore squashes annotation ink horizontally, which is the accepted trade.
//   - STANDALONE (` ```draw block `): the widget runs from its own top down to one `pad` past
//     the ink (drawBlockGeometry.ts's `standaloneHeight`) and the ink paints inside it, in the
//     uniform logical space — a standalone drawing has no text to stay aligned with, so it
//     should scale as a whole. Its widget top is THE BLOCK BOUNDARY ABOVE IT, and the ink keeps
//     the real distance below that boundary it was drawn at. Only ink with no boundary above it
//     at all has nothing to measure against, and only that is normalized to `pad`.
//
// `Seam.origin` and `Seam.scale` carry that per band: stored y = `y * scale - origin`. An
// attached band passes the live content scale and its block top in pixels; a standalone band
// passes scale 1 and its widget top in logical units.
//
// ── NORMALIZATION IS THE LAST RESORT, NOT THE DEFAULT ───────────────────────────────────────
// Normalizing exists because a fence being created from nothing has no widget yet, so there is
// no top to measure an offset against. When there IS a real edge to measure against, using it
// beats inventing one, and every way of getting that wrong is something the user reported as
// "the block transition is not seamless, and blocks are visible":
//
//   - A CUT CONTINUATION keeps its offset from the seam it was cut at. One stroke from y=5 to
//     y=205 over a paragraph ending at y=60 used to commit as `5..60` attached and `24..169`
//     standalone: the halves met when they were drawn and no longer did afterwards, because the
//     lower half had been re-seated against a pad it never had. Now the group is rebased against
//     the seam (its topmost ink stores 0) and the fence goes DIRECTLY after the block that ends
//     at that seam, so the widget's top IS the seam and the halves are contiguous again. Both
//     halves are needed: rebasing without moving the fence leaves the trailing blank lines'
//     height between them.
//   - INK NEAR THE DRAWING ABOVE IT joins that drawing instead of stacking a second fence under
//     it. Three sessions of one sketch produced three consecutive ` ```draw block ` fences, each
//     independently normalized to `pad` and each reserving `pad` again below its ink — which is
//     exactly the "visible blocks" the user saw. The trailing band now extends the standalone
//     fence directly above it when its ink starts within `pad` of that fence's own box, storing
//     against the same widget top, so the new strokes land where they were drawn. Ink well clear
//     of it still starts a drawing of its own.
//   - INK DRAWN IN GENUINELY EMPTY SPACE keeps its distance from the boundary above it, exactly
//     the way a cut continuation keeps its distance from the seam. This REVERSES the design's
//     original "a fence created from scratch is normalized", because normalizing had nothing to
//     normalize AGAINST: the widget lands wherever the fence's three lines fall in the document,
//     which is not where the pen was. Measured in the running app, driving real pointer events:
//     ink drawn 90px below the prose reappeared 68px higher the moment the pen lifted, and ink
//     drawn 380px below it reappeared 358px higher — the further into blank space, the further
//     it jumped, because the fence's widget lands right under the prose either way. (An earlier
//     measurement on a longer note had it move the other way, 105 down to 146; the direction is
//     whichever side of the pen the fence's lines happen to fall on.) That jump is the rest of
//     the user's "not seamless", and it is NOT merely cosmetic — the ink moves and THE HAND DOES
//     NOT, so the next stroke
//     can start more than a `pad` below the box the first one was relocated into and open a
//     SECOND drawing. Anchoring deletes the relocation, so there is no drift left for a distance
//     gate to have to catch: the widget top IS the boundary above, the ink stores its true
//     offset below it, and the box grows down to hold it.
//
// ── A DRAWING NEVER DISPLACES TEXT ──────────────────────────────────────────────────────────
// The rule that outranks all of the above when they conflict, and the third and last cause of
// the user's "when i finish drawing, things jump around, spacing is made": a STANDALONE fence
// reserves real height, so writing one above prose — creating it, or growing one already there
// — moves every line below it, and unlike the two causes above the ink is exactly where it was
// drawn while the DOCUMENT slides out from under it. Measured in the running app, one stroke
// across an existing drawing's lower edge moved all three paragraphs below it down 41.9px, and
// did it again on every stroke. `undisplacingBand` and `trailingAnchor`'s last-content guard
// hold the invariant; `lastContentLine` is what both ask.
//
// A band also says which KIND of fence it wants (`Seam.standalone`), and that is written into
// the fence's info string. Nothing here reads a blank line to decide a mode any more: that
// inference let an edit elsewhere in the note reinterpret already-stored geometry under the
// other rule, which is a whole class of defect rather than one bug.
import { splitStrokeAtSeams } from '../../../core/src/drawing/splitStroke'
import {
    insertDrawBlock,
    writeDrawBlock,
    type DrawBlock,
} from '../../../core/src/drawing/drawBlocks'
import { closeDrawings, codeEnds, columnsClosingAt, editColumn, codeAtEnds, keepsWords, openCode, openItemCode, openFences, openItemCodeAt, readsNoWorse, scanNoteInk } from '../../../core/src/drawing/noteInk'
import { readFences } from '../../../core/src/codeFences'
import { columnText, type ColumnsBlock } from '../../../core/src/noteColumns'
import { roundStrokes, type Stroke } from '../../../core/src/drawing/model'
import { frontmatterCloseLine } from './frontmatterUtils'
import { clamp } from '../math'

/** One block's contribution to the seam table.
 *
 *  `y` — where this block ENDS, in absolute ink-logical units. This is the cut line: a stroke
 *  passing through it is split there. The table MUST be ascending in `y`; `splitStrokeAtSeams`
 *  walks it by index and returns nonsense (not an error) for an unsorted list.
 *
 *  `afterLine` — the 1-based line after which this block's ```draw fence lives, or would be
 *  inserted. For a text block that is its last line. For a band that is ITSELF an existing
 *  standalone drawing it is the blank line directly above that fence, so the one lookup rule
 *  ("the fence at `afterLine + 1`") covers both cases.
 *
 *  `standalone` — the kind of fence this band wants when one has to be created: a drawing of
 *  its own (` ```draw block `) rather than an annotation on the block above (` ```draw `).
 *  Defaults to attached.
 *
 *  `scale` / `origin` — how this band's fence stores ink: `stored = y * scale - origin`. An
 *  attached band passes the live content scale and its block's TOP in unscaled pixels; a
 *  standalone band passes 1 and its widget top in logical units. Both default to the identity,
 *  which is only ever right for a test fixture that does not care where the ink lands. */
export interface Seam {
    y: number
    afterLine: number
    standalone?: boolean
    scale?: number
    origin?: number
    /** The height of one line of code, in the units of `y`, on a band of text: what the closing line takes when
     *  the band is code nobody closed. */
    row?: number
    /** Only on the band of a side by side columns block (`afterLine` is its closing marker). */
    columns?: SeamColumn[]
}

/** One drawn column of a columns block. A column is a page of its own to its ink: a stroke that
 *  stays inside it is committed into the column's text by the same rules as into a note, so it
 *  moves, folds and exports with that text. A stroke that reaches over two columns belongs to
 *  neither, and decorates the block. */
export interface SeamColumn {
    /** A line of the column, 1-based as every `afterLine`: its last line of text, or for a column
     *  without text the marker before it. It is what still names the column once others have come or
     *  gone beside it. */
    line: number
    /** Where a stroke counts as inside, in the units of the table this column is in. */
    box: { minX: number; minY: number; maxX: number; maxY: number }
    /** The column's own ink-logical space: `outer = own * scale + (dx, dy)`. */
    dx: number
    dy: number
    scale: number
    /** The column's own table, in its own units. Its lines are the whole note's, as every
     *  `afterLine` is, so one remap serves them all. */
    seams: Seam[]
}

/** The table with every line put where `lineOf` says it is. */
export const moveSeams = (seams: Seam[], lineOf: (line: number) => number): Seam[] =>
    seams.map(s => ({
        ...s,
        afterLine: lineOf(s.afterLine),
        ...(s.columns
            ? { columns: s.columns.map(c => ({ ...c, line: lineOf(c.line), seams: moveSeams(c.seams, lineOf) })) }
            : {}),
    }))

/** The table with every line moved by `by`. */
export const shiftSeams = (seams: Seam[], by: number): Seam[] => moveSeams(seams, n => n + by)

/** Why a plan could not be applied.
 *
 *  - `fence-gone` — no ```draw fence opens at that line any more.
 *  - `stroke-gone` — the fence is there, but the stroke this reference names is not in it.
 *  - `nothing-to-edit` — an empty or wholly out-of-range selection.
 *  - `edit-rejected` — the caller's `edit` callback broke its contract. */
export type PlanFailure =
    'fence-gone' | 'stroke-gone' | 'nothing-to-edit' | 'edit-rejected'

/** THE RULE: a plan that cannot apply is never silent.
 *
 *  Every plan in this module that can fail returns one of these rather than handing back its
 *  input text. Those two used to be the same value, and a caller could not tell them apart:
 *  `flushNow` compared the result against the document it started from, saw no change, and
 *  returned — having already emptied its op log. Nothing was written, nothing was logged, and
 *  the user's erase came back on the next repaint.
 *
 *  A failure is a thing to DROP LOUDLY, never to apply to a guess. Splicing a different stroke
 *  because a reference no longer resolves is worse than losing the erase, because nothing looks
 *  wrong afterwards. */
export type Plan =
    { ok: true; text: string } | { ok: false; reason: PlanFailure }

/** A reference to ONE committed stroke that survives another writer editing the note.
 *
 *  `fromLine` and `index` are where the stroke SAT when the user pointed at it; `stroke` is what
 *  it IS. The line number is remapped through every document change before it gets here (see
 *  inkRemap.ts — the change set only exists inside CodeMirror's update listener, which is why
 *  that half lives outside this pure module), and the index is re-derived from the stroke's own
 *  content by {@link resolveStrokeIndex}. */
export interface StrokeRef {
    fromLine: number
    index: number
    stroke: Stroke
}

/** Two strokes are the same stroke when every field a fence stores about them agrees. Points are
 *  integers by the time they are written (`roundStrokes`, because inkCodec's zigzag varint is
 *  integer-only), so this is an exact comparison on values that survived a round-trip through
 *  the payload rather than a tolerance on floats. */
function sameStroke(a: Stroke, b: Stroke): boolean {
    if (a.t !== b.t || a.c !== b.c || a.w !== b.w) return false
    if (a.pts.length !== b.pts.length) return false
    for (let i = 0; i < a.pts.length; i++) {
        if (a.pts[i] !== b.pts[i]) return false
    }
    return true
}

/** Where `ref`'s stroke sits in `strokes` NOW, or null when it is not there at all.
 *
 *  `ref.index` is tried first, so a fence nobody touched resolves in one comparison and — the
 *  part that matters — a user who drew the same stroke twice erases the one they pointed at
 *  rather than its twin. Only when the index no longer holds that stroke does this fall back to
 *  searching, taking the match NEAREST the recorded index.
 *
 *  That fallback cannot destroy ink the user did not point at, which is the property that makes
 *  it safe: every candidate it chooses between is byte-identical to the stroke the user erased,
 *  so removing any of them removes exactly those pixels. Where no candidate exists it returns
 *  null and the caller drops the op — it never settles for "whatever is at that index", which is
 *  the behaviour that silently erased a different stroke. */
export function resolveStrokeIndex(
    strokes: Stroke[],
    ref: { index: number; stroke: Stroke },
): number | null {
    if (
        ref.index >= 0 &&
        ref.index < strokes.length &&
        sameStroke(strokes[ref.index], ref.stroke)
    ) {
        return ref.index
    }
    let best: number | null = null
    for (let i = 0; i < strokes.length; i++) {
        if (!sameStroke(strokes[i], ref.stroke)) continue
        if (
            best === null ||
            Math.abs(i - ref.index) < Math.abs(best - ref.index)
        ) {
            best = i
        }
    }
    return best
}

/** Ink-logical padding reserved above and below a freshly-created standalone drawing. Must equal
 *  `drawBlock.ts`'s `STANDALONE_PAD`, which is what the widget actually reserves — a mismatch
 *  would park the ink outside its own box. Kept as a plain number rather than an import because
 *  this module must not pull in CodeMirror; `inkCommit.test.ts` pins the two together, and
 *  InkOverlay passes the real constant through explicitly. */
export const DEFAULT_STANDALONE_PAD = 24

/** Map a stroke's y through `y * scale - origin`, rounding to whole units. x is never touched —
 *  horizontal position inside the reading column is absolute and meaningful — and neither is the
 *  pressure byte. */
function rebaseY(stroke: Stroke, scale: number, origin: number): Stroke {
    return {
        ...stroke,
        pts: stroke.pts.map((n, i) =>
            i % 3 === 1 ? Math.round(n * scale - origin) : n,
        ),
    }
}

function minYOf(strokes: Stroke[]): number {
    let m = Infinity
    for (const s of strokes) {
        for (let i = 1; i < s.pts.length; i += 3) {
            if (s.pts[i] < m) m = s.pts[i]
        }
    }
    return m === Infinity ? 0 : m
}

/** Never hang a fence off a frontmatter close.
 *
 *  The ORIGINAL reason for this guard is gone: back when a fence's mode was inferred from a
 *  blank line above it, a fence inserted directly after the closing `---` scanned as ATTACHED
 *  until Editor.tsx's autosave ran `normalizeFrontmatterSpacing`, which inserts a blank line in
 *  exactly that spot — flipping the fence's mode with no user action at all. The mode now lives
 *  in the fence's own info string (core/src/drawing/drawBlocks.ts), so nothing outside a fence
 *  can reinterpret its contents and that flip cannot happen.
 *
 *  Two reasons to keep it survive that change:
 *
 *  - **The normalizer still rewrites that exact slot.** It inserts a blank line directly after
 *    the close on the next save, so a fence written there gets a line spliced in above it by an
 *    edit the user did not make. Adding the separator up front makes the result a FIXED POINT of
 *    the normalizer rather than something it rewrites a moment later.
 *  - **Nothing may be stored against the frontmatter.** A fence hung off the close is owned by
 *    the note's METADATA block: `scanNoteInk` reports `attachedToLine` = the closing `---`.
 *    But `buildSeams` deliberately gives the frontmatter no band at all (`fromLine <=
 *    frontmatterClose` flushes the run), so the paint would anchor to an edge the commit path
 *    can never produce again. Below the separator the ink belongs to the body, which is the only
 *    place this model has anchors for.
 *
 *  Frontmatter is standard in this vault, so this is a routine note, not an edge case. */
function separateFromFrontmatter(
    text: string,
    afterLine: number,
): { text: string; afterLine: number } {
    const lines = text.split('\n')
    // The SHARED boundary helper, not a private one. A private copy here also accepted YAML's
    // `...` terminator, which neither core/src/frontmatter.ts's parser nor the normalizer this
    // function exists to stay ahead of recognises — so on a `...`-closed note it inserted a
    // separator in a place the normalizer neither wanted nor would ever produce.
    const close = frontmatterCloseLine(text)
    if (!close || afterLine !== close) return { text, afterLine }
    if ((lines[close] ?? '').trim() === '') {
        return { text, afterLine: close + 1 }
    }
    // A bare-LF blank line spliced into a CRLF note is the exact defect insertDrawBlock was
    // fixed for; do not reintroduce it one function away.
    const eol = lines.some(l => l.endsWith('\r')) ? '\r' : ''
    lines.splice(close, 0, eol)
    return { text: lines.join('\n'), afterLine: close + 1 }
}

/** The 1-based last line of `text` a READER sees: the last non-blank line that is not part of a
 *  ```draw fence. 0 for a note with nothing in it.
 *
 *  A fence's own three lines are INK, not content — they are exactly what this is used to keep
 *  off the top of a note, so counting them as content would make the rule vacuous. */
function lastContentLine(text: string): number {
    const lines = text.split('\n')
    const inFence = new Set<number>()
    for (const b of scanNoteInk(text)) {
        for (let n = b.fromLine; n <= b.toLine; n++) inFence.add(n)
    }
    for (let n = lines.length; n >= 1; n--) {
        if (!inFence.has(n) && (lines[n - 1] ?? '').trim() !== '') return n
    }
    return 0
}

/** Does the ```draw fence opening at `fromLine` have text UNDER it? */
function fenceHasTextAfter(text: string, fromLine: number): boolean {
    const fence = scanNoteInk(text).find(b => b.fromLine === fromLine)
    return !!fence && lastContentLine(text) > fence.toLine
}

/** A DRAWING NEVER DISPLACES TEXT.
 *
 *  A standalone fence is a block widget with real height (`standaloneHeight` = its lowest ink
 *  plus a pad); an attached one reserves nothing and paints over the block it decorates. So a
 *  standalone fence with prose under it turns every pixel it gains into a pixel the whole rest
 *  of the note moves down, the instant the pen lifts. That is the last of the three causes
 *  behind "when i finish drawing, things jump around, spacing is made", and unlike the other
 *  two it is not a coordinate bug at all — the ink lands exactly where it was drawn, and the
 *  DOCUMENT moves out from under it.
 *
 *  Measured in the running component on the user's own note shape (heading, a standalone
 *  drawing, then two paragraphs): one stroke drawn across the drawing's lower edge is cut at the
 *  box edge, the upper piece is stored at exactly the box bottom — one pad past the drawing's
 *  lowest ink — so the box grew by a pad and both paragraphs moved down 45.2 CSS px. Every
 *  further stroke across that edge does it again, cumulatively.
 *
 *  So ink that lands in a standalone band whose fence has text under it is written into the next
 *  ATTACHED band instead: zero height, and the attached frame paints it back at the same
 *  absolute y, so nothing moves and the ink does not budge. It stops being part of that drawing
 *  — a later lasso of the drawing will not pick it up — which is the price of the note not
 *  jumping, and the user has now reported the jumping three times.
 *
 *  Returns `undefined` when the table has no attached band below, which leaves the caller with
 *  what it had rather than inventing an anchor. */
function undisplacingBand(seams: Seam[], band: number): number | undefined {
    for (let i = band + 1; i < seams.length; i++) {
        if (!seams[i].standalone) return i
    }
    return undefined
}

/** Where one band's ink is written, and in which frame.
 *
 *  `anchored` is the interesting field: it says the origin below was measured off an edge that
 *  really exists in the document — a block's own anchor, a live widget's top, or the seam a
 *  stroke was cut at — as opposed to a fence being conjured out of nothing, whose ink has no top
 *  to measure against and is normalized to `pad` instead. */
interface Anchor {
    afterLine: number
    scale: number
    origin: number
    standalone: boolean
    anchored: boolean
}

/** The line a new fence has to follow if its widget is to START at the bottom edge of the band
 *  `above` — the edge everything in the trailing band is measured against. `null` when no line
 *  in this document would put a widget top there, and the caller then falls back to a
 *  normalized drawing.
 *
 *  Two shapes, because "the bottom edge of the band above" is two different edges:
 *
 *  - A TEXT band ends at its own last line, so the fence follows that line — or the ATTACHED
 *    fence already decorating it, since an attached widget reserves zero height and the seam is
 *    therefore still the top of whatever comes next. A STANDALONE fence sitting in that slot
 *    DOES reserve height, so nothing placed after it begins at the seam: `null`.
 *  - A DRAWING band ends at the bottom of its own widget, so the fence follows that fence's last
 *    line with NO blank line between the two. A separator would put a whole line pitch between
 *    the two boxes and the second drawing would paint that far below where it was drawn — the
 *    same tear the cut-continuation case exists to prevent. */
function seamInsertPoint(text: string, above: Seam): number | null {
    const blocks = scanNoteInk(text)
    if (above.standalone) {
        const drawing = blocks.find(
            b => b.fromLine === above.afterLine + 1 && b.standalone,
        )
        return drawing ? drawing.toLine : null
    }
    const at = blocks.find(b => b.fromLine === above.afterLine + 1)
    if (!at) return above.afterLine
    return at.standalone ? null : at.toLine
}

/** Where the TRAILING band's ink goes — the one band with no owning block, because it landed in
 *  the blank space after everything. Three cases, in order:
 *
 *  1. It joins the standalone drawing directly above when it starts within `pad` of that
 *     drawing's own box, extending that drawing rather than spawning a sibling fence under it.
 *     The zero-distance case is a stroke drawn out of the BOTTOM of a drawing: it is cut exactly
 *     at the box edge, so its continuation belongs to the same drawing.
 *  2. Otherwise it starts a drawing of its own ANCHORED to the bottom edge of the band above —
 *     a paragraph's last line, or the bottom of the drawing it is well clear of — storing its
 *     true offset below that edge, so it paints exactly where the pen left it. This is one case
 *     covering both the continuation of a stroke cut at that edge (offset 0) and ink drawn in
 *     empty space below it (offset > 0); they were two cases only while the second normalized.
 *  3. There is no band above at all, or no line in this document that would put a widget top at
 *     its edge. Only then is there nothing to measure against, and only then is ink normalized.
 *
 *  `top` is the group's topmost ink in absolute ink-logical units. */
function trailingAnchor(
    text: string,
    above: Seam | undefined,
    top: number,
    pad: number,
): Anchor {
    const atEnd: Anchor = {
        afterLine: text.split('\n').length,
        scale: 1,
        origin: 0,
        standalone: true,
        anchored: false,
    }
    if (!above) return atEnd

    if (above.standalone) {
        const drawing = scanNoteInk(text).find(
            b => b.fromLine === above.afterLine + 1 && b.standalone,
        )
        // `above.y` IS that widget's bottom edge (buildSeams reads it off the height map), so
        // this reads as "on it, or within one pad below it". Anything further down is a second
        // drawing, which is what "drawing well clear of it starts another" means — and that
        // second drawing is anchored to this one's bottom by the fall-through below, so "well
        // clear" decides HOW MANY fences there are and never where the ink lands.
        //
        // …unless that drawing has TEXT under it, in which case extending it grows its reserved
        // height and shoves that text down — see `undisplacingBand`. Then it is not a drawing
        // to join; the fall-through and the last-content guard below take it from here.
        if (
            drawing &&
            top <= above.y + pad &&
            !fenceHasTextAfter(text, drawing.fromLine)
        ) {
            return {
                afterLine: above.afterLine,
                scale: above.scale ?? 1,
                origin: above.origin ?? 0,
                standalone: true,
                anchored: true,
            }
        }
    }

    // Every point in this band is at or below `above.y` — splitStrokeAtSeams puts a point exactly
    // ON a seam when it cuts there — so the offset stored here is never negative: 0 for a cut
    // continuation, and the gap the user deliberately left for ink drawn in empty space.
    const at = seamInsertPoint(text, above)
    // A DRAWING NEVER DISPLACES TEXT, and this is the half of that rule the trailing band owns:
    // whatever the table says, a fence that reserves height may not be written above the note's
    // last line of content.
    //
    // The table can say otherwise because it GOES STALE. It is captured at pointerdown and spent
    // up to COMMIT_DELAY later, so anything appended in between — an external edit arriving over
    // SSE, the autosave's frontmatter normalizer, the user typing at the end — leaves `above` no
    // longer the last block, and `seamInsertPoint` then names a line with prose under it. A
    // 314px drawing landing there moves every paragraph below it by 314px, which is the
    // displacement measured in the user's own note.
    //
    // There is nothing in a stale table to anchor against, so this falls back to the same
    // last-resort the no-band-above case uses: normalized, at the end of the note. Normalizing
    // moves the ink, which is a real cost — but it is the ink moving instead of the whole note,
    // and only in the window where the document changed under the pen.
    if (at === null || at < lastContentLine(text)) return atEnd
    return {
        afterLine: at,
        scale: 1,
        origin: above.y,
        standalone: true,
        anchored: true,
    }
}

/** Write every piece that landed in one band, as ONE fence.
 *
 *  Per BAND, not per piece. Writing piece-by-piece re-derived the trailing band's insertion point
 *  (`lines.length`) from the text the previous piece had just grown, so the fence that piece had
 *  created was never found again: a five-stroke sketch drawn in blank space came out as five
 *  separate standalone fences, each independently normalized to `pad`, reserving 500px of height
 *  for 160px of ink. Grouping first is what makes a multi-stroke drawing one drawing. */
function writeBand(
    text: string,
    band: number,
    pieces: Stroke[],
    seams: Seam[],
    pad: number,
    inColumn: boolean,
): string {
    const owner: Seam | undefined = seams[band]
    const anchor: Anchor = owner
        ? {
              afterLine: owner.afterLine,
              scale: owner.scale ?? 1,
              origin: owner.origin ?? 0,
              standalone: owner.standalone === true,
              anchored: false,
          }
        : trailingAnchor(
              text,
              // The band's TOP edge — the seam a piece would have been cut at on its way in.
              // Band 0 has none; the trailing band's is the last entry in the table.
              band > 0 ? seams[band - 1] : undefined,
              minYOf(pieces),
              pad,
          )

    // A column that starts with `---` starts with a rule: only a note has properties.
    const moved = inColumn
        ? { text, afterLine: anchor.afterLine }
        : separateFromFrontmatter(text, anchor.afterLine)
    const out = moved.text
    const afterLine = moved.afterLine

    // The fence below the anchor line, and of the SAME KIND. Kind matters because a seam-anchored
    // continuation now writes its standalone fence directly after the block it was cut from, so
    // the attached band's own `afterLine + 1` can hold a ` ```draw block ` — and appending pixel-
    // anchored ink into a logical-space payload would put two coordinate frames in one fence.
    const existing = scanNoteInk(out).find(
        b => b.fromLine === afterLine + 1 && b.standalone === anchor.standalone,
    )
    if (existing) {
        return writeDrawBlock(out, existing, [
            ...existing.strokes,
            ...pieces.map(p => rebaseY(p, anchor.scale, anchor.origin)),
        ])
    }

    if (anchor.standalone && !anchor.anchored) {
        // The widget does not exist yet, so there is no top to measure. Normalize instead, and
        // normalize the GROUP rather than each piece: a sketch has to keep its own internal
        // geometry, and the whole drawing's top is what sits `pad` below the widget top.
        const dy = pad - minYOf(pieces)
        return insertDrawBlock(
            out,
            afterLine,
            pieces.map(p => rebaseY(p, 1, -dy)),
            true,
        )
    }
    return insertDrawBlock(
        out,
        afterLine,
        pieces.map(p => rebaseY(p, anchor.scale, anchor.origin)),
        anchor.standalone,
    )
}

/** The stroke in a column's own units, its width included, so it paints as wide as it was drawn. */
const toColumn = (s: Stroke, c: SeamColumn): Stroke => ({
    ...s,
    w: Math.round((s.w / c.scale) * 100) / 100,
    pts: s.pts.map((n, i) => (i % 3 === 0 ? (n - c.dx) / c.scale : i % 3 === 1 ? (n - c.dy) / c.scale : n)),
})

const staysIn = ({ pts }: Stroke, { box }: SeamColumn): boolean =>
    pts.every((n, i) =>
        i % 3 === 0 ? n >= box.minX && n <= box.maxX : i % 3 === 1 ? n >= box.minY && n <= box.maxY : true,
    )

/** The column of `block` that line `line` (1-based) is in; its opening marker counts as in it. */
const columnHolding = ({ open, breaks, close }: ColumnsBlock, line: number): number =>
    line > close ? -1 : [open, ...breaks].findLastIndex(n => n < line)

const hasOpenFence = (lines: string[]): boolean => [...readFences(lines.map(l => l.replace(/\r$/, ''))).closer.values()].includes(-1)

/** Write the pieces of a columns block's band: those inside one column into that column, the rest
 *  after the block. */
function writeColumnsBand(
    text: string,
    band: number,
    pieces: Stroke[],
    seams: Seam[],
    pad: number,
    inColumn: boolean,
): string {
    const { afterLine, columns = [] } = seams[band]!
    const block = columnsClosingAt(text, afterLine)
    const lines = text.split('\n')
    const top = band > 0 ? seams[band - 1]!.y : -Infinity
    const inside = new Map<number, { column: SeamColumn; pieces: Stroke[] }>()
    const across: Stroke[] = []
    for (const p of pieces) {
        // Ink sent down from a drawing above the block lies over that drawing, not over a column.
        const above = p.pts.every((n, i) => i % 3 !== 1 || n <= top)
        const column = above ? undefined : columns.find(c => staysIn(p, c))
        // The table can be older than the note: a column somebody took away since, or ran into
        // another, has no text of its own, and its ink goes to the block rather than nowhere.
        const holding = block && column ? columnHolding(block, column.line) : -1
        // Under a code fence nobody closed, ink is code: it goes where it can be read back.
        const index = holding >= 0 && hasOpenFence(columnText(lines, block!.columns[holding]!).split('\n')) ? -1 : holding
        const there = inside.get(index)
        if (!column || index < 0 || (there && there.column !== column)) across.push(p)
        else if (there) there.pieces.push(p)
        else inside.set(index, { column, pieces: [p] })
    }
    // Bottom-up, as over bands: after the block first, then its columns from the last one.
    let out = across.length ? writeBand(text, band, across, seams, pad, inColumn) : text
    for (const [index, { column, pieces: own }] of [...inside].sort(([a], [b]) => b - a)) {
        const { from } = block!.columns[index]!
        out = editColumn(out, block!, index, text =>
            committed(text, own.map(p => toColumn(p, column)), shiftSeams(column.seams, -from), pad, true),
        )
    }
    return out
}

/**
 * Commit a whole drawing session's strokes into a note's markdown, in ONE pass.
 *
 * Every `stroke.pts` is in absolute ink-logical coordinates (the space InkOverlay's pointer
 * handlers capture in). `seams` must be ascending by `y` and describes the document as it is
 * NOW — which is why every stroke in one flush shares one table: nothing has been dispatched
 * between them, so nothing has moved. `pad` is the standalone padding the editor actually
 * reserves; pass `drawBlock.ts`'s `STANDALONE_PAD`.
 *
 * A stroke with fewer than two points contributes nothing, so a stray tap costs no document edit.
 * `inColumn` says `note` is one column's and not a note's.
 */
export function planCommitStrokes(
    note: string,
    strokes: Stroke[],
    table: Seam[],
    pad: number = DEFAULT_STANDALONE_PAD,
    inColumn = false,
): string {
    return keepingLineEnds(note, plain => committed(plain, strokes, table, pad, inColumn))
}

/** `edit` of `note`. A note with Windows line ends is edited without them and gets them back on every line, the
 *  added ones too. */
function keepingLineEnds(note: string, edit: (plain: string) => string): string {
    const windows = note.includes('\r\n') && !/(^|[^\r])\n/.test(note)
    const plain = windows ? note.replaceAll('\r\n', '\n') : note
    const out = edit(plain)
    if (out === plain) return note
    return windows ? out.replaceAll('\n', '\r\n') : out
}

function committed(note: string, strokes: Stroke[], table: Seam[], pad: number, inColumn: boolean): string {
    const seamYs = table.map(s => s.y)
    const byBand = new Map<number, Stroke[]>()
    for (const stroke of strokes) {
        if (stroke.pts.length < 6) continue
        // Round BEFORE splitting: inkCodec's zigzag varint is integer-only (`n << 1` truncates),
        // so a fractional coordinate would round-trip to something else entirely. Doing it here
        // rather than at the call site means no caller can forget.
        const [rounded] = roundStrokes([stroke])
        for (const p of splitStrokeAtSeams(rounded, seamYs)) {
            const list = byBand.get(p.band)
            if (list) list.push(p.stroke)
            else byBand.set(p.band, [p.stroke])
        }
    }

    if (!byBand.size) return note
    const { text, lineOf } = closeDrawings(note)
    let seams = text === note ? table : moveSeams(table, lineOf)

    // A drawing with text under it may not grow — see `undisplacingBand` for the measurement.
    // Unconditional, not "only when the box would actually grow": a stroke that straddles the
    // drawing's lowest ink would otherwise land in one fence or the other depending on where it
    // happened to end, and the invariant would hold only sometimes. Decided before anything is
    // written: the ink joins the lower band's own, while every line number still holds.
    for (const [band, list] of [...byBand].sort(([a], [b]) => b - a)) {
        const seam = seams[band]
        if (!seam?.standalone || !fenceHasTextAfter(text, seam.afterLine + 1)) continue
        const to = undisplacingBand(seams, band)
        if (to === undefined) continue
        byBand.set(to, [...(byBand.get(to) ?? []), ...list])
        byBand.delete(band)
    }

    let out = text
    // Code with an empty line in it is several bands. A fence can only go under the last, so their ink joins it.
    const endOf = codeEnds(text)
    for (let band = 0; band < seams.length; band++) {
        const list = byBand.get(band)
        const seam = seams[band]!
        const end = endOf(seam.afterLine)
        if (!list || end === seam.afterLine) continue
        const to = seams.findIndex((s, i) => i > band && s.afterLine >= end)
        if (to === -1 || seams[to]!.standalone || seams[to]!.columns) {
            // The table is older than the note.
            seams = seams.map((s, i) => (i === band ? { ...s, afterLine: end } : s))
            continue
        }
        byBand.set(to, [...(byBand.get(to) ?? []), ...list])
        byBand.delete(band)
    }
    // Ink written under code nobody closed would be that code, so the code gets its closing line first. That
    // takes a line's height, so the strokes are cut again where the code then ends.
    const code = openCode(text)
    if (code && [...byBand.keys()].some(band => (seams[band]?.afterLine ?? Infinity) >= code.from)) {
        const under = moveSeams(seams, code.lineOf).map((s, i, all) =>
            i === all.length - 1 && !s.standalone ? { ...s, y: s.y + (s.row ?? 0) } : s,
        )
        return committed(code.closed, strokes, under, pad, inColumn)
    }

    // BOTTOM-UP over bands. Inserting a fence adds three lines, which invalidates the `afterLine`
    // of every seam BELOW it — so the lowest band is written first and no line number above it
    // ever moves. Within a band, draw order is preserved by construction.
    for (const band of [...byBand.keys()].sort((a, b) => b - a)) {
        const write = seams[band]?.columns ? writeColumnsBand : writeBand
        out = write(out, band, byBand.get(band)!, seams, pad, inColumn)
    }
    // A fence appended past the note's last line lands after the final newline, which would
    // otherwise leave the file un-terminated — a whole-file diff in the vault's git snapshots
    // for what the user experienced as drawing one line.
    if (text.endsWith('\n') && !out.endsWith('\n')) out += '\n'
    return out
}

/**
 * Remove one stroke from a ```draw fence, returning the new document text.
 *
 * A fence left with no strokes keeps its (now empty) payload rather than being deleted — a
 * standalone one then reserves no height, which is the same shape a freshly-inserted fence has,
 * and leaves the user's next stroke somewhere to land.
 *
 * **The stroke is the address; the line and the index are hints.** This used to take a raw
 * `(fromLine, strokeIndex)` pair, and both halves of that pair go stale inside the COMMIT_DELAY
 * window between the user erasing and the flush reaching the file:
 *
 *  - Another writer inserting a line ABOVE the fence moves `fromLine`, so the lookup found
 *    nothing and this function returned its input — silently. `flushNow` had already emptied the
 *    op log, so the erase evaporated and the next repaint brought the stroke back. That is the
 *    user's *"switching to daraw mode can bring back things that were already deleted"*,
 *    reproduced 5/5.
 *  - Another writer rewriting that fence's PAYLOAD moves the index, so `strokeIndex` named a
 *    different stroke and this function cheerfully spliced it out. That one is worse: nothing
 *    looks wrong afterwards, so there is no report.
 *
 * Hence {@link StrokeRef}, and hence a {@link Plan} rather than a string: a reference that
 * cannot be resolved is REPORTED, so the caller can drop it loudly instead of mistaking "could
 * not apply" for "applied, and the document happened not to change".
 */
export function planErase(text: string, ref: StrokeRef): Plan {
    const block = scanNoteInk(text).find(b => b.fromLine === ref.fromLine)
    if (!block) return { ok: false, reason: 'fence-gone' }
    const index = resolveStrokeIndex(block.strokes, ref)
    if (index === null) return { ok: false, reason: 'stroke-gone' }
    const next = block.strokes.slice()
    next.splice(index, 1)
    return { ok: true, text: writeDrawBlock(text, block, next) }
}

/**
 * Rewrite SOME of one fence's strokes in place — the lasso's half of the same text-to-text
 * contract `planCommitStrokes` and `planErase` already hold. `edit` receives exactly the
 * selected strokes, in the order `indices` names them, and must return the same number back.
 *
 * Two things it does that a caller would otherwise have to remember, and one of which is
 * invisible when forgotten:
 *
 *  - **It ROUNDS.** `inkCodec`'s zigzag varint is integer-only (`n << 1` truncates through
 *    ToInt32), so a fractional coordinate does not round-trip — it comes back TRUNCATED, which
 *    for a drag of half a pixel per frame accumulates into visible drift and for a negative
 *    coordinate rounds the wrong way. Every drag and every resize produces fractions.
 *  - **It keeps a STANDALONE fence's ink inside its own box.** That box runs from the widget top
 *    down to a pad past the ink (`standaloneHeight` = maxY + pad), so the only way out of it is
 *    UPWARD, past the widget's own top — a move or a resize that carries ink above y=0 paints it
 *    over the block above. minY is therefore FLOORED at 0, not normalized back to `pad`: a
 *    normalize would undo every vertical drag the user just made and the ink would snap out from
 *    under the pointer on commit. Below the floor nothing moves at all.
 *
 *    **There is deliberately no ceiling.** One used to sit at `2*pad`, which was the box's bottom
 *    edge back when the height was `span + 2*pad` and the whole drawing was selected. It is wrong
 *    twice over now: the box grows down with its ink (InkOverlay's `growsDown` already lets a
 *    resize run past it), and ink anchored to the block boundary above legitimately stores a minY
 *    of hundreds — the distance the user left between that boundary and their pen. A `2*pad`
 *    ceiling would have teleported such a drawing to the top of its own box on the first lasso
 *    edit, which is the same jump this whole contract exists to stop.
 *
 *    An ATTACHED fence is untouched either way — its y is an absolute pixel offset from the block
 *    it decorates, and re-seating it would be the drift the whole contract exists to prevent.
 *
 * Reports a {@link PlanFailure} when the fence is gone, the indices are empty or out of range,
 * or `edit` breaks its contract — never a partially applied document, and never its own input
 * back, which a caller cannot tell from a successful edit that happened to change nothing.
 *
 * Unlike an erase, a lasso selection is not carried across a debounce: it is read and spent in
 * the same tick, and InkOverlay's `resetSession` drops it the moment anything else touches the
 * document. So the reference here is a plain `fromLine` and does not need remapping — but the
 * failure still has to be audible, because a drag that silently writes nothing looks to the user
 * exactly like ink snapping back.
 */
export function planStrokeEdit(
    text: string,
    fromLine: number,
    indices: number[],
    edit: (strokes: Stroke[]) => Stroke[],
): Plan {
    const block = scanNoteInk(text).find(b => b.fromLine === fromLine)
    if (!block) return { ok: false, reason: 'fence-gone' }
    const picked = indices.filter(i => i >= 0 && i < block.strokes.length)
    if (!picked.length) return { ok: false, reason: 'nothing-to-edit' }

    const replaced = edit(picked.map(i => block.strokes[i]))
    if (replaced.length !== picked.length) {
        return { ok: false, reason: 'edit-rejected' }
    }

    const next = block.strokes.slice()
    picked.forEach((i, k) => {
        next[i] = replaced[k]
    })

    // Hoisted: minYOf walks every point, and reading it inside the map would walk them once per
    // point rather than once per edit.
    const minY = minYOf(next)
    const reseat = block.standalone ? Math.max(minY, 0) - minY : 0
    const seated = reseat
        ? next.map(s => ({
              ...s,
              pts: s.pts.map((n, i) => (i % 3 === 1 ? n + reseat : n)),
          }))
        : next
    return { ok: true, text: writeDrawBlock(text, block, roundStrokes(seated)) }
}

const isBlank = (line: string) => line.trim() === ''

/**
 * Move a whole ```draw fence to a new place in the note — the block-drag half of "select it and
 * move it around". `afterLine` is the 1-based line the fence should follow in the document AS
 * IT IS NOW (0 = the very top); the shift caused by lifting the fence out is worked out here so
 * the caller can hand over a line number it read off the screen.
 *
 * Written for a STANDALONE fence, which is the only kind that gets a drag handle: an attached
 * fence is owned by the block above it and moving it alone would hand its ink to a different
 * paragraph, which is the one thing the whole ownership model forbids.
 *
 * Separator hygiene is the part worth stating, because a naive splice gets it wrong in both
 * directions at once: lifting the fence out leaves the blank line that used to separate it
 * stacked against the next one, and dropping it back in against a paragraph leaves no separator
 * at all. So the seam is collapsed to a single blank line on removal, and exactly one blank line
 * is added on each side of the landing spot when the neighbour there is not already blank.
 *
 * A drop inside the fence's own line range is a no-op and returns `text` by identity.
 */
export function planReorder(
    text: string,
    block: DrawBlock,
    afterLine: number,
): string {
    return keepingLineEnds(text, plain => {
        let out = movedDrawing(plain, block, afterLine)
        if (out === plain) return plain
        // A drawing inside code is not found again, and words there stop being words. Where the move would do
        // either, the code is read without the drawing that was lifted out of it; if that does too, nothing moves.
        if (!movesSafely(out, plain, block)) out = liftedFirst(plain, block, afterLine)
        return movesSafely(out, plain, block) ? out : plain
    })
}

/** Whether `out` holds every drawing of `text` with its strokes. It may hold more, where moving a drawing ended
 *  code that hid another one, if every line of words is still words then: that code can take in others. */
function keepsInk(out: string, text: string): boolean {
    const inkOf = (t: string) => scanNoteInk(t).map(b => JSON.stringify(b.strokes))
    const left = inkOf(out)
    const all = inkOf(text).every(ink => {
        const at = left.indexOf(ink)
        if (at !== -1) left.splice(at, 1)
        return at !== -1
    })
    return all && (!left.length || keepsWords(out, text))
}

/** Whether `out`, which moves `block` of `text`, reads as it should: every drawing, no new code open to the end of
 *  the note or of a column (what is typed there would be that code), and every line of words. Words the drawing alone held
 *  out of code may join it, when its own closing line then ends it and no code is left open. */
function movesSafely(out: string, text: string, block: DrawBlock): boolean {
    const before = codeAtEnds(text)
    if (!keepsInk(out, text) || codeAtEnds(out).some((open, i) => open && !before[i])) return false
    if (keepsWords(out, text)) return true
    const lines = text.split('\n')
    const without = [...lines.slice(0, block.fromLine - 1), ...lines.slice(block.toLine)].join('\n')
    return !openFences(out) && openFences(text) > 0 && keepsWords(out, without)
}

/** `planReorder` with the drawing taken out first, so the code it goes after is the code that is there without
 *  it. */
function liftedFirst(text: string, block: DrawBlock, afterLine: number): string {
    const { text: closed, lineOf } = closeDrawings(text)
    const drawing = scanNoteInk(closed).find(b => b.fromLine === (block.fromLine === 1 ? 1 : lineOf(block.fromLine - 1) + 1))
    if (!drawing) return text
    const lines = closed.split('\n')
    const from = drawing.fromLine - 1
    const to = Math.min(drawing.toLine, lines.length)
    let rest = [...lines.slice(0, from), ...lines.slice(to)].join('\n')
    let target = lineOf(afterLine)
    target = target <= from ? target : target - (to - from)
    const code = openCode(rest)
    if (code && target >= code.from) {
        rest = code.closed
        target = code.lineOf(target)
    }
    const item = openItemCode(rest, target, /^[ \t]*/.exec(lines[from]!)![0])
    if (item) {
        rest = item.closed
        target = item.lineOf(target)
    }
    const all = rest.split('\n')
    target = clamp(codeEnds(rest)(target), 0, all.length)
    const fence = lines.slice(from, to)
    if (target > 0 && !isBlank(all[target - 1]!)) fence.unshift('')
    if (target < all.length && !isBlank(all[target]!)) fence.push('')
    all.splice(target, 0, ...fence)
    let out = all.join('\n')
    if (text.endsWith('\n') && !out.endsWith('\n')) out += '\n'
    return keepsWords(out, text) ? out : text
}

/** The move itself, for `planReorder`. */
function movedDrawing(text: string, block: DrawBlock, afterLine: number): string {
    const lines = text.split('\n')
    const from = block.fromLine - 1
    const to = Math.min(block.toLine, lines.length)
    if (from < 0 || to <= from) return text
    // `afterLine` is 1-based and `from`/`to` are 0-based indices, so this range reads as
    // "the slot directly above the fence (block.fromLine - 1) through the slot directly below
    // it (block.toLine)" — every drop that would put the fence back exactly where it is.
    if (afterLine >= from && afterLine <= to) return text
    // A fence nothing closes takes in what is under it: this one what it lands above, another one this one.
    const { text: closed, lineOf } = closeDrawings(text)
    if (closed !== text) {
        const fromLine = block.fromLine === 1 ? 1 : lineOf(block.fromLine - 1) + 1
        const again = scanNoteInk(closed).find(b => b.fromLine === fromLine)
        return again ? movedDrawing(closed, again, lineOf(afterLine)) : text
    }
    // Inside code it would be that code.
    const code = openCode(text)
    if (code && afterLine >= code.from) return movedDrawing(code.closed, block, code.lineOf(afterLine))
    const end = codeEnds(text)(afterLine)
    if (end !== afterLine) {
        // The ink on that code stays with it.
        const ink = scanNoteInk(text).find(b => b.attachedToLine === end)
        return movedDrawing(text, block, ink ? ink.toLine : end)
    }
    // A drawing from a list item stands as far to the right as the code of one, and that code goes on under it.
    const closedFirst = ({ closed, lineOf }: NonNullable<ReturnType<typeof openItemCode>>): string => {
        const by = lineOf(block.fromLine) - block.fromLine
        return movedDrawing(closed, { ...block, fromLine: block.fromLine + by, toLine: block.toLine + by }, lineOf(afterLine))
    }
    const item = openItemCode(text, afterLine, /^[ \t]*/.exec(lines[from]!)![0])
    if (item) return closedFirst(item)

    const moved = moveFence(text, from, to, afterLine)
    // A drawing ends the quote or list item above it. Lifted out, that code is open over what was under it: a
    // drawing there is lost, and words there read as code.
    const inkOf = (t: string) => JSON.stringify(scanNoteInk(t).map(b => JSON.stringify(b.strokes)).sort())
    const ink = inkOf(text)
    const kept = (t: string) => inkOf(t) === ink
    const whole = kept(moved)
    const next = lines.slice(to).find(l => !isBlank(l))
    if (next === undefined || (whole && readsNoWorse(moved, text))) return moved
    // The note's lines without its drawings, which are read by their own rules.
    const drawn = scanNoteInk(text)
    const words = lines.map((l, n) => (drawn.some(d => n >= d.fromLine - 1 && n < d.toLine) ? 'x' : l.replace(/\r$/, '')))
    const first = words.slice(to).find(l => /^(?:[ \t]*>)*[ \t]*(?:`{3,}|~{3,})/.test(l))
    const bare = first !== undefined && /^(?:[ \t]*>)*[ \t]*(?:`{3,}|~{3,})[ \t]*\r?$/.test(first)
    // What mends it must lose no drawing and read every word: of the note as it was when only words are at
    // stake, of the plain move when a drawing is.
    const mends = (t: string) => kept(t) && readsNoWorse(t, whole ? text : moved)
    // A blank line where the drawing was ends a quote.
    // Words that joined code whose own closing line is further down are that code's, as written. A fence line with a
    // name first is another block's opening line, not that closing line.
    if (whole && bare && openFences(moved) < openFences(text)) return moved
    const parted = moveFence(text, from, to, afterLine, true)
    if (mends(parted)) return parted
    // A list item's code takes a closing line. That can itself open code (where the move takes the list item
    // away, or the code has one further down), so it too is written only where it mends.
    const lifted = openItemCodeAt(text, from, /^[ \t]*/.exec(next)![0])
    const tried = lifted && closedFirst(lifted)
    if (tried && mends(tried)) return tried
    // A deeper indented fence under the drawing was text, and with the drawing gone it is a list item's and
    // opens code. Its own closing line right under it keeps the words after it words.
    // Only a line that was text: a block's own opening line takes no second one.
    const fenced = readFences(words).code
    const at = lines.findIndex((l, n) => n >= to && words[n] !== 'x' && !fenced[n] && /^[ \t]*(?:`{3,}|~{3,})/.test(l))
    if (at !== -1) {
        const own = [...lines]
        const cr = lines.some(l => l.endsWith('\r')) ? '\r' : ''
        const [, lead, run] = /^([ \t]*)(`{3,}|~{3,})/.exec(lines[at]!)!
        const last = at === lines.length - 1
        if (last) own[at] += cr
        own.splice(at + 1, 0, lead! + run! + (last ? '' : cr))
        const shut = moveFence(own.join('\n'), from, to, afterLine > at ? afterLine + 1 : afterLine)
        if (mends(shut)) return shut
    }
    return moved
}

/** `text` with the fence on its lines `from` to `to` (0-based, `to` not included) moved under line `afterLine`. */
function moveFence(text: string, from: number, to: number, afterLine: number, parted = false): string {
    const lines = text.split('\n')
    const fence = lines.slice(from, to)
    const rest = [...lines.slice(0, from), ...lines.slice(to)]
    // A landing spot BELOW the fence loses the fence's own lines from its line count.
    let target = afterLine <= from ? afterLine : afterLine - (to - from)

    // The gap the fence left behind: two blank lines where there was one block boundary.
    if (
        from > 0 &&
        from < rest.length &&
        isBlank(rest[from - 1]) &&
        isBlank(rest[from])
    ) {
        rest.splice(from, 1)
        if (target > from) target -= 1
    } else if (parted && from > 0 && from < rest.length && !isBlank(rest[from - 1]) && !isBlank(rest[from])) {
        rest.splice(from, 0, lines.some(l => l.endsWith('\r')) ? '\r' : '')
        if (target > from) target += 1
    }

    target = clamp(target, 0, rest.length)
    // Match the document's line endings rather than splicing a bare LF into a CRLF note — the
    // same trap insertDrawBlock was fixed for.
    const blank = lines.some(l => l.endsWith('\r')) ? '\r' : ''
    const landing: string[] = []
    if (target > 0 && !isBlank(rest[target - 1])) landing.push(blank)
    landing.push(...fence)
    if (target < rest.length && !isBlank(rest[target])) landing.push(blank)
    rest.splice(target, 0, ...landing)

    let out = rest.join('\n')
    // Same trailing-newline guard planCommitStrokes carries: a fence dropped at the very end
    // lands after the file's final newline and would otherwise leave the note unterminated,
    // which shows up as a whole-file diff in the vault's git snapshots.
    if (text.endsWith('\n') && !out.endsWith('\n')) out += '\n'
    return out
}
