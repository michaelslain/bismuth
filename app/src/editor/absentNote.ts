// app/src/editor/absentNote.ts
// The page of a note that is not on disk says so where its first words would go. The line is a
// decoration, never text of the note: looking at the page writes nothing.
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import type { Extension } from '@codemirror/state'
import { originOf } from '../fileOrigin'
import { isAbsentNote } from './missingLink'
import { linkTreeChangedIn, watchLinkTree } from './linkTreeRefresh'

export const ABSENT_NOTE_LINE = 'this note does not exist yet. type to make it.'

class AbsentLine extends WidgetType {
    eq(): boolean {
        return true
    }
    toDOM(): HTMLElement {
        const span = document.createElement('span')
        span.className = 'cm-absent-note'
        span.setAttribute('data-absent-note', '')
        span.textContent = ABSENT_NOTE_LINE
        return span
    }
    // The caret stands at the line's start, not after its last word.
    coordsAt(dom: HTMLElement) {
        const r = dom.getClientRects()[0]
        return r ? { left: r.left, right: r.left, top: r.top, bottom: r.bottom } : null
    }
}

const line = Decoration.set([Decoration.widget({ widget: new AbsentLine(), side: 1 }).range(0)])

export function absentNoteLine(path: string): Extension {
    const draw = (view: EditorView): DecorationSet =>
        view.state.doc.length === 0 && isAbsentNote(path, '', originOf(path, '')) ? line : Decoration.none
    return [
        ViewPlugin.fromClass(
            class {
                decorations: DecorationSet
                private stop: () => void
                constructor(view: EditorView) {
                    this.decorations = draw(view)
                    this.stop = watchLinkTree(view)
                }
                update(u: ViewUpdate) {
                    if (u.docChanged || linkTreeChangedIn(u)) this.decorations = draw(u.view)
                }
                destroy() {
                    this.stop()
                }
            },
            { decorations: v => v.decorations },
        ),
        EditorView.baseTheme({
            '.cm-absent-note': { color: 'var(--text-muted)', pointerEvents: 'none' },
        }),
    ]
}
