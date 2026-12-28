// app/src/editor/columnStart.ts
// The dashed line and + beside the part of a note under the pointer: a press opens an empty column
// to the right of that part.
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { createComponent } from 'solid-js'
import ColumnLine from './ColumnLine'
import { columnHostFacet, focusAtCaret, takesEdits } from './columnHost'
import { partAt, putInColumn, type Range } from './columnsEdit'
import { disposeSolid, mountSolid } from './solidWidget'

/** Below this width of text its two halves would stand one above the other. */
const ROOM = 480

const plugin = ViewPlugin.fromClass(
    class {
        private part: Range | null = null
        private readonly line: HTMLElement
        private readonly over = new AbortController()
        constructor(private readonly view: EditorView) {
            this.line = document.createElement('div')
            this.line.className = 'cm-column-start'
            this.line.dataset.columnStart = ''
            this.line.hidden = true
            // an editor of one of the note's columns has the block's own lines
            if (view.state.facet(columnHostFacet)) return
            mountSolid(this.line, () => createComponent(ColumnLine, { faint: true, onAdd: () => this.open() }))
            view.scrollDOM.append(this.line)
            const { signal } = this.over
            const { scrollDOM } = view
            scrollDOM.addEventListener(
                'mousemove',
                e => {
                    if (e.target instanceof Node && this.line.contains(e.target)) return
                    const onComment = e.target instanceof Element && e.target.closest('[data-comment-layer]')
                    if (e.buttons || onComment) this.show(null)
                    else this.at(e.clientX, e.clientY)
                },
                { signal },
            )
            scrollDOM.addEventListener('mouseleave', () => this.show(null), { signal })
            scrollDOM.addEventListener('keydown', () => this.show(null), { signal })
        }
        update(u: ViewUpdate) {
            if (u.docChanged) this.show(null)
            else if (u.geometryChanged && this.part) this.view.requestMeasure({ key: this, read: () => this.place() })
        }
        destroy() {
            this.over.abort()
            disposeSolid(this.line)
            this.line.remove()
        }
        private open() {
            const { view, part } = this
            if (!part) return
            this.show(null)
            const { changes, caret } = putInColumn(view.state.doc, part, 'left')
            view.dispatch({ changes, selection: { anchor: caret }, userEvent: 'input' })
            focusAtCaret(view)
        }
        /** The part beside a point of the note, when a second column has room there. */
        private at(x: number, y: number) {
            const { view } = this
            const text = view.contentDOM.getBoundingClientRect()
            if (!takesEdits(view.state) || text.width < ROOM || x < text.left) return this.show(null)
            const pos = view.posAtCoords({ x: Math.min(x, text.right - 1), y }, false)
            this.show(partAt(view.state.doc, pos), y)
        }
        private show(part: Range | null, y = 0): void {
            const { view } = this
            // the pointer is past the end of the note, or in the space above it
            const beyond =
                part &&
                (y < view.documentTop + view.lineBlockAt(part.from).top || y > view.documentTop + view.lineBlockAt(part.to).bottom)
            this.part = beyond || (part && this.meetsComment(part)) ? null : part
            this.line.hidden = !this.part
            this.place()
        }
        /** The open comment's own line runs from this part to its card, over the place of this one. */
        private meetsComment(part: Range): boolean {
            const { view } = this
            const card = view.scrollDOM.querySelector('[data-comment-layer] [data-comment-open]')?.getBoundingClientRect()
            if (!card) return false
            const line = view.documentTop + view.lineBlockAt(part.from).top
            return card.top < view.documentTop + view.lineBlockAt(part.to).bottom && card.bottom > line
        }
        private place() {
            const { view, part, line } = this
            if (!part) return
            const box = view.scrollDOM.getBoundingClientRect()
            const text = view.contentDOM.getBoundingClientRect()
            const right = text.right - parseFloat(getComputedStyle(view.contentDOM).paddingRight)
            const top = view.documentTop + view.lineBlockAt(part.from).top
            Object.assign(line.style, {
                top: `${top - box.top + view.scrollDOM.scrollTop}px`,
                left: `${right - box.left + view.scrollDOM.scrollLeft}px`,
                height: `${view.lineBlockAt(part.to).bottom - view.lineBlockAt(part.from).top}px`,
            })
        }
    },
)

const theme = EditorView.theme({
    '.cm-column-start': { position: 'absolute', width: '32px' },
    '.cm-column-start[hidden]': { display: 'none' },
})

export const columnStart = [
    plugin,
    theme,
]
