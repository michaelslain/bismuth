// app/src/editor/tableWidget/readOnlyCell.ts
//
// A table cell of a read-only view (a chat message) is text to read: the browser selects in it, and
// a click on a link opens it.
import { driftedFrom } from '../../pointerDrift'
import { selectFromLinks } from '../selectFromLinks'

const CHIP = '.cm-wikilink, .bismuth-wikilink'

/** What a rendered wikilink chip names, as the link writes it: `data-href` on the reader's anchor,
 *  `data-wikilink` on an embed's fallback chip. */
export function chipTarget(link: HTMLElement): string {
    return link.dataset.wikilink ?? link.dataset.href ?? ''
}

/** Wire one cell. `openWikilink` gets a chip's target. Web links open through the app's
 *  external-link guard (externalLinks.ts). */
export function readOnlyCell(
    cell: HTMLElement,
    openWikilink: (target: string) => void,
): void {
    let press: MouseEvent | null = null
    cell.addEventListener('mousedown', e => {
        press = e
    })
    selectFromLinks(cell)
    cell.addEventListener('click', e => {
        const link = (e.target as HTMLElement).closest<HTMLElement>(CHIP)
        if (!link) return
        e.preventDefault()
        e.stopPropagation()
        if (press && driftedFrom(press, e)) return
        openWikilink(chipTarget(link))
    })
}
