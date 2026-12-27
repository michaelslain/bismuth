// app/src/editor/linkPress.ts
// Opening a link in a CodeMirror view when the mouse button is RELEASED on it, never on the press.
// A press that opens a web link brings the browser to the front while the button is still down, and
// the release that follows makes macOS put this app's window back over it. A press that opens also
// takes the start of a drag, so text beginning at a link could not be selected.
//
// In a read-only view (a chat message) a drag from a link selects text like a drag from any other
// word. In an editable one the press is held back from CodeMirror, because placing the caret in a
// link swaps it for its markdown source under the pointer.
import { EditorView, type MouseSelectionStyle } from '@codemirror/view'
import { EditorSelection, type Extension } from '@codemirror/state'
import { driftedFrom } from '../pointerDrift'
import { takesEdits } from './columnHost'

type Press = {
    event: MouseEvent
    open: () => void
    dragged: boolean
    /** What had the focus. CodeMirror takes it away on a press in a read-only view. */
    focused: Element | null
}

/** CodeMirror's plain drag selection, except that nothing is selected until the pointer drifts. */
function selectFrom(view: EditorView, press: Press): MouseSelectionStyle {
    const at = (e: MouseEvent) =>
        view.posAtCoords({ x: e.clientX, y: e.clientY }, false)
    let start = at(press.event)
    return {
        get(e) {
            if (driftedFrom(press.event, e)) press.dragged = true
            return EditorSelection.single(start, press.dragged ? at(e) : start)
        },
        update(u) {
            if (u.docChanged) start = u.changes.mapPos(start)
            return u.docChanged
        },
    }
}

/** `linkUnder` says what a click at an event opens, or null when it is not on a link. */
export function openOnRelease(
    linkUnder: (e: MouseEvent, view: EditorView) => (() => void) | null,
): Extension {
    const presses = new WeakMap<EditorView, Press>()
    const release = (e: MouseEvent, view: EditorView): boolean => {
        const press = presses.get(view)
        presses.delete(view)
        if (!press || press.event.button !== e.button) return false
        if (press.dragged || driftedFrom(press.event, e)) return false
        if (!takesEdits(view.state) && press.focused?.isConnected)
            (press.focused as HTMLElement).focus({ preventScroll: true })
        press.open()
        return true
    }
    return [
        // An observer sees every press, one another handler takes included, so none is left behind.
        EditorView.domEventObservers({
            mousedown: (_, view) => void presses.delete(view),
        }),
        EditorView.domEventHandlers({
            mousedown: (event, view) => {
                // Left or middle button only. Shift extends the selection, and the second press of a
                // double click selects the word: neither opens anything.
                if (event.button > 1 || event.shiftKey || event.detail > 1)
                    return false
                const open = linkUnder(event, view)
                if (!open) return false
                presses.set(view, {
                    event,
                    open,
                    dragged: false,
                    focused: view.root.activeElement,
                })
                return event.button === 1 || takesEdits(view.state)
            },
            click: release,
            auxclick: release,
        }),
        EditorView.mouseSelectionStyle.of((view, event) => {
            const press = presses.get(view)
            return press?.event === event ? selectFrom(view, press) : null
        }),
    ]
}
