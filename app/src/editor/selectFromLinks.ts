// app/src/editor/selectFromLinks.ts
//
// Browsers start no text selection from a press on an `<a href>`: they pick the link up instead. In
// rendered text (a table cell of a chat message, a callout) this draws the selection a drag from a
// link asks for: from the pressed character to the one under the pointer, once the pointer drifts.
import { driftedFrom } from '../pointerDrift'

export function selectFromLinks(root: HTMLElement): void {
    root.addEventListener('mousedown', e => {
        if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.detail > 1) return
        if ((e.target as HTMLElement).closest('a')) selectFrom(e, root.ownerDocument)
    })
}

function selectFrom(press: MouseEvent, doc: Document): void {
    const from = doc.caretRangeFromPoint?.(press.clientX, press.clientY)
    if (!from) return
    press.preventDefault() // the link itself is not dragged
    let drifted = false
    const onMove = (e: MouseEvent): void => {
        if (e.buttons === 0) return onEnd() // released where no mouseup reached this page
        if (!drifted && !driftedFrom(press, e)) return
        drifted = true
        const to = doc.caretRangeFromPoint(e.clientX, e.clientY)
        if (!to) return
        doc.getSelection()?.setBaseAndExtent(
            from.startContainer,
            from.startOffset,
            to.startContainer,
            to.startOffset,
        )
    }
    const onEnd = (): void => {
        doc.removeEventListener('mousemove', onMove)
        doc.removeEventListener('mouseup', onEnd)
        doc.defaultView?.removeEventListener('blur', onEnd)
    }
    doc.addEventListener('mousemove', onMove)
    doc.addEventListener('mouseup', onEnd)
    doc.defaultView?.addEventListener('blur', onEnd)
}
