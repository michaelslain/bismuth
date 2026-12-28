// app/src/editor/livePreview/callouts.ts
import { selectFromLinks } from '../selectFromLinks'
import {
    Decoration,
    type DecorationSet,
    EditorView,
    WidgetType,
} from '@codemirror/view'
import {
    type Range,
    StateField,
    StateEffect,
    type EditorState,
} from '@codemirror/state'
import { render } from 'solid-js/web'
import BlockCopyButton from '../../ui/BlockCopyButton'
import { fitTable, watchFitTable } from '../../ui/table/fitTable'
import { loadTypeTable } from '../tableWidget'
import { typeCallouts } from '../../ui/typeCallouts'
import { renderCalloutHtml, type CalloutHeader } from '../callout'
import { renderNoteBody, renderInline } from '../../bases/markdown'
import { drawDiagrams } from '../drawDiagrams'
import { sanitizeHtml } from '../../sanitizeHtml'
import { scanCalloutLineBlocks, calloutBlocksInRange } from '../blockRegions'
import { blockHeightKey, estimateBlockHeight } from '../blockHeights'
import { drawComments, markCallout, selectInCallout } from '../drawnComments'

// --- callout "edit mode" ------------------------------------------------------
// A callout normally renders as the CalloutWidget block (typed box + title + rendered body). Like a
// code block it reveals its raw blockquote source when DOUBLE-CLICKED (or while you type inside an
// already-revealed one), and collapses back once the caret leaves the block. It ALSO reveals when a
// non-empty selection overlaps it — one selection can span several callouts, so the active set is
// tracked as the header line numbers (1-based) of every revealed callout, not a single slot.
const setActiveCalloutEffect = StateEffect.define<number | null>()

/** The callout block containing `lineNumber` (1-based), returning its header line, or null. */
function calloutBlockAt(state: EditorState, lineNumber: number): number | null {
    for (const c of scanCalloutLineBlocks(state.doc)) {
        if (lineNumber >= c.fromLine && lineNumber <= c.toLine)
            return c.fromLine
    }
    return null
}

/** Contents-equality, so the field can return its PREVIOUS array when nothing changed.
 *  calloutWidgetField.update already rebuilds on tr.docChanged/tr.selection, so this guard buys
 *  nothing on those transactions. What it DOES buy: a transaction that touches neither doc nor
 *  selection (a StateEffect-only dispatch from some other extension, say) still runs this field's
 *  update — and if the current selection is non-empty, the `!sel.empty` branch above re-derives a
 *  fresh array from calloutBlocksInRange even though nothing relevant changed. Without this
 *  comparison that fresh-but-identical array would flip `activeChanged` and rebuild every widget
 *  anyway. */
const sameLines = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && a.every((n, i) => n === b[i])

export const activeCalloutField = StateField.define<readonly number[]>({
    create: () => [],
    update(value, tr) {
        const next = ((): readonly number[] => {
            // Explicit request (double-click) wins.
            for (const e of tr.effects)
                if (e.is(setActiveCalloutEffect))
                    return e.value == null ? [] : [e.value]
            const sel = tr.state.selection.main
            // A NON-EMPTY selection reveals the source of every callout it touches — dragging
            // across a rendered callout shows its markdown, which is what the rest of live
            // preview does and what a callout alone did not.
            if (!sel.empty)
                return calloutBlocksInRange(tr.state.doc, sel.from, sel.to)
            const at = calloutBlockAt(
                tr.state,
                tr.state.doc.lineAt(sel.head).number,
            )
            // Typing inside a callout reveals/keeps it.
            if (tr.docChanged) return at == null ? [] : [at]
            // Caret-only move: stay revealed only while the caret is still inside a block that
            // was ALREADY revealed. A single click into a rendered callout does NOT reveal it
            // (double-click does) — that is deliberate, not an oversight.
            if (tr.selection)
                return at != null && value.includes(at) ? [at] : []
            return value
        })()
        return sameLines(next, value) ? value : next
    },
})

type CalloutWrap = HTMLElement & {
    _untype?: () => void
    _unbox?: () => void
    _undraw?: () => void
    _uncopy?: () => void
}

// A table in a callout's body is the one Bismuth table (ui/table/typeTable.ts: the typed `+ - | =`
// grid and the shared cell rules), the same table a note's own table widget and a chat message show.
// Each sits in a `.cm-callout-table` frame that leaves room for the edges' overhang and squeezes the
// table to fit the callout (ui/table/fitTable.ts). The typer mounts Solid roots, so it loads lazily
// (tableWidget.ts's loadTypeTable); until then the table has `bismuth-table`'s cell rules, untyped.
// Returns the disposer the widget's destroy() runs.
function typeCalloutTables(wrap: HTMLElement): () => void {
    const tables = Array.from(wrap.querySelectorAll('table'))
    if (!tables.length) return () => {}
    let disposed = false
    const disposers: (() => void)[] = []
    for (const table of tables) {
        table.classList.add('bismuth-table')
        // marked carries a `:--`/`--:` column's alignment as an `align` attribute, which the shared
        // cell rule's `text-align` outranks; the note's table widget sets it inline, and so does
        // this. Only left/right, as there: a centered column renders left.
        for (const cell of Array.from(table.querySelectorAll('th, td'))) {
            const a = cell.getAttribute('align')
            if (a === 'left' || a === 'right')
                (cell as HTMLElement).style.textAlign = a
        }
        const frame = document.createElement('div')
        frame.className = 'cm-callout-table'
        table.replaceWith(frame)
        frame.appendChild(table)
        disposers.push(watchFitTable(frame, table, wrap))
    }
    void loadTypeTable()
        .then(m => {
            if (disposed) return
            for (const table of tables) {
                const typed = m.typeTable(table)
                disposers.push(() => typed.dispose())
                // typing breaks long runs, which narrows a table without resizing a squeezed one
                if (table.parentElement) fitTable(table.parentElement, table)
            }
        })
        .catch(() => {})
    return () => {
        disposed = true
        for (const d of disposers) d()
    }
}

// The block widget shown in place of a (non-active) callout's raw blockquote source.
class CalloutWidget extends WidgetType {
    constructor(
        private readonly header: CalloutHeader,
        private readonly body: string,
        /** `body` as it is in the note, without the marks of drawn comments. */
        private readonly source: string,
    ) {
        super()
    }

    // Remembered height for CodeMirror's height map while this block is unmeasured (blockHeights.ts).
    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey(
            'callout',
            `${JSON.stringify(this.header)}|${this.body}`,
        ))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: CalloutWidget): boolean {
        return (
            other.header.type === this.header.type &&
            other.header.title === this.header.title &&
            other.header.foldable === this.header.foldable &&
            other.header.collapsed === this.header.collapsed &&
            other.body === this.body &&
            other.source === this.source
        )
    }

    toDOM(view: EditorView): HTMLElement {
        const wrap = document.createElement('div')
        wrap.className = 'cm-callout-wrap'
        const titleHtml = renderInline(this.header.title)
        const bodyHtml = renderNoteBody(this.body)
        wrap.innerHTML = sanitizeHtml(
            renderCalloutHtml(this.header, bodyHtml, titleHtml),
        )
        drawComments(wrap)
        selectFromLinks(wrap)
        selectInCallout(view, wrap)
        ;(wrap as CalloutWrap)._unbox = typeCallouts(wrap)
        ;(wrap as CalloutWrap)._untype = typeCalloutTables(wrap)
        ;(wrap as CalloutWrap)._undraw = drawDiagrams(wrap)
        // The box's top edge carries the block copy button at its right end, the one a code block's
        // header and a quote wear; it copies the body without its `>` markers, not the title line.
        // Its click cancels its default, so a foldable callout's <summary> does not toggle.
        const title = wrap.querySelector('.callout-title')
        if (title) {
            const slot = document.createElement('span')
            slot.className = 'cm-callout-copy'
            title.append(slot)
            ;(wrap as CalloutWrap)._uncopy = render(
                () =>
                    BlockCopyButton({ text: this.source, label: 'Copy callout' }),
                slot,
            )
        }
        return wrap
    }

    destroy(dom: HTMLElement): void {
        ;(dom as CalloutWrap)._unbox?.()
        ;(dom as CalloutWrap)._untype?.()
        ;(dom as CalloutWrap)._undraw?.()
        ;(dom as CalloutWrap)._uncopy?.()
    }

    // THE dblclick EXEMPTION IS LOAD-BEARING — do not simplify this back to `return true`.
    // CodeMirror asks a widget whether to ignore each event that lands inside it, and a blanket
    // `true` ignores ALL of them. Double-click is the ONE way into a rendered callout
    // (calloutDomHandlers below dispatches setActiveCalloutEffect from it), so ignoring it too
    // meant a callout could never be revealed: the moment you finished typing one it rendered as
    // an atomic block widget and became permanently uneditable. The original intent — "enter via
    // double-click, not a stray click" — is what this now actually implements.
    // A right click opens the note's menu (contextMenu.ts), and a press on a comment opens its card.
    ignoreEvent(event: Event): boolean {
        if (event.type === 'mousedown') return !(event.target as Element).closest('[data-comment-glyph], [data-comment-anchor]')
        return event.type !== 'dblclick' && event.type !== 'contextmenu'
    }
}

// Block decorations must come from a StateField (not a ViewPlugin). Each non-active callout block
// is replaced by one CalloutWidget spanning its source; the active block is excluded so it stays
// editable as a raw blockquote.
function buildCalloutWidgets(state: EditorState): DecorationSet {
    const doc = state.doc
    const active = state.field(activeCalloutField, false) ?? []
    const deco: Range<Decoration>[] = []
    for (const c of scanCalloutLineBlocks(doc)) {
        if (active.includes(c.fromLine)) continue
        const from = doc.line(c.fromLine).from
        const to = doc.line(c.toLine).to
        const { header, body } = markCallout(state, c)
        deco.push(
            Decoration.replace({
                widget: new CalloutWidget(header, body, c.body),
                block: true,
            }).range(from, to),
        )
    }
    return Decoration.set(deco, true)
}

export const calloutWidgetField = StateField.define<DecorationSet>({
    create: state => buildCalloutWidgets(state),
    update(value, tr) {
        const activeChanged =
            tr.startState.field(activeCalloutField) !==
            tr.state.field(activeCalloutField)
        if (tr.docChanged || tr.selection || activeChanged)
            return buildCalloutWidgets(tr.state)
        return value.map(tr.changes)
    },
    // Provide the rendered-callout ranges as decorations AND atomic ranges so the caret steps over a
    // rendered callout as one unit (the active/raw block is excluded → still editable).
    provide: f => [
        EditorView.decorations.from(f),
        EditorView.atomicRanges.of(
            view => view.state.field(f, false) ?? Decoration.none,
        ),
    ],
})

// Double-click a rendered callout → reveal its raw blockquote source for editing.
export const calloutDomHandlers = EditorView.domEventHandlers({
    dblclick: (e, view) => {
        const pos = view.posAtCoords({
            x: (e as MouseEvent).clientX,
            y: (e as MouseEvent).clientY,
        })
        if (pos == null) return false
        const at = calloutBlockAt(view.state, view.state.doc.lineAt(pos).number)
        if (at == null) return false
        view.dispatch({
            effects: setActiveCalloutEffect.of(at),
            selection: { anchor: view.state.doc.line(at).from },
        })
        view.focus()
        return false
    },
})

// What the editor adds to a callout. The look itself is global.css's "Callouts" section, the one every
// rendered callout shares.
const calloutThemeSpec: Record<string, Record<string, string>> = {
    '.cm-callout-wrap': { display: 'block' },
    // The note's own blank lines already space a callout. `--callout-copy` opens the top edge for the
    // copy glyph; a callout nested in this one has no copy glyph and keeps its edge whole.
    '.cm-callout-wrap > .callout': {
        margin: '0',
        '--callout-copy': 'var(--callout-pitch)',
    },
    // The copy button's slot, set into the top edge between the last dash and the corner `+`.
    '.cm-callout-wrap .cm-callout-copy': {
        position: 'absolute',
        top: '-1px', // the glyph's own centre sits a pixel under the dashes
        right: 'calc(var(--callout-tile-w) / 2 + var(--sp-1))',
        width: 'calc(var(--callout-tile-w) / 2 + var(--callout-copy))',
        height: 'var(--callout-tile-h)',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
    },
    // `white-space: normal`, not the `break-spaces` CodeMirror's line hands down: marked puts a `\n`
    // after every block, and under `break-spaces` each one renders as an empty line between blocks
    // and under the last. A hard break is a <br> (marked's `breaks`) and code is a <pre>, so neither
    // needs the inherited value.
    '.cm-callout-wrap .callout-content': { 'white-space': 'normal' },
    // A body table's frame (typeCalloutTables): the padding is the typed edges' half-tile overhang,
    // as chat's ChatTable frame leaves it, so no `+ - | =` is clipped by the scroller.
    '.cm-callout-wrap .cm-callout-table': {
        'max-width': '100%',
        'overflow-x': 'auto',
        'overflow-y': 'hidden',
        margin: '0.4em 0',
        padding:
            'calc(var(--ascii-tile-h, 1.5em) / 2) calc(var(--ascii-corner-w, 1ch) / 2)',
    },
}
export const calloutTheme = EditorView.theme(calloutThemeSpec)
