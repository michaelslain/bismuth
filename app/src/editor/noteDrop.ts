// app/src/editor/noteDrop.ts
//
// A note dragged over another note's text. Between two parts, on a note already shown there or past
// the text's right edge it goes in whole; over words it becomes a link, which this leaves alone.
import type { EditorView } from '@codemirror/view'
import { columnHostFacet, noteEditorAt, takesColumns, takesEdits } from './columnHost'
import type { EmbedPlace } from './embedPlace'
import { partFor, type NoteSide } from './noteParts'

export type NoteDrop = {
    place: EmbedPlace
    side: NoteSide
    /** Where the line that shows the drop is drawn, in viewport pixels. */
    line: { x: number; y: number; length: number; upright: boolean }
}

/** The outermost note shown inside `view`'s own text at a point. */
function embedAt(view: EditorView, x: number, y: number): HTMLElement | null {
    let found: HTMLElement | null = null
    let el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-note-embed]') ?? null
    while (el && view.contentDOM.contains(el)) {
        found = el
        el = el.parentElement?.closest<HTMLElement>('[data-note-embed]') ?? null
    }
    return found
}

/** What dropping a note at a point of `root`'s pane does, or null when it makes a link there. */
export function noteDropAt(root: EditorView, x: number, y: number): NoteDrop | null {
    if (!root.state.facet(takesColumns) || !takesEdits(root.state)) return null
    const view = noteEditorAt(root, x, y)
    const box = view.contentDOM.getBoundingClientRect()
    const { doc } = view.state
    const blockAt = (pos: number) => {
        const b = view.lineBlockAt(pos)
        return { top: view.documentTop + b.top, bottom: view.documentTop + b.bottom }
    }
    const across = (at: number) => ({ x: box.left, y: at, length: box.width, upright: false })
    const inside = Math.min(Math.max(x, box.left + 2), box.right - 2)
    const embed = embedAt(view, inside, y)
    const pos = embed ? view.posAtDOM(embed) : view.posAtCoords({ x: inside, y }, false)
    const part = partFor(doc, pos, !!view.state.facet(columnHostFacet))

    if (part && x > box.right) {
        // the first line's block takes in the page's title, which stays over both columns
        const top = embed?.getBoundingClientRect().top ?? view.coordsAtPos(part.from)?.top ?? blockAt(part.from).top
        const bottom = blockAt(part.to).bottom
        return { place: { view, pos }, side: 'beside', line: { x: box.right + 8, y: top, length: bottom - top, upright: true } }
    }
    if (embed) {
        const r = embed.getBoundingClientRect()
        const side = y < r.top + r.height / 2 ? 'above' : 'below'
        return { place: { view, pos }, side, line: across(side === 'above' ? r.top : r.bottom) }
    }
    const end = blockAt(doc.length).bottom
    if (y > end) return { place: { view, pos: doc.length }, side: 'below', line: across(end) }
    if (part || doc.lineAt(pos).text.trim()) return null
    const { top, bottom } = blockAt(pos)
    return { place: { view, pos }, side: 'below', line: across((top + bottom) / 2) }
}
