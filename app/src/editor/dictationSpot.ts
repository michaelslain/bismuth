// Where dictated words go in a note, and the cursor that shows it. While the microphone is on, the
// text cursor is a steady accent bar whose height follows the voice. It is drawn in a CodeMirror layer,
// so it scrolls with the text and never moves it.
import { isolateHistory } from '@codemirror/commands'
import { EditorSelection, StateEffect, StateField, type Extension } from '@codemirror/state'
import { EditorView, RectangleMarker, ViewPlugin, layer } from '@codemirror/view'

const setSpot = StateEffect.define<number | null>()

const spotField = StateField.define<number | null>({
    create: () => null,
    update(at, tr) {
        let next = at === null ? null : tr.changes.mapPos(at, 1)
        for (const e of tr.effects) if (e.is(setSpot)) next = e.value
        return next
    },
})

const bar = layer({
    above: true,
    class: 'cm-dictationLayer',
    markers(view) {
        const at = view.state.field(spotField)
        return at === null
            ? []
            : RectangleMarker.forRange(view, 'cm-dictationBar', EditorSelection.cursor(at, -1))
    },
    update: u => u.docChanged || u.startState.field(spotField) !== u.state.field(spotField),
})

const theme = EditorView.theme({
    // The bar stands in for the editor's own cursor, unless the person moved that one elsewhere.
    // Its own layer only, so an editor nested in it (a table cell) keeps its cursor.
    '&.cm-dictating > .cm-scroller > .cm-cursorLayer': { '--cursor-width': '0px' },
    '.cm-dictationLayer': { pointerEvents: 'none' },
    '.cm-dictationBar': {
        width: '3px',
        marginLeft: '1px',
        background: 'var(--accent)',
        transform: 'scaleY(calc(0.8 + 0.6 * var(--voice-level, 0)))',
        transition: 'transform var(--dur) var(--ease)',
    },
})

const closers = new WeakMap<EditorView, () => void>()
/** Editors that were closed: CodeMirror still takes edits for one, and drops them. */
const gone = new WeakSet<EditorView>()
/** The editor is going away: whoever dictates into it has to stop. */
export function spotClosed(view: EditorView): void {
    gone.add(view)
    closers.get(view)?.()
}
const watcher = ViewPlugin.define(view => ({ destroy: () => spotClosed(view) }))

/** Part of every note editor; does nothing until `openSpot`. */
export const dictationSpot: Extension = [
    spotField,
    bar,
    watcher,
    theme,
    EditorView.editorAttributes.compute([spotField, 'selection'], state => {
        const at = state.field(spotField)
        const sel = state.selection.main
        const there = at !== null && sel.empty && sel.head === at
        return { class: there ? 'cm-dictating' : '' }
    }),
]

/** Whether words can be dictated into this editor. */
export const canDictate = (view: EditorView): boolean =>
    !gone.has(view) &&
    view.state.field(spotField, false) !== undefined &&
    view.state.facet(EditorView.editable) &&
    !view.state.readOnly

/** Words go after the selection from here on. `onClosed` runs when the editor goes away. */
export function openSpot(view: EditorView, onClosed: () => void): void {
    closers.set(view, onClosed)
    view.dispatch({ effects: setSpot.of(view.state.selection.main.to) })
}

export function closeSpot(view: EditorView): void {
    closers.delete(view)
    view.dom.style.removeProperty('--voice-level')
    view.dispatch({ effects: setSpot.of(null) })
}

/** How loud the voice is, 0..1: the height of the bar. */
export const showLevel = (view: EditorView, level: number): void =>
    view.dom.style.setProperty('--voice-level', level.toFixed(2))

/** `words` as they go between `before` and `after`: a space is added where two words would touch. */
export function spaced(words: string, before: string, after: string): string {
    const lead = /[\p{L}\p{N}.,;:!?)\]}"'’”*_`]$/u.test(before) ? ' ' : ''
    const trail = /^[\p{L}\p{N}([{"'‘“*_`]/u.test(after) ? ' ' : ''
    return lead + words + trail
}

/** Type `words` at the spot, as one undo step. The caret follows only when it was there. */
export function typeAtSpot(view: EditorView, words: string): void {
    const at = view.state.field(spotField, false)
    if (typeof at !== 'number') return
    const insert = spaced(words, view.state.sliceDoc(Math.max(0, at - 1), at), view.state.sliceDoc(at, at + 1))
    const sel = view.state.selection.main
    const follows = sel.empty && sel.head === at
    view.dispatch({
        changes: { from: at, insert },
        selection: follows ? { anchor: at + insert.length } : undefined,
        scrollIntoView: follows,
        userEvent: 'input.dictate',
        annotations: isolateHistory.of('full'),
    })
}
