import { decodeStrokes, encodeStrokes } from './inkCodec'
import type { Stroke } from './model'
import { columnOf, readFences, type Fences } from '../codeFences'

// Locates ` ```draw ` fences in a note's markdown text, associates each with the block it
// decorates, and reads/writes a note's ink without disturbing the rest of the document. Kept
// free of CodeMirror and DOM imports so it runs headless under `bun test` — see the comment at
// the top of app/src/editor/blockRegions.ts for why that matters in this codebase.
//
// A fence's MODE IS WRITTEN IN THE FENCE, not inferred from what surrounds it:
//
//     ```draw          an ATTACHED fence — ink over the block above it, reserving no height
//     ```draw block    a STANDALONE fence — a drawing of its own, reserving the ink's height
//
// This used to be decided by whether a blank line sat above the fence, and that inference was
// the root of two separate defects: the autosave's frontmatter normalizer flipped a fence's
// mode by inserting a blank line, and pressing Enter once at the end of an annotated paragraph
// flipped it by hand — measured, the annotation jumped 78px into a newly reserved 139px box.
// Both are the same bug: geometry stored under one rule, reinterpreted under the other, by an
// edit somewhere else in the note. A marker makes the mode a property of the fence, so nothing
// outside it can reinterpret its contents.
//
// Fence tracking follows CommonMark's fenced-code rule: a fence opens with a run of 3+
// backticks or tildes, and only closes on a line whose marker is the SAME character with a
// run at least as long. A shorter or differently-charactered run inside the body is just
// content. This is what makes "```draw fenced inside an outer ````-fenced example" legal
// markdown and NOT a live draw block — see app/src/editor/blockRegions.ts and
// core/src/wikilinks.ts, which both already blank/skip fence bodies by the same rule.

// A fence that opens after list markers on their own line.
const ITEM_FENCE_RE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+(?:`{3}|~{3})/

// Matches ANY fence marker line (open, with optional info string, or bare close).
const FENCE_MARKER_RE = /^(\s*)(`{3,}|~{3,})(.*)$/

/** The info string of an attached draw fence, and of a standalone one. */
const DRAW_INFO = 'draw'
const DRAW_BLOCK_INFO = 'draw block'

/** Is this fence info string a draw fence, and if so which kind? `null` for anything else, so
 *  an unrecognised `draw whatever` stays an ordinary code fence rather than being guessed at.
 *  Exported because `app/src/editor/blockRegions.ts` has to skip these fences in its own
 *  per-line pass and must agree with this module about which ones they are. */
export function drawFenceKind(info: string): 'attached' | 'standalone' | null {
    const normalized = info.trim().split(/\s+/).join(' ')
    if (normalized === DRAW_INFO) return 'attached'
    if (normalized === DRAW_BLOCK_INFO) return 'standalone'
    return null
}

export interface DrawBlock {
    // 1-based inclusive line range of the fence itself (the ```draw line through the
    // closing ``` line, or to the end of the document when unterminated).
    fromLine: number
    toLine: number
    strokes: Stroke[]
    // From the fence's own info string, never from its surroundings. `true` for ```draw block.
    standalone: boolean
    // The last line of the block an ATTACHED fence decorates: the nearest non-blank line above
    // it, skipping any blank lines the user has typed in between — which is what keeps the fence
    // pointing at its paragraph when someone presses Enter at the end of it. Always null for a
    // standalone fence (it decorates nothing), and null for an attached fence with nothing above
    // it at all.
    attachedToLine: number | null
}

function stripCr(line: string): string {
    return line.endsWith('\r') ? line.slice(0, -1) : line
}

export function scanDrawBlocks(text: string): DrawBlock[] {
    const lines = text.split('\n')
    const blocks: DrawBlock[] = []
    let fences: Fences | undefined

    let i = 0
    while (i < lines.length) {
        const line = stripCr(lines[i])
        const m = line.match(FENCE_MARKER_RE)
        const kind = m?.[2] === '```' ? drawFenceKind(m[3].trim()) : null
        if (!kind) {
            i++
            // Any other code is skipped whole: a fence-looking line inside it (a ```draw example in a
            // wider ```` fence) is content, and its closing fence opens nothing.
            if (m || ITEM_FENCE_RE.test(line)) {
                fences ??= readFences(lines.map(stripCr))
                const closer = fences.closer.get(i - 1)
                if (closer !== undefined && closer >= 0) i = closer + 1
                else if (closer !== undefined) while (i < lines.length && fences.code[i] && !fences.closer.has(i)) i++
            }
            continue
        }

        let closeIdx = -1
        for (let j = i + 1; j < lines.length; j++) {
            if (CLOSER.test(stripCr(lines[j]))) {
                closeIdx = j
                break
            }
        }

        fences ??= readFences(lines.map(stripCr))
        let itemEnd = i + 1
        while (fences.code[itemEnd] && !fences.closer.has(itemEnd)) itemEnd++
        // One too deep to open anything is text, and is read as a fence that ends at once.
        const closer = fences.closer.get(i)
        const endsWithItem = closer === undefined || (closer === -1 && itemEnd < lines.length)

        // Its list item or quote ends before anything closes it, or nothing does: then the ink is its first
        // line alone, and what follows is the note's own. Ink at the margin is still ink.
        const inkAt = closeIdx !== -1 && !endsWithItem ? -1 : inkLine(lines, i + 1)
        const closes =
            closeIdx !== -1 &&
            (!endsWithItem ||
                (inkAt !== -1 &&
                    firstText(lines, inkAt + 1) === closeIdx &&
                    columnOf(leadOf(lines[closeIdx])) >= columnOf(leadOf(line))))
        if (endsWithItem && inkAt === -1) {
            i = itemEnd
            continue
        }
        const strokes = closes
            ? (strokesOf(lines.slice(i + 1, closeIdx).map(stripCr).join('\n')) ?? [])
            : inkAt === -1
              ? []
              : strokesOf(lines[inkAt])!

        // The nearest non-blank line above, skipping blanks. A fence marker line counts: a
        // fence sitting under a closing ``` decorates that code block.
        let attachedToLine: number | null = null
        if (kind === 'attached') {
            for (let k = i - 1; k >= 0; k--) {
                if (stripCr(lines[k]).trim() === '') continue
                attachedToLine = k + 1
                break
            }
        }

        const runsOut = !endsWithItem || firstText(lines, inkAt + 1) === -1
        const toLine = closes ? closeIdx + 1 : runsOut ? lines.length : inkAt + 1

        blocks.push({
            fromLine: i + 1,
            toLine,
            strokes,
            standalone: kind === 'standalone',
            attachedToLine,
        })

        // What is still the fence's code opens no other one.
        i = closes ? toLine : endsWithItem ? Math.max(toLine, itemEnd) : lines.length
    }

    return blocks
}

/** A line that closes a draw fence. */
export const CLOSER = /^\s*`{3,}\s*$/

/** The spaces and tabs a line starts with. */
const leadOf = (line: string) => /^[ \t]*/.exec(line)![0]

/** The strokes `payload` holds, or null when it is not ink. */
function strokesOf(payload: string): Stroke[] | null {
    if (!payload.trim()) return null
    try {
        return decodeStrokes(payload.trim())
    } catch {
        return null
    }
}

/** The 0-based first line from `from` on that is not blank, or -1. */
const firstText = (lines: string[], from: number): number => {
    for (let n = from; n < lines.length; n++) if (stripCr(lines[n]).trim()) return n
    return -1
}

/** That line when it is ink, or -1. */
const inkLine = (lines: string[], from: number): number => {
    const n = firstText(lines, from)
    return n !== -1 && strokesOf(stripCr(lines[n])) ? n : -1
}

export function writeDrawBlock(text: string, block: DrawBlock, strokes: Stroke[]): string {
    const lines = text.split('\n')
    // fromLine is the ```draw line (1-based); the payload occupies the lines between the
    // opening and closing fence markers.
    const openIdx = block.fromLine - 1
    const closeIdx = block.toLine - 1

    // Preserve the original payload line's indentation and line ending (CRLF vs LF) rather
    // than emitting a bare LF/unindented line — this module's contract is that it does not
    // disturb what it did not intend to touch.
    const oldPayloadLines = lines.slice(openIdx + 1, closeIdx)
    const sample = oldPayloadLines[0] ?? lines[openIdx]
    const eol = sample.endsWith('\r') ? '\r' : ''
    const prefixMatch = stripCr(sample).match(/^(\s*)/)
    // Left of its fence it would end the list item the fence is in.
    const lead = leadOf(lines[openIdx])
    const own = prefixMatch ? prefixMatch[1] : ''
    const prefix = columnOf(own) < columnOf(lead) ? lead : own

    const payload = prefix + encodeStrokes(strokes) + eol
    const before = lines.slice(0, openIdx + 1)
    if (closeIdx > openIdx && CLOSER.test(stripCr(lines[closeIdx])))
        return [...before, payload, ...lines.slice(closeIdx)].join('\n')
    // Nothing closes the fence: it gets its closing line, and everything but the ink stays under it.
    const inkAt = inkLine(lines, openIdx + 1)
    const held = lines.slice(inkAt === -1 ? openIdx + 1 : inkAt + 1)
    const cr = lines.some(l => l.endsWith('\r')) ? '\r' : ''
    before[openIdx] = stripCr(before[openIdx]) + cr
    const close = lead + '```' + (held.length ? cr : '')
    return [...before, prefix + encodeStrokes(strokes) + cr, close, ...held].join('\n')
}

export function insertDrawBlock(
    text: string,
    afterLine: number,
    strokes: Stroke[],
    standalone = false,
): string {
    const lines = text.split('\n')
    const payload = encodeStrokes(strokes)
    // Match the document's line ending, the way writeDrawBlock already does for the payload it
    // replaces. Emitting bare LF into a CRLF note leaves three mixed-ending lines in the middle
    // of the file, which every later scan has to `stripCr` around and which shows up as a
    // whole-file diff the first time an editor normalizes it.
    const eol = lines.some(l => l.endsWith('\r')) ? '\r' : ''
    const open = '```' + (standalone ? DRAW_BLOCK_INFO : DRAW_INFO)
    const fenceLines = [open + eol, payload + eol, '```' + eol]
    const insertAt = Math.max(0, Math.min(afterLine, lines.length))
    const before = lines.slice(0, insertAt)
    const after = lines.slice(insertAt)
    return [...before, ...fenceLines, ...after].join('\n')
}

/** Every 1-based line covered by a draw fence, capped at `lineCount`. Both the editor's paint
 *  (InkOverlay) and the export's HTML rewrite (app/src/export/inkHtml.ts) need this set to walk
 *  a block's extent without stepping into a neighbouring fence, so it is built once here rather
 *  than open-coded twice. */
export function drawFenceLineSet(
    blocks: DrawBlock[],
    lineCount: number,
): Set<number> {
    const out = new Set<number>()
    for (const b of blocks) {
        for (let n = b.fromLine; n <= Math.min(b.toLine, lineCount); n++) {
            out.add(n)
        }
    }
    return out
}

/**
 * The 1-based line where the markdown block ENDING at `lastLine` begins — the edge an attached
 * fence's ink is anchored to (see inkCommit.ts's coordinate contract: attached ink stores its y
 * as unscaled pixels below its block's TOP).
 *
 * A block is a run of consecutive non-blank lines, so the walk stops at a blank line, at any
 * line belonging to a draw fence, and at the note's frontmatter close.
 *
 * `lineText` is a 1-based accessor rather than a `string[]` so CodeMirror can pass
 * `n => doc.line(n).text` without splitting the whole document on every repaint, while a
 * headless caller passes `n => lines[n - 1]`. THE EDITOR'S PAINT AND THE EXPORT MUST AGREE
 * ABOUT THIS EDGE — a second copy of the rule is how ink ends up on the right words on screen
 * and the wrong ones in the PDF — so both call this.
 */
export function blockFirstLine(
    lastLine: number,
    lineCount: number,
    lineText: (n: number) => string,
    fenceLines: Set<number>,
    frontmatterClose: number,
): number {
    let n = Math.max(1, Math.min(lastLine, lineCount))
    while (n > 1) {
        const prev = n - 1
        if (prev <= frontmatterClose) break
        if (fenceLines.has(prev)) break
        if (lineText(prev).trim() === '') break
        n = prev
    }
    return n
}
