// app/src/editor/linkTreeRefresh.ts
// Redraw a view's links when the file tree changes and its text does not (missingLink.ts).
import { StateEffect } from '@codemirror/state'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { onLinkTreeChange } from './missingLink'

/** Carries nothing and changes neither text, selection nor scroll. */
export const linkTreeEffect = StateEffect.define<null>()

export function linkTreeChangedIn(update: ViewUpdate): boolean {
    return update.transactions.some(tr => tr.effects.some(e => e.is(linkTreeEffect)))
}

/** Sends `linkTreeEffect` to `view` on every tree change; the answer stops it. */
export function watchLinkTree(view: EditorView): () => void {
    let stopped = false
    let waiting: ReturnType<typeof setTimeout> | undefined
    const redraw = () => {
        if (stopped) return
        // Redrawing under an input method's composition would end it: wait until it is over.
        if (view.composing) waiting = setTimeout(redraw, 200)
        else view.dispatch({ effects: linkTreeEffect.of(null) })
    }
    const off = onLinkTreeChange(() => {
        clearTimeout(waiting)
        queueMicrotask(redraw)
    })
    return () => {
        stopped = true
        clearTimeout(waiting)
        off()
    }
}
