import { expect, test } from 'bun:test'
import { applyTaskToggle } from '../../../core/src/taskStatus'
import { extractTasks } from '../../../core/src/taskParse'
import { taskToRow } from '../../../core/src/bases/taskRow'
import type { Row } from '../../../core/src/bases/types'
import { placeRows } from './taskPlacement'
import { focusAfterLeaving, leavingTask, type DayRange } from './taskNeighbour'

const TODAY = '2026-12-27'
const WEEK: DayRange = ['2026-12-21', '2026-12-27']
const place = (text: string) => placeRows(extractTasks(text, 'n.md').map(taskToRow), TODAY)
const words = (row: Row | null | undefined) => row && row.note.description

/** What takes the focus when `name` is cancelled in the note `text`. */
function after(text: string, name: string, range = WEEK) {
    const placed = place(text)
    const row = [...placed.values()].flat().find(t => t.row.note.description === name)!.row
    const leaving = leavingTask(placed, range, row)
    expect(focusAfterLeaving(placed, range, leaving)).toBeUndefined() // still drawn: wait
    const now = place(applyTaskToggle(text, row.note.line as number, '-', TODAY))
    return words(focusAfterLeaving(now, range, leaving))
}

const DAY = '- [ ] a [due 2026-12-27]\n- [ ] b [due 2026-12-27]\n- [ ] c [due 2026-12-27]\n'

test('the next task that day takes the focus, though its line in the note moved up', () => {
    expect(after(DAY, 'a')).toBe('b')
    expect(after(DAY, 'b')).toBe('c')
})
test('the last task of a day hands it to the one before', () => {
    expect(after(DAY, 'c')).toBe('b')
})
test('a day left empty hands it to the nearest later day on screen, then the nearest earlier one', () => {
    const text = '- [x] mon [due 2026-12-21]\n- [x] tue [due 2026-12-22]\n- [x] sat [due 2026-12-26]\n'
    expect(after(text, 'tue')).toBe('sat')
    expect(after(text, 'sat')).toBe('tue')
    expect(after(text, 'sat', ['2026-12-25', '2026-12-27'])).toBeNull()
})
test('a repeating task alone on screen hands it to its next occurrence', () => {
    expect(after('- [ ] floss [every day] [due 2026-12-27]\n', 'floss', ['2026-12-27', '2026-12-28'])).toBe('floss')
})
test('two tasks with the same words: one leaving is seen', () => {
    expect(after('- [ ] a [due 2026-12-27]\n- [ ] a [due 2026-12-27]\n', 'a')).toBe('a')
})
