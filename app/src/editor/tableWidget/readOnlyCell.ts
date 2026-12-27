// app/src/editor/tableWidget/readOnlyCell.ts
//
// A table cell of a read-only view (a chat message) is text to read: the browser selects in it, and
// a click on a link opens it.
import { driftedFrom } from '../../pointerDrift'
import { selectFromLinks } from '../selectFromLinks'

const CHIP = '.cm-wikilink, .bismuth-wikilink'

/** What a rendered wikilink chip names. `data-href` carries `Target.md` (reader anchor): the
 *  extension is stripped so both chip shapes resolve alike. */
export function chipTarget(link: HTMLElement): string {
    return link.dataset.wikilink ?? (link.dataset.href ?? '').replace(/\.md$/, '')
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
