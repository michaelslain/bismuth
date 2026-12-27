// A task's identity across re-renders, shared by the calendar's chips.
import type { Row } from '../../../core/src/bases/types'

/** A task's identity across re-renders: the markdown line it lives on, or its place in the base
 *  that stores it. */
export function taskKey(row: Row): string {
    const line = row.note.line
    return `${row.file.path}:${typeof line === 'number' ? line : `#${row.index}`}`
}
