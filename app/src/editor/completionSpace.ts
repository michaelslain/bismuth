// app/src/editor/completionSpace.ts
// Where a suggestion list may be drawn. CodeMirror assumes the window, but every pane is
// `contain: strict` (PaneLeaf.module.css), which clips what its editor hangs outside it: a list
// opened near the pane's right edge was cut off there. Given the pane's box as its space,
// CodeMirror moves the list left and flips it above the line itself.
import { EditorView, tooltips } from '@codemirror/view'

export interface Box {
    top: number
    right: number
    bottom: number
    left: number
}

/** The part of `space` that is also inside every one of `boxes`. */
export function intersectBoxes(space: Box, boxes: readonly Box[]): Box {
    return boxes.reduce<Box>(
        (s, b) => ({
            top: Math.max(s.top, b.top),
            right: Math.min(s.right, b.right),
            bottom: Math.min(s.bottom, b.bottom),
            left: Math.max(s.left, b.left),
        }),
        space,
    )
}

export const ROOM = '--completion-room'

const PAINT_CONTAINED = /paint|strict|content/

/** The window, narrowed to every paint-contained box around the editor. */
function completionSpace(view: EditorView): Box {
    const root = view.dom.ownerDocument.documentElement
    const boxes: Box[] = []
    let nearest: HTMLElement | undefined
    for (let el = view.dom.parentElement; el && el !== root; el = el.parentElement)
        if (PAINT_CONTAINED.test(getComputedStyle(el).contain)) {
            nearest ??= el
            boxes.push(el.getBoundingClientRect())
        }
    const space = intersectBoxes({ top: 0, left: 0, right: root.clientWidth, bottom: root.clientHeight }, boxes)
    // How wide a list may be, for completionTheme: the pane's room, which a small editor inside it
    // (a table cell, a tags field) is much narrower than.
    nearest?.style.setProperty(ROOM, `${space.right - space.left}px`)
    return space
}

export const paneTooltipSpace = tooltips({ tooltipSpace: completionSpace })
