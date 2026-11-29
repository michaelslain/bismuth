// app/src/editor/tableWidget/geometry.ts
//
// Live column / row boundary measurement for one table widget, shared by the resize handles'
// layout and the drag-reorder drop line.

export type TableBoundaries = {
    colBoundaries: () => number[]
    rowBoundaries: () => number[]
}

/** `rowEls` is the widget's row elements (filled as the table builds), read live on every call. */
export function createTableBoundaries(
    root: HTMLElement,
    table: HTMLElement,
    rowEls: HTMLElement[],
): TableBoundaries {
    // Column x-boundaries (wrap-relative VISUAL coordinates, ascending, length cols+1). Header
    // cells are never merged (#62 merges are body-only), so the header row's cell edges give the
    // true column borders. Measured via `getBoundingClientRect()` relative to the wrap's own rect —
    // NOT `offsetLeft` + a manual `scrollLeft` subtraction (the prior #70a approach, which regressed:
    // `getBoundingClientRect` already reflects the ∞-mode horizontal scroll AND any WebKit
    // offsetParent divergence, so handles/grips track the visible border in EVERY engine, scrolled
    // or not — the same reason the native-drop hit-test switched off `elementFromPoint`). Reads live
    // geometry each call so a mid-drag / mid-scroll relayout stays exact.
    const colBoundaries = (): number[] => {
        const wrapRect = root.getBoundingClientRect()
        const headerCells = rowEls[0]
            ? (Array.from(rowEls[0].children) as HTMLElement[])
            : []
        if (headerCells.length === 0)
            return [table.getBoundingClientRect().left - wrapRect.left]
        const b: number[] = [
            headerCells[0].getBoundingClientRect().left - wrapRect.left,
        ]
        for (const cell of headerCells)
            b.push(cell.getBoundingClientRect().right - wrapRect.left)
        return b
    }
    // Row y-boundaries (wrap-relative VISUAL coordinates, ascending, length rowCount+1). Same
    // rect-based measurement as the columns; no vertical scroll, but rect coords keep it uniform.
    const rowBoundaries = (): number[] => {
        const wrapRect = root.getBoundingClientRect()
        if (rowEls.length === 0)
            return [table.getBoundingClientRect().top - wrapRect.top]
        const b: number[] = [
            rowEls[0].getBoundingClientRect().top - wrapRect.top,
        ]
        for (const tr of rowEls)
            b.push(tr.getBoundingClientRect().bottom - wrapRect.top)
        return b
    }
    return { colBoundaries, rowBoundaries }
}
