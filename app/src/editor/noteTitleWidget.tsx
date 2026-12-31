// app/src/editor/noteTitleWidget.tsx
// Renders the inline note title (`# <title>`) as a BLOCK WIDGET pinned to the very
// top of the document, so it lives INSIDE the CodeMirror scroller and scrolls away
// with the rest of the note instead of staying fixed at the top of the pane.
//
// It was previously a Solid sibling mounted ABOVE the scroller (in Editor.tsx's
// render), which is why it stayed put while the note scrolled. Moving it into the
// content as a block decoration at position 0 makes it part of the scrolled flow.
//
// The path is baked into the widget at construction. The editor view is fully
// rebuilt whenever the note path changes (the createEffect in Editor.tsx keyed on
// currentPath), so a stale path can never persist in the widget.
import { EditorView, ViewPlugin } from '@codemirror/view'
import { type Extension } from '@codemirror/state'
import { SolidWidget, mountSolid } from './solidWidget'
import { NoteTitle } from '../NoteTitle'
import { deriveTitle } from '../noteTitleOps'
import { createEffect, createRoot, on } from 'solid-js'
import { noteTitleField, titleChanged } from './noteTitleField'

/** Options a caller can pin onto the title widget. `title` is an accessor so a value that
 *  settles AFTER construction (a daemon page's subject arrives from a poll) still reaches the
 *  heading — the widget is built once per path and would otherwise freeze the first read. */
export type NoteTitleOptions = {
    title?: () => string | undefined
    readOnly?: boolean
    /** Plain source: every line of the file is shown, a heading that repeats the title too. */
    source?: boolean
}

class NoteTitleWidget extends SolidWidget {
    // Stashed so destroy() can tear it down. The widget's drawn height changes after
    // mount — a long title wraps to multiple lines, and the Monaspace prose font loads
    // asynchronously and reflows — but CodeMirror caches each block widget's height
    // in its height map at mount time. Without telling CM to re-measure, that stale
    // height leaves the title overlapping/clipping the body text on scroll (B3).
    private resizeObs?: ResizeObserver

    constructor(
        private readonly path: string,
        private readonly opts: NoteTitleOptions = {},
    ) {
        super('bismuth-note-title')
    }

    // `readOnly` joins `path` here because it changes what the widget RENDERS. `title` does not:
    // it is an accessor read reactively inside the mounted component, so a new value repaints the
    // heading without the widget being replaced.
    eq(other: NoteTitleWidget): boolean {
        return (
            other.path === this.path &&
            other.opts.readOnly === this.opts.readOnly
        )
    }

    protected renderSolid(container: HTMLElement): void {
        mountSolid(container, () =>
            NoteTitle({
                path: this.path,
                title: this.opts.title,
                readOnly: this.opts.readOnly,
            }),
        )
    }

    toDOM(view: EditorView): HTMLElement {
        const dom = super.toDOM(view)
        // Re-measure whenever the title's box changes height (wrap on long titles,
        // autosize) so CodeMirror's height map stays in sync with the real layout.
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObs = new ResizeObserver(() => view.requestMeasure())
            this.resizeObs.observe(dom)
        }
        // The Monaspace prose font loads async; once ready the title reflows to a taller box, so
        // ask CM to re-measure after the font settles too.
        ;(document as any).fonts?.ready?.then(() => view.requestMeasure())
        return dom
    }

    destroy(dom: HTMLElement): void {
        this.resizeObs?.disconnect()
        this.resizeObs = undefined
        super.destroy(dom)
    }
}

/**
 * Extension that renders the editable note title as a block widget at doc start. A note whose
 * body already opens with `# <its title>` still shows its name once (noteTitleField.ts).
 */
export function noteTitleWidget(
    path: string,
    opts: NoteTitleOptions = {},
): Extension {
    const title = () => {
        const override = opts.title?.()
        return override?.trim() ? override : deriveTitle(path)
    }
    // A title that settles after mount reaches the field through `titleChanged`; dispatched in a
    // microtask because the accessor can change while CodeMirror is mid-update.
    const watchTitle = ViewPlugin.define(view => {
        const dispose = createRoot(dispose => {
            createEffect(
                on(title, () =>
                    queueMicrotask(() =>
                        view.dispatch({ effects: titleChanged.of(null) }),
                    ),
                    { defer: true },
                ),
            )
            return dispose
        })
        return { destroy: dispose }
    })
    return [
        noteTitleField(title, () => new NoteTitleWidget(path, opts), !opts.source),
        watchTitle,
    ]
}
