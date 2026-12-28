// app/src/editor/drawnComments.ts
// Comments inside a table or a callout. Its widget replaces its lines, so the marks and the `[n]` that
// comments.ts decorates the text with never show there: the widget draws its own, in the same classes,
// and the note's editor numbers them once it is on the page. This module also says where in the source
// a place in what is drawn is.
import { Facet, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { parseComments, type NoteComment } from '../../../core/src/noteComments'
import { scanCalloutLineBlocks, type CalloutLineBlock } from './blockRegions'
import { scanCallouts } from './callout'
import { wordEndFrom } from './commentSpecs'
import { cmDocToCellSource } from './cellBlockRender'
import { takesEdits } from './columnHost'
import { driftedFrom } from '../pointerDrift'
import { groupTableBlocks, parseRowCellSpans, type TableBlock } from './tableModel'

export type Span = { from: number; to: number }

/** What a widget asks of the comments of the editor it is in. */
export type CommentHost = {
    comments: (state: EditorState) => readonly NoteComment[]
    /** How many of the note's comments come before the editor's text. */
    before: (state: EditorState) => number
    /** Open the card of the comment numbered `n`; a `quiet` one leaves the focus where it is. */
    open: (view: EditorView, n: number, quiet: boolean) => void
    /** Start a comment on `at`, a range of the editor's text. */
    start: (view: EditorView, at: Span) => void
    /** Have the comments the editor's widgets drew numbered. */
    number: (view: EditorView) => void
}
/** Provided by comments.ts: an editor without it (a chat message) draws no comments. */
export const commentHost = Facet.define<CommentHost, CommentHost | null>({ combine: v => v[0] ?? null })

// ── drawing ─────────────────────────────────────────────────────────────────────────────────────

// Private-use characters, one per comment of the text and per place in it. Each stands between two rare
// punctuation marks, beside which `**bold**` reads as bold, and a `#tag` also needs a space before it.
const EDGE = '\u2E4B'
const PER_KIND = 0x400
const KINDS = ['open', 'close', 'glyph'] as const
type Kind = (typeof KINDS)[number]
const mark = (kind: Kind, i: number) =>
    `${EDGE}${String.fromCharCode(0xe100 + KINDS.indexOf(kind) * PER_KIND + (i % PER_KIND))}${EDGE}${kind === 'open' ? '\uFEFF' : ''}`
const MARK = new RegExp(`${EDGE}([\uE100-\uECFF])${EDGE}\uFEFF?`)
const MARKS = new RegExp(MARK, 'g')
/** The index of the comment being written. */
const DRAFT = PER_KIND - 1

/** `src` with the syntax of `comments` out of it: a comment's words stand between two marks, its `[n]`
 *  is one. `draft` is the words of a comment being written. */
export function markComments(src: string, comments: readonly NoteComment[], draft?: Span | null): string {
    const edits: (Span & { insert: string })[] = []
    comments.forEach((c, i) => {
        const [first, last] = c.marks
        if (!c.anchor) edits.push({ ...first, insert: mark('glyph', i) })
        else {
            edits.push({ ...first, insert: mark('open', i) + ownBreaks(src, first, 'after') })
            edits.push({ ...last, insert: ownBreaks(src, last, 'before') + mark('close', i) + mark('glyph', i) })
        }
    })
    if (draft)
        edits.push(
            { from: draft.from, to: draft.from, insert: mark('open', DRAFT) },
            { from: draft.to, to: draft.to, insert: mark('close', DRAFT) },
        )
    let out = src
    for (const e of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.insert + out.slice(e.to)
    return out
}

/** The line breaks that keep a mark around a block on a line of its own. */
function ownBreaks(src: string, at: Span, side: 'before' | 'after'): string {
    const text = src.slice(at.from, at.to)
    const sign = text.indexOf('%%')
    const own = side === 'before' ? text.slice(0, sign) : text.slice(sign + 5)
    return own.includes('\n') ? own : ''
}

/** Draws the marks `markComments` left in rendered text. */
export function drawComments(el: HTMLElement): void {
    if (!MARK.test(el.textContent ?? '')) return
    const doc = el.ownerDocument
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
    const nodes: Node[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n)
    /** The comments whose words this place is in, the innermost last. */
    const within: number[] = []
    const wash = (node: HTMLElement) => {
        const i = within[within.length - 1]
        node.classList.add('cm-comment-anchor')
        if (i === DRAFT) {
            node.dataset.commentDraft = ''
            node.dataset.active = ''
        } else {
            node.dataset.commentAnchor = ''
            node.dataset.commentOf = String(i)
        }
        return node
    }
    for (const node of nodes) {
        if (!isText(node)) {
            // a formula is laid out by its own markup, which may come later
            if (within.length && (node as Element).matches('.bismuth-math')) wash(node as HTMLElement)
            continue
        }
        if (node.parentElement?.closest('.bismuth-math, svg')) continue
        const parts = node.data.split(MARKS)
        if (parts.length === 1 && !within.length) continue
        const drawn: Node[] = []
        parts.forEach((part, k) => {
            if (k % 2) {
                const code = part.charCodeAt(0) - 0xe100
                const i = code % PER_KIND
                const kind = KINDS[Math.floor(code / PER_KIND)]
                if (kind === 'open') within.push(i)
                else if (kind === 'close') within.splice(within.lastIndexOf(i), 1)
                else {
                    const glyph = doc.createElement('span')
                    glyph.className = 'cm-comment-glyph'
                    glyph.dataset.commentGlyph = ''
                    glyph.dataset.commentOf = String(i)
                    glyph.setAttribute('role', 'button')
                    drawn.push(glyph)
                }
            } else if (part && within.length && part.trim()) {
                const words = wash(doc.createElement('span'))
                words.textContent = part
                drawn.push(words)
            } else if (part) drawn.push(doc.createTextNode(part))
        })
        const parent = node.parentElement
        node.replaceWith(...drawn)
        // an opening mark that had a line to itself leaves no empty paragraph
        if (parent?.matches('p') && !parent.childNodes.length) parent.remove()
    }
}

const isText = (n: Node): n is Text => n.nodeType === 3

// ── numbering, and where a comment is on the page ───────────────────────────────────────────────

export type DrawnBlock = { wrap: HTMLElement; from: number; to: number }

/** The widgets of an editor's own text that draw comments, each with the text it draws. */
export function drawnBlocks(view: EditorView): DrawnBlock[] {
    const { doc } = view.state
    const own = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-table-wrap, .cm-callout-wrap')].filter(
        w => w.closest('.cm-content') === view.contentDOM,
    )
    if (!own.length) return []
    const tables = groupTableBlocks(doc).blocks.map(b => [b.startLine, b.endLine])
    const callouts = scanCalloutLineBlocks(doc).map(c => [c.fromLine, c.toLine])
    return own.flatMap(wrap => {
        const at = view.posAtDOM(wrap)
        const lines = (wrap.matches('.cm-table-wrap') ? tables : callouts).find(
            ([a, b]) => at >= doc.line(a).from && at <= doc.line(b).to,
        )
        return lines ? [{ wrap, from: doc.line(lines[0]).from, to: doc.line(lines[1]).to }] : []
    })
}

const inside = (comments: readonly NoteComment[], from: number, to: number) =>
    comments.filter(c => c.from >= from && c.to <= to)

const rowLine = (block: TableBlock, r: number) => block.startLine + (r === 0 ? 0 : r + 1)

const tableAt = (state: EditorState, pos: number): TableBlock | undefined =>
    groupTableBlocks(state.doc).blocks.find(
        b => pos >= state.doc.line(b.startLine).from && pos <= state.doc.line(b.endLine).to,
    )

/** The cell `pos` is in, by its place in the table, and that table's lines. */
function cellOf(state: EditorState, pos: number): { block: TableBlock; r: number; c: number } | null {
    const block = tableAt(state, pos)
    if (!block) return null
    const line = state.doc.lineAt(pos)
    if (line.number === block.startLine + 1) return null
    const c = parseRowCellSpans(line.text).findIndex(s => pos - line.from >= s.start && pos - line.from <= s.end)
    return c === -1 ? null : { block, r: line.number === block.startLine ? 0 : line.number - block.startLine - 1, c }
}

/** Where a position inside a table or a callout is on the page: the `[n]` of its comment, or the cell,
 *  or the callout. Null for one in the text. `blocks` are the editor's, for one that asks of many places. */
export function drawnPlace(
    view: EditorView,
    pos: number,
    n: number | undefined,
    blocks = drawnBlocks(view),
): DOMRect | null {
    const block = blocks.find(b => pos >= b.from && pos <= b.to)
    if (!block) return null
    const glyph = n && block.wrap.querySelector<HTMLElement>(`[data-comment-glyph="${n}"]`)
    if (glyph) return glyph.getBoundingClientRect()
    const at = cellOf(view.state, pos)
    const cell = at && block.wrap.querySelector<HTMLElement>(`[data-cell][data-r="${at.r}"][data-c="${at.c}"]`)
    if (!cell) return null
    const words = cell.querySelector('[data-comment-draft]')
    if (words) return words.getBoundingClientRect()
    const { top, left, bottom, width } = cell.getBoundingClientRect()
    const pad = parseFloat(getComputedStyle(cell).paddingTop) || 0
    return new DOMRect(left, top + pad, width, bottom - top - 2 * pad)
}

/** A cell that can draw itself again, with the words being commented on marked. */
export type DrawnCell = HTMLElement & { _draw?: (draft: Span | null) => void; _drawnDraft?: string }

type Numbers = { before: number; open: number | 'new' | null; draft: Span | null }

/** Writes the note's numbers on the comments in its drawn tables and callouts, and marks the words a new
 *  comment goes on, once they are on the page. */
export function numberDrawnComments(view: EditorView, read: () => Numbers): void {
    view.requestMeasure({
        key: numberDrawnComments,
        read: () => drawnBlocks(view),
        write: blocks => {
            const host = view.state.facet(commentHost)
            if (!host || !blocks.length) return
            const { before, open, draft } = read()
            const { doc } = view.state
            const number = (el: HTMLElement, own: readonly NoteComment[]) => {
                for (const at of el.querySelectorAll<HTMLElement>('[data-comment-of]')) {
                    const c = own[Number(at.dataset.commentOf)]
                    if (!c) continue
                    const n = String(before + c.n)
                    at.toggleAttribute('data-active', open === c.n)
                    if (at.dataset.commentGlyph === undefined) at.dataset.commentAnchor = n
                    else {
                        at.dataset.commentGlyph = n
                        at.setAttribute('aria-label', `comment ${n}`)
                        if (at.textContent !== `[${n}]`) at.textContent = `[${n}]`
                    }
                }
            }
            for (const { wrap, from, to } of blocks) {
                const own = inside(host.comments(view.state), from, to)
                if (wrap.matches('.cm-callout-wrap')) {
                    number(wrap, own)
                    continue
                }
                const block = tableAt(view.state, from)!
                for (const cell of wrap.querySelectorAll<DrawnCell>('[data-cell]')) {
                    // an open cell's editor draws its own (comments.ts)
                    if (cell.dataset.editing === '1') continue
                    const text = cellText(doc.line(rowLine(block, Number(cell.dataset.r))), Number(cell.dataset.c))
                    if (!text) continue
                    const words = draft && draft.to > draft.from && draft.from >= text.from && draft.to <= text.to
                    const now = words ? `${draft.from - text.from}-${draft.to - text.from}` : undefined
                    const was = cell.querySelector('[data-comment-draft]') ? cell._drawnDraft : undefined
                    if (now !== was) {
                        cell._draw?.(words ? { from: draft.from - text.from, to: draft.to - text.from } : null)
                        cell._drawnDraft = now
                    }
                    number(cell, inside(own, text.from, text.to))
                }
            }
        },
    })
}

/** Where a cell's text is in its line, the space beside the pipes left out. In an empty cell the place is
 *  after one space. */
function cellText(line: { from: number; text: string }, c: number): Span | null {
    const span = parseRowCellSpans(line.text)[c]
    if (!span) return null
    const text = line.text.slice(span.start, span.end)
    const words = text.trim()
    const from = line.from + span.start + (words ? text.length - text.trimStart().length : Math.min(1, text.length))
    return { from, to: from + words.length }
}

/** The text of the cell at row `r`, column `c` of the table at `pos`, or null when that table no longer
 *  has it. */
export function cellTextAt(state: EditorState, pos: number, r: number, c: number): Span | null {
    const block = tableAt(state, pos)
    return block?.cells[r] ? cellText(state.doc.line(rowLine(block, r)), c) : null
}

/** A cell's text as it is in the note, from how a cell holds it: a `|` is escaped there. */
const escaped = (src: string) => src.replace(/\|/g, '\\|')

/** `cell`'s text with the comments in it marked for `drawComments`. `draft` is in the note's own text. */
export function markCell(state: EditorState, src: string, draft?: Span | null): string {
    if (!state.facet(commentHost) || (!draft && !src.includes('%%'))) return src
    const inCell = draft && { from: unescapedAt(src, draft.from), to: unescapedAt(src, draft.to) }
    return markComments(src, parseComments(src), inCell)
}

const unescapedAt = (src: string, pos: number): number => {
    let at = 0
    for (let left = pos; left > 0 && at < src.length; at++) left -= src[at] === '|' ? 2 : 1
    return at
}

/** A callout as its widget draws it: read from its lines with the comments in them marked. */
export function markCallout(state: EditorState, c: CalloutLineBlock): CalloutLineBlock {
    const host = state.facet(commentHost)
    if (!host) return c
    const from = state.doc.line(c.fromLine).from
    const to = state.doc.line(c.toLine).to
    const own = inside(host.comments(state), from, to)
    if (!own.length) return c
    const move = (r: Span) => ({ from: r.from - from, to: r.to - from })
    const marked = markComments(
        state.sliceDoc(from, to),
        own.map(o => ({ ...o, marks: o.marks.map(move) })),
    )
    return { ...c, ...scanCallouts(marked.split('\n'))[0], fromLine: c.fromLine, toLine: c.toLine }
}

// ── from what is drawn to the source ────────────────────────────────────────────────────────────

/** A range of a cell's editor, as one of the cell's text in the note. */
export function selectedInCell(state: EditorState, { from, to }: Span): Span {
    const text = state.doc.toString()
    const source = cmDocToCellSource(text)
    const lead = text.split('\n').join('<br>').search(/\S|$/)
    const place = (pos: number) => {
        const at = Math.min(Math.max(text.slice(0, pos).split('\n').join('<br>').length - lead, 0), source.length)
        return escaped(source.slice(0, at)).length
    }
    return { from: place(from), to: place(to) }
}

const WORD = /[\p{L}\p{N}\p{M}_]+/gu
const wordsOf = (text: string): (Span & { text: string })[] =>
    [...text.matchAll(WORD)].map(m => ({ from: m.index, to: m.index + m[0].length, text: m[0].toLowerCase() }))

/** What of the source is never drawn as words: a link's address, a wikilink's target when it has a name,
 *  a callout's type when it has a title. */
const UNDRAWN = /(?<=\])\((?:[^()\n]|\([^()\n]*\))*\)|(?<=\[\[)[^\]|\n]*\|(?=[^\]\n]*\]\])|\[![\w-]+\](?=[+-]?[ \t]+\S)/g
const drawnWords = (source: string) => source.replace(UNDRAWN, s => ' '.repeat(s.length))

/** Where `at`, a place in the rendered text, is in its `source`: the words are met in the same order in
 *  both, whatever markup stands between them. Null when they are not the same words. */
export function sourcePlace(source: string, rendered: string, at: Span): Span | null {
    const from = wordsOf(drawnWords(source))
    const pairs: { drawn: Span; written: Span }[] = []
    let next = 0
    for (const word of wordsOf(rendered)) {
        const k = from.findIndex((w, i) => i >= next && w.text === word.text)
        if (k === -1) continue
        pairs.push({ drawn: word, written: from[k] })
        next = k + 1
    }
    if (at.from === at.to) {
        const p = pairs.findLast(p => p.drawn.from <= at.from) ?? pairs[0]
        if (!p) return null
        const pos = Math.min(p.written.to, p.written.from + Math.max(0, at.from - p.drawn.from))
        return { from: pos, to: pos }
    }
    const touched = pairs.filter(p => p.drawn.to > at.from && p.drawn.from < at.to)
    const drawn = wordsOf(rendered).filter(w => w.to > at.from && w.from < at.to)
    if (!touched.length || touched.length !== drawn.length) return null
    const first = touched[0]
    const last = touched[touched.length - 1]
    return {
        from: first.written.from + Math.max(0, at.from - first.drawn.from),
        to: last.written.to - Math.max(0, last.drawn.to - at.to),
    }
}

/** The text of a widget up to a place in it. */
function textBefore(el: HTMLElement, node: Node, offset: number): number {
    const range = el.ownerDocument.createRange()
    range.setStart(el, 0)
    range.setEnd(node, offset)
    return range.toString().length
}

/** The text of a widget, with blanks for what is no words of the note: the comments' numbers. */
function wordsShown(el: HTMLElement): string {
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let out = ''
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null)
        out += n.parentElement?.closest('[data-comment-glyph], [aria-hidden]') ? ' '.repeat(n.length) : n.data
    return out
}

/** The text of a block, with blanks for its comments. */
function uncommented(state: EditorState, block: Span): string {
    let text = state.sliceDoc(block.from, block.to)
    for (const c of inside(state.facet(commentHost)?.comments(state) ?? [], block.from, block.to))
        for (const m of c.marks)
            text = text.slice(0, m.from - block.from) + ' '.repeat(m.to - m.from) + text.slice(m.to - block.from)
    return text
}

type Point = { x: number; y: number; target: EventTarget | null }

/** The place in a widget's text under a point of the screen, or null beside it. */
function placeUnder(el: HTMLElement, { x, y }: { x: number; y: number }): number | null {
    const caret = el.ownerDocument.caretRangeFromPoint?.(x, y)
    return caret && el.contains(caret.startContainer) ? textBefore(el, caret.startContainer, caret.startOffset) : null
}

/** A range of the text a callout is drawn with, as one of the editor's text. */
function inCallout(view: EditorView, wrap: HTMLElement, at: Span): Span | null {
    const block = drawnBlocks(view).find(b => b.wrap === wrap)
    if (!block) return null
    const place = sourcePlace(uncommented(view.state, block), wordsShown(wrap), at)
    if (place) return { from: block.from + place.from, to: block.from + place.to }
    // words that cannot be told apart are taken as a whole, never in part
    return at.from === at.to ? { from: block.to, to: block.to } : { from: block.from, to: block.to }
}

/** The spot of the editor's text under a point in a drawn callout, or null outside one. */
export function spotInCallout(view: EditorView, point: Point): number | null {
    const wrap = (point.target as Element | null)?.closest<HTMLElement>('.cm-callout-wrap')
    const at = wrap && (placeUnder(wrap, point) ?? 0)
    return wrap && at != null ? (inCallout(view, wrap, { from: at, to: at })?.from ?? null) : null
}

/** A drag over a drawn callout selects its words in the editor's text, which shows it as text. The
 *  browser's own selection does not last there: the editor puts its own back. */
export function selectInCallout(view: EditorView, wrap: HTMLElement): void {
    wrap.addEventListener('mousedown', press => {
        if (press.button !== 0 || press.shiftKey || press.detail > 1 || !takesEdits(view.state)) return
        const from = placeUnder(wrap, press)
        if (from === null) return
        const doc = wrap.ownerDocument
        const onUp = (e: MouseEvent) => {
            doc.removeEventListener('mouseup', onUp, true)
            if (!wrap.isConnected || !driftedFrom(press, e)) return
            const to = placeUnder(wrap, e)
            if (to === null || to === from) return
            const at = inCallout(view, wrap, { from: Math.min(from, to), to: Math.max(from, to) })
            if (!at) return
            view.focus()
            view.dispatch({ selection: { anchor: from < to ? at.from : at.to, head: from < to ? at.to : at.from } })
        }
        doc.addEventListener('mouseup', onUp, true)
    })
}

/** The end of the word under a point in a drawn cell, as a place in the cell's text in the note: the
 *  cell's end when it has no words there. */
export function spotInCell(cell: HTMLElement, point: Point): number {
    const src = cell.dataset.src ?? ''
    let text = src
    for (const c of parseComments(src))
        for (const m of c.marks) text = text.slice(0, m.from) + ' '.repeat(m.to - m.from) + text.slice(m.to)
    const under = placeUnder(cell, point) ?? 0
    const at = sourcePlace(text, wordsShown(cell), { from: under, to: under })
    return escaped(at ? src.slice(0, wordEndFrom(src, at.from)) : src).length
}
