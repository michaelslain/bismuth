// app/src/editor/pageWidth.ts
// A note's own `page-width:` property: how wide its text column is. `wide`, `full` (the whole
// pane) or a number of pixels; without it the column is the ordinary reading width.
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { Text } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { pageWidthOf } from '../../../core/src/pageWidth'

export { pageWidthOf }

const COLUMN = '--note-column'
/** The note's properties and nothing after them, so a keystroke in the text parses none of it. */
function properties(doc: Text): string {
    if (doc.line(1).text.trimEnd() !== '---') return ''
    for (let n = 2; n <= doc.lines; n++) {
        const line = doc.line(n)
        if (line.text.trimEnd() === '---') return doc.sliceString(0, line.to) + '\n'
    }
    return ''
}

/** Gives the editor the width its note asks for. */
export function pageWidth(): Extension {
    return ViewPlugin.fromClass(
        class {
            private text = ''
            constructor(readonly view: EditorView) {
                this.read()
            }
            update(u: ViewUpdate) {
                if (u.docChanged) this.read()
            }
            private read() {
                const text = properties(this.view.state.doc)
                if (text === this.text) return
                this.text = text
                const width = text ? pageWidthOf(text) : null
                if (width) this.view.dom.style.setProperty(COLUMN, width)
                else this.view.dom.style.removeProperty(COLUMN)
            }
            destroy() {
                this.view.dom.style.removeProperty(COLUMN)
            }
        },
    )
}
