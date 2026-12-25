// app/src/editor/pageWidth.ts
// A note's own `page-width:` property: how wide its text column is. `wide`, `full` (the whole
// pane) or a number of pixels; without it the column is the ordinary reading width.
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { Text } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { parseFrontmatter } from '../../../core/src/frontmatter'

const COLUMN = '--note-column'
const MIN_WIDTH = 320
/** Room for three columns of tables and gauges. */
const NAMED: Record<string, string> = { wide: '1080px', full: '100%' }

/** The column width a note asks for as a CSS length, or null for the ordinary one. */
export function pageWidthOf(doc: string): string | null {
    const v = parseFrontmatter(doc).data['page-width']
    if (typeof v === 'string' && Object.hasOwn(NAMED, v.trim())) return NAMED[v.trim()]!
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim().replace(/px$/, '') || NaN) : NaN
    return Number.isFinite(n) && n > 0 ? `${Math.max(MIN_WIDTH, n)}px` : null
}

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
