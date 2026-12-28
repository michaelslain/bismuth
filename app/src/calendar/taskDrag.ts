// Which row, and which date field, a reschedule rewrites — a chip dragged to another day
// (taskPointerDrag.ts) or moved with Alt+arrows. Pure, so the drag source (TaskChip), the day-cell
// drop targets (MonthCell, AllDayRow) and the writer share ONE definition of the shape.

import type { TaskTwin } from '../../../core/src/taskParse'

/** Identifies one writable task row plus the date field a reschedule must rewrite. Exactly one
 *  of `line`/`index` is present: `line` for a markdown checkbox line (the write finds it again
 *  by `raw`, what that line read when the chip was drawn, and by `twin` when others read the same), `index` for a row a base owns (`POST /rows` addresses it by
 *  path+index — see app/src/bases/taskWrite.ts's `canWriteStoredRow`). */
export interface TaskRowRef {
    path: string
    field: string
    line?: number
    raw?: string
    twin?: TaskTwin
    index?: number
}
