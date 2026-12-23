import { openTaskEditor } from '../../../bases/openTaskEditor'
import type { SliceActions, SliceTask } from '../../slice'

/** Opens the task editor on a slice's task, with its own calendar's categories. */
export function openSliceTask(item: SliceTask, actions: SliceActions): void {
    openTaskEditor({
        row: item.task.row,
        categoryField: item.categoryField,
        categories: item.categories,
        onChanged: actions.changed,
    })
}
