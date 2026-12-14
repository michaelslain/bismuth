// app/src/calendar/gridFit.ts — which grid (day, 3 day or week) fits a calendar's width.
//
// The `auto` default view opens a calendar on the grid that leaves the most chips readable. A chip
// reads whole when its day column is wide enough to show its whole title, on one line or on lines
// of at least 22 characters (the floor TaskChip.module.css gives a title), with no word broken and
// nothing cut off by the block's height. A grid of k days with columns of width w scores
// k * (share that read whole - share that do not): a chip that cannot be read costs what a readable
// one gains, so a wider span of days wins only while its chips stay readable. A wider pane gives
// every grid wider columns, so the pick moves from day to 3 day to week as the pane widens. Month
// is never picked: it shows no times.
//
// Events and tasks have a table each, because a task's checkbox takes room from its title and its
// titles run longer. The tables are measured, not chosen: `bench/calendarChipWidths.ts` laid out
// the chips of a real calendar's 383 timed events and a real vault's 303 dated tasks in Storybook,
// in the app's own fonts and spacing. Re-measure with that tool when a chip's fonts or padding
// change.
import type { ViewType } from './types'

/** `[column width in px, how many chips need it]`. */
export type ChipNeeds = ReadonlyArray<readonly [number, number]>

export const EVENT_NEEDS: ChipNeeds = [
    [45, 2], [46, 1], [47, 1], [48, 2], [50, 4], [51, 1], [53, 2], [54, 5], [55, 9], [56, 8],
    [58, 3], [60, 9], [63, 4], [64, 4], [65, 1], [67, 1], [68, 1], [69, 2], [71, 1], [72, 1],
    [75, 6], [77, 1], [79, 4], [80, 11], [81, 1], [83, 2], [84, 1], [85, 26], [86, 1], [87, 6],
    [89, 1], [90, 2], [91, 2], [92, 2], [93, 1], [94, 1], [95, 4], [96, 3], [98, 4], [101, 1],
    [102, 11], [103, 10], [104, 6], [105, 5], [106, 1], [107, 5], [109, 3], [111, 3], [112, 7],
    [113, 2], [114, 4], [115, 1], [116, 2], [118, 2], [119, 9], [120, 2], [122, 5], [123, 1],
    [124, 1], [125, 1], [126, 1], [127, 2], [128, 3], [129, 4], [130, 3], [131, 10], [132, 5],
    [133, 7], [134, 2], [135, 1], [136, 1], [137, 7], [138, 7], [139, 2], [140, 5], [141, 1],
    [142, 1], [143, 4], [144, 5], [145, 2], [146, 1], [147, 2], [148, 1], [149, 1], [150, 2],
    [151, 5], [152, 3], [153, 3], [154, 2], [155, 1], [156, 2], [157, 10], [159, 7], [161, 1],
    [163, 4], [164, 1], [165, 1], [168, 1], [171, 4], [174, 3], [175, 1], [176, 1], [179, 27],
    [185, 1], [190, 1], [211, 1],
]

export const TASK_NEEDS: ChipNeeds = [
    [102, 2], [109, 6], [115, 1], [122, 2], [128, 14], [135, 33], [141, 4], [148, 1], [154, 4],
    [161, 22], [167, 28], [174, 5], [180, 4], [187, 5], [193, 2], [200, 169], [206, 1],
]

/** The share of chips that read whole in a day column `width` px wide. */
export function readableShare(width: number, needs: ChipNeeds): number {
    let fits = 0
    let total = 0
    for (const [need, n] of needs) {
        total += n
        if (need <= width) fits += n
    }
    return total ? fits / total : 0
}

const GRIDS: ReadonlyArray<readonly [ViewType, number]> = [
    ['day', 1],
    ['3day', 3],
    ['week', 7],
]

/** The grid that fits `columnsWidth`, the px the day columns share, for chips with these `needs`.
 *  Ties go to the grid with fewer, wider columns. When no chip reads whole in any grid, one day
 *  loses the least. */
export function fitGrid(columnsWidth: number, needs: ChipNeeds): ViewType {
    let best: ViewType = 'day'
    let bestScore = -Infinity
    for (const [view, days] of GRIDS) {
        const score = days * (2 * readableShare(columnsWidth / days, needs) - 1)
        if (score > bestScore) {
            best = view
            bestScore = score
        }
    }
    return best
}
