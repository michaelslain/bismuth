// Keeps a markdown field (ui/MarkdownField) as it is while a menu opened from it is used. The menu
// is portaled to <body>, so to the field and to whatever holds it (a popover, a comment card) a press
// on a row looks like the person leaving. The window listeners are added when this module loads, which
// puts them ahead of any that an open surface adds to dismiss itself.
import { closeActiveMenu, hasActiveMenu } from '../activeMenu'
import { isGalleryOpen } from '../ui/gallery/galleryState'
import { isDismissKey } from '../ui/widgetKeys'

/** Whether the last right-click was in a field. */
let fromField = false

/** Call for a right-click inside a field, in its capture phase. */
export function markFieldMenu(): void {
    fromField = true
}

function onPointerDown(e: PointerEvent): void {
    if (!fromField || !hasActiveMenu() || !(e.target as Element).closest('[data-popover]')) return
    // Cancelling the press keeps the focus where it is; the row still gets its click.
    e.preventDefault()
    e.stopImmediatePropagation()
}

function onKeyDown(e: KeyboardEvent): void {
    if (!fromField || !hasActiveMenu() || !isDismissKey(e)) return
    // The dismiss key closes the menu alone, not the field or the surface around it too.
    e.preventDefault()
    e.stopImmediatePropagation()
    closeActiveMenu()
}

if (typeof window !== 'undefined') {
    window.addEventListener('contextmenu', () => (fromField = false), true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
}

/** Calls `onLeave` when the focus leaves `root`. An editor inside it (a column, a table cell) is not
 *  outside, and neither is the emoji library, which hands the focus back. */
export function watchFieldLeave(root: HTMLElement, onLeave: () => void): void {
    root.addEventListener('focusout', e => {
        if (isGalleryOpen()) return
        const to = e.relatedTarget as Node | null
        if (to) {
            if (!root.contains(to)) onLeave()
            return
        }
        // A focused element taken away (a deleted column) names no next one until the focus is
        // given back.
        queueMicrotask(() => {
            if (!root.contains(root.ownerDocument.activeElement)) onLeave()
        })
    })
}
