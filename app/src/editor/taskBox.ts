// app/src/editor/taskBox.ts
//
// What picking a status on a task's box does to the note in the editor. The edit is made in the
// buffer and never reaches the server's /tasks/toggle, so the parts of that write a person relies on
// happen here: the done date, a repeating task's next occurrence, and the sink of resolved tasks.
// Pure: no view or Solid imports.
import { EditorState, type ChangeSpec, type TransactionSpec } from '@codemirror/state'
import { TASK_LINE } from '../../../core/src/taskParse'
import { nextOccurrenceLine, setTaskLineStatus } from '../../../core/src/taskStatus'
import { minimalChange } from './normalizeFrontmatter'
import { reorderAroundLine } from './taskFold'

const TASK_BOX = /^(\s*([-*+])\s+\[)([ xX/\\-])\]/

/** The box on the line holding `pos`: where its character sits and what it is. Null off a task. */
export function taskBoxAt(state: EditorState, pos: number): { from: number; char: string } | null {
    if (pos > state.doc.length) return null
    const line = state.doc.lineAt(pos)
    const m = TASK_BOX.exec(line.text)
    return m && { from: line.from + m[1]!.length, char: m[3]! }
}

/** Whether resolving the task on the line holding `pos` writes a next occurrence. */
export function repeatsAt(state: EditorState, pos: number): boolean {
    return pos <= state.doc.length && nextOccurrenceLine(state.doc.lineAt(pos).text) !== null
}

/**
 * Put the box on the line holding `pos` to `char`. The words of the line are the ones a task list
 * would write (`setTaskLineStatus`): done adds `[done <today>]`, any other status takes it off, and
 * a repeating task that becomes done or cancelled gets its next occurrence on the line above, under
 * the bullet the note uses. Resolved tasks sink below the open ones. All of it is ONE transaction,
 * so one undo takes it all back, and only what differs on the line is replaced, so a caret on it
 * stays put.
 */
export function setTaskBox(state: EditorState, pos: number, char: string, today: string): TransactionSpec | null {
    const box = taskBoxAt(state, pos)
    if (!box) return null
    const line = state.doc.lineAt(pos)
    const specs: ChangeSpec[] = [{ from: box.from, to: box.from + 1, insert: char }]
    // A box with no space after it is no task to core: only its character changes.
    const task = TASK_LINE.exec(line.text)
    if (task) {
        const written = setTaskLineStatus(line.text, char, today).split('\n')
        const body = task[3]!
        const tail = minimalChange(body, TASK_LINE.exec(written.at(-1)!)![3]!)
        const start = line.to - body.length
        specs.push({ from: start + tail.from, to: start + tail.to, insert: tail.insert })
        if (written.length > 1) {
            const bullet = TASK_BOX.exec(line.text)![2]!
            specs.unshift({ from: line.from, insert: `${written[0]!.replace('-', bullet)}\n` })
        }
    }
    const set = state.changes(specs)
    const after = EditorState.create({ doc: set.apply(state.doc) })
    const sunk = reorderAroundLine(after, after.doc.lineAt(set.mapPos(box.from)).number)
    return { changes: sunk?.changes ? set.compose(after.changes(sunk.changes)) : set }
}
