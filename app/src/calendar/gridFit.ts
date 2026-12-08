// app/src/calendar/gridFit.ts — which hourly grid (day, 3 day or week) fits a calendar's width.
//
// The `auto` default view opens a calendar on the grid that shows the most event chips whose text
// reads whole. A chip reads whole when its day column is at least as wide as its longest title
// word and its start time need, so no word breaks mid-glyph. `CHIP_NEEDS` is how many events need
// each column width; a grid of k days with columns of width w shows k * readableShare(w) of a
// day's chips readable, and the grid with the highest score wins. A wider pane gives every grid
// wider columns, so the pick moves from day to 3 day to week as the pane widens. Month is never
// picked: it shows no times.
//
// The table is measured, not chosen: `bench/calendarChipWidths.ts` rendered the chip of each of
// the 387 timed events of a real calendar base (Feb to Dec 2026) in Storybook and took its longest
// title word, its start time, the chip's padding and border and the slot's inset in the column,
// all at the app's own fonts and spacing tokens. Fitted on the oldest 70% of those events and
// checked on the newest 30%, the two picks agreed on 97.5% of widths from 200 to 1400 px.
// Re-measure with that tool when the chip's fonts or padding change.
import type { ViewType } from './types'

/** `[column width in px, how many events need it]`, from `bench/calendarChipWidths.ts`. */
export const CHIP_NEEDS: ReadonlyArray<readonly [number, number]> = [
    [49, 6], [50, 1], [51, 5], [52, 7], [53, 1], [54, 16], [55, 21], [56, 15], [57, 21],
    [58, 3], [60, 17], [61, 12], [62, 10], [63, 5], [64, 12], [65, 29], [66, 2], [67, 20],
    [68, 2], [69, 3], [70, 46], [71, 2], [72, 16], [73, 25], [74, 3], [75, 1], [76, 10],
    [77, 5], [78, 5], [79, 3], [81, 13], [82, 1], [83, 8], [84, 16], [86, 9], [87, 1],
    [88, 1], [89, 7], [92, 2], [99, 1], [100, 2], [101, 1], [107, 1],
]

const TOTAL = CHIP_NEEDS.reduce((sum, [, n]) => sum + n, 0)

/** The share of events whose chip reads whole in a day column `width` px wide. */
export function readableShare(width: number): number {
    let fits = 0
    for (const [need, n] of CHIP_NEEDS) if (need <= width) fits += n
    return fits / TOTAL
}

const GRIDS: ReadonlyArray<readonly [ViewType, number]> = [
    ['day', 1],
    ['3day', 3],
    ['week', 7],
]

/** The grid that fits `columnsWidth`, the px the day columns share (the calendar's width less its
 *  hour gutter and right edge). Ties go to the grid with fewer, wider columns. */
export function fitGrid(columnsWidth: number): ViewType {
    let best: ViewType = 'day'
    let bestScore = -1
    for (const [view, days] of GRIDS) {
        const score = days * readableShare(columnsWidth / days)
        if (score > bestScore) {
            best = view
            bestScore = score
        }
    }
    return best
}
