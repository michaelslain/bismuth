// app/src/editor/tableWidget/selection.ts
//
// Shift-click multi-select for one table widget: the rectangle a merge acts on. `anchor` is the last
// plainly-clicked cell; `focus` the shift-clicked corner. Transient to the widget instance that
// created it. Pure of the widget: it only reads the cell grid and calls back to refresh the grips.
import { rectFromCells, type MergeRegion } from '../tableModel'

export type TableSelection = {
    /** The selected rectangle, or null when there is no anchor + focus pair. */
    rect: () => MergeRegion | null
    /** Shift+click: extend from the anchor (set to this cell when there is none) to this cell. */
    extendTo: (r: number, c: number) => void
    /** Plain click: drop any selection and record this cell as the anchor for a later shift+click. */
    anchorAt: (r: number, c: number) => void
    /** Drop the selection and repaint. */
    clear: () => void
}

/** `cellEls` is the widget's [r][c] cell grid (filled as the table builds); `refreshGrips` reveals the
 *  reorder grip of any selected column/row and is called after every repaint. */
export function createTableSelection(
    cellEls: HTMLElement[][],
    refreshGrips: () => void,
): TableSelection {
    let anchor: { r: number; c: number } | null = null
    let focus: { r: number; c: number } | null = null

    // Paint the current shift-selection rectangle (a `.cm-td-selected` class per selected cell).
    const paint = (): void => {
        for (const rowArr of cellEls)
            for (const el of rowArr) el?.classList.remove('cm-td-selected')
        if (anchor && focus) {
            const rect = rectFromCells(anchor, focus)
            for (let r = rect.r; r < rect.r + rect.rowSpan; r++) {
                for (let c = rect.c; c < rect.c + rect.colSpan; c++)
                    cellEls[r]?.[c]?.classList.add('cm-td-selected')
            }
        }
        refreshGrips()
    }

    return {
        rect: () => (anchor && focus ? rectFromCells(anchor, focus) : null),
        extendTo: (r, c) => {
            if (!anchor) anchor = { r, c }
            focus = { r, c }
            paint()
        },
        anchorAt: (r, c) => {
            if (anchor || focus) {
                anchor = null
                focus = null
                paint()
            }
            anchor = { r, c }
        },
        clear: () => {
            anchor = null
            focus = null
            paint()
        },
    }
}
