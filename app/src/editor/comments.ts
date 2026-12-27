// app/src/editor/comments.ts
// Comments in the note editor. A comment is plain text in the note (`%%why?%%` at a spot, or
// `==the words==%%why?%%` attached to words; core/src/noteComments.ts owns the syntax), and this
// extension draws it: off the caret an inline comment is its typed `[n]` marker, an attached one is
// its words on the accent wash plus the marker; with the caret inside the raw span the raw text
// shows, as other live-preview syntax does. Comments in code or math are never parsed, so they
// stay raw.
//
// The cards (CommentMargin.tsx + CommentCard.tsx) are Solid; this module stays plain TypeScript so
// its decoration logic tests without a mount. The host hands in `mountLayer`, which renders the
// margin layer into a div this extension places inside the scroller, and drives it through a
// `CommentLayerController`. Every write is one CodeMirror transaction, so one undo step.
import {
    EditorState,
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
    ViewPlugin,
    WidgetType,
    type DecorationSet,
    type ViewUpdate,
} from '@codemirror/view'
import {
    addCommentChange,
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
import { CARD_GAP, MARGIN_RESERVE, marginFits } from './commentStack'
import { isShown } from './showPart'

// A side by side column (columnsBlock.ts) draws the comments in its own text. Their numbers, the
// cards and which card is open are the note's: a column asks the note's editor to open one, and the
// note tells its columns which comment is open (`showOpen`).

/** Every comment in the editor's text, re-parsed on each document change. */
export const commentsField = StateField.define<NoteComment[]>({
    create: state => parseComments(state.doc.toString()),
    update: (value, tr) =>
        tr.docChanged ? parseComments(tr.state.doc.toString()) : value,
})

// ── which card is open ──────────────────────────────────────────────────────────────────────────

/** A card target: a comment number, or `new` for the draft of a comment not yet written. */
export type CommentTarget = number | 'new'

type Span = { from: number; to: number }
type UiState = {
    /** `from` of the open comment, mapped through edits so it survives a comment added above. */
    openPos: number | null
    /** The selection a new comment will attach to; nothing is in the note until it is saved. */
    draft: Span | null
    /** Bumped on every open, so a card focuses its field again even when it was already open. */
    tick: number
}

/** How many of the note's comments come before this editor's text: none, outside a column. */
export const commentsBefore = StateField.define<number>({
    create: countBefore,
    update: (n, tr) => (tr.effects.some(e => e.is(setColumnPlace)) ? countBefore(tr.state) : n),
})

function countBefore(state: EditorState): number {
    const host = state.facet(columnHostFacet)
    const place = state.field(columnPlace, false)
    if (!host || place === undefined) return 0
    const all = host.root.state.field(commentsField, false) ?? []
    return all.filter(c => c.from < place).length
}

const setUi = StateEffect.define<{ openPos: number | null; draft: Span | null }>()

const uiField = StateField.define<UiState>({
    create: () => ({ openPos: null, draft: null, tick: 0 }),
    update(value, tr) {
        let next = value
        if (tr.docChanged && (value.openPos != null || value.draft)) {
            next = {
                ...value,
                openPos:
                    value.openPos == null ? null : tr.changes.mapPos(value.openPos, 1),
                draft: value.draft && {
                    from: tr.changes.mapPos(value.draft.from, 1),
                    to: tr.changes.mapPos(value.draft.to, -1),
                },
            }
        }
        for (const e of tr.effects)
            if (e.is(setUi)) next = { ...e.value, tick: next.tick + 1 }
        return next
    },
})

function openTarget(state: EditorState): CommentTarget | null {
    const ui = state.field(uiField, false)
    if (!ui) return null
    if (ui.draft) return 'new'
    if (ui.openPos == null) return null
    const c = state.field(commentsField).find(x => x.from === ui.openPos)
    return c ? c.n : null
}

// ── decorations ─────────────────────────────────────────────────────────────────────────────────

export type CommentDecoSpec =
    /** Raw syntax hidden with nothing in its place (an anchor's opening `==`). */
    | { kind: 'hide'; from: number; to: number }
    /** The attached words: the accent wash. */
    | { kind: 'anchor'; from: number; to: number; n: number }
    /** Raw syntax replaced by the comment's `[n]` marker (the whole inline comment, or `==%%…%%`). */
    | { kind: 'glyph'; from: number; to: number; n: number }

/** True when a selection range sits inside the comment's hidden syntax. For an attached comment
 *  the words themselves are prose, so a caret in them keeps the comment drawn. */
export function commentRevealed(c: NoteComment, ranges: readonly Span[]): boolean {
    const inside = (from: number, to: number) =>
        ranges.some(r => r.from < to && r.to > from)
    if (!c.anchor) return inside(c.from, c.to)
    return inside(c.from, c.anchor.from) || inside(c.anchor.to, c.to)
}

/** What to draw for each comment, given the selection: nothing for a revealed comment. */
export function commentDecorationSpecs(
    comments: readonly NoteComment[],
    ranges: readonly Span[],
): CommentDecoSpec[] {
    const out: CommentDecoSpec[] = []
    for (const c of comments) {
        if (commentRevealed(c, ranges)) continue
        if (!c.anchor) {
            out.push({ kind: 'glyph', from: c.from, to: c.to, n: c.n })
            continue
        }
        out.push({ kind: 'hide', from: c.from, to: c.anchor.from })
        out.push({ kind: 'anchor', from: c.anchor.from, to: c.anchor.to, n: c.n })
        out.push({ kind: 'glyph', from: c.anchor.to, to: c.to, n: c.n })
    }
    return out
}

class CommentGlyph extends WidgetType {
    constructor(
        readonly n: number,
        readonly replies: number,
        readonly active = false,
    ) {
        super()
    }
    eq(other: CommentGlyph): boolean {
        return other.n === this.n && other.replies === this.replies && other.active === this.active
    }
    toDOM(): HTMLElement {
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

const hideDeco = Decoration.replace({})

function buildDecorations(state: EditorState): DecorationSet {
    const comments = state.field(commentsField)
    const before = state.field(commentsBefore)
    const specs = commentDecorationSpecs(comments, state.selection.ranges)
    const ranges: Range<Decoration>[] = []
    const open = openTarget(state)
    for (const s of specs) {
        if (s.to <= s.from) continue
        if (s.kind === 'hide') ranges.push(hideDeco.range(s.from, s.to))
        else if (s.kind === 'anchor')
            ranges.push(
                Decoration.mark({
                    class: 'cm-comment-anchor',
                    attributes: {
                        'data-comment-anchor': String(before + s.n),
                        ...(open === s.n ? { 'data-active': '' } : {}),
                    },
                }).range(s.from, s.to),
            )
        else
            ranges.push(
                Decoration.replace({
                    widget: new CommentGlyph(before + s.n, comments[s.n - 1].entries.length, open === s.n),
                }).range(s.from, s.to),
            )
    }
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
})

// ── commands ────────────────────────────────────────────────────────────────────────────────────

/** The last note editor with comments that held focus: where the palette's `Add comment` lands. */
let lastView: EditorView | null = null

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e)
}

/** Where an inline comment lands when nothing is selected: the end of the word under the caret
 *  (letters, digits and `_`, any script), so a caret mid-word never splits it. A caret at a word's
 *  end, or in whitespace or punctuation, stays put. */
export function wordEndFrom(doc: string, pos: number): number {
    let i = pos
    while (i < doc.length) {
        const cp = String.fromCodePoint(doc.codePointAt(i)!)
        if (!/[\p{L}\p{N}\p{M}_]/u.test(cp)) break
        i += cp.length
    }
    return i
}

/** Open a card: a comment by number, or `new` to start a comment on the selection (inline at the
 *  caret when nothing is selected). Starting one writes nothing until the card saves it. A column's
 *  card is the note's, whose selection is the column's own. */
function openCommentCard(from: EditorView, target: CommentTarget): boolean {
    const view = noteViewOf(from)
    if (!view.state.field(commentsField, false)) return false
    if (target === 'new') {
        let { from, to } = view.state.selection.main
        if (from === to) from = to = wordEndFrom(view.state.doc.toString(), from)
        try {
            // A dry run: a spot where no comment can go (inside code or math) says so now, not
            // after the person has typed one.
            addCommentChange(view.state.doc.toString(), { from, to }, 'x', 'user')
        } catch (e) {
            pushToast(errorText(e))
            return true
        }
        view.dispatch({ effects: setUi.of({ openPos: null, draft: { from, to } }) })
        return true
    }
    const c = view.state.field(commentsField)[target - 1]
    if (!c) return false
    view.dispatch({ effects: setUi.of({ openPos: c.from, draft: null }) })
    return true
}

/** The `add-comment` keybinding and the editor's `Add comment` menu row. */
export const addCommentCommand = (view: EditorView): boolean =>
    openCommentCard(view, 'new')

/** The palette's `Add comment`: the last focused note editor, or nothing. */
export function addCommentInLastEditor(): void {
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

export type CommentLayerController = {
    /** Calls `fn` now and on every change; returns the unsubscribe. */
    subscribe(fn: (s: CommentLayerSnapshot) => void): () => void
    open(target: CommentTarget): void
    close(): void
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
        changes: change,
        effects: extra,
        annotations: [
            Transaction.userEvent.of('input.comment'),
            isolateHistory.of('full'),
        ],
    })
}

/** Tell every drawn column which of its comments has the open card. */
function showOpen(note: EditorView) {
    const { openPos } = note.state.field(uiField)
    for (const view of columnEditors(note)) {
        const at = openPos == null ? -1 : openPos - (view.state.field(columnPlace, false) ?? 0)
        const own = view.state.field(commentsField, false)?.some(c => c.from === at) ? at : null
        if (view.state.field(uiField, false)?.openPos !== own)
            view.dispatch({ effects: setUi.of({ openPos: own, draft: null }) })
    }
}

const columnsFollow = EditorView.updateListener.of(u => {
    if (u.docChanged || u.viewportChanged || u.startState.field(uiField) !== u.state.field(uiField)) showOpen(u.view)
})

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
                    comments: shownComments(view.state),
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
                this.dispose = mount(this.host, this.controller())
                this.unwatch = watchColumns(view, () => this.measure())
                this.measure()
            }
            controller(): CommentLayerController {
                const view = this.view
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
                    close: () =>
                        view.dispatch({ effects: setUi.of({ openPos: null, draft: null }) }),
                    reply: (n, text) => {
                        try {
                            applyWrite(view, replyChange(view.state.doc.toString(), n, text, 'user'))
                        } catch (e) {
                            pushToast(errorText(e))
                        }
                    },
                    edit: (n, entry, text) => {
                        try {
                            applyWrite(
                                view,
                                editEntryChange(view.state.doc.toString(), n, entry, text),
                            )
                        } catch (e) {
                            pushToast(errorText(e))
                        }
                    },
                    resolve: n => {
                        try {
                            applyWrite(view, resolveChange(view.state.doc.toString(), n), [
                                setUi.of({ openPos: null, draft: null }),
                            ])
                        } catch (e) {
                            pushToast(errorText(e))
                        }
                    },
                    saveNew: text => {
                        const draft = view.state.field(uiField).draft
                        if (!draft || !text.trim()) return false
                        let change: TextChange
                        try {
                            change = addCommentChange(
                                view.state.doc.toString(),
                                draft,
                                text,
                                'user',
                            )
                        } catch (e) {
                            pushToast(errorText(e))
                            return false
                        }
                        applyWrite(view, change, [setUi.of({ openPos: null, draft: null })])
                        // The card stays open on the comment it just wrote.
                        const end = change.from + change.insert.length
                        const made = view.state
                            .field(commentsField)
                            .find(c => c.from >= change.from && c.from < end)
                        if (made)
                            view.dispatch({
                                effects: setUi.of({ openPos: made.from, draft: null }),
                            })
                        return true
                    },
                }
            }
            update(u: ViewUpdate) {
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
                const lineTop = (at: number) => {
                    const { view: drawn, pos } = placeInNote(view, at)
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
                    const r = at.view.coordsAtPos(at.pos, -1)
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
                    wide,
                    // A thread sits right after the prose column, never past the reserved strip.
                    left: Math.min(
                        toLayerX(cr.left) + column + CARD_GAP,
                        scroller.clientWidth - MARGIN_RESERVE + CARD_GAP + scroller.scrollLeft,
                    ),
                    tops: comments.map(c => lineTop(c.from)),
                    draftTop: ui.draft ? lineTop(ui.draft.from) : null,
                    open,
                    anchor,
                    tick: ui.tick,
                }
            }
            destroy() {
                this.gone = true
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
        const anchor = target.closest<HTMLElement>('[data-comment-anchor]')
        // The caret still lands in the words (they are prose); the card opens beside them.
        if (anchor) openCommentCard(view, Number(anchor.dataset.commentAnchor))
        return false
    },
})

/** Comments in a note editor: the parsed field, the glyph/underline decorations, the click
 *  handlers and, given `mountLayer`, the cards. A column gets no `mountLayer`: the note has its cards. */
export function noteComments(opts: { mountLayer?: MountCommentLayer } = {}): Extension {
    return [
        commentsField,
        commentsBefore,
        uiField,
        decorationsField,
        commentTheme,
        clicks,
        ...(opts.mountLayer ? [layerPlugin(opts.mountLayer), columnsFollow] : []),
    ]
}
