// app/src/editor/columnsBlock.ts
//
// Side by side columns in a note (core/src/noteColumns.ts holds the markdown). The whole block,
// from its opening marker to its closing one, is replaced by one widget that holds an editor per
// column, each running the same markdown stack as the note, so a table, a task, a query block or
// another columns block works in a column as it does outside one.
//
// The note's own document stays the only truth:
//   - an edit in a column goes to the note as a change at that column's place (`forward`), so
//     saving, undo and everything else that reads the note see an ordinary edit;
//   - any other change of the note (undo, a reload from disk, an insert from a menu) comes back
//     into the columns it touched as the smallest replacement (`sync`);
//   - undo and redo run on the note, whose history holds every edit;
//   - the caret and selection in a column are mirrored onto the note's own, so a comment, a
//     template or dictation lands where the caret is. A caret that lands on the block from the
//     note's side (an arrow key, undo, a find match) moves into the column it falls in.
import {
    Annotation,
    Compartment,
    EditorState,
    Prec,
    StateEffect,
    StateField,
    Transaction,
    type ChangeSpec,
    type Extension,
} from '@codemirror/state'
import {
    Decoration,
    EditorView,
    keymap,
    placeholder,
    tooltips,
    ViewPlugin,
    WidgetType,
    type DecorationSet,
    type KeyBinding,
    type ViewUpdate,
} from '@codemirror/view'
import { defaultKeymap, historyKeymap, redo, undo } from '@codemirror/commands'
import { closeBracketsKeymap } from '@codemirror/autocomplete'
import { getSearchQuery, searchPanelOpen, type SearchQuery } from '@codemirror/search'
import { indentUnit } from '@codemirror/language'
import { settings } from '../settings'
import { createComponent } from 'solid-js'
import ColumnLine from './ColumnLine'
import { addColumn, closed, pulledShares, withShares } from './columnsEdit'
import { followPull } from './followPull'
import { disposeSolid, mountSolid } from './solidWidget'
import { autoCloseBrackets } from './autoCloseBrackets'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'
import { columnAt, columnEdit, columnsIn, dropColumn, markerBreaks, textChange, type ColumnsSpan } from './columnsDoc'
import { setTableMergesEffect } from './tableWidget'
import { embedResized } from './embedBlock'
import {
    columnEditors,
    columnHostFacet,
    columnLaidOut,
    columnPlace,
    focusAtCaret,
    noteViewOf,
    propertiesOf,
    setColumnPlace,
    takesEdits,
    type ColumnHost,
} from './columnHost'
import { cursor } from './cursorTheme'
import { ExternalReload } from './reconcileDispatch'
import { noteSpellcheck } from './noteSpellcheck'
import { relintEffect, requestRelint } from './relint'
import { noteNamesFacet, notePathFacet, tagNamesFacet } from './tableState'
import { wrapSelection } from './wrapSelection'

/** On a transaction of the note: it repeats what one of its columns already did. */
const fromColumn = Annotation.define<boolean>()
/** On a transaction of a column: it repeats what the note already holds. */
const fromNote = Annotation.define<boolean>()

type Column = { el: HTMLElement; view: EditorView; frozen: Compartment }

/** The drawn block's columns, by the widget's element. */
const drawn = new WeakMap<HTMLElement, Column[]>()

// ── find matches ─────────────────────────────────────────────────────────────────────────────
// The find bar belongs to the note, whose own match marks are behind the widget, so each column
// marks the matches in its text itself.
const setFind = StateEffect.define<SearchQuery | null>()
const match = Decoration.mark({ class: 'cm-searchMatch' })
const matchHere = Decoration.mark({ class: 'cm-searchMatch cm-searchMatch-selected' })
const MAX_MATCHES = 1000

const findField = StateField.define<{ query: SearchQuery | null; deco: DecorationSet }>({
    create: () => ({ query: null, deco: Decoration.none }),
    update(value, tr) {
        let { query } = value
        for (const e of tr.effects) if (e.is(setFind)) query = e.value
        if (!query) return value.query ? { query, deco: Decoration.none } : value
        if (query === value.query && !tr.docChanged && !tr.selection) return value
        const sel = tr.state.selection.main
        const marks = []
        const cursor = query.getCursor(tr.state)
        for (let m = cursor.next(); !m.done && marks.length < MAX_MATCHES; m = cursor.next()) {
            const { from, to } = m.value
            if (from < to) marks.push((from === sel.from && to === sel.to ? matchHere : match).range(from, to))
        }
        return { query, deco: Decoration.set(marks) }
    },
    provide: f => EditorView.decorations.from(f, v => v.deco),
})

const findQuery = (state: EditorState): SearchQuery | null => {
    if (!searchPanelOpen(state)) return state.field(findField, false)?.query ?? null
    const query = getSearchQuery(state)
    return query.valid && query.search ? query : null
}

// ── one column ───────────────────────────────────────────────────────────────────────────────

/** The block a drawn widget stands for, as the note holds it now. */
function spanOf(parent: EditorView, block: HTMLElement): ColumnsSpan | null {
    if (!block.isConnected) return null
    const pos = parent.posAtDOM(block)
    return columnsIn(parent.state.doc).find(s => pos >= s.from && pos <= s.to) ?? null
}

/** Send a column's own transactions to the note. */
function forward(parent: EditorView, block: HTMLElement, own: EditorView, trs: readonly Transaction[]) {
    const index = drawn.get(block)?.findIndex(c => c.view === own) ?? -1
    const span = spanOf(parent, block)?.columns[index]
    if (!span) return
    const sel = own.state.selection.main
    const changed = trs.filter(tr => tr.docChanged)
    const last = changed[changed.length - 1] ?? trs[trs.length - 1]!
    const event = last.annotation(Transaction.userEvent)
    const history = last.annotation(Transaction.addToHistory)
    const annotations = [
        fromColumn.of(true),
        ...(event ? [Transaction.userEvent.of(event)] : []),
        ...(history === undefined ? [] : [Transaction.addToHistory.of(history)]),
    ]
    // the note's history records them and its table listener applies them, in a column's tables too
    const effects: StateEffect<unknown>[] = trs.flatMap(tr => tr.effects.filter(e => e.is(setTableMergesEffect)))
    if (!changed.length) {
        // an empty column has no text of its own in the note: its caret waits between the markers
        const at = span.empty ? { anchor: span.from + 1 } : { anchor: span.from + sel.anchor, head: span.from + sel.head }
        const now = parent.state.selection.main
        if (!effects.length && now.anchor === at.anchor && now.head === (at.head ?? at.anchor)) return
        parent.dispatch({ selection: at, effects, annotations })
        return
    }
    const all = changed.slice(1).reduce((set, tr) => set.compose(tr.changes), changed[0]!.changes)
    const { changes, base } = columnEdit(span, all, own.state.doc)
    // undo in the note scrolls to an embed resized in a column
    for (const tr of trs) for (const e of tr.effects) if (e.is(embedResized)) effects.push(embedResized.of(base + e.value))
    parent.dispatch({
        changes,
        selection: { anchor: base + sel.anchor, head: base + sel.head },
        effects,
        annotations,
    })
}

/** Whether moving a row up or down from the caret stays on its row: there is none beyond it. */
function onEdgeRow(view: EditorView, down: boolean): boolean {
    const range = view.state.selection.main
    const moved = view.moveVertically(range, down)
    if (moved.head === range.head) return true
    const a = view.coordsAtPos(range.head, range.assoc || 1)
    const b = view.coordsAtPos(moved.head, moved.assoc || 1)
    // glyphs of one row sit at different heights (bold, code), so rows are told apart by overlap
    const middle = a && (a.top + a.bottom) / 2
    return !!middle && !!b && b.top < middle && b.bottom > middle
}

/** Whether the columns are drawn one under the other. */
const stacked = ([a, b]: Column[]): boolean =>
    !!a && !!b && b.el.getBoundingClientRect().top >= a.el.getBoundingClientRect().bottom - 1

/** Put the caret in the note's text above or below the block, on a new line when there is none. */
function leave(parent: EditorView, block: HTMLElement, down: boolean): boolean {
    const span = spanOf(parent, block)
    if (!span) return false
    const missing = down ? span.to === parent.state.doc.length : span.from === 0
    if (missing && !takesEdits(parent.state)) return true
    parent.dispatch({
        ...(missing ? { changes: { from: down ? span.to : 0, insert: '\n' }, userEvent: 'input' } : {}),
        selection: { anchor: down ? span.to + 1 : missing ? 0 : span.from - 1 },
        scrollIntoView: true,
    })
    parent.focus()
    return true
}

/** Take a column away with what is in it; with one other left, that one becomes the note's own text
 *  again. */
function deleteColumn(parent: EditorView, block: HTMLElement, column: number): boolean {
    const span = spanOf(parent, block)
    if (!span?.columns[column] || !takesEdits(parent.state)) return false
    const left = span.columns.filter((_, i) => i !== column)
    if (left.length > 1) {
        parent.dispatch({ changes: dropColumn(span, column), userEvent: 'delete' })
        const cols = drawn.get(block)
        const beside = cols?.[Math.max(0, column - 1)]?.view
        beside?.dispatch({ selection: { anchor: column ? beside.state.doc.length : 0 } })
        beside?.focus()
        return true
    }
    const text = closed(left[0]?.text ?? '')
    parent.dispatch({
        changes: { from: span.from, to: span.to, insert: text },
        selection: { anchor: span.from + (column ? text.length : 0) },
        userEvent: 'delete',
    })
    parent.focus()
    return true
}

function columnKeys(host: ColumnHost, block: HTMLElement): Extension {
    const at = (view: EditorView) => {
        const cols = drawn.get(block) ?? []
        return { cols, index: cols.findIndex(c => c.view === view) }
    }
    const go = (view: EditorView, down: boolean, rows: boolean): boolean => {
        const { cols, index } = at(view)
        const next = cols[index + (down ? 1 : -1)]?.view
        if (!next || (rows && !stacked(cols))) return leave(host.parent, block, down)
        next.dispatch({ selection: { anchor: down ? 0 : next.state.doc.length }, scrollIntoView: true })
        next.focus()
        return true
    }
    const vertical = (down: boolean) => (view: EditorView) =>
        view.state.selection.main.empty && onEdgeRow(view, down) && go(view, down, true)
    const sideways = (down: boolean) => (view: EditorView) => {
        const { empty, head } = view.state.selection.main
        return empty && head === (down ? view.state.doc.length : 0) && go(view, down, false)
    }
    // Undo and redo run on the whole note, which holds every column's history.
    const onNote = historyKeymap.map((b): KeyBinding => ({ ...b, run: b.run && (() => b.run!(host.root)) }))
    return [
        Prec.highest(keymap.of(onNote)),
        EditorView.domEventHandlers({
            beforeinput: e => {
                const run = { historyUndo: undo, historyRedo: redo }[e.inputType]
                if (!run) return false
                e.preventDefault()
                run(host.root)
                return true
            },
        }),
        // After the markdown stack's own keys (a completion list, a formula, a list marker).
        keymap.of([
            { key: 'ArrowUp', run: vertical(false) },
            { key: 'ArrowDown', run: vertical(true) },
            { key: 'ArrowLeft', run: sideways(false) },
            { key: 'ArrowRight', run: sideways(true) },
            {
                key: 'Backspace',
                run: view => {
                    const { index } = at(view)
                    return view.state.doc.length === 0 && host.deleteColumn(index)
                },
            },
        ]),
    ]
}

/** What a column takes from the note around it, kept current by `followNote`. */
const frozenAs = (note: EditorState): Extension => [
    EditorView.editable.of(note.facet(EditorView.editable)),
    EditorState.readOnly.of(note.readOnly),
]

/** Where a column that starts at `from` in `parent`'s text starts in the whole note. */
const placeFrom = (parent: EditorView, from: number): number =>
    (parent.state.field(columnPlace, false) ?? 0) + from

/** What a drawn block's widget holds: its columns' texts, where each starts, and their widths. */
type Drawn = { texts: string[]; starts: number[]; shares: number[] }

const drawnOf = (span: ColumnsSpan): Drawn => ({
    texts: span.columns.map(c => c.text),
    starts: span.columns.map(c => c.from),
    shares: span.shares,
})

function mountColumn(
    parent: EditorView,
    block: HTMLElement,
    { text, start }: { text: string; start: number },
    stack: () => Extension[],
): Column {
    const note = parent.state
    const host: ColumnHost = {
        root: noteViewOf(parent),
        parent,
        deleteColumn: column => deleteColumn(parent, block, column),
    }
    const frozen = new Compartment()
    const el = document.createElement('div')
    el.className = 'cm-column'
    el.dataset.noteColumn = ''
    const view = new EditorView({
        parent: el,
        state: EditorState.create({
            doc: text,
            extensions: [
                columnHostFacet.of(host),
                columnPlace.init(() => placeFrom(parent, start)),
                frozen.of(frozenAs(note)),
                notePathFacet.of(note.facet(notePathFacet)),
                noteNamesFacet.of(note.facet(noteNamesFacet)),
                tagNamesFacet.of(note.facet(tagNamesFacet)),
                cursor,
                indentUnit.of(note.facet(indentUnit)),
                EditorState.tabSize.of(note.tabSize),
                autoCloseBrackets,
                wrapSelection(() => (settings.editor.wrapSelection ? settings.editor.wrapSelectionChars : [])),
                ...stack(),
                columnKeys(host, block),
                keymap.of([...closeBracketsKeymap, ...defaultKeymap]),
                EditorView.lineWrapping,
                findField.init(() => ({ query: null, deco: Decoration.none })),
                ...(note.readOnly ? [] : [placeholder('type here')]),
                // The completion list opens over the note, not inside the column.
                tooltips({ parent: host.root.dom }),
                columnTheme,
                EditorView.updateListener.of(u => {
                    if (u.geometryChanged) columnLaidOut(u.view)
                }),
                EditorView.domEventHandlers({
                    focus: (_e, own) => {
                        forward(parent, block, own, [own.state.update({})])
                        return false
                    },
                }),
            ],
        }),
        dispatchTransactions(trs, own) {
            own.update(trs)
            const sent = trs.filter(tr => !tr.annotation(fromNote) && (tr.docChanged || tr.selection || tr.effects.some(e => e.is(setTableMergesEffect))))
            if (sent.length) forward(parent, block, own, sent)
        },
    })
    return { el, view, frozen }
}

// ── the block ────────────────────────────────────────────────────────────────────────────────

/** The column being typed in is about to go away: the caret stays in the note. */
function keepFocus(gone: Column) {
    if (!gone.el.contains(document.activeElement)) return
    const root = noteViewOf(gone.view)
    queueMicrotask(() => {
        if (root.dom.isConnected && document.activeElement === document.body) focusAtCaret(root)
    })
}

/** Bring a drawn block's columns to what the note holds. */
function sync(parent: EditorView, block: HTMLElement, { texts, starts, shares }: Drawn, stack: () => Extension[]) {
    const cols = drawn.get(block) ?? []
    while (cols.length > texts.length) {
        const gone = cols.pop()!
        keepFocus(gone)
        gone.view.destroy()
        disposeLine(gone.el)
        gone.el.remove()
    }
    texts.forEach((text, i) => {
        const col = cols[i]
        if (!col) {
            const made = mountColumn(parent, block, { text, start: starts[i]! }, stack)
            cols.push(made)
            block.append(made.el)
            if (i > 0) mountLine(parent, block, made.el, i)
            return
        }
        const change = textChange(col.view.state.doc.toString(), text)
        if (change)
            col.view.dispatch({
                changes: change,
                annotations: [fromNote.of(true), Transaction.addToHistory.of(false)],
            })
    })
    cols.forEach((c, i) => c.el.style.setProperty('--share', String(shares[i] ?? 1)))
    drawn.set(block, cols)
    block.toggleAttribute('data-frozen', !takesEdits(parent.state))
}

/** The dashed line left of column `at`, or the one a further column would have at the block's right
 *  edge. */
function mountLine(parent: EditorView, block: HTMLElement, into: HTMLElement, at?: number) {
    const line = document.createElement('div')
    line.className = at === undefined ? 'cm-column-line cm-column-edge' : 'cm-column-line'
    into.append(line)
    const write = (edit: (span: ColumnsSpan) => ChangeSpec) => {
        const span = spanOf(parent, block)
        if (span && takesEdits(parent.state)) parent.dispatch({ changes: edit(span), userEvent: 'input' })
    }
    const add = () => {
        const place = at ?? drawn.get(block)?.length ?? 0
        write(span => addColumn(span, place))
        drawn.get(block)?.[place]?.view.focus()
    }
    const pull = (e: PointerEvent) => {
        const cols = drawn.get(block) ?? []
        const shares = spanOf(parent, block)?.shares
        if (at === undefined || !shares || !takesEdits(parent.state)) return
        const width = block.getBoundingClientRect().width
        let next = shares
        followPull(e, dx => {
            next = pulledShares(shares, at - 1, dx / width, LEAST / width)
            cols.forEach((c, i) => c.el.style.setProperty('--share', String(next[i])))
        }, done => {
            if (done && next !== shares) write(span => withShares(span, next))
            else cols.forEach((c, i) => c.el.style.setProperty('--share', String(shares[i])))
        })
    }
    mountSolid(line, () => createComponent(ColumnLine, { faint: at === undefined, onAdd: add, onPull: at === undefined ? undefined : pull }))
}

const disposeLine = (el: HTMLElement) => {
    const line = el.querySelector<HTMLElement>(':scope > .cm-column-line')
    if (line) disposeSolid(line)
}

class ColumnsWidget extends WidgetType {
    constructor(
        readonly drawn: Drawn,
        private readonly stack: () => Extension[],
    ) {
        super()
    }

    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey('columns', JSON.stringify([this.drawn.texts, this.drawn.shares])))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: ColumnsWidget): boolean {
        // Not where they start: `followNote` tells a drawn column when that moves.
        const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, i) => x === b[i])
        return same(this.drawn.texts, other.drawn.texts) && same(this.drawn.shares, other.drawn.shares)
    }

    toDOM(view: EditorView): HTMLElement {
        const wrap = document.createElement('div')
        wrap.className = 'cm-columns'
        const block = document.createElement('div')
        block.className = 'cm-columns-row'
        block.dataset.noteColumns = ''
        wrap.append(block)
        mountLine(view, block, block)
        sync(view, block, this.drawn, this.stack)
        // A column's height also changes with no edit of the note: a picture loads, a fold opens.
        const sized = new ResizeObserver(() => view.requestMeasure())
        sized.observe(block)
        sizers.set(block, sized)
        // A press on a column's empty space below its text puts the caret at its end.
        block.addEventListener('mousedown', e => {
            const col = drawn.get(block)?.find(c => c.el === e.target)
            // `defaultPrevented`: an image in the column took the press (imageClicks.ts).
            if (!col || e.button !== 0 || e.defaultPrevented) return
            e.preventDefault()
            col.view.dispatch({ selection: { anchor: col.view.state.doc.length } })
            col.view.focus()
        })
        return wrap
    }

    updateDOM(dom: HTMLElement, view: EditorView): boolean {
        const block = rowOf(dom)
        if (!block) return false
        sync(view, block, this.drawn, this.stack)
        return true
    }

    destroy(dom: HTMLElement): void {
        const block = rowOf(dom)
        if (!block) return
        const cols = drawn.get(block) ?? []
        for (const c of cols) {
            keepFocus(c)
            c.view.destroy()
            disposeLine(c.el)
        }
        disposeLine(block)
        drawn.delete(block)
        sizers.get(block)?.disconnect()
    }

    ignoreEvent(): boolean {
        return true
    }
}

/** The narrowest a pulled column gets, in px. */
const LEAST = 96

const sizers = new WeakMap<HTMLElement, ResizeObserver>()
const rowOf = (dom: HTMLElement): HTMLElement | null => dom.querySelector<HTMLElement>(':scope > [data-note-columns]')

/** The columns of the block drawn at `span`, or null while it is out of view. */
function columnsAt(view: EditorView, span: ColumnsSpan): Column[] | null {
    for (const row of view.contentDOM.querySelectorAll<HTMLElement>('[data-note-columns]')) {
        // a block inside a column of this one belongs to that column's editor
        if (row.closest('.cm-content') !== view.contentDOM) continue
        const pos = view.posAtDOM(row)
        if (pos >= span.from && pos <= span.to) return drawn.get(row) ?? null
    }
    return null
}

/** Put the caret the note holds into the column it falls in. */
function settleCaret(view: EditorView, forwards: boolean, reveal: boolean) {
    const { anchor, head } = view.state.selection.main
    const spans = columnsIn(view.state.doc)
    const spot = columnAt(spans, { anchor, head }, forwards)
    // A column's own text has the focus. Not a table cell, a control or a note shown in one: a change
    // from elsewhere never takes the focus out of those.
    const inColumn = columnEditors(view).some(v => v.contentDOM === document.activeElement)
    if (!spot) {
        // Undo, or an edit from elsewhere, took the caret out of the columns.
        if (inColumn) view.focus()
        return
    }
    const col = columnsAt(view, spans[spot.block]!)?.[spot.column]
    if (!col) return
    const own = col.view.state.selection.main
    const moved = own.anchor !== spot.anchor || own.head !== spot.head
    if (moved || reveal)
        col.view.dispatch({
            selection: { anchor: spot.anchor, head: spot.head },
            scrollIntoView: reveal,
            annotations: fromNote.of(true),
        })
    if (view.hasFocus || (inColumn && !col.view.dom.contains(document.activeElement))) col.view.focus()
}

/** Scroll the column that holds this place of the note to it. The note knows only where the block is. */
function revealInColumn(view: EditorView, pos: number): boolean {
    const spans = columnsIn(view.state.doc)
    const spot = columnAt(spans, { anchor: pos, head: pos }, true)
    if (!spot) return false
    view.coordsAtPos(pos) // the note scrolls to the block first, or its own scroll would come after and win
    const col = columnsAt(view, spans[spot.block]!)?.[spot.column]?.view
    if (!col) return false
    if (!revealInColumn(col, spot.head))
        col.dispatch({ effects: EditorView.scrollIntoView(spot.head), annotations: fromNote.of(true) })
    return true
}

/** Up or down from the text beside a block goes into the column under the caret, on its nearest row.
 *  CodeMirror's own motion steps over a block widget. */
function enterByRow(view: EditorView, down: boolean): boolean {
    const range = view.state.selection.main
    if (!range.empty) return false
    const moved = view.moveVertically(range, down)
    const to = moved.head
    const between = columnsIn(view.state.doc).filter(s => (down ? s.from > range.head && s.from <= to : s.to < range.head && s.to >= to))
    const span = down ? between[0] : between[between.length - 1]
    const cols = span && columnsAt(view, span)
    if (!cols?.length) return false
    // the column the caret set out from, kept across a shorter line
    const x = view.contentDOM.getBoundingClientRect().left + (moved.goalColumn ?? 0)
    const under = cols.findLast(c => c.el.getBoundingClientRect().left <= x) ?? cols[0]!
    const { view: col } = stacked(cols) ? cols[down ? 0 : cols.length - 1]! : under
    const box = col.contentDOM.getBoundingClientRect()
    col.dispatch({
        selection: { anchor: col.posAtCoords({ x, y: down ? box.top + 4 : box.bottom - 4 }, false) },
        scrollIntoView: true,
    })
    col.focus()
    return true
}

/** Whether an edit changed the note's own `spellcheck:` property. Never in a column. */
function spellingSwitched(before: EditorState, after: EditorState): boolean {
    const textOf = (state: EditorState) => {
        const at = propertiesOf(state)
        return at && state.sliceDoc(at.from, at.to)
    }
    return textOf(before) !== textOf(after) && noteSpellcheck(before.doc.toString()) !== noteSpellcheck(after.doc.toString())
}

/** Keeps the columns in step with what is not text: the caret, the find bar, read-only. */
const followNote = (stack: () => Extension[]) => EditorView.updateListener.of(u => {
    const { view } = u
    const spans = columnsIn(u.state.doc)
    // An edit can move a block's edge and leave its columns' text as it was (a marker pasted into a
    // column): the widget is the same one to CodeMirror, and a column still shows what it had.
    let drifted = false
    if (u.docChanged)
        for (const span of spans) {
            const cols = columnsAt(view, span)
            const { texts } = drawnOf(span)
            if (!cols || (cols.length === texts.length && cols.every((c, i) => c.view.state.doc.toString() === texts[i])))
                continue
            drifted = true
            sync(view, cols[0]!.el.parentElement!, drawnOf(span), stack)
        }
    const own = u.transactions.length > 0 && u.transactions.every(tr => tr.annotation(fromColumn))
    if (u.selectionSet || u.docChanged) {
        const was = u.changes.mapPos(u.startState.selection.main.head)
        const reveal = u.transactions.some(
            tr => tr.scrollIntoView || tr.isUserEvent('undo') || tr.isUserEvent('redo') || tr.isUserEvent('select.search'),
        )
        // A column's own edit is already where it should be, unless it changed the columns themselves.
        const reshaped =
            spans.length !== columnsIn(u.startState.doc).length ||
            spans.some((s, i) => s.columns.length !== columnsIn(u.startState.doc)[i]?.columns.length)
        const resized = own ? undefined : u.transactions.flatMap(tr => tr.effects).find(e => e.is(embedResized))
        // undo of a resize shows the embed, not the caret
        if (!own || reshaped || drifted) settleCaret(view, u.state.selection.main.head >= was, reveal && !own && !resized)
        if (resized)
            queueMicrotask(() => {
                if (view.dom.isConnected && view.state.doc === u.state.doc) revealInColumn(view, resized.value as number)
            })
    }
    if (!spans.length) return
    // Only the note's own editor starts this: a column has its edit before the note does, and a place
    // read against the note as it was names the wrong comments and headings.
    const moved = u.transactions.some(tr => tr.effects.some(e => e.is(setColumnPlace)))
    if (moved || (u.docChanged && !u.state.facet(columnHostFacet))) {
        let first = Infinity
        u.changes.iterChangedRanges((_a, _b, from) => (first = Math.min(first, from)))
        for (const span of spans)
            columnsAt(view, span)?.forEach((col, i) => {
                const at = span.columns[i]
                if (!at) return
                const { from } = at
                const place = placeFrom(view, from)
                // an edit before the column can change what comes before it and not where it starts
                const nested = first <= at.to && columnsIn(col.view.state.doc).length > 0
                if (moved || first < from || nested || col.view.state.field(columnPlace) !== place)
                    col.view.dispatch({ effects: setColumnPlace.of(place) })
            })
    }
    const frozen =
        u.startState.facet(EditorView.editable) !== u.state.facet(EditorView.editable) ||
        u.startState.readOnly !== u.state.readOnly
    const relint =
        u.transactions.some(tr => tr.effects.some(e => e.is(relintEffect))) ||
        // the note's `spellcheck:` property holds for its columns, which do not see it change
        (u.docChanged && spellingSwitched(u.startState, u.state))
    const query = findQuery(u.state)
    for (const span of spans)
        for (const col of columnsAt(view, span) ?? []) {
            const effects = [
                ...(frozen ? [col.frozen.reconfigure(frozenAs(u.state))] : []),
                ...(col.view.state.field(findField).query !== query ? [setFind.of(query)] : []),
            ]
            if (effects.length) col.view.dispatch({ effects })
            if (relint) requestRelint(col.view)
            if (frozen) col.el.parentElement?.toggleAttribute('data-frozen', !takesEdits(u.state))
        }
})

const decorate = (state: EditorState, stack: () => Extension[]): DecorationSet =>
    Decoration.set(
        columnsIn(state.doc).map(s =>
            Decoration.replace({ widget: new ColumnsWidget(drawnOf(s), stack), block: true }).range(s.from, s.to),
        ),
    )

/** An edit of the note's own text never joins a line to a marker. An edit that writes the file's
 *  text (a reload, undo) is left as it is. */
const keepMarkers = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || tr.annotation(fromColumn) || tr.annotation(fromNote) || tr.annotation(ExternalReload)) return tr
    const breaks = markerBreaks(tr.startState.doc, tr.changes)
    return breaks.length ? [tr, { changes: breaks, sequential: true }] : tr
})

/** While a column holds the focus its own editor draws the selection it mirrors here. */
const mirrored = ViewPlugin.fromClass(
    class {
        update(u: ViewUpdate) {
            const { anchor, head } = u.state.selection.main
            this.on = !!columnAt(columnsIn(u.state.doc), { anchor, head }, true)
        }
        on = false
    },
    { provide: p => EditorView.editorAttributes.of((v): Record<string, string> => (v.plugin(p)?.on ? { class: 'cm-caret-in-column' } : {})) },
)

/** Columns in a markdown editor. `stack` gives a column's markdown extensions, this one among
 *  them, so columns nest. */
export function columnsBlock(stack: () => Extension[]): Extension {
    const field = StateField.define<DecorationSet>({
        create: state => decorate(state, stack),
        update: (value, tr) => (tr.docChanged ? decorate(tr.state, stack) : value),
        provide: f => EditorView.decorations.from(f),
    })
    return [
        field,
        keepMarkers,
        mirrored,
        followNote(stack),
        columnsTheme,
        Prec.high(
            keymap.of([
                { key: 'ArrowDown', run: view => enterByRow(view, true) },
                { key: 'ArrowUp', run: view => enterByRow(view, false) },
            ]),
        ),
        EditorView.domEventHandlers({
            // Focus given to the note (the find bar closing, a tab coming back) goes on to the column
            // that holds the caret. After the press that may have moved the caret first.
            focus: (_e, view) => {
                queueMicrotask(() => {
                    if (view.dom.isConnected && view.hasFocus) settleCaret(view, true, false)
                })
                return false
            },
        }),
    ]
}

const columnsTheme = EditorView.theme({
    '.cm-columns': { containerType: 'inline-size', padding: '4px 0' },
    '.cm-columns-row': { display: 'flex', alignItems: 'stretch', gap: '32px', position: 'relative' },
    '.cm-column': { flex: 'var(--share, 1) 1 0', minWidth: '0', cursor: 'text', position: 'relative', '--bismuth-fold-shift': '8px' },
    // the fold shift keeps a heading's arrow between the line and the text.
    // each line stands in the middle of the gap left of its column
    '.cm-column-line': { position: 'absolute', top: '0', bottom: '0', right: '100%', width: '32px' },
    '.cm-column-edge': { right: 'auto', left: '100%', opacity: '0' },
    '.cm-columns-row:hover > .cm-column-edge': { opacity: '1' },
    // two boxed notes need no line between them
    '.cm-columns-row:has(> .cm-column > .cm-editor [data-note-embed="box"]):not(:hover) > .cm-column > .cm-column-line [data-dash-rule]':
        { opacity: '0' },
    '.cm-column-line [data-column-add]': { opacity: '0' },
    '.cm-columns-row:hover > .cm-column > .cm-column-line [data-column-add], .cm-columns-row:hover > .cm-column-edge [data-column-add]':
        { opacity: '1' },
    // a block at the end of a column has the outer block's own line there
    '.cm-column .cm-column-edge, .cm-columns-row[data-frozen] > .cm-column-edge, .cm-columns-row[data-frozen] [data-column-add]':
        { display: 'none' },
    '@container (max-width: 480px)': {
        '.cm-columns-row': { flexDirection: 'column', gap: 'var(--prose-row)' },
        '.cm-column': { flex: 'none' },
        '.cm-column-line': { display: 'none' },
    },
    '&.cm-caret-in-column > .cm-scroller > .cm-selectionLayer, &.cm-caret-in-column > .cm-scroller > .cm-cursorLayer':
        { display: 'none' },
})

// The note's own theme reaches the editors inside it: its page padding and column width are undone
// here, with selectors that outrank it. Type, colours and marks are meant to carry over.
const columnTheme = EditorView.theme({
    '&.cm-editor': { backgroundColor: 'transparent', height: 'auto' },
    '&.cm-editor.cm-focused': { outline: 'none' },
    '&.cm-editor .cm-scroller': {
        overflow: 'visible',
        padding: '0',
        justifyContent: 'flex-start',
    },
    '&.cm-editor .cm-content': { padding: '0', maxWidth: 'none', minHeight: '0' },
})
