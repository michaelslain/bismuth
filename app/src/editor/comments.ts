// app/src/editor/comments.ts
// Comments in the note editor. A comment is plain text in the note (`%%why?%%` at a spot,
// `==the words==%%why?%%` attached to words, `%%[%%the lines%%]why?%%` around more than `==` holds;
// core/src/noteComments.ts owns the syntax), and this extension draws it: off the caret an inline comment
// is its typed `[n]` marker, an attached one is its words on the accent wash plus the marker; with the
// caret inside the raw span the raw text shows, as other live-preview syntax does. Comments in code or
// math are never parsed, so they stay raw. A table and a callout draw their own (drawnComments.ts).
//
// The cards (CommentMargin.tsx + CommentCard.tsx) are Solid; this module stays plain TypeScript so
// its decoration logic tests without a mount. The host hands in `mountLayer`, which renders the
// margin layer into a div this extension places inside the scroller, and drives it through a
// `CommentLayerController`. Every write is one CodeMirror transaction, so one undo step.
import {
    EditorState,
    Facet,
    MapMode,
    StateEffect,
    StateField,
    Transaction,
    type Extension,
    type Range,
} from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import {
    BlockType,
    Decoration,
    EditorView,
    RectangleMarker,
    ViewPlugin,
    WidgetType,
    layer,
    type DecorationSet,
    type ViewUpdate,
} from '@codemirror/view'
import {
    addComment,
    commentSpan,
    editEntryChange,
    parseComments,
    replyChange,
    resolveChange,
    type NoteComment,
    type TextChange,
} from '../../../core/src/noteComments'
import { pushToast } from '../ui/toastStore'
import {
    columnEditors,
    columnHostFacet,
    columnPlace,
    measured,
    noteViewOf,
    placeInNote,
    setColumnPlace,
    stillThere,
    watchColumns,
} from './columnHost'
import { carryIds, keepEntries, newId } from './commentIds'
import {
    cardKeys,
    followReplies,
    forgetComments,
    keepComments,
    keepReply,
    keptComments,
    keptNew,
    openKept,
    placeKept,
    refind,
    UNNAMED,
} from './commentMemory'
import { CARD_GAP, MARGIN_RESERVE, marginFits } from './commentStack'
import { isShown } from './showPart'
import { commentDecorationSpecs, inWashedCode, smallEdits, washedWords, wordEndFrom } from './commentSpecs'
import { commentHost, drawnBlocks, drawnPlace, numberDrawnComments, type CommentHost } from './drawnComments'

// A side by side column (columnsBlock.ts) draws the comments in its own text. Their numbers, the
// cards and which card is open are the note's: a column asks the note's editor to open one, and the
// note tells its columns which comment is open (`showOpen`).

/** Every comment in the editor's text, re-parsed on each document change. */
export const commentsField = StateField.define<NoteComment[]>({
    create: state => parseComments(state.doc.toString()),
    update: (value, tr) =>
        tr.docChanged ? keepEntries(value, parseComments(tr.state.doc.toString())) : value,
})

/** Each comment's id, in the order of `commentsField`: the same comment has the same one through every
 *  edit (commentIds.ts). */
const idsField = StateField.define<string[]>({
    create: state => state.field(commentsField).map(newId),
    update: (ids, tr) =>
        tr.docChanged
            ? carryIds(ids, tr.startState.field(commentsField), tr.state.field(commentsField), (pos, side) =>
                  tr.changes.mapPos(pos, side, side > 0 ? MapMode.TrackAfter : MapMode.TrackBefore),
              )
            : ids,
})

// ── which card is open ──────────────────────────────────────────────────────────────────────────

/** A card target: a comment number, or `new` for the draft of a comment not yet written. */
export type CommentTarget = number | 'new'

type Span = { from: number; to: number }
type UiState = {
    /** The open comment, by `idsField`. */
    openId: string | null
    /** The selection a new comment will attach to; nothing is in the note until it is saved. */
    draft: Span | null
    /** The draft's card is put away with its words kept. A wide pane shows it all the same, in the margin. */
    shut?: boolean
    /** Bumped on every open that takes the focus, so a card focuses again even when it was already
     *  open. 0 for a card that was open when the note was left. */
    tick: number
}

const memoryPath = Facet.define<string | null, string | null>({ combine: v => v[0] ?? null })

let unnamed = 0
/** What the note's open card and unsent words are remembered under (commentMemory.ts): its path, or in
 *  an editor that is not the note's own (an embed) a key of its own that nothing finds again. */
const memoryKey = StateField.define<string>({
    create: state => state.facet(memoryPath) ?? `${UNNAMED}${++unnamed}`,
    update: key => key,
})

/** The table cell an editor is the edit face of (tableWidget.ts). Its comments are the note's, which has
 *  their cards. */
export type CommentCell = {
    /** How many of the note's comments come before the cell. */
    before: number
    /** Open the card of one of the cell's comments. */
    open: (cell: EditorState, n: number, quiet: boolean) => void
    /** Start a comment on what is selected in the cell. */
    add: (cell: EditorState) => void
}
const commentCell = Facet.define<CommentCell, CommentCell | null>({ combine: v => v[0] ?? null })

/** How many of the note's comments come before this editor's text: none, outside a column or a cell. */
export const commentsBefore = StateField.define<number>({
    create: countBefore,
    update: (n, tr) => (tr.effects.some(e => e.is(setColumnPlace)) ? countBefore(tr.state) : n),
})

function countBefore(state: EditorState): number {
    const cell = state.facet(commentCell)
    if (cell) return cell.before
    const host = state.facet(columnHostFacet)
    const place = state.field(columnPlace, false)
    if (!host || place === undefined) return 0
    const all = host.root.state.field(commentsField, false) ?? []
    return all.filter(c => c.from < place).length
}

/** What a card action changes; what it leaves out stays as it is. */
const setUi = StateEffect.define<{ openPos?: number | null; draft?: Span | null; shut?: boolean; quiet?: boolean }>()

/** The card that was open when the note was left, and the comment that was being written. */
function leftOpen(state: EditorState): UiState {
    const doc = state.doc.toString()
    const { open, fresh } = openKept(state.field(memoryKey), doc)
    const at = open === undefined ? -1 : cardKeys(state.field(commentsField)).indexOf(open)
    return {
        openId: state.field(idsField)[at] ?? null,
        draft: fresh ? draftAt(doc, placeKept(doc, fresh)) : null,
        shut: true,
        tick: 0,
    }
}

/** A comment on no words goes to the end of a word, never inside it. */
const draftAt = (doc: string, at: Span): Span => {
    if (at.from < at.to) return at
    const end = wordEndFrom(doc, at.from)
    return { from: end, to: end }
}

/** The words being commented on, after an edit. A new wording of the note can replace the very text they
 *  are in, or an end of it, which says nothing of where they went, so then they are looked for. */
function draftAfter(tr: Transaction, draft: Span): Span {
    const from = tr.changes.mapPos(draft.from, 1)
    const at = { from, to: Math.max(from, tr.changes.mapPos(draft.to, -1)) }
    const empty = draft.from === draft.to
    const lost = empty
        ? tr.changes.touchesRange(draft.from) === 'cover'
        : tr.state.sliceDoc(at.from, at.to) !== tr.startState.sliceDoc(draft.from, draft.to)
    if (!lost) return at
    const doc = tr.state.doc.toString()
    const found = refind(doc, keptNew(tr.startState.doc.toString(), draft, ''))
    if (found) return found
    // an end that was replaced goes to the end of the word it is in now
    return at.from < at.to && tr.changes.touchesRange(draft.to)
        ? { from: at.from, to: wordEndFrom(doc, at.to) }
        : draftAt(doc, at)
}

const uiField = StateField.define<UiState>({
    // a column's and a cell's cards are the note's
    create: state => (state.field(memoryKey, false) ? leftOpen(state) : { openId: null, draft: null, tick: 0 }),
    update(value, tr) {
        let next = value
        if (tr.docChanged && (value.openId != null || value.draft))
            next = {
                ...value,
                // one that is gone closes its card, and never hands it to the comment beside it
                openId: value.openId != null && tr.state.field(idsField).includes(value.openId) ? value.openId : null,
                draft: value.draft && draftAfter(tr, value.draft),
            }
        for (const e of tr.effects)
            if (e.is(setUi)) {
                const { quiet, openPos, ...ui } = e.value
                next = { ...next, ...ui, tick: quiet ? next.tick : next.tick + 1 }
                if (openPos !== undefined) next.openId = openPos === null ? null : (idAt(tr.state, openPos) ?? null)
            }
        return next
    },
})

const idAt = (state: EditorState, pos: number): string | undefined =>
    state.field(idsField)[state.field(commentsField).findIndex(c => c.from === pos)]

/** The comment whose card is open. */
function openComment(state: EditorState): NoteComment | undefined {
    const id = state.field(uiField, false)?.openId
    return id == null ? undefined : state.field(commentsField)[state.field(idsField).indexOf(id)]
}

function openTarget(state: EditorState): CommentTarget | null {
    const ui = state.field(uiField, false)
    return openComment(state)?.n ?? (ui?.draft && !ui.shut ? 'new' : null)
}

// ── decorations ─────────────────────────────────────────────────────────────────────────────────

class CommentGlyph extends WidgetType {
    constructor(
        readonly n: number,
        readonly replies: number,
        readonly active = false,
        /** It has a line of its own, under a block. */
        readonly line = false,
    ) {
        super()
    }
    eq(other: CommentGlyph): boolean {
        return (
            other.n === this.n &&
            other.replies === this.replies &&
            other.active === this.active &&
            other.line === this.line
        )
    }
    toDOM(): HTMLElement {
        if (!this.line) return this.glyph()
        const line = document.createElement('div')
        line.className = 'cm-comment-line'
        line.append(this.glyph())
        return line
    }
    glyph(): HTMLElement {
        const el = document.createElement('span')
        el.className = 'cm-comment-glyph'
        el.dataset.commentGlyph = String(this.n)
        if (this.active) el.dataset.active = ''
        el.setAttribute('role', 'button')
        el.setAttribute('aria-label', `comment ${this.n}`)
        // The same `[n]` the thread carries in the margin gutter, typed, so the two read as a pair.
        el.textContent = `[${this.n}]`
        return el
    }
    // The editor handles the glyph's mousedown (opens its card) instead of ignoring it.
    ignoreEvent(): boolean {
        return false
    }
}

/** Where a comment on no words is being written, once its card is put away. */
class DraftMark extends WidgetType {
    eq(): boolean {
        return true
    }
    toDOM(): HTMLElement {
        const el = document.createElement('span')
        el.className = 'cm-comment-glyph'
        el.dataset.commentDraft = ''
        el.dataset.active = ''
        el.setAttribute('role', 'button')
        el.setAttribute('aria-label', 'unsent comment')
        el.textContent = '[…]'
        return el
    }
    ignoreEvent(): boolean {
        return false
    }
}

const hideDeco = Decoration.replace({})
const hideLines = Decoration.replace({ block: true })

function buildDecorations(state: EditorState): DecorationSet {
    const comments = state.field(commentsField)
    const before = state.field(commentsBefore)
    const specs = commentDecorationSpecs(comments, state.selection.ranges, state.doc)
    const ranges: Range<Decoration>[] = []
    const open = openTarget(state)
    const wash = (at: Span, attributes: Record<string, string>) =>
        washedWords(state.doc, at).map(w =>
            // inclusive, so that a formula at either end is in it
            Decoration.mark({ inclusive: true, class: 'cm-comment-anchor', attributes }).range(w.from, w.to),
        )
    for (const s of specs) {
        if (s.to <= s.from) continue
        if (s.kind === 'hide') ranges.push((s.lines ? hideLines : hideDeco).range(s.from, s.to))
        else if (s.kind === 'anchor')
            ranges.push(
                ...wash(s, { 'data-comment-anchor': String(before + s.n), ...(open === s.n ? { 'data-active': '' } : {}) }),
            )
        else
            ranges.push(
                Decoration.replace({
                    widget: new CommentGlyph(before + s.n, comments[s.n - 1].entries.length, open === s.n, s.lines),
                    block: s.lines,
                }).range(s.from, s.to),
            )
    }
    const { draft, shut } = state.field(uiField)
    if (draft && shut && draft.to === draft.from)
        ranges.push(Decoration.widget({ widget: new DraftMark(), side: 1 }).range(draft.to))
    if (draft && draft.to > draft.from) ranges.push(...wash(draft, { 'data-comment-draft': '', 'data-active': '' }))
    return Decoration.set(ranges, true)
}

const decorationsField = StateField.define<DecorationSet>({
    create: buildDecorations,
    update: (value, tr) =>
        tr.docChanged ||
        tr.selection ||
        tr.startState.field(commentsBefore, false) !== tr.state.field(commentsBefore, false) ||
        tr.startState.field(uiField, false) !== tr.state.field(uiField, false)
            ? buildDecorations(tr.state)
            : value,
    provide: f => EditorView.decorations.from(f),
})

/** The wash over the blocks a comment is on: a table, a formula, an embed is drawn by a widget, which the
 *  mark on the text around it does not reach, and a code block is a box of its own. */
const blockWash = layer({
    above: true,
    class: 'cm-comment-blocks',
    update: u =>
        u.docChanged ||
        u.viewportChanged ||
        u.geometryChanged ||
        u.startState.field(uiField) !== u.state.field(uiField),
    markers(view) {
        const { state } = view
        const open = openTarget(state)
        const { draft } = state.field(uiField)
        const spans = state.field(commentsField).flatMap(c => (c.anchor ? [{ from: c.anchor.from, to: c.anchor.to, active: open === c.n }] : []))
        if (draft && draft.to > draft.from) spans.push({ ...draft, active: true })
        if (!spans.length) return []
        const page = view.scrollDOM.getBoundingClientRect()
        const text = view.contentDOM.getBoundingClientRect()
        const style = getComputedStyle(view.contentDOM)
        const left = text.left + (parseFloat(style.paddingLeft) || 0)
        const width = text.right - (parseFloat(style.paddingRight) || 0) - left
        const top = view.documentTop - page.top + view.scrollDOM.scrollTop
        return view.viewportLineBlocks
            .flatMap(b => (Array.isArray(b.type) ? b.type : [b]))
            .filter(b => b.height > 0 && (b.type === BlockType.WidgetRange || b.type === BlockType.Text))
            .flatMap(b => {
                const on = spans.filter(s =>
                    b.type === BlockType.Text
                        ? s.from <= b.to && s.to >= b.from && inWashedCode(state.doc, s, state.doc.lineAt(b.from).number)
                        : s.from <= b.from && s.to >= b.to,
                )
                return on.length
                    ? [
                          new RectangleMarker(
                              on.some(s => s.active) ? 'cm-comment-block cm-comment-block-open' : 'cm-comment-block',
                              left - page.left + view.scrollDOM.scrollLeft,
                              top + b.top,
                              width,
                              b.height,
                          ),
                      ]
                    : []
            })
    },
})

/** Numbers the comments the editor's tables and callouts draw. */
const drawnNumbers = ViewPlugin.fromClass(
    class {
        constructor(view: EditorView) {
            this.number(view)
        }
        update(u: ViewUpdate) {
            const changed = (f: StateField<unknown>) => u.startState.field(f) !== u.state.field(f)
            if (u.docChanged || u.viewportChanged || u.geometryChanged || u.selectionSet || changed(uiField) || changed(commentsBefore))
                this.number(u.view)
        }
        number(view: EditorView) {
            numberDrawn(view)
        }
    },
)

const numberDrawn = (view: EditorView) =>
    numberDrawnComments(view, () => ({
        before: view.state.field(commentsBefore),
        open: openTarget(view.state),
        draft: view.state.field(uiField).draft,
    }))

const commentTheme = EditorView.baseTheme({
    // The thread's number, typed after its words: faint at rest, the accent while it is open.
    '.cm-comment-glyph': {
        fontFamily: 'var(--ui-font-stack)',
        fontSize: 'var(--fs-micro)',
        color: 'var(--faint)',
        marginLeft: 'var(--sp-1)',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
    },
    // Under a block, the number stands where a line's words do.
    '.cm-comment-line': { paddingLeft: '6px' },
    '.cm-comment-glyph:hover': { color: 'var(--text-muted)' },
    '.cm-comment-glyph[data-active]': { color: 'var(--accent)' },
    // The commented words: the selected-row wash; the open thread's words firm with an underline.
    '.cm-comment-anchor': {
        backgroundColor: 'var(--accent-soft)',
        cursor: 'pointer',
    },
    '.cm-comment-anchor[data-active]': {
        boxShadow: 'inset 0 -1px 0 var(--accent)',
    },
    '.cm-comment-blocks': { pointerEvents: 'none' },
    '.cm-comment-block': { backgroundColor: 'var(--accent-soft)' },
    '.cm-comment-block-open': { backgroundColor: 'var(--accent-soft)' },
})

// ── commands ────────────────────────────────────────────────────────────────────────────────────

/** The last note editor with comments that held focus: where the palette's `Add comment` lands. */
let lastView: EditorView | null = null

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e)
}

/** Whether a comment is being written that has words by now. */
const writingNew = (view: EditorView): boolean =>
    !!keptComments(view.state.field(memoryKey, false) ?? '').fresh?.text.trim()

/** Where it goes: this pane's own, or the place of one begun in another pane that shows the note. */
function writtenAt(view: EditorView): Span | null {
    const own = view.state.field(uiField).draft
    const { fresh } = keptComments(view.state.field(memoryKey))
    if (own || !fresh) return own
    const doc = view.state.doc.toString()
    return draftAt(doc, placeKept(doc, fresh))
}

/** Start a comment on `at`, a range of `from`'s own text. Writes nothing until the card saves it. */
function startComment(from: EditorView, at: Span): void {
    const view = noteViewOf(from)
    if (writingNew(view)) {
        pushToast('finish or cancel the comment you are writing first')
        view.dispatch({ effects: setUi.of({ openPos: null, draft: writtenAt(view), shut: false }) })
        return
    }
    const place = from === view ? 0 : (from.state.field(columnPlace, false) ?? 0)
    const doc = view.state.doc.toString()
    let draft: Span
    try {
        // The words it goes on: a formula or a table that is cut through is taken whole, and shown so.
        draft = commentSpan(doc, { from: at.from + place, to: at.to + place })
        // A dry run: a spot where no comment can go says so now, not after the person has typed one.
        addComment(doc, draft, 'x', 'user')
    } catch (e) {
        pushToast(errorText(e))
        return
    }
    view.dispatch({ effects: setUi.of({ openPos: null, draft, shut: false }) })
}

/** Open a card: a comment by number, or `new` to start a comment on the selection (inline at the
 *  caret when nothing is selected). A column's card is the note's, whose selection is the column's own;
 *  a table cell's selection is only the cell's. A `quiet` one leaves the focus where it is. */
function openCommentCard(from: EditorView, target: CommentTarget, quiet = false): boolean {
    const cell = from.state.facet(commentCell)
    if (cell) {
        if (target === 'new') cell.add(from.state)
        else cell.open(from.state, target, quiet)
        return true
    }
    const view = noteViewOf(from)
    if (!view.state.field(commentsField, false)) return false
    if (target === 'new') {
        let { from, to } = view.state.selection.main
        if (from === to) from = to = wordEndFrom(view.state.doc.toString(), from)
        startComment(view, { from, to })
        return true
    }
    const c = view.state.field(commentsField)[target - 1]
    if (!c) return false
    // a comment being written stays, with its words, beside the one that opens
    view.dispatch({ effects: setUi.of({ openPos: c.from, shut: true, quiet, ...(!writingNew(view) && { draft: null }) }) })
    return true
}

/** Back to the comment that is being written. */
function reopenDraft(from: EditorView): void {
    const view = noteViewOf(from)
    if (view.state.field(uiField, false)?.draft) view.dispatch({ effects: setUi.of({ openPos: null, shut: false }) })
}

/** The `add-comment` keybinding and the editor's `Add comment` menu row. */
export const addCommentCommand = (view: EditorView): boolean =>
    openCommentCard(view, 'new')

/** The palette's `Add comment`: the last focused note editor, or nothing. */
export function addCommentInLastEditor(): void {
    // a table cell's editor is gone once the palette has the focus; what was selected in it is not
    const cell = lastView?.state.facet(commentCell)
    if (cell) return cell.add(lastView!.state)
    const view = lastView && stillThere(lastView)
    if (!view || !view.dom.isConnected) return
    view.focus()
    openCommentCard(view, 'new')
}

// ── the margin layer ────────────────────────────────────────────────────────────────────────────

/** The comments that have a card: in a note that shows one part (showPart.ts), those in it. */
export const shownComments = (state: EditorState): NoteComment[] =>
    state.field(commentsField).filter(c => isShown(state, c.from))

export type CommentLayerSnapshot = {
    /** The comments with a card, each under its number `n` in the note. */
    comments: NoteComment[]
    /** Each comment's id (commentIds.ts), in the same order. */
    keys: string[]
    /** True when the pane has room for cards beside the prose column. */
    wide: boolean
    /** Left edge of margin cards, in the layer's coordinates. */
    left: number
    /** The top of each comment's line (same order as `comments`), in the layer's coordinates. */
    tops: number[]
    /** The draft's line top while a new comment is open. */
    draftTop: number | null
    open: CommentTarget | null
    /** Where a popover card hangs from (the glyph, or the caret for a new one). */
    anchor: { top: number; left: number; height: number } | null
    tick: number
}

const sameList = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean = (x, y) => x === y) =>
    a.length === b.length && a.every((x, i) => same(x, b[i]))

/** Whether two readings draw the same cards in the same places. Where a comment is in the text is not drawn. */
export function sameCards(a: CommentLayerSnapshot, b: CommentLayerSnapshot): boolean {
    const { comments, keys, tops, anchor, ...rest } = a
    return (
        (Object.keys(rest) as (keyof typeof rest)[]).every(k => a[k] === b[k]) &&
        sameList(comments, b.comments, (x, y) => x.n === y.n && x.entries === y.entries) &&
        sameList(keys, b.keys) &&
        sameList(tops, b.tops) &&
        (anchor === b.anchor ||
            (!!anchor && !!b.anchor && anchor.top === b.anchor.top && anchor.left === b.anchor.left && anchor.height === b.anchor.height))
    )
}

export type CommentLayerController = {
    /** Calls `fn` now and whenever what the cards draw changes; returns the unsubscribe. */
    subscribe(fn: (s: CommentLayerSnapshot) => void): () => void
    open(target: CommentTarget): void
    /** Close the open comment, or with `cancel` give up the one being written. */
    close(cancel?: boolean): void
    /** What is typed and not sent in the card with this id, `new` for a comment being written. */
    draftOf(id: string): string
    keepDraft(id: string, text: string): void
    reply(n: number, text: string): void
    edit(n: number, entry: number, text: string): void
    resolve(n: number): void
    /** Write the draft as a comment; false when nothing was written. */
    saveNew(text: string): boolean
    /** The note's whole text. */
    noteText(): string
}

/** Renders the layer into `host`; returns its dispose. */
export type MountCommentLayer = (
    host: HTMLElement,
    controller: CommentLayerController,
) => () => void

function applyWrite(view: EditorView, change: TextChange, extra?: StateEffect<unknown>[]) {
    view.dispatch({
        changes: smallEdits(view.state.doc.toString(), change),
        effects: extra,
        annotations: [
            Transaction.userEvent.of('input.comment'),
            isolateHistory.of('full'),
        ],
    })
}

/** Tell every drawn column which of its comments has the open card, and which of its words are being
 *  commented on. */
function showOpen(note: EditorView) {
    const { draft, shut = false } = note.state.field(uiField)
    const openPos = openComment(note.state)?.from
    for (const view of columnEditors(note)) {
        const place = view.state.field(columnPlace, false) ?? 0
        const at = openPos == null ? -1 : openPos - place
        const own = view.state.field(commentsField, false)?.some(c => c.from === at) ? at : null
        const words = draft && { from: draft.from - place, to: draft.to - place }
        const held = words && words.from >= 0 && words.to <= view.state.doc.length ? words : null
        const ui = view.state.field(uiField, false)
        if (ui && ((openComment(view.state)?.from ?? null) !== own || ui.draft?.from !== held?.from || ui.draft?.to !== held?.to || !!ui.shut !== shut))
            view.dispatch({ effects: setUi.of({ openPos: own, draft: held, shut }) })
    }
}

const columnsFollow = EditorView.updateListener.of(u => {
    if (u.docChanged || u.viewportChanged || u.startState.field(uiField) !== u.state.field(uiField)) showOpen(u.view)
})

/** The panes that show each note, by what it is remembered under. */
const panes = new Map<string, Set<EditorView>>()

/** Keep how the note's comments are left, for the next editor that shows it. */
function remember(u: ViewUpdate): void {
    const { state, startState } = u
    const name = state.field(memoryKey)
    const ui = state.field(uiField)
    const was = startState.field(uiField)
    if (u.docChanged) {
        const ids = state.field(idsField)
        const keys = cardKeys(state.field(commentsField))
        const now = startState.field(idsField).map(id => keys[ids.indexOf(id)])
        followReplies(name, cardKeys(startState.field(commentsField)), now, keys)
    }
    if (ui.openId !== was.openId || (u.docChanged && ui.openId != null)) {
        const c = openComment(state)
        keepComments(name, { open: c && cardKeys(state.field(commentsField))[c.n - 1] })
    }
    if (ui.draft === was.draft && !(u.docChanged && ui.draft)) return
    if (ui.draft) {
        const text = keptComments(name).fresh?.text ?? ''
        keepComments(name, { fresh: keptNew(state.doc.toString(), ui.draft, text) })
    } else {
        // sent or given up here, so nothing is left to write in another pane
        keepComments(name, { fresh: undefined })
        for (const other of panes.get(name) ?? [])
            if (other !== u.view)
                queueMicrotask(() => {
                    if (panes.get(name)?.has(other) && !keptComments(name).fresh && other.state.field(uiField).draft)
                        other.dispatch({ effects: setUi.of({ draft: null, quiet: true }) })
                })
    }
}

function layerPlugin(mount: MountCommentLayer) {
    return ViewPlugin.fromClass(
        class {
            host: HTMLElement
            dispose: () => void
            unwatch: () => void
            listeners = new Set<(s: CommentLayerSnapshot) => void>()
            snapshot: CommentLayerSnapshot
            gone = false
            /** The text moved while the caret was hidden, so it is drawn where the text was. */
            caretStale = false
            constructor(readonly view: EditorView) {
                this.snapshot = {
                    comments: [],
                    keys: [],
                    wide: false,
                    left: 0,
                    tops: [],
                    draftTop: null,
                    open: null,
                    anchor: null,
                    tick: 0,
                }
                this.host = document.createElement('div')
                this.host.dataset.commentLayer = ''
                Object.assign(this.host.style, {
                    position: 'absolute',
                    top: '0',
                    left: '0',
                    width: '0',
                    height: '0',
                })
                // No stopPropagation here: Solid delegates the cards' handlers to the document, so
                // a stopped event never reaches them. CodeMirror listens on the content element,
                // which is a sibling of this layer, so the cards' clicks and keys never reach it.
                view.scrollDOM.appendChild(this.host)
                const name = view.state.field(memoryKey)
                panes.set(name, (panes.get(name) ?? new Set()).add(view))
                this.dispose = mount(this.host, this.controller())
                this.unwatch = watchColumns(view, () => this.measure())
                this.measure()
            }
            controller(): CommentLayerController {
                const view = this.view
                const name = view.state.field(memoryKey)
                const kept = () => keptComments(name)
                /** What the card with this id is kept under. */
                const keyOf = (id: string) =>
                    cardKeys(view.state.field(commentsField))[view.state.field(idsField).indexOf(id)]
                return {
                    noteText: () => noteViewOf(view).state.doc.toString(),
                    subscribe: fn => {
                        this.listeners.add(fn)
                        fn(this.snapshot)
                        return () => this.listeners.delete(fn)
                    },
                    open: target => {
                        openCommentCard(view, target)
                    },
                    close: cancel => {
                        const keep = !cancel && writingNew(view)
                        view.dispatch({
                            effects: setUi.of({ openPos: null, shut: true, quiet: true, ...(!keep && { draft: null }) }),
                        })
                    },
                    draftOf: id => (id === 'new' ? (kept().fresh?.text ?? '') : (kept().replies[keyOf(id)] ?? '')),
                    keepDraft: (id, text) => {
                        const { draft } = view.state.field(uiField)
                        const key = id === 'new' ? undefined : keyOf(id)
                        if (key !== undefined) keepReply(name, key, text)
                        else if (id === 'new' && draft)
                            keepComments(name, { fresh: keptNew(view.state.doc.toString(), draft, text) })
                    },
                    reply: (n, text) => {
                        try {
                            applyWrite(view, replyChange(view.state.doc.toString(), n, text, 'user'))
                        } catch (e) {
                            pushToast(errorText(e))
                        }
                    },
                    edit: (n, entry, text) => {
                        try {
                            const change = editEntryChange(view.state.doc.toString(), n, entry, text)
                            applyWrite(view, change)
                        } catch (e) {
                            pushToast(errorText(e))
                        }
                    },
                    resolve: n => {
                        try {
                            const change = resolveChange(view.state.doc.toString(), n)
                            keepReply(name, cardKeys(view.state.field(commentsField))[n - 1], '')
                            applyWrite(view, change)
                        } catch (e) {
                            pushToast(errorText(e))
                        }
                    },
                    saveNew: text => {
                        const draft = view.state.field(uiField).draft
                        if (!draft || !text.trim()) return false
                        let change: TextChange
                        let n: number
                        try {
                            ;({ change, n } = addComment(
                                view.state.doc.toString(),
                                draft,
                                text,
                                'user',
                            ))
                        } catch (e) {
                            pushToast(errorText(e))
                            return false
                        }
                        applyWrite(view, change, [setUi.of({ openPos: null, draft: null })])
                        // The card stays open on the comment it just wrote.
                        const made = view.state.field(commentsField).at(n - 1)
                        if (made) {
                            // The words are not left selected, where the next key would replace them.
                            const { main } = view.state.selection
                            const at = made.anchor?.to
                            const drawn = at != null && placeInNote(view, at)
                            const free = drawn && drawn.view === view && !drawnPlace(view, at, made.n)
                            view.dispatch({
                                selection: free && main.from < made.to && main.to > made.from ? { anchor: at } : undefined,
                                effects: setUi.of({ openPos: made.from, draft: null }),
                            })
                        }
                        return true
                    },
                }
            }
            update(u: ViewUpdate) {
                remember(u)
                if (
                    u.docChanged ||
                    u.viewportChanged ||
                    u.geometryChanged ||
                    u.startState.field(uiField) !== u.state.field(uiField)
                )
                    this.measure()
                if (this.caretStale && u.focusChanged && u.view.hasFocus)
                    queueMicrotask(() => this.textMoved())
            }
            measure() {
                this.view.requestMeasure({
                    key: this,
                    read: view => this.read(view),
                    write: snap => {
                        // Reserve the margin strip so the prose column centres beside it.
                        const pad = snap.wide ? `${MARGIN_RESERVE}px` : ''
                        if (this.view.scrollDOM.style.paddingRight !== pad) {
                            this.view.scrollDOM.style.paddingRight = pad
                            // Not inside a measure cycle, where CodeMirror refuses a dispatch.
                            queueMicrotask(() => this.textMoved())
                        }
                        // most keys move no card and change none, and each of them hears of every one
                        if (sameCards(this.snapshot, snap)) return
                        this.snapshot = snap
                        for (const fn of this.listeners) fn(snap)
                    },
                })
            }
            /** The text column moved sideways at an unchanged width, which CodeMirror does not count as
             *  a layout change: its selection and caret layers would stay where the text was. Setting
             *  the same selection again makes them measure, and the cards follow the column. */
            textMoved() {
                const { view } = this
                if (this.gone) return
                this.measure()
                // A caret nobody sees waits for focus: setting it could open the block it sits in. An
                // input method holds the text it is composing, and its next edit measures anyway.
                this.caretStale = view.state.selection.main.empty && !view.hasFocus
                if (this.caretStale || view.composing) return
                view.dispatch({
                    selection: view.state.selection,
                    annotations: Transaction.addToHistory.of(false),
                })
            }
            read(view: EditorView): CommentLayerSnapshot {
                const state = view.state
                const all = state.field(commentsField)
                const comments = shownComments(state)
                const ui = state.field(uiField)
                const scroller = view.scrollDOM
                const sr = scroller.getBoundingClientRect()
                const cr = view.contentDOM.getBoundingClientRect()
                const toLayerY = (y: number) => y - sr.top + scroller.scrollTop
                const toLayerX = (x: number) => x - sr.left + scroller.scrollLeft
                const docTop = toLayerY(view.documentTop)
                // The top of the line holding `pos`. A block widget above the line (the note title
                // over line 1) joins its block, so take the text line inside it.
                const blocks = drawnBlocks(view)
                const lineTop = (at: number, n?: number) => {
                    const { view: drawn, pos } = placeInNote(view, at)
                    const own = drawnPlace(drawn, pos, n, drawn === view ? blocks : undefined)
                    if (own) return toLayerY(own.top)
                    if (drawn !== view) return toLayerY(measured(drawn).documentTop + drawn.lineBlockAt(pos).top)
                    const block = view.lineBlockAt(pos)
                    const line = Array.isArray(block.type)
                        ? (block.type.find(
                              b => b.type === BlockType.Text && b.from <= pos && pos <= b.to,
                          ) ?? block)
                        : block
                    return line.top + docTop
                }
                const target = openTarget(state)
                const open = typeof target === 'number' && !comments.some(c => c.n === target) ? null : target
                let anchor: CommentLayerSnapshot['anchor'] = null
                const anchorPos =
                    open === 'new'
                        ? ui.draft!.to
                        : open != null
                          ? all[open - 1].to
                          : null
                if (anchorPos != null) {
                    const at = placeInNote(view, anchorPos)
                    const r = drawnPlace(at.view, at.pos, typeof open === 'number' ? open : undefined) ?? at.view.coordsAtPos(at.pos, -1)
                    if (r)
                        anchor = {
                            top: toLayerY(r.top),
                            left: toLayerX(r.left),
                            height: r.bottom - r.top,
                        }
                }
                const padLeft = parseFloat(getComputedStyle(scroller).paddingLeft) || 0
                const column =
                    parseFloat(getComputedStyle(view.contentDOM).maxWidth) || cr.width
                const wide =
                    (comments.length > 0 || ui.draft != null) &&
                    // The strip replaces the right padding while it shows, so only the left
                    // padding is spent beside the column and the strip.
                    marginFits(scroller.clientWidth - padLeft, column)
                return {
                    comments,
                    keys: state.field(idsField).filter((_, i) => isShown(state, all[i].from)),
                    wide,
                    // A thread sits right after the prose column, never past the reserved strip.
                    left: Math.min(
                        toLayerX(cr.left) + column + CARD_GAP,
                        scroller.clientWidth - MARGIN_RESERVE + CARD_GAP + scroller.scrollLeft,
                    ),
                    tops: comments.map(c => lineTop(c.from, c.n)),
                    draftTop: ui.draft ? lineTop(ui.draft.from) : null,
                    open,
                    anchor,
                    tick: ui.tick,
                }
            }
            destroy() {
                this.gone = true
                const name = this.view.state.field(memoryKey)
                panes.get(name)?.delete(this.view)
                if (!panes.get(name)?.size) panes.delete(name)
                if (name.startsWith(UNNAMED)) forgetComments(name)
                this.view.scrollDOM.style.paddingRight = ''
                this.unwatch()
                this.dispose()
                this.host.remove()
                this.listeners.clear()
            }
        },
    )
}

const clicks = EditorView.domEventHandlers({
    focus: (_e, view) => {
        lastView = view
        return false
    },
    mousedown: (event, view) => {
        const target = event.target as HTMLElement
        const glyph = target.closest<HTMLElement>('[data-comment-glyph]')
        if (glyph) {
            event.preventDefault()
            openCommentCard(view, Number(glyph.dataset.commentGlyph))
            return true
        }
        // Words whose card is on the page are prose like any other: a click puts the caret in them.
        const draft = target.closest('[data-comment-draft]')
        const inView = noteViewOf(view).scrollDOM.querySelector('[data-comment-card="new"]')
        if (draft && (!inView || draft.matches('.cm-comment-glyph'))) {
            event.preventDefault()
            reopenDraft(view)
            return true
        }
        const anchor = target.closest<HTMLElement>('[data-comment-anchor]')
        // The caret still lands in the words (they are prose); the card opens beside them.
        if (anchor) openCommentCard(view, Number(anchor.dataset.commentAnchor), true)
        return false
    },
})

const drawnHost: CommentHost = {
    comments: state => state.field(commentsField),
    before: state => state.field(commentsBefore),
    open: openCommentCard,
    start: startComment,
    number: numberDrawn,
}

/** Comments in a note editor: the parsed field, the glyph/underline decorations, the click
 *  handlers and, given `mountLayer`, the cards. A column and a table cell get no `mountLayer`: the note
 *  has their cards. `path` is the note whose cards and unsent words are remembered. */
export function noteComments(
    opts: { mountLayer?: MountCommentLayer; path?: string | null; cell?: CommentCell } = {},
): Extension {
    return [
        commentsField,
        idsField,
        ...(opts.cell
            ? [commentCell.of(opts.cell)]
            : [commentHost.of(drawnHost), blockWash, drawnNumbers]),
        ...(opts.mountLayer ? [memoryPath.of(opts.path ?? null), memoryKey] : []),
        commentsBefore,
        uiField,
        decorationsField,
        commentTheme,
        clicks,
        ...(opts.mountLayer ? [layerPlugin(opts.mountLayer), columnsFollow] : []),
    ]
}
