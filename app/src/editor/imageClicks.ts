// app/src/editor/imageClicks.ts
//
// A click on an image a note or a chat message draws opens it large. The listeners run in the capture
// phase on the editor's own element, before every widget's: a table cell would start editing, a raw
// html block would show its source, a foldable callout would fold. A press with a modifier key is
// left to those: shift with a click selects table cells.
import { EditorView, ViewPlugin } from '@codemirror/view'
import type { Extension } from '@codemirror/state'
import { driftedFrom } from '../pointerDrift'

/** The images the text itself holds. */
const IMAGE = [
    '.cm-embed-img',
    '.cm-embed-note-body img',
    '.cm-table-wrap img',
    '.cm-html-block img',
    '.cm-html-inline img',
    '.cm-callout-wrap img',
].join(', ')

/** An image as a link's words: `[![alt](picture.png)](address)`, `[![[picture.png]]](address)`. */
const LINKED_IMAGE = /\[!(?:\[\[[^\]\n]+\]\]|\[[^\]\n]*\]\([^)\n]*\))\]\(([^)\s]+)[^)\n]*\)/g

/** The image of `view` a plain left click at `e` opens, or null. An image inside a drawn link opens
 *  that link, and one that did not load has nothing to show. An image in a live block (a query's
 *  cards), or in an editor inside this one (a note shown in the note), is left to what draws it. */
function imageUnder(e: MouseEvent, view: EditorView): HTMLImageElement | null {
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return null
    const img = (e.target as Element | null)?.closest<HTMLImageElement>('img')
    if (!img || !img.matches(IMAGE) || img.closest('a[href]')) return null
    const live = img.closest('.bismuth-query-block')
    if ((live && view.dom.contains(live)) || img.closest('.cm-editor') !== view.dom) return null
    return img.complete && !img.naturalWidth ? null : img
}

/** The address of the link whose words are `img`, or null. Only an embed in a line of text can be one:
 *  a table, a callout and raw html draw their links as links. */
function linkAround(view: EditorView, img: HTMLImageElement): string | null {
    if (!img.matches('.cm-embed-inline > .cm-embed-img')) return null
    const pos = view.posAtDOM(img)
    const line = view.state.doc.lineAt(pos)
    for (const m of line.text.matchAll(LINKED_IMAGE)) {
        const from = line.from + m.index
        if (pos >= from && pos < from + m[0].length) return m[1]!
    }
    return null
}

/** The press is not the editor's, so whatever had the keyboard still has it, and would get it back when
 *  the image closes: another pane's note, where typing would then land unseen. That one gives it up.
 *  An editor this one is in, or holds, keeps it. */
function releaseFocus(view: EditorView): void {
    const active = document.activeElement as HTMLElement | null
    if (!active || view.dom.contains(active)) return
    if (active.closest('.cm-editor')?.contains(view.dom)) return
    active.blur()
}

const imageTheme = EditorView.theme({
    [IMAGE]: { cursor: 'zoom-in' },
    '& a[href] img': { cursor: 'pointer' },
})

export function imageClicks(
    open: (img: HTMLImageElement) => void,
    openLink: (url: string) => void,
): Extension {
    return [
        imageTheme,
        ViewPlugin.define(view => {
            let press: { at: MouseEvent; img: HTMLImageElement } | null = null
            const onDown = (e: MouseEvent): void => {
                const img = imageUnder(e, view)
                press = img && { at: e, img }
                if (!img) return
                e.preventDefault()
                e.stopPropagation()
                // What is around the editor still learns of the press: a pane, that it is the one in use;
                // a card, that the press is taken (`defaultPrevented`) and not a tap on the card.
                const told = new MouseEvent('mousedown', e)
                told.preventDefault()
                view.dom.parentElement?.dispatchEvent(told)
            }
            const onClick = (e: MouseEvent): void => {
                const from = press
                press = null
                if (!from || imageUnder(e, view) !== from.img) return
                e.preventDefault()
                e.stopPropagation()
                if (driftedFrom(from.at, e)) return
                const link = linkAround(view, from.img)
                if (link) {
                    if (e.detail < 2) openLink(link)
                    return
                }
                releaseFocus(view)
                open(from.img)
            }
            view.dom.addEventListener('mousedown', onDown, true)
            view.dom.addEventListener('click', onClick, true)
            return {
                destroy() {
                    view.dom.removeEventListener('mousedown', onDown, true)
                    view.dom.removeEventListener('click', onClick, true)
                },
            }
        }),
    ]
}
